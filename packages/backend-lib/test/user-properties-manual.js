const mysql = require('mysql2/promise');

async function testUserPropertiesQueries() {
    try {
        console.log('Testing user properties queries...');

        // Create connection
        const connection = await mysql.createConnection({
            host: 'localhost',
            port: 9030,
            user: 'root',
            password: '',
            database: 'dittofeed'
        });

        console.log('Connected to StarRocks');

        // Insert some test data into user_properties
        await connection.query(`
            INSERT INTO user_properties 
            (workspace_id, user_id, property_key, property_value, updated_at)
            VALUES 
            ('workspace1', 'user1', 'email', 'test@example.com', NOW()),
            ('workspace1', 'user1', 'name', 'Test User', NOW()),
            ('workspace1', 'user2', 'email', 'user2@example.com', NOW())
        `);
        console.log('Inserted test data into user_properties');

        // Test query equivalent to the argMax pattern
        const [rows] = await connection.query(`
            SELECT property_key, property_value 
            FROM user_properties
            WHERE workspace_id = 'workspace1' AND user_id = 'user1'
        `);
        console.log('Query results:', rows);

        // Test the INSERT ON DUPLICATE KEY UPDATE pattern (StarRocks primary key model UPSERT)
        await connection.query(`
            INSERT INTO user_properties 
            (workspace_id, user_id, property_key, property_value, updated_at)
            VALUES ('workspace1', 'user1', 'email', 'updated@example.com', NOW())
        `);

        const [updatedRows] = await connection.query(`
            SELECT property_key, property_value 
            FROM user_properties
            WHERE workspace_id = 'workspace1' AND user_id = 'user1' AND property_key = 'email'
        `);
        console.log('After update:', updatedRows);

        await connection.end();
        console.log('Test completed successfully!');

    } catch (error) {
        console.error('Error testing user properties queries:', error);
        process.exit(1);
    }
}

testUserPropertiesQueries();
