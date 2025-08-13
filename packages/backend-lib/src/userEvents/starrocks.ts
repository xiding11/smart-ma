import logger from "../logger";
import { starrocksClient } from "../starrocks";
import type { ComputedPropertyAssignment, UserEvent } from "../types";

// TODO route through kafka
export async function insertProcessedComputedProperties({
  assignments,
}: {
  assignments: ComputedPropertyAssignment[];
}) {
  const query = `
    INSERT INTO processed_computed_properties_v2 
    (workspace_id, user_id, type, computed_property_id, segment_value, user_property_value, processed_for, processed_for_type)
    VALUES ?
  `;

  const values = assignments.map((assignment) => [
    assignment.workspace_id,
    assignment.user_id,
    assignment.type,
    assignment.computed_property_id,
    assignment.segment_value,
    assignment.user_property_value,
    assignment.processed_for,
    assignment.processed_for_type,
  ]);

  await starrocksClient().query(query, [values]);
}

export async function createGroupUserAssignments() {
  const query = `
    CREATE TABLE IF NOT EXISTS group_user_assignments (
      workspace_id VARCHAR(128),
      group_id VARCHAR(128),
      user_id VARCHAR(128),
      in_group BOOLEAN,
      computed_at DATETIME
    )
    DUPLICATE KEY(workspace_id, group_id, user_id)
    DISTRIBUTED BY HASH(workspace_id)
    PROPERTIES (
      "replication_num" = "1"
    )
  `;

  await starrocksClient().query(query);
}

export async function createUserGroupAssignments() {
  const query = `
    CREATE TABLE IF NOT EXISTS user_group_assignments (
      workspace_id VARCHAR(128),
      user_id VARCHAR(128),
      group_id VARCHAR(128),
      in_group BOOLEAN,
      computed_at DATETIME
    )
    DUPLICATE KEY(workspace_id, user_id, group_id)
    DISTRIBUTED BY HASH(workspace_id)
    PROPERTIES (
      "replication_num" = "1"
    )
  `;

  await starrocksClient().query(query);
}

export async function insertUserEvents({
  events,
  workspaceId,
}: {
  events: UserEvent[];
  workspaceId: string;
}) {
  if (events.length === 0) {
    return;
  }

  const insertValues = events.map((event) => [
    workspaceId,
    event.message_id,
    JSON.stringify(event),
    new Date(),
  ]);

  const client = starrocksClient();
  const placeholders = insertValues.map(() => "(?, ?, ?, ?)").join(", ");
  const query = `INSERT INTO user_events_v2 (workspace_id, message_id, message_raw, processing_time) VALUES ${placeholders}`;

  await client.query(query, insertValues.flat());
}

export async function createUserEventsTables() {
  logger().info("Creating user events tables for StarRocks");

  const client = starrocksClient();

  try {
    // Primary table for user events - source of truth for user traits and behaviors
    await client.query(`
      CREATE TABLE IF NOT EXISTS user_events_v2 (
        workspace_id VARCHAR(128),
        user_or_anonymous_id VARCHAR(128),
        processing_time DATETIME DEFAULT CURRENT_TIMESTAMP,
        event_time DATETIME,
        message_id VARCHAR(128),
        event_type VARCHAR(50),
        event VARCHAR(255),
        user_id VARCHAR(128),
        anonymous_id VARCHAR(128),
        properties VARCHAR(4000),
        message_raw STRING
      )
      DUPLICATE KEY(workspace_id, user_or_anonymous_id, processing_time, event_time, message_id)
      DISTRIBUTED BY HASH(workspace_id, user_or_anonymous_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
    logger().info("Created user_events_v2 table");

    // Table for computed property state - for incremental computation
    await client.query(`
      CREATE TABLE IF NOT EXISTS computed_property_state_v2 (
        workspace_id VARCHAR(128),
        computed_property_id VARCHAR(128),
        user_id VARCHAR(128),
        property_type VARCHAR(50),
        state_id VARCHAR(128),
        event_time DATETIME,
        value_data STRING,
        unique_count INT,
        computed_at DATETIME
      )
      DUPLICATE KEY(workspace_id, computed_property_id, user_id)
      DISTRIBUTED BY HASH(workspace_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
    logger().info("Created computed_property_state_v2 table");

    // Table for computed property assignments
    await client.query(`
      CREATE TABLE IF NOT EXISTS computed_property_assignments_v2 (
        workspace_id VARCHAR(128),
        computed_property_id VARCHAR(128),
        user_id VARCHAR(128),
        property_type VARCHAR(50),
        segment_value BOOLEAN,
        user_property_value STRING,
        max_event_time DATETIME,
        computed_at DATETIME
      )
      DUPLICATE KEY(workspace_id, computed_property_id, user_id)
      DISTRIBUTED BY HASH(workspace_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
    logger().info("Created computed_property_assignments_v2 table");

    // Table for processed computed properties
    await client.query(`
      CREATE TABLE IF NOT EXISTS processed_computed_properties_v2 (
        workspace_id VARCHAR(128),
        computed_property_id VARCHAR(128),
        user_id VARCHAR(128),
        property_type VARCHAR(50),
        processed_for VARCHAR(128),
        max_event_time DATETIME,
        computed_at DATETIME
      )
      DUPLICATE KEY(workspace_id, computed_property_id, user_id)
      DISTRIBUTED BY HASH(workspace_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
    logger().info("Created processed_computed_properties_v2 table");

    // Create the additional tables
    await createGroupUserAssignments();
    logger().info("Created group_user_assignments table");

    await createUserGroupAssignments();
    logger().info("Created user_group_assignments table");

    logger().info("All StarRocks tables created successfully");
  } catch (error) {
    logger().error(`Failed to create tables: ${error}`);
    throw error;
  }
}

// Export functions that maintain compatibility with ClickHouse interface
export {
  createUserEventsTables as createClickhouseTables,
  insertUserEvents as insertClickhouseEvents
};

// Kafka-related functions for compatibility (StarRocks doesn't need them)
export async function dropKafkaTables() {
  logger().info("dropKafkaTables: No-op for StarRocks - Kafka tables not used");
}

export async function createKafkaTables(_options?: unknown) {
  logger().info(
    "createKafkaTables: No-op for StarRocks - Kafka tables not used",
  );
}
