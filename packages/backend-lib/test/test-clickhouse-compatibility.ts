// Simple test script to verify ClickHouse compatibility layer
import { clickhouseClient, ClickHouseQueryBuilder } from "../src/clickhouse";

async function testClickHouseCompatibility() {
    console.log("🧪 Testing ClickHouse compatibility layer...");

    try {
        // Test 1: Simple connection
        console.log("1️⃣ Testing connection...");
        const client = clickhouseClient();
        console.log("✅ Client created successfully");

        // Test 2: Simple query
        console.log("2️⃣ Testing simple query...");
        const result = await client.query({
            query: "SELECT COUNT(*) as total FROM user_events_v2",
            format: "JSONEachRow",
        });
        const data = await result.json();
        console.log("✅ Query executed successfully:", data);

        // Test 3: Query builder
        console.log("3️⃣ Testing ClickHouseQueryBuilder...");
        const qb = new ClickHouseQueryBuilder();
        const workspaceParam = qb.addQueryValue("test-workspace", "String");
        const query = `SELECT COUNT(*) as count FROM user_events_v2 WHERE workspace_id = ${workspaceParam}`;

        const builderResult = await client.query({
            query,
            query_params: qb.getQueries(),
            format: "JSONEachRow",
        });
        const builderData = await builderResult.json();
        console.log("✅ Query builder test successful:", builderData);

        // Test 4: Functions from test/computeProperties.ts
        console.log("4️⃣ Testing functions from computeProperties.ts...");

        // Test getAssignmentUserCount equivalent
        const assignmentQuery = `
      SELECT COUNT(DISTINCT user_id) as user_count
      FROM computed_property_assignments_v2  
      WHERE workspace_id = ${qb.addQueryValue("test-workspace", "String")}
    `;

        const assignmentResult = await client.query({
            query: assignmentQuery,
            query_params: qb.getQueries(),
            format: "JSONEachRow",
        });
        const assignmentData = await assignmentResult.json();
        console.log("✅ Assignment user count test:", assignmentData);

        console.log("🎉 All ClickHouse compatibility tests passed!");
    } catch (error) {
        console.error("❌ Test failed:", error);
        process.exit(1);
    }
}

testClickHouseCompatibility();
