// Simplified test runner for StarRocks-related tests
// This bypasses the problematic PostgreSQL global setup

import { clickhouseClient, ClickHouseQueryBuilder } from "../src/clickhouse";

// Mock the drizzle db to avoid PostgreSQL dependency
jest.mock("../src/db", () => ({
  db: {
    select: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  endPool: jest.fn(),
}));

// Mock the config to use our test values
jest.mock("../src/config", () => ({
  __esModule: true,
  default: () => ({
    starrocksHost: "localhost",
    starrocksPort: 9030,
    starrocksUser: "root",
    starrocksPassword: "",
    starrocksDatabase: "dittofeed",
  }),
}));

describe("StarRocks ClickHouse Compatibility Tests", () => {
  let client: ReturnType<typeof clickhouseClient>;

  beforeAll(() => {
    client = clickhouseClient();
  });

  test("should connect to StarRocks via ClickHouse compatibility layer", async () => {
    expect(client).toBeDefined();
    expect(typeof client.query).toBe("function");
  });

  test("should execute simple queries", async () => {
    const result = await client.query({
      query: "SELECT COUNT(*) as total FROM user_events_v2",
      format: "JSONEachRow",
    });
    const data = await result.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data[0]).toHaveProperty("total");
  });

  test("should work with ClickHouseQueryBuilder", async () => {
    const qb = new ClickHouseQueryBuilder();
    const workspaceParam = qb.addQueryValue("test-workspace", "String");
    const query = `SELECT COUNT(*) as count FROM user_events_v2 WHERE workspace_id = ${workspaceParam}`;

    const result = await client.query({
      query,
      query_params: qb.getQueries(),
      format: "JSONEachRow",
    });
    const data = await result.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data[0]).toHaveProperty("count");
  });

  test("should handle COUNT(DISTINCT) queries (uniqExact replacement)", async () => {
    const qb = new ClickHouseQueryBuilder();
    const query = `
      SELECT COUNT(DISTINCT user_id) as user_count
      FROM user_events_v2
      WHERE workspace_id = ${qb.addQueryValue("test-workspace", "String")}
    `;

    const result = await client.query({
      query,
      query_params: qb.getQueries(),
      format: "JSONEachRow",
    });
    const data = await result.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data[0]).toHaveProperty("user_count");
  });

  test("should handle INSERT operations", async () => {
    const result = await client.insert({
      table: "user_events_v2",
      values: [
        {
          workspace_id: "test-workspace",
          user_or_anonymous_id: "test-user-123",
          message_id: `test-${Date.now()}`,
          event_type: "track",
          event: "test_event",
          user_id: "test-user-123",
          properties: JSON.stringify({ test: true }),
          message_raw: JSON.stringify({ type: "track", event: "test_event" }),
        },
      ],
      format: "JSONEachRow",
    });

    // Should not throw an error
    expect(result).toBeDefined();
  });
});

console.log("🧪 Running StarRocks compatibility tests...");
