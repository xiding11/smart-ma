// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
import mysql from "mysql2/promise";
import { v4 as uuid } from "uuid";

import logger from "./logger";
import { withSpan } from "./openTelemetry";

// StarRocks configuration interface
interface StarRocksConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

// Get StarRocks configuration from environment variables
function getStarRocksConfig(): StarRocksConfig {
  return {
    host: process.env.STARROCKS_HOST ?? "starrocks-fe",
    port: parseInt(process.env.STARROCKS_QUERY_PORT ?? "9030", 10),
    user: process.env.STARROCKS_USER ?? "root",
    password: process.env.STARROCKS_PASSWORD ?? "",
    database: process.env.STARROCKS_DATABASE ?? "dittofeed",
  };
}

export function getStarRocksCompatibleUuid() {
  return uuid().replace(/-/g, "_");
}

/**
 * StarRocks query builder class.
 */
export class StarRocksQueryBuilder {
  private queries: Map<string, unknown>;

  private variableCount: number;

  private debug: boolean;

  /**
   * Constructs a new StarRocksQueryBuilder.
   */
  constructor({ debug }: { debug?: boolean } = { debug: false }) {
    this.debug = debug ?? false;
    this.variableCount = 0;
    this.queries = new Map();
  }

  /**
   * Returns the current queries.
   */
  getQueries(): Record<string, unknown> {
    return Object.fromEntries(this.queries);
  }

  /**
   * Adds a value to the queries.
   */
  addQueryValue(value: unknown, _dataType?: string): string {
    if (this.debug) {
      if (typeof value === "string") {
        return `'${value}'`;
      }
      if (typeof value === "number") {
        return String(value);
      }
      if (Array.isArray(value)) {
        const items = value
          .map((item) =>
            typeof item === "string" ? `'${item}'` : String(item),
          )
          .join(",");
        return `[${items}]`;
      }
      return String(value);
    }
    const id = `v${this.queries.size}`;
    this.queries.set(id, value);
    return `?`;
  }

  /**
   * Returns a StarRocks safe variable name.
   */
  getVariableName(): string {
    const variable = `vn${this.variableCount}`;
    this.variableCount += 1;
    return variable;
  }
}

// StarRocks connection pool
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let starrocksPool: any = null;

/**
 * Initialize StarRocks connection pool
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function initializeStarRocksPool(): any {
  if (starrocksPool) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return starrocksPool;
  }

  const config = getStarRocksConfig();

  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
  starrocksPool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    timezone: "+00:00", // Use UTC
    // Enable prepared statements for StarRocks compatibility
    supportBigNumbers: true,
    bigNumberStrings: true,
    // Additional MySQL/StarRocks compatibility settings
    charset: "utf8mb4",
    // Disable SSL for local development
    ssl: undefined,
  });

  logger().info(
    {
      host: config.host,
      port: config.port,
      user: config.user,
      database: config.database,
    },
    "StarRocks connection pool initialized",
  );

  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return starrocksPool;
}

/**
 * Get StarRocks client
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function starrocksClient(): any {
  return initializeStarRocksPool();
}

/**
 * Execute a query
 */
export async function query<T = unknown>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  return withSpan({ name: "starrocks-query" }, async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const pool = starrocksClient();

    logger().debug(
      {
        sql,
        params,
      },
      "Executing StarRocks query",
    );

    try {
      // StarRocks prepared statements only support SELECT queries
      // Use execute for SELECT, query for INSERT/UPDATE/DELETE
      const trimmedSql = sql.trim().toUpperCase();
      const isSelectQuery =
        trimmedSql.startsWith("SELECT") || trimmedSql.startsWith("WITH");

      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      const [rows] = isSelectQuery
        ? // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        await pool.execute(sql, params ?? [])
        : // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        await pool.query(sql, params ?? []);

      // Ensure rows is an array
      const rowsArray = Array.isArray(rows) ? rows : [];

      // Convert numeric boolean values to actual booleans
      const convertedRows = (rowsArray as T[]).map((row) => {
        if (typeof row === "object" && row !== null) {
          const convertedRow = { ...row } as Record<string, unknown>;
          for (const [key, value] of Object.entries(convertedRow)) {
            // Convert 1/0 to true/false for fields that look like booleans
            if (
              (value === 1 || value === 0) &&
              (key.includes("Segment") ||
                key.includes("segment") ||
                key === "inSegment" ||
                key.endsWith("_value") ||
                key.includes("boolean") ||
                key.includes("Bool"))
            ) {
              convertedRow[key] = value === 1;
            }
          }
          return convertedRow as T;
        }
        return row;
      });

      return convertedRows;
    } catch (error) {
      logger().error(
        {
          error,
          sql,
          params,
        },
        "StarRocks query failed",
      );
      throw error;
    }
  });
}

/**
 * Execute a command (DDL/DML)
 */
export async function command(
  sql: string,
  params?: unknown[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  return withSpan({ name: "starrocks-command" }, async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const pool = starrocksClient();

    logger().debug(
      {
        sql,
        params,
      },
      "Executing StarRocks command",
    );

    try {
      // StarRocks prepared statements only support SELECT queries
      // For DML operations (INSERT, UPDATE, DELETE), use regular query
      const isDML = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\s+/i.test(sql);

      if (isDML) {
        // For DML operations, escape parameters manually and use query
        let processedSql = sql;
        (params ?? []).forEach((param) => {
          let escapedParam: string;
          if (typeof param === "string") {
            escapedParam = `'${param.replace(/'/g, "''")}'`;
          } else if (param === null || param === undefined) {
            escapedParam = "NULL";
          } else {
            escapedParam = String(param);
          }
          processedSql = processedSql.replace("?", escapedParam);
        });

        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        const [result] = await pool.query(processedSql);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return result;
      }

      // For SELECT queries, use prepared statements
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      const [result] = await pool.execute(sql, params);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return result;
    } catch (error) {
      logger().error(
        {
          error,
          sql,
          params,
        },
        "StarRocks command failed",
      );
      throw error;
    }
  });
}

/**
 * Insert data using prepared statements
 */
export async function insertData<T extends Record<string, unknown>>(
  tableName: string,
  data: T[],
): Promise<void> {
  if (data.length === 0) return;

  const firstRow = data[0];
  if (!firstRow) {
    throw new Error("Data array is empty");
  }

  const columns = Object.keys(firstRow);
  const placeholders = columns.map(() => "?").join(", ");
  const sql = `INSERT INTO ${tableName} (${columns.join(", ")}) VALUES (${placeholders})`;

  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const pool = starrocksClient();

  try {
    // Use Promise.all to avoid sequential await in loop
    const insertPromises = data.map(async (row) => {
      const values = columns.map((col) => row[col]);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      await pool.execute(sql, values);
    });
    await Promise.all(insertPromises);
  } catch (error) {
    logger().error(
      {
        error,
        tableName,
        dataCount: data.length,
      },
      "StarRocks insert failed",
    );
    throw error;
  }
}

/**
 * Close the connection pool
 */
export async function closeStarRocksPool(): Promise<void> {
  if (starrocksPool) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    await starrocksPool.end();
    starrocksPool = null;
  }
}

// Export for backward compatibility - this allows existing code to work
export {
  starrocksClient as clickhouseClient,
  command as clickhouseCommand,
  query as clickhouseQuery,
  StarRocksQueryBuilder as ClickHouseQueryBuilder,
  getStarRocksCompatibleUuid as getChCompatibleUuid
};

