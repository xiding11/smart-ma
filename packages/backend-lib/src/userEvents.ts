import { writeToString } from "@fast-csv/format";
import { format } from "date-fns";
import { and, eq } from "drizzle-orm";
import { arrayDefault } from "isomorphic-lib/src/arrays";
import { ok, Result } from "neverthrow";

import config from "./config";
import { db } from "./db";
import {
  userProperty as dbUserProperty,
  workspace as dbWorkspace,
} from "./db/schema";
import { kafkaProducer } from "./kafka";
import logger from "./logger";
import { query as srQuery } from "./starrocks";
import {
  DownloadEventsRequest,
  EventType,
  GetEventsRequest,
  GetPropertiesResponse,
  InternalEventType,
  JSONValue,
  UserEvent,
  UserWorkflowTrackEvent,
} from "./types";

export interface InsertUserEvent {
  messageRaw: string | Record<string, unknown>;
  processingTime?: string;
  messageId: string;
}

interface InsertUserEventInternal extends InsertUserEvent {
  messageRaw: string;
}
export interface InsertUserEventsParams {
  workspaceId: string;
  // README: for ease of backwards compatibility, we allow both userEvents and events
  userEvents?: InsertUserEvent[];
  events?: InsertUserEvent[];
}

async function insertUserEventsDirect({
  workspaceId,
  userEvents,
  asyncInsert,
}: Omit<InsertUserEventsParams, "events" | "userEvents"> & {
  userEvents: InsertUserEventInternal[];
  asyncInsert?: boolean;
}) {
  if (userEvents.length === 0) {
    return;
  }

  const values = userEvents.map((e) => {
    const value = {
      workspace_id: workspaceId,
      message_raw: e.messageRaw,
      processing_time: e.processingTime ?? null,
      message_id: e.messageId,
    };
    return value;
  });

  // StarRocks INSERT using batch insert
  const query = `
    INSERT INTO user_events_v2 (workspace_id, message_raw, processing_time, message_id)
    VALUES ${values.map(() => "(?, ?, ?, ?)").join(", ")}
  `;

  const params = values.flatMap((v) => [
    v.workspace_id,
    v.message_raw,
    v.processing_time,
    v.message_id,
  ]);

  await srQuery(query, params);
}

export async function insertUserEvents({
  workspaceId,
  userEvents,
  events,
}: InsertUserEventsParams): Promise<void> {
  const { userEventsTopicName, writeMode } = config();
  const userEventsWithDefault: InsertUserEventInternal[] = arrayDefault(
    userEvents,
    events,
  ).map((e) => ({
    ...e,
    messageRaw:
      typeof e.messageRaw === "string"
        ? e.messageRaw
        : JSON.stringify(e.messageRaw),
  }));

  switch (writeMode) {
    // TODO migrate over to new table structure
    case "kafka": {
      await (
        await kafkaProducer()
      ).send({
        topic: userEventsTopicName,
        messages: userEventsWithDefault.map(
          ({ messageRaw, messageId, processingTime }) => ({
            key: messageId,
            value: JSON.stringify({
              processing_time: processingTime,
              workspace_id: workspaceId,
              message_id: messageId,
              message_raw: messageRaw,
            }),
          }),
        ),
      });
      break;
    }
    case "ch-async":
      await insertUserEventsDirect({
        workspaceId,
        userEvents: userEventsWithDefault,
        asyncInsert: true,
      });
      break;
    case "ch-sync": {
      await insertUserEventsDirect({
        workspaceId,
        userEvents: userEventsWithDefault,
      });
      break;
    }
  }
}

export type UserEventsWithTraits = UserEvent & {
  traits: string;
  properties: string;
  context?: string;
};

// TODO implement pagination
export async function findManyInternalEvents({
  event,
  workspaceId,
}: {
  event: InternalEventType;
  workspaceId: string;
}): Promise<UserEvent[]> {
  const query = `SELECT * FROM user_events_v2 WHERE event_type = 'track' AND event = ? AND workspace_id = ?`;

  const results = await srQuery(query, [event, workspaceId]);
  return results as UserEvent[];
}

export async function findUserIdByMessageId({
  messageId,
  workspaceId,
}: {
  messageId: string;
  workspaceId: string;
}): Promise<string | null> {
  const query = `SELECT user_id FROM user_events_v2 WHERE message_id = ? AND workspace_id = ? LIMIT 1`;

  const results = await srQuery(query, [messageId, workspaceId]);
  return (
    (results[0] as { user_id: string | null } | undefined)?.user_id ?? null
  );
}

export interface InternalEvent {
  event: InternalEventType;
  userId: string;
  messageId: string;
  properties: Record<string, string>;
}

export async function trackInternalEvents(props: {
  workspaceId: string;
  events: InternalEvent[];
}): Promise<Result<void, Error>> {
  const { workspaceId } = props;
  const timestamp = new Date().toISOString();

  const userEvents = props.events
    .map((p) => ({
      type: "track",
      event: p.event,
      userId: p.userId,
      anonymousId: p.properties.anonymousId,
      messageId: p.messageId,
      properties: p.properties,
      timestamp,
    }))
    .map((mr) => ({
      userId: mr.userId,
      messageId: mr.messageId,
      messageRaw: JSON.stringify(mr),
    }));

  await insertUserEvents({ workspaceId, userEvents });

  return ok(undefined);
}

export async function findIdentifyTraits({
  workspaceId,
  limit = 500,
}: {
  workspaceId: string;
  limit?: number;
}): Promise<string[]> {
  const query = `
    SELECT DISTINCT
      get_json_string(properties, '$') AS trait  
    FROM user_events_v2
    WHERE
      workspace_id = ?
      AND event_type = 'identify'
    LIMIT ?
  `;

  const results = await srQuery(query, [workspaceId, limit]);
  return results.map((o) => (o as { trait: string }).trait);
}

export async function findTrackProperties({
  workspaceId,
  limit = 500,
}: {
  workspaceId: string;
  limit?: number;
}): Promise<GetPropertiesResponse["properties"]> {
  const query = `
    SELECT
      get_json_string(properties, '$') AS property,
      MAX(processing_time) AS max_processing_time,
      event
    FROM user_events_v2
    WHERE
      workspace_id = ?
      AND event_type = 'track'
    GROUP BY
      property,
      event
    ORDER BY
      max_processing_time DESC
    LIMIT ?
  `;

  const results = await srQuery(query, [workspaceId, limit]);

  return results.reduce<Record<string, string[]>>((acc, o) => {
    const row = o as { event: string; property: string };
    const properties = acc[row.event] ?? [];
    properties.push(row.property);
    acc[row.event] = properties;
    return acc;
  }, {});
}

export type UserIdsByPropertyValue = Record<string, string[]>;

function buildUserEventQueryClauses(params: GetEventsRequest): {
  whereClause: string;
  queryParams: unknown[];
} {
  const {
    workspaceId,
    startDate,
    endDate,
    userId,
    searchTerm,
    event,
    broadcastId,
    journeyId,
    eventType,
    messageId,
  } = params;

  const queryParams: unknown[] = [workspaceId];
  const conditions: string[] = ["workspace_id = ?"];

  if (startDate) {
    conditions.push("processing_time >= ?");
    queryParams.push(startDate);
  }

  if (endDate) {
    conditions.push("processing_time <= ?");
    queryParams.push(endDate);
  }

  if (userId) {
    conditions.push("user_id = ?");
    queryParams.push(userId);
  }

  if (messageId) {
    if (typeof messageId === "string") {
      conditions.push("message_id = ?");
      queryParams.push(messageId);
    } else {
      conditions.push(`message_id IN (${messageId.map(() => "?").join(", ")})`);
      queryParams.push(...messageId);
    }
  }

  if (searchTerm) {
    conditions.push(
      "(CAST(event_type AS CHAR) LIKE ? OR CAST(event AS CHAR) LIKE ? OR message_id = ?)",
    );
    queryParams.push(`%${searchTerm}%`, `%${searchTerm}%`, searchTerm);
  }

  if (event && event.length > 0) {
    conditions.push(`event IN (${event.map(() => "?").join(", ")})`);
    queryParams.push(...event);
  }

  if (broadcastId) {
    conditions.push("GET_JSON_STRING(properties, '$.broadcastId') = ?");
    queryParams.push(broadcastId);
  }

  if (journeyId) {
    conditions.push("GET_JSON_STRING(properties, '$.journeyId') = ?");
    queryParams.push(journeyId);
  }

  if (eventType) {
    conditions.push("event_type = ?");
    queryParams.push(eventType);
  }

  return {
    whereClause: conditions.join(" AND "),
    queryParams,
  };
}

async function buildWorkspaceIdClause(
  workspaceId: string,
): Promise<{ clause: string; params: unknown[] }> {
  const childWorkspaceIds = (
    await db()
      .select({ id: dbWorkspace.id })
      .from(dbWorkspace)
      .where(eq(dbWorkspace.parentWorkspaceId, workspaceId))
  ).map((o) => o.id);

  if (childWorkspaceIds.length) {
    return {
      clause: `workspace_id IN (${childWorkspaceIds.map(() => "?").join(", ")})`,
      params: childWorkspaceIds,
    };
  }
  return {
    clause: "workspace_id = ?",
    params: [workspaceId],
  };
}

function buildUserEventInnerQuery(
  whereClause: string,
  includeContext?: boolean,
): string {
  const contextField = includeContext
    ? ", JSON_QUERY(message_raw, '$.context') AS context"
    : "";

  return `
    SELECT
        workspace_id,
        user_id,
        user_or_anonymous_id,
        event_time,
        anonymous_id,
        message_id,
        event,
        event_type,
        processing_time,
        JSON_QUERY(message_raw, '$.traits') AS traits,
        JSON_QUERY(message_raw, '$.properties') AS properties${contextField}
    FROM user_events_v2
    WHERE ${whereClause}
    ORDER BY processing_time DESC
  `;
}

export async function findUserEvents({
  workspaceId,
  limit = 100,
  offset = 0,
  startDate,
  endDate,
  userId,
  searchTerm,
  event,
  broadcastId,
  journeyId,
  eventType,
  messageId,
  includeContext,
}: GetEventsRequest): Promise<UserEventsWithTraits[]> {
  const workspaceClause = await buildWorkspaceIdClause(workspaceId);
  const eventClauses = buildUserEventQueryClauses({
    workspaceId,
    startDate,
    endDate,
    userId,
    searchTerm,
    event,
    broadcastId,
    journeyId,
    eventType,
    messageId,
  });

  // Combine workspace clause with event clauses
  const allParams = [...workspaceClause.params, ...eventClauses.queryParams];
  const combinedWhere = `${workspaceClause.clause} AND ${eventClauses.whereClause}`;

  const paginationClause = limit ? `LIMIT ${limit} OFFSET ${offset}` : "";

  const innerQuery = buildUserEventInnerQuery(combinedWhere, includeContext);

  const eventsQuery = `
    ${innerQuery}
    ${paginationClause}
  `;

  logger().debug(
    { eventsQuery, queryParams: allParams },
    "findUserEvents query",
  );

  const eventsResultSet = await srQuery(eventsQuery, allParams);
  return eventsResultSet as UserEventsWithTraits[];
}

export async function findUserEventCount({
  workspaceId,
  startDate,
  endDate,
  userId,
  searchTerm,
  event,
  broadcastId,
  journeyId,
  eventType,
  messageId,
  includeContext,
}: Omit<GetEventsRequest, "limit" | "offset">): Promise<number> {
  const workspaceClause = await buildWorkspaceIdClause(workspaceId);
  const eventClauses = buildUserEventQueryClauses({
    workspaceId,
    startDate,
    endDate,
    userId,
    searchTerm,
    event,
    broadcastId,
    journeyId,
    eventType,
    messageId,
    includeContext,
  });

  // Combine workspace clause with event clauses
  const allParams = [...workspaceClause.params, ...eventClauses.queryParams];
  const combinedWhere = `${workspaceClause.clause} AND ${eventClauses.whereClause}`;

  const innerQuery = buildUserEventInnerQuery(combinedWhere, includeContext);

  const countQuery = `
    SELECT count(*) AS count
    FROM (${innerQuery}) AS inner_query
  `;

  const countResultSet = await srQuery(countQuery, allParams);
  const countResults = countResultSet as { count: number }[];
  return countResults[0]?.count ?? 0;
}

export async function findManyEventsWithCount({
  workspaceId,
  limit = 100,
  offset = 0,
  startDate,
  endDate,
  userId,
  searchTerm,
  event,
  broadcastId,
  journeyId,
  eventType,
  messageId,
  includeContext,
}: GetEventsRequest): Promise<{
  events: UserEventsWithTraits[];
  count: number;
}> {
  const [events, count] = await Promise.all([
    findUserEvents({
      workspaceId,
      limit,
      offset,
      startDate,
      endDate,
      userId,
      searchTerm,
      event,
      broadcastId,
      journeyId,
      eventType,
      messageId,
      includeContext,
    }),
    findUserEventCount({
      workspaceId,
      startDate,
      endDate,
      userId,
      searchTerm,
      event,
      broadcastId,
      journeyId,
      eventType,
      messageId,
      includeContext,
    }),
  ]);

  return {
    events,
    count,
  };
}

export async function findUserIdsByUserProperty({
  userPropertyName,
  workspaceId,
  valueSet,
}: {
  userPropertyName: string;
  valueSet: Set<string>;
  workspaceId: string;
}): Promise<UserIdsByPropertyValue> {
  const userProperty = await db().query.userProperty.findFirst({
    where: and(
      eq(dbUserProperty.workspaceId, workspaceId),
      eq(dbUserProperty.name, userPropertyName),
    ),
  });

  if (!userProperty) {
    return {};
  }

  const query = `
    select user_id, user_property_value
    from computed_property_assignments_v2
    where workspace_id = ?
      and user_property_value in (${Array.from(valueSet)
      .map(() => "?")
      .join(", ")})
      and computed_property_id = ?
    order by assigned_at desc
  `;

  const params = [workspaceId, ...Array.from(valueSet), userProperty.id];
  const queryResults = await srQuery(query, params);
  const rows = queryResults as {
    user_id: string;
    user_property_value: string;
  }[];

  const result: UserIdsByPropertyValue = {};

  for (const row of rows) {
    const { user_id, user_property_value } = row;
    let userResult = result[user_property_value];
    if (!userResult) {
      userResult = [];
      result[user_property_value] = userResult;
    }
    userResult.push(user_id);
  }
  return result;
}

export async function buildEventsFile(params: DownloadEventsRequest): Promise<{
  fileName: string;
  fileContent: string;
}> {
  // Get all events without pagination for CSV export
  const { events } = await findManyEventsWithCount({
    ...params,
    limit: undefined, // Remove pagination to get all events
    offset: undefined,
  });

  // Transform events to CSV format
  const csvData = events.map((event) => ({
    messageId: event.message_id,
    eventType: event.event_type,
    event: event.event,
    userId: event.user_id || "",
    anonymousId: event.anonymous_id || "",
    processingTime: event.processing_time,
    eventTime: event.event_time,
    traits: event.traits,
    properties: event.properties,
  }));

  // Define CSV headers
  const headers = [
    "messageId",
    "eventType",
    "event",
    "userId",
    "anonymousId",
    "processingTime",
    "eventTime",
    "traits",
    "properties",
  ];

  const fileContent = await writeToString(csvData, { headers });
  const formattedDate = format(new Date(), "yyyy-MM-dd");
  const fileName = `events-${formattedDate}.csv`;

  return {
    fileName,
    fileContent,
  };
}

export async function findUserEventsById({
  messageIds,
}: {
  messageIds: string[];
}): Promise<UserEventsWithTraits[]> {
  if (messageIds.length === 0) {
    return [];
  }

  const query = `
    SELECT
        workspace_id,
        user_id,
        user_or_anonymous_id,
        event_time,
        anonymous_id,
        message_id,
        event,
        event_type,
        processing_time,
        JSON_EXTRACT(message_raw, '$.traits') AS traits,
        JSON_EXTRACT(message_raw, '$.properties') AS properties
    FROM user_events_v2
    WHERE message_id IN (${messageIds.map(() => "?").join(", ")})
    ORDER BY processing_time DESC
  `;

  const resultSet = await srQuery(query, messageIds);
  return resultSet as UserEventsWithTraits[];
}

export async function getEventsById({
  workspaceId,
  eventIds,
}: {
  workspaceId: string;
  eventIds: string[];
}): Promise<UserWorkflowTrackEvent[]> {
  logger().debug({ workspaceId, eventIds }, "getEventsById called");
  const events = await findUserEvents({
    workspaceId,
    messageId: eventIds,
    includeContext: true,
  });
  logger().debug({ events, eventIds }, "getEventsById found events");
  return events.flatMap((event) => {
    if (event.event_type !== EventType.Track) {
      logger().error(
        {
          messageId: event.message_id,
          eventType: event.event_type,
        },
        "getEventsById found non-track event",
      );
      return [];
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const context: Record<string, JSONValue> = event.context
      ? JSON.parse(event.context)
      : {};
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const properties: Record<string, JSONValue> = event.properties
      ? JSON.parse(event.properties)
      : {};
    return {
      event: event.event,
      timestamp: event.event_time,
      properties,
      context,
      messageId: event.message_id,
    };
  });
}
