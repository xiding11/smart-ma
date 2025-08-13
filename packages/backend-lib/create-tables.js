const mysql = require('mysql2/promise');

async function createStarRocksTables() {
    try {
        console.log('Creating StarRocks tables...');

        // Create connection
        const connection = await mysql.createConnection({
            host: 'localhost',
            port: 9030,
            user: 'root',
            password: '',
            database: 'dittofeed'
        });

        console.log('Connected to StarRocks');

        // Primary table for user events
        await connection.query(`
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
        console.log('Created user_events_v2 table');

        // Table for computed property state (simplified)
        await connection.query(`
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
        console.log('Created computed_property_state_v2 table');

        // Table for computed property assignments
        await connection.query(`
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
        console.log('Created computed_property_assignments_v2 table');

        // Table for processed computed properties
        await connection.query(`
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
        console.log('Created processed_computed_properties_v2 table');

        // Group user assignments
        await connection.query(`
      CREATE TABLE IF NOT EXISTS group_user_assignments (
        workspace_id VARCHAR(128),
        group_id VARCHAR(128),
        user_id VARCHAR(128),
        in_group BOOLEAN,
        computed_at DATETIME
      )
      DISTRIBUTED BY HASH(workspace_id, group_id, user_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
        console.log('Created group_user_assignments table');

        // User group assignments
        await connection.query(`
      CREATE TABLE IF NOT EXISTS user_group_assignments (
        workspace_id VARCHAR(128),
        user_id VARCHAR(128),
        group_id VARCHAR(128),
        in_group BOOLEAN,
        computed_at DATETIME
      )
      DISTRIBUTED BY HASH(workspace_id, user_id, group_id)
      PROPERTIES (
        "replication_num" = "1"
      )
    `);
        console.log('Created user_group_assignments table');

        // List all tables
        const [tables] = await connection.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'dittofeed'
    `);
        console.log('Tables in database:', tables.map(t => t.table_name));

        await connection.end();
        console.log('All tables created successfully!');
    } catch (error) {
        console.error('Failed to create tables:', error);
        process.exit(1);
    }
}

createStarRocksTables();
