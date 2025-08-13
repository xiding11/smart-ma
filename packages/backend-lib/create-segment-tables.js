const mysql = require('mysql2/promise');

async function createSegmentAssignmentsTable() {
    try {
        console.log('Creating segment_assignments table for StarRocks migration...');

        // Create connection
        const connection = await mysql.createConnection({
            host: 'localhost',
            port: 9030,
            user: 'root',
            password: '',
            database: 'dittofeed'
        });

        console.log('Connected to StarRocks');

        // Create the primary key model table for segment assignments
        await connection.query(`
            CREATE TABLE IF NOT EXISTS segment_assignments (
                workspace_id VARCHAR(128) NOT NULL,
                user_id VARCHAR(128) NOT NULL,
                segment_id VARCHAR(128) NOT NULL,
                in_segment BOOLEAN NOT NULL,
                assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            PRIMARY KEY (workspace_id, user_id, segment_id)
            DISTRIBUTED BY HASH(user_id)
            PROPERTIES ("replication_num" = "1")
        `);
        console.log('Created segment_assignments table with PRIMARY KEY model');

        // Create user properties table as mentioned in the documentation
        await connection.query(`
            CREATE TABLE IF NOT EXISTS user_properties (
                workspace_id VARCHAR(128) NOT NULL,
                user_id VARCHAR(128) NOT NULL,
                property_key VARCHAR(128) NOT NULL,
                property_value STRING,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            PRIMARY KEY (workspace_id, user_id, property_key)
            DISTRIBUTED BY HASH(user_id)
            PROPERTIES ("replication_num" = "1")
        `);
        console.log('Created user_properties table with PRIMARY KEY model');

        // Show all tables
        const [tables] = await connection.query('SHOW TABLES');
        console.log('Tables in database:', tables.map(row => Object.values(row)[0]));

        await connection.end();
        console.log('New tables created successfully!');

    } catch (error) {
        console.error('Error creating StarRocks tables:', error);
        process.exit(1);
    }
}

createSegmentAssignmentsTable();
