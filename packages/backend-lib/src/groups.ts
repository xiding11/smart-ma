import { query as srQuery } from "./starrocks";
import { GetGroupsForUserRequest, GetUsersForGroupRequest } from "./types";

export async function getUsersForGroup({
  workspaceId,
  groupId,
  limit = 100,
  offset = 0,
}: GetUsersForGroupRequest): Promise<string[]> {
  // StarRocks primary key model allows direct query instead of argMax aggregation
  const query = `
    SELECT user_id
    FROM group_assignments
    WHERE workspace_id = ? AND group_id = ? AND assigned = true
    ORDER BY assigned_at DESC
    LIMIT ? OFFSET ?
  `;

  const rows = await srQuery<{ user_id: string }>(query, [
    workspaceId,
    groupId,
    limit,
    offset,
  ]);

  return rows.map((row) => row.user_id);
}

export async function getGroupsForUser({
  workspaceId,
  userId,
  limit = 100,
  offset = 0,
}: GetGroupsForUserRequest): Promise<string[]> {
  // StarRocks primary key model allows direct query instead of argMax aggregation
  const query = `
    SELECT group_id
    FROM group_assignments
    WHERE workspace_id = ? AND user_id = ? AND assigned = true
    ORDER BY assigned_at DESC
    LIMIT ? OFFSET ?
  `;

  const rows = await srQuery<{ group_id: string }>(query, [
    workspaceId,
    userId,
    limit,
    offset,
  ]);

  return rows.map((row) => row.group_id);
}
