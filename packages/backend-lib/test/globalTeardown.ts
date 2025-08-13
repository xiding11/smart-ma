import { Client } from "pg";
import { PostgresError } from "pg-error-enum";

import config from "../src/config";
import logger from "../src/logger";

function dropClickhouse() {
  // Use StarRocks compatibility layer - no operation needed
  logger().info(
    "Using StarRocks compatibility - database cleanup handled separately",
  );
  // Compatibility: just resolve without doing anything
}

async function dropPostgres() {
  const { databaseUser, databasePassword, databaseHost, databasePort } =
    config();
  const client = new Client({
    user: databaseUser,
    password: databasePassword,
    host: databaseHost,
    database: "postgres",
    port: parseInt(databasePort ?? "5432", 10),
  });
  const { database } = config();
  try {
    await client.connect();
    await client.query(`
      DROP DATABASE ${database}
    `);
  } catch (e) {
    const error = e as Error;
    if (
      "code" in error &&
      typeof error.code === "string" &&
      // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
      error.code === PostgresError.UNDEFINED_DATABASE
    ) {
      logger().info({ database }, "Database does not exist");
    } else {
      throw error;
    }
  } finally {
    await client.end();
  }
}

export default async function globalTeardown() {
  await Promise.all([Promise.resolve(dropClickhouse()), dropPostgres()]);
}
