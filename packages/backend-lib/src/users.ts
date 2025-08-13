import { Static, Type } from "@sinclair/typebox";
import { and, eq, inArray, SQL } from "drizzle-orm";
import { unwrap } from "isomorphic-lib/src/resultHandling/resultUtils";
import {
  schemaValidate,
  schemaValidateWithErr,
} from "isomorphic-lib/src/resultHandling/schemaValidation";
import { parseUserProperty } from "isomorphic-lib/src/userProperties";
import { ok, Result } from "neverthrow";

import { db } from "./db";
import {
  segment as dbSegment,
  segmentAssignment as dbSegmentAssignment,
  subscriptionGroup as dbSubscriptionGroup,
  userProperty as dbUserProperty,
  userPropertyAssignment as dbUserPropertyAssignment,
  workspace as dbWorkspace,
} from "./db/schema";
import logger from "./logger";
import { deserializeCursor, serializeCursor } from "./pagination";
import { command as srCommand, query as srQuery } from "./starrocks";
import {
  CursorDirectionEnum,
  DBResourceTypeEnum,
  DeleteUsersRequest,
  GetUsersCountResponse,
  GetUsersRequest,
  GetUsersResponse,
  GetUsersResponseItem,
  Segment,
  SubscriptionGroupType,
  UserProperty,
  UserPropertyDefinition,
} from "./types";

enum CursorKey {
  UserIdKey = "u",
}

const Cursor = Type.Object({
  [CursorKey.UserIdKey]: Type.String(),
});

type Cursor = Static<typeof Cursor>;

function serializeUserCursor(cursor: Cursor): string {
  return serializeCursor(cursor);
}

export async function getUsers(
  {
    workspaceId,
    cursor: unparsedCursor,
    segmentFilter,
    userIds,
    userPropertyFilter,
    direction = CursorDirectionEnum.After,
    limit = 10,
    subscriptionGroupFilter,
  }: GetUsersRequest,
  {
    allowInternalSegment = false,
    allowInternalUserProperty = false,
    throwOnError = false,
  }: {
    allowInternalSegment?: boolean;
    allowInternalUserProperty?: boolean;
    throwOnError?: boolean;
  } = {},
): Promise<Result<GetUsersResponse, Error>> {
  const childWorkspaceIds = (
    await db()
      .select({ id: dbWorkspace.id })
      .from(dbWorkspace)
      .where(eq(dbWorkspace.parentWorkspaceId, workspaceId))
  ).map((o) => o.id);

  // Parse cursor
  let cursor: Cursor | null = null;
  if (unparsedCursor) {
    try {
      const decoded = deserializeCursor(unparsedCursor);
      cursor = unwrap(schemaValidate(decoded, Cursor));
    } catch (e) {
      logger().error(
        {
          err: e,
        },
        "failed to decode user cursor",
      );
    }
  }

  // Build parameters for StarRocks query
  const params: unknown[] = [];

  // Workspace condition
  const whereConditions: string[] = [];
  if (childWorkspaceIds.length > 0) {
    const allWorkspaceIds = [workspaceId, ...childWorkspaceIds];
    const placeholders = allWorkspaceIds.map(() => "?").join(",");
    whereConditions.push(`workspace_id IN (${placeholders})`);
    params.push(...allWorkspaceIds);
  } else {
    whereConditions.push(`workspace_id = ?`);
    params.push(workspaceId);
  }

  // Cursor condition
  if (cursor) {
    whereConditions.push(
      `user_id ${direction === CursorDirectionEnum.After ? ">" : "<="} ?`,
    );
    params.push(cursor[CursorKey.UserIdKey]);
  }

  // User IDs filter
  if (userIds && userIds.length > 0) {
    const placeholders = userIds.map(() => "?").join(",");
    whereConditions.push(`user_id IN (${placeholders})`);
    params.push(...userIds);
  }

  // Build base user query
  let baseQuery = `
    SELECT DISTINCT user_id
    FROM user_properties
    WHERE ${whereConditions.join(" AND ")}
  `;

  // Apply user property filters using EXISTS subqueries
  if (userPropertyFilter && userPropertyFilter.length > 0) {
    for (const property of userPropertyFilter) {
      const valuePlaceholders = property.values.map(() => "?").join(",");
      baseQuery += `
        AND EXISTS (
          SELECT 1 FROM user_properties up 
          WHERE up.workspace_id = user_properties.workspace_id 
            AND up.user_id = user_properties.user_id 
            AND up.user_property_id = ?
            AND up.user_property_value IN (${valuePlaceholders})
        )
      `;
      params.push(property.id, ...property.values);
    }
  }

  // Apply segment filters using EXISTS subqueries
  if (segmentFilter && segmentFilter.length > 0) {
    for (const segmentId of segmentFilter) {
      baseQuery += `
        AND EXISTS (
          SELECT 1 FROM segment_assignments sa 
          WHERE sa.workspace_id = user_properties.workspace_id 
            AND sa.user_id = user_properties.user_id 
            AND sa.segment_id = ? 
            AND sa.in_segment = true
        )
      `;
      params.push(segmentId);
    }
  }

  // Apply subscription group filters
  if (subscriptionGroupFilter && subscriptionGroupFilter.length > 0) {
    const subscriptionGroupsRows = await db()
      .select({
        id: dbSubscriptionGroup.id,
        type: dbSubscriptionGroup.type,
        segmentId: dbSegment.id,
      })
      .from(dbSubscriptionGroup)
      .innerJoin(
        dbSegment,
        eq(dbSegment.subscriptionGroupId, dbSubscriptionGroup.id),
      )
      .where(inArray(dbSubscriptionGroup.id, subscriptionGroupFilter));

    const subscriptionGroups = subscriptionGroupsRows.reduce(
      (acc, subscriptionGroup) => {
        acc.set(subscriptionGroup.id, {
          type: subscriptionGroup.type as SubscriptionGroupType,
          segmentId: subscriptionGroup.segmentId,
        });
        return acc;
      },
      new Map<string, { type: SubscriptionGroupType; segmentId: string }>(),
    );

    for (const subscriptionGroupId of subscriptionGroupFilter) {
      const sg = subscriptionGroups.get(subscriptionGroupId);
      if (!sg) {
        logger().error(
          {
            subscriptionGroupId,
            workspaceId,
          },
          "subscription group not found",
        );
        if (throwOnError) {
          throw new Error("subscription group not found");
        }
        continue;
      }

      const { type, segmentId } = sg;
      if (type === SubscriptionGroupType.OptOut) {
        // OptOut: user is included if NOT in segment OR segment assignment doesn't exist
        baseQuery += `
          AND NOT EXISTS (
            SELECT 1 FROM segment_assignments sa 
            WHERE sa.workspace_id = user_properties.workspace_id 
              AND sa.user_id = user_properties.user_id 
              AND sa.segment_id = ? 
              AND sa.in_segment = true
          )
        `;
      } else {
        // OptIn: user must be in segment
        baseQuery += `
          AND EXISTS (
            SELECT 1 FROM segment_assignments sa 
            WHERE sa.workspace_id = user_properties.workspace_id 
              AND sa.user_id = user_properties.user_id 
              AND sa.segment_id = ? 
              AND sa.in_segment = true
          )
        `;
      }
      params.push(segmentId);
    }
  }

  // Add ordering and limit to base query
  baseQuery += `
    ORDER BY user_id ${direction === CursorDirectionEnum.After ? "ASC" : "DESC"}
    LIMIT ?
  `;
  params.push(limit);

  // Build final query to get user data with properties and segments
  const finalQuery = `
    WITH filtered_users AS (${baseQuery})
    SELECT
      fu.user_id,
      ARRAY_AGG(CASE WHEN up.user_property_id IS NOT NULL 
                THEN ARRAY[up.user_property_id, up.user_property_value] END) AS user_properties,
      ARRAY_AGG(CASE WHEN sa.segment_id IS NOT NULL AND sa.in_segment = true 
                THEN ARRAY[sa.segment_id, 'true'] END) AS segments
    FROM filtered_users fu
    LEFT JOIN user_properties up ON up.workspace_id = ? AND up.user_id = fu.user_id
    LEFT JOIN segment_assignments sa ON sa.workspace_id = ? AND sa.user_id = fu.user_id
    GROUP BY fu.user_id
    ORDER BY fu.user_id ASC
  `;

  // Add workspace parameters for JOINs
  params.push(workspaceId, workspaceId);

  // Get metadata for properties and segments
  const userPropertyCondition: SQL[] = [
    childWorkspaceIds.length > 0
      ? inArray(dbUserProperty.workspaceId, childWorkspaceIds)
      : eq(dbUserProperty.workspaceId, workspaceId),
  ];
  if (!allowInternalUserProperty) {
    userPropertyCondition.push(
      eq(dbUserProperty.resourceType, DBResourceTypeEnum.Declarative),
    );
  }

  const segmentCondition =
    childWorkspaceIds.length > 0
      ? inArray(dbSegment.workspaceId, childWorkspaceIds)
      : eq(dbSegment.workspaceId, workspaceId);

  const [results, userProperties, segments] = await Promise.all([
    srQuery(finalQuery, params),
    db()
      .select({
        name: dbUserProperty.name,
        id: dbUserProperty.id,
        definition: dbUserProperty.definition,
      })
      .from(dbUserProperty)
      .where(and(...userPropertyCondition)),
    db().select().from(dbSegment).where(segmentCondition),
  ]);

  const segmentNameById = new Map<string, Segment>();
  for (const segment of segments) {
    segmentNameById.set(segment.id, segment);
  }

  const userPropertyById = new Map<
    string,
    Pick<UserProperty, "id" | "name"> & {
      definition: UserPropertyDefinition;
    }
  >();
  for (const property of userProperties) {
    const definition = schemaValidateWithErr(
      property.definition,
      UserPropertyDefinition,
    );
    if (definition.isErr()) {
      logger().error(
        {
          err: definition.error,
          id: property.id,
          workspaceId,
        },
        "failed to validate user property definition",
      );
      if (throwOnError) {
        throw definition.error;
      }
      continue;
    }
    userPropertyById.set(property.id, {
      id: property.id,
      name: property.name,
      definition: definition.value,
    });
  }

  const rows = results as {
    user_id: string;
    segments: [string, string][] | null;
    user_properties: [string, string][] | null;
  }[];

  logger().debug(
    {
      rows,
    },
    "get users rows",
  );

  const users: GetUsersResponseItem[] = rows.map((row) => {
    const userSegments: GetUsersResponseItem["segments"] = (
      row.segments ?? []
    ).flatMap(([id, value]) => {
      const segment = segmentNameById.get(id);
      if (!segment || !value) {
        logger().error(
          {
            id,
            workspaceId,
          },
          "segment not found",
        );
        return [];
      }
      if (!allowInternalSegment && segment.resourceType === "Internal") {
        logger().debug(
          {
            segment,
            workspaceId,
          },
          "skipping internal segment",
        );
        return [];
      }
      return {
        id,
        name: segment.name,
      };
    });

    const properties: GetUsersResponseItem["properties"] = (
      row.user_properties ?? []
    ).reduce<GetUsersResponseItem["properties"]>((acc, [id, value]) => {
      const up = userPropertyById.get(id);
      if (!up) {
        logger().error(
          {
            id,
            workspaceId,
          },
          "user property not found",
        );
        if (throwOnError) {
          throw new Error("user property not found");
        }
        return acc;
      }
      const parsedValue = parseUserProperty(up.definition, value);
      if (parsedValue.isErr()) {
        logger().error(
          {
            err: parsedValue.error,
            id,
            workspaceId,
          },
          "failed to parse user property value",
        );
        if (throwOnError) {
          throw new Error("failed to parse user property value");
        }
        return acc;
      }
      acc[id] = {
        name: up.name,
        value: parsedValue.value,
      };
      return acc;
    }, {});

    const user: GetUsersResponseItem = {
      id: row.user_id,
      segments: userSegments,
      properties,
    };
    return user;
  });

  const lastResult = users[users.length - 1];
  const firstResult = users[0];

  let nextCursor: Cursor | null;
  let previousCursor: Cursor | null;

  if (lastResult && users.length >= limit) {
    nextCursor = {
      [CursorKey.UserIdKey]: lastResult.id,
    };
  } else {
    nextCursor = null;
  }

  if (firstResult && cursor) {
    previousCursor = {
      [CursorKey.UserIdKey]: firstResult.id,
    };
  } else {
    previousCursor = null;
  }

  const val: GetUsersResponse = {
    users,
    userCount: 0,
  };

  if (nextCursor) {
    val.nextCursor = serializeUserCursor(nextCursor);
  }
  if (previousCursor) {
    val.previousCursor = serializeUserCursor(previousCursor);
  }

  return ok(val);
}

export async function deleteUsers({
  workspaceId,
  userIds,
}: DeleteUsersRequest): Promise<void> {
  // StarRocks DELETE queries - simpler than ClickHouse
  const baseParams = [workspaceId, ...userIds];
  const userIdPlaceholders = userIds.map(() => "?").join(", ");

  const queries = [
    // Delete from user_events_v2
    `DELETE FROM user_events_v2 WHERE workspace_id = ? AND user_id IN (${userIdPlaceholders})`,
    // Delete from user_properties (primary key table)
    `DELETE FROM user_properties WHERE workspace_id = ? AND user_id IN (${userIdPlaceholders})`,
    // Delete from segment_assignments (primary key table)
    `DELETE FROM segment_assignments WHERE workspace_id = ? AND user_id IN (${userIdPlaceholders})`,
    // Delete from group_assignments (primary key table)
    `DELETE FROM group_assignments WHERE workspace_id = ? AND user_id IN (${userIdPlaceholders})`,
  ];

  await Promise.all([
    // Execute all StarRocks deletion queries
    ...queries.map((query) => srCommand(query, baseParams)),
    // Delete from postgres tables
    db()
      .delete(dbUserPropertyAssignment)
      .where(
        and(
          eq(dbUserPropertyAssignment.workspaceId, workspaceId),
          inArray(dbUserPropertyAssignment.userId, userIds),
        ),
      ),
    db()
      .delete(dbSegmentAssignment)
      .where(
        and(
          eq(dbSegmentAssignment.workspaceId, workspaceId),
          inArray(dbSegmentAssignment.userId, userIds),
        ),
      ),
  ]);
}

export async function deleteAllUsers({
  workspaceId,
}: {
  workspaceId: string;
}): Promise<void> {
  const queries = [
    // Delete from user_events_v2
    `DELETE FROM user_events_v2 WHERE workspace_id = ?`,
    // Delete from user_properties (primary key table)
    `DELETE FROM user_properties WHERE workspace_id = ?`,
    // Delete from segment_assignments (primary key table)
    `DELETE FROM segment_assignments WHERE workspace_id = ?`,
    // Delete from group_assignments (primary key table)
    `DELETE FROM group_assignments WHERE workspace_id = ?`,
  ];

  await Promise.all([
    // Execute all StarRocks deletion queries
    ...queries.map((query) => srCommand(query, [workspaceId])),
    // Delete from postgres tables
    db()
      .delete(dbUserPropertyAssignment)
      .where(eq(dbUserPropertyAssignment.workspaceId, workspaceId)),
    db()
      .delete(dbSegmentAssignment)
      .where(eq(dbSegmentAssignment.workspaceId, workspaceId)),
  ]);
}

export async function getUsersCount({
  workspaceId,
  segmentFilter,
  userIds,
  userPropertyFilter,
  subscriptionGroupFilter,
}: Omit<GetUsersRequest, "cursor" | "direction" | "limit">): Promise<
  Result<GetUsersCountResponse, Error>
> {
  const childWorkspaceIds = (
    await db()
      .select({ id: dbWorkspace.id })
      .from(dbWorkspace)
      .where(eq(dbWorkspace.parentWorkspaceId, workspaceId))
  ).map((o) => o.id);

  // Build parameter array for StarRocks query
  const params: any[] = [];
  const whereConditions: string[] = [];

  // Workspace filter
  if (childWorkspaceIds.length > 0) {
    const allWorkspaceIds = [workspaceId, ...childWorkspaceIds];
    const placeholders = allWorkspaceIds.map(() => "?").join(",");
    whereConditions.push(`u.workspace_id IN (${placeholders})`);
    params.push(...allWorkspaceIds);
  } else {
    whereConditions.push(`u.workspace_id = ?`);
    params.push(workspaceId);
  }

  // User IDs filter
  if (userIds && userIds.length > 0) {
    const placeholders = userIds.map(() => "?").join(",");
    whereConditions.push(`u.user_id IN (${placeholders})`);
    params.push(...userIds);
  }

  // Build base query for user counting
  let baseQuery = `
    SELECT DISTINCT u.user_id
    FROM user_properties u
    WHERE ${whereConditions.join(" AND ")}
  `;

  // Apply user property filters using EXISTS subqueries
  if (userPropertyFilter && userPropertyFilter.length > 0) {
    for (const property of userPropertyFilter) {
      const valuePlaceholders = property.values.map(() => "?").join(",");
      baseQuery += `
        AND EXISTS (
          SELECT 1 FROM user_properties up 
          WHERE up.workspace_id = u.workspace_id 
            AND up.user_id = u.user_id 
            AND up.user_property_id = ?
            AND up.user_property_value IN (${valuePlaceholders})
        )
      `;
      params.push(property.id, ...property.values);
    }
  }

  // Apply segment filters using EXISTS subqueries
  if (segmentFilter && segmentFilter.length > 0) {
    for (const segmentId of segmentFilter) {
      baseQuery += `
        AND EXISTS (
          SELECT 1 FROM segment_assignments sa 
          WHERE sa.workspace_id = u.workspace_id 
            AND sa.user_id = u.user_id 
            AND sa.segment_id = ? 
            AND sa.in_segment = true
        )
      `;
      params.push(segmentId);
    }
  }

  // Apply subscription group filters
  if (subscriptionGroupFilter && subscriptionGroupFilter.length > 0) {
    const subscriptionGroupsRows = await db()
      .select({
        id: dbSubscriptionGroup.id,
        type: dbSubscriptionGroup.type,
        segmentId: dbSegment.id,
      })
      .from(dbSubscriptionGroup)
      .innerJoin(
        dbSegment,
        eq(dbSegment.subscriptionGroupId, dbSubscriptionGroup.id),
      )
      .where(inArray(dbSubscriptionGroup.id, subscriptionGroupFilter));

    const subscriptionGroups = subscriptionGroupsRows.reduce(
      (acc, subscriptionGroup) => {
        acc.set(subscriptionGroup.id, {
          type: subscriptionGroup.type as SubscriptionGroupType,
          segmentId: subscriptionGroup.segmentId,
        });
        return acc;
      },
      new Map<string, { type: SubscriptionGroupType; segmentId: string }>(),
    );

    for (const subscriptionGroupId of subscriptionGroupFilter) {
      const sg = subscriptionGroups.get(subscriptionGroupId);
      if (!sg) {
        logger().error(
          {
            subscriptionGroupId,
            workspaceId,
          },
          "subscription group not found",
        );
        continue;
      }

      const { type, segmentId } = sg;
      if (type === SubscriptionGroupType.OptOut) {
        // OptOut: user is included if NOT in segment OR segment assignment doesn't exist
        baseQuery += `
          AND NOT EXISTS (
            SELECT 1 FROM segment_assignments sa 
            WHERE sa.workspace_id = u.workspace_id 
              AND sa.user_id = u.user_id 
              AND sa.segment_id = ? 
              AND sa.in_segment = true
          )
        `;
      } else {
        // OptIn: user must be in segment
        baseQuery += `
          AND EXISTS (
            SELECT 1 FROM segment_assignments sa 
            WHERE sa.workspace_id = u.workspace_id 
              AND sa.user_id = u.user_id 
              AND sa.segment_id = ? 
              AND sa.in_segment = true
          )
        `;
      }
      params.push(segmentId);
    }
  }

  // Final count query
  const countQuery = `SELECT COUNT(*) as user_count FROM (${baseQuery}) counted_users`;

  const results = await srQuery(countQuery, params);
  const userCount =
    results.length > 0
      ? Number(
        (results[0] as { user_count: number } | undefined)?.user_count ?? 0,
      )
      : 0;

  return ok({
    userCount,
  });
}
