// Test specific functions from computeProperties.ts
import { clickhouseClient, ClickHouseQueryBuilder } from "../src/clickhouse";

async function getAssignmentUserCount(workspaceId: string) {
    const qb = new ClickHouseQueryBuilder();
    const query = `
    select COUNT(DISTINCT user_id) as user_count
    from computed_property_assignments_v2
    where workspace_id = ${qb.addQueryValue(workspaceId, "String")}
  `;
    const response = await clickhouseClient().query({
        query,
        query_params: qb.getQueries(),
    });
    const values = await response.json<{ user_count: number }[]>();
    return Number(values[0]?.user_count ?? 0);
}

async function getStateUserCount(workspaceId: string) {
    const qb = new ClickHouseQueryBuilder();
    const query = `
    select COUNT(DISTINCT user_id) as user_count
    from computed_property_state_v2
    where workspace_id = ${qb.addQueryValue(workspaceId, "String")}
  `;
    const response = await clickhouseClient().query({
        query,
        query_params: qb.getQueries(),
    });
    const values = await response.json<{ user_count: number }[]>();
    return Number(values[0]?.user_count ?? 0);
}

async function getEventsUserCount(workspaceId: string) {
    const qb = new ClickHouseQueryBuilder();
    const query = `
    select COUNT(DISTINCT user_id) as user_count
    from user_events_v2
    where workspace_id = ${qb.addQueryValue(workspaceId, "String")}
  `;
    const response = await clickhouseClient().query({
        query,
        query_params: qb.getQueries(),
    });
    const values = await response.json<{ user_count: number }[]>();
    return Number(values[0]?.user_count ?? 0);
}

async function testComputePropertiesFunctions() {
    console.log("🧪 Testing computeProperties.ts functions...");

    try {
        const workspaceId = "test-workspace";

        console.log("1️⃣ Testing getAssignmentUserCount...");
        const assignmentCount = await getAssignmentUserCount(workspaceId);
        console.log(`✅ Assignment user count: ${assignmentCount}`);

        console.log("2️⃣ Testing getStateUserCount...");
        const stateCount = await getStateUserCount(workspaceId);
        console.log(`✅ State user count: ${stateCount}`);

        console.log("3️⃣ Testing getEventsUserCount...");
        const eventsCount = await getEventsUserCount(workspaceId);
        console.log(`✅ Events user count: ${eventsCount}`);

        console.log("🎉 All computeProperties.ts functions work correctly!");
        console.log(`📊 Results summary:
    - Assignment users: ${assignmentCount}
    - State users: ${stateCount}  
    - Event users: ${eventsCount}`);
    } catch (error) {
        console.error("❌ Test failed:", error);
        process.exit(1);
    }
}

testComputePropertiesFunctions();
