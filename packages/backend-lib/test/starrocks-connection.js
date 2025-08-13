#!/usr/bin/env node
const { config } = require('./src/config');
const { starrocksClient } = require('./src/starrocks');
const { createUserEventsTables } = require('./src/userEvents/starrocks');

async function testStarRocksConnection() {
    try {
        console.log('Testing StarRocks connection...');
        console.log('Config:', {
            host: config.starrocksHost,
            port: config.starrocksPort,
            database: config.starrocksDatabase,
            user: config.starrocksUser
        });

        // Test basic connection
        const client = starrocksClient();
        const result = await client.execute('SELECT 1 as test');
        console.log('Connection test result:', result);

        // Create tables
        console.log('Creating tables...');
        await createUserEventsTables();
        console.log('Tables created successfully!');

        // Test table listing
        const tables = await client.execute(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = '${config.starrocksDatabase}'
    `);
        console.log('Tables in database:', tables);

        await client.end();
        console.log('Test completed successfully!');
    } catch (error) {
        console.error('Test failed:', error);
        process.exit(1);
    }
}

testStarRocksConnection();
