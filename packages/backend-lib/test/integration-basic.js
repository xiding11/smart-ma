const mysql = require('mysql2/promise');

async function testStarRocksIntegration() {
    try {
        console.log('Testing StarRocks integration...');

        // Create connection
        const connection = await mysql.createConnection({
            host: 'localhost',
            port: 9030,
            user: 'root',
            password: '',
            database: 'dittofeed'
        });

        console.log('Connected to StarRocks');

        // Test inserting sample data
        const sampleEvent = {
            workspace_id: 'test-workspace',
            user_or_anonymous_id: 'user-123',
            message_id: 'msg-' + Date.now(),
            event_type: 'track',
            event: 'page_view',
            user_id: 'user-123',
            anonymous_id: null,
            properties: JSON.stringify({ page: '/home', referrer: 'google' }),
            message_raw: JSON.stringify({
                type: 'track',
                event: 'page_view',
                userId: 'user-123',
                properties: { page: '/home', referrer: 'google' },
                timestamp: new Date().toISOString()
            }),
            processing_time: new Date(),
            event_time: new Date()
        };

        await connection.query(`
      INSERT INTO user_events_v2 
      (workspace_id, user_or_anonymous_id, message_id, event_type, event, user_id, anonymous_id, properties, message_raw, processing_time, event_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
            sampleEvent.workspace_id,
            sampleEvent.user_or_anonymous_id,
            sampleEvent.message_id,
            sampleEvent.event_type,
            sampleEvent.event,
            sampleEvent.user_id,
            sampleEvent.anonymous_id,
            sampleEvent.properties,
            sampleEvent.message_raw,
            sampleEvent.processing_time,
            sampleEvent.event_time
        ]);

        console.log('Sample event inserted successfully');

        // Query the data back
        const [rows] = await connection.query('SELECT * FROM user_events_v2 WHERE workspace_id = ?', [sampleEvent.workspace_id]);
        console.log('Query result:', rows);

        // Test computed property state table
        await connection.query(`
      INSERT INTO computed_property_state_v2 
      (workspace_id, computed_property_id, user_id, property_type, state_id, event_time, value_data, unique_count, computed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
            'test-workspace',
            'prop-1',
            'user-123',
            'user_property',
            'state-1',
            new Date(),
            '{"value": "test"}',
            1,
            new Date()
        ]);

        console.log('Computed property state inserted successfully');

        // List all tables with their row counts
        const [tables] = await connection.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'dittofeed'
    `);

        console.log('\\n=== Database Tables ===');
        for (const table of tables) {
            const [count] = await connection.query(`SELECT COUNT(*) as cnt FROM ${table.table_name}`);
            console.log(`${table.table_name}: ${count[0].cnt} rows`);
        }

        await connection.end();
        console.log('\\n✅ StarRocks integration test completed successfully!');
    } catch (error) {
        console.error('❌ Test failed:', error);
        process.exit(1);
    }
}

testStarRocksIntegration();
