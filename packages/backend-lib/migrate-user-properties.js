const mysql = require('mysql2/promise');

async function migrateUserPropertiesData() {
    try {
        console.log('Migrating user properties data from computed_property_assignments_v2 to user_properties...');

        // Create connection
        const connection = await mysql.createConnection({
            host: 'localhost',
            port: 9030,
            user: 'root',
            password: '',
            database: 'dittofeed'
        });

        console.log('Connected to StarRocks');

        // Check if there's any user property data to migrate
        const [oldData] = await connection.query(`
            SELECT workspace_id, user_id, computed_property_id, user_property_value, computed_at
            FROM computed_property_assignments_v2 
            WHERE property_type = 'user_property' 
            AND user_property_value != ''
            LIMIT 5
        `);

        console.log('Sample old data:', oldData);

        if (oldData.length === 0) {
            console.log('No user property data found to migrate.');
            await connection.end();
            return;
        }

        // Migrate data using INSERT (StarRocks will handle UPSERT automatically)
        console.log('Starting data migration...');

        // For now, let's just create a migration query structure
        // In a real migration, we'd need to process the data properly
        const migrationQuery = `
            INSERT INTO user_properties (workspace_id, user_id, property_key, property_value, updated_at)
            SELECT 
                workspace_id,
                user_id,
                computed_property_id as property_key,
                user_property_value as property_value,
                assigned_at as updated_at
            FROM (
                SELECT 
                    workspace_id,
                    user_id,
                    computed_property_id,
                    user_property_value,
                    assigned_at,
                    ROW_NUMBER() OVER (PARTITION BY workspace_id, user_id, computed_property_id ORDER BY assigned_at DESC) as rn
                FROM computed_property_assignments_v2 
                WHERE type = 'user_property' 
                AND user_property_value != ''
            ) ranked
            WHERE rn = 1
        `;

        console.log('Migration query prepared (not executed yet):', migrationQuery);

        await connection.end();
        console.log('Migration preparation completed. Execute manually if needed.');

    } catch (error) {
        console.error('Error during migration:', error);
        process.exit(1);
    }
}

migrateUserPropertiesData();
