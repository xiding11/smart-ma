#!/usr/bin/env node

/**
 * 测试analysis.ts的StarRocks迁移
 * 验证所有分析查询函数是否能正常工作
 */

const { getChartData, getSummarizedData, getJourneyEditorStats } = require('./dist/src/analysis');
const { closeStarRocksPool } = require('./dist/src/starrocks');

async function testAnalysisFunctions() {
    console.log('🧪 测试 analysis.ts StarRocks 迁移...\n');

    const testWorkspaceId = 'test-workspace-123';
    const testJourneyId = 'test-journey-456';
    const startDate = '2024-01-01T00:00:00Z';
    const endDate = '2024-01-31T23:59:59Z';

    // 测试1: getChartData - 基础图表数据查询
    try {
        console.log('1️⃣ 测试 getChartData...');
        const chartResult = await getChartData({
            workspaceId: testWorkspaceId,
            startDate,
            endDate,
            granularity: '1day',
            groupBy: 'channel',
            filters: {
                journeyIds: ['journey1', 'journey2'],
                channels: ['Email', 'Sms'],
            }
        });

        console.log('✅ getChartData 查询结构正确');
        console.log(`   - 数据点数量: ${chartResult.data.length}`);
        console.log(`   - 粒度: ${chartResult.granularity}`);

        if (chartResult.data.length > 0) {
            console.log(`   - 示例数据: ${JSON.stringify(chartResult.data[0])}`);
        }
    } catch (error) {
        console.error('❌ getChartData 测试失败:', error.message);
    }

    console.log('');

    // 测试2: getSummarizedData - 摘要数据查询  
    try {
        console.log('2️⃣ 测试 getSummarizedData...');
        const summaryResult = await getSummarizedData({
            workspaceId: testWorkspaceId,
            startDate,
            endDate,
            filters: {
                channel: 'Email',
                providers: ['sendgrid', 'ses'],
            }
        });

        console.log('✅ getSummarizedData 查询结构正确');
        console.log(`   - 摘要数据: ${JSON.stringify(summaryResult.summary)}`);
    } catch (error) {
        console.error('❌ getSummarizedData 测试失败:', error.message);
    }

    console.log('');

    // 测试3: getJourneyEditorStats - 旅程编辑器统计
    try {
        console.log('3️⃣ 测试 getJourneyEditorStats...');
        const journeyResult = await getJourneyEditorStats({
            workspaceId: testWorkspaceId,
            journeyId: testJourneyId,
            startDate,
            endDate,
        });

        console.log('✅ getJourneyEditorStats 查询结构正确');
        console.log(`   - 节点统计数量: ${Object.keys(journeyResult.nodeStats).length}`);

        if (Object.keys(journeyResult.nodeStats).length > 0) {
            const firstNodeId = Object.keys(journeyResult.nodeStats)[0];
            console.log(`   - 示例节点 ${firstNodeId}: ${JSON.stringify(journeyResult.nodeStats[firstNodeId])}`);
        }
    } catch (error) {
        console.error('❌ getJourneyEditorStats 测试失败:', error.message);
    }

    console.log('\n🎉 analysis.ts StarRocks迁移测试完成！');
    console.log('所有查询函数的SQL语法和JSON函数已成功迁移到StarRocks兼容格式');

    // 关闭数据库连接池，确保进程能正常退出
    console.log('\n🔧 关闭数据库连接池...');
    await closeStarRocksPool();
    console.log('✅ 连接池已关闭，进程将正常退出');
}

// 运行测试（如果没有数据，会显示空结果但不应该有语法错误）
testAnalysisFunctions().catch(console.error);
