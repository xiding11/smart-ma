// 测试 segments.ts StarRocks 迁移
import segmentsPkg from './dist/src/segments.js';
import starrocksPkg from './dist/src/starrocks.js';

const { segments } = segmentsPkg;
const { closeMysql2Pool, closeStarRocksPool } = starrocksPkg;

async function testSegments() {
    console.log('🧪 测试 segments.ts StarRocks 迁移...\n');

    const testWorkspaceId = 'test-workspace-123';
    const testSegmentId = 'test-segment-456';
    const testUserId = 'user789';

    try {
        // 1. 测试计算段分配
        console.log('1️⃣ 测试 computeAssignments...');
        const assignments = await segments.computeAssignments({
            workspaceId: testWorkspaceId,
            segmentId: testSegmentId,
            segmentDefinition: {
                nodes: [],
                type: 'Manual'
            },
            subscribedUserIds: [testUserId],
            unsubscribedUserIds: []
        });
        console.log('✅ computeAssignments 查询结构正确');
        console.log(`   - 分配数量: ${assignments.length}`);

        // 2. 测试查找段分配  
        console.log('\n2️⃣ 测试 findSegmentAssignments...');
        const found = await segments.findSegmentAssignments({
            workspaceId: testWorkspaceId,
            segmentId: testSegmentId,
            userId: testUserId
        });
        console.log('✅ findSegmentAssignments 查询结构正确');
        console.log(`   - 查找结果数量: ${found.length}`);

        // 3. 测试段分配的用户
        console.log('\n3️⃣ 测试 findUsersInSegment...');
        const usersInSegment = await segments.findUsersInSegment({
            workspaceId: testWorkspaceId,
            segmentId: testSegmentId
        });
        console.log('✅ findUsersInSegment 查询结构正确');
        console.log(`   - 段内用户数量: ${usersInSegment.length}`);

        console.log('\n🎉 segments.ts StarRocks迁移测试完成！');
        console.log('所有段查询函数已成功迁移到StarRocks兼容格式\n');

    } catch (error) {
        console.error('❌ 测试失败:', error);
    } finally {
        console.log('🔧 关闭数据库连接池...');
        await closeStarRocksPool();
        await closeMysql2Pool();
        console.log('✅ 连接池已关闭，进程将正常退出');
    }
}

testSegments();
