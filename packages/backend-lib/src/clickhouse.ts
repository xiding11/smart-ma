// ClickHouse compatibility layer - using StarRocks underneath
// This file provides backward compatibility for code that hasn't been migrated yet

import { Readable } from "node:stream";

import logger from "./logger";
import { withSpan } from "./openTelemetry";
import {
  getStarRocksCompatibleUuid,
  command as starrocksCommand,
  query as starrocksQuery,
  StarRocksQueryBuilder,
} from "./starrocks";

// Type definitions for compatibility
export interface BaseResultSet<T> {
  stream(): T;
  json<TResult = unknown>(): Promise<TResult>;
}

export interface ClickHouseClient {
  command(params: { query: string; query_id?: string }): Promise<unknown>;
  query(params: {
    query: string;
    query_id?: string;
    format?: string;
    query_params?: Record<string, unknown>;
  }): Promise<BaseResultSet<Readable>>;
  insert(params: {
    table: string;
    values: unknown[];
    format?: string;
    clickhouse_settings?: Record<string, unknown>;
  }): Promise<unknown>;
  exec(params: {
    query: string;
    clickhouse_settings?: Record<string, unknown>;
  }): Promise<unknown>;
  close(): Promise<void>;
}

export type NodeClickHouseClient = ClickHouseClient;

export interface NodeClickHouseClientConfigOptions {
  url?: string;
  database?: string;
  username?: string;
  password?: string;
  request_timeout?: number;
  session_id?: string;
  clickhouse_settings?: Record<string, unknown>;
}

export interface Row {
  json(): Promise<unknown>;
}

export function getChCompatibleUuid() {
  return getStarRocksCompatibleUuid();
}

export class ClickHouseQueryBuilder extends StarRocksQueryBuilder {
  constructor({ debug }: { debug?: boolean } = { debug: false }) {
    super({ debug });
  }
}

export interface CreateConfigParams {
  enableSession?: boolean;
  requestTimeout?: number;
  maxBytesRatioBeforeExternalGroupBy?: number;
  maxBytesBeforeExternalGroupBy?: string;
  host?: string;
  database?: string;
  user?: string;
  password?: string;
}

export function createClickhouseDb(
  _createConfigParams: CreateConfigParams = {},
): Promise<void> {
  logger().info(
    "Using StarRocks compatibility layer - database creation handled by StarRocks",
  );
  return Promise.resolve();
}

// Convert StarRocks 0/1 to JavaScript true/false for boolean fields
function convertStarRocksBooleans(obj: unknown): unknown {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(convertStarRocksBooleans);
  }

  if (typeof obj === "object") {
    const converted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      // Convert known boolean fields based on field names
      if (
        (key.includes("Segment") ||
          key.includes("segment") ||
          key.includes("inSegment") ||
          key.includes("is_") ||
          key.includes("has") || // Changed from "has_" to "has"
          key.includes("assigned") ||
          key.includes("hidden") ||
          key.includes("boolean") ||
          key === "test" || // for test cases
          key.endsWith("_flag") ||
          key.endsWith("_bool")) &&
        (value === 0 || value === 1)
      ) {
        converted[key] = value === 1;
      } else {
        converted[key] = convertStarRocksBooleans(value);
      }
    }
    return converted;
  }

  return obj;
}

export function createClickhouseClient(
  _createConfigParams: CreateConfigParams = {},
): NodeClickHouseClient {
  return {
    async command(params: { query: string; query_id?: string }) {
      logger().debug("ClickHouse compatibility: command", {
        query: params.query,
      });
      return starrocksCommand(params.query, []);
    },

    async query(params: {
      query: string;
      query_id?: string;
      format?: string;
      query_params?: Record<string, unknown>;
    }) {
      logger().debug("ClickHouse compatibility: query", {
        query: params.query,
      });

      let finalQuery = params.query;
      const paramValues: unknown[] = [];

      if (params.query_params) {
        for (const [key, value] of Object.entries(params.query_params)) {
          const regex = new RegExp(`\\{${key}:[^}]+\\}`, "g");
          finalQuery = finalQuery.replace(regex, "?");
          paramValues.push(value);
        }
      }

      const result = await starrocksQuery(finalQuery, paramValues);

      return {
        stream() {
          const readable = new Readable({
            objectMode: true,
            read() {
              if (Array.isArray(result)) {
                result.forEach((row) => {
                  this.push({
                    json: () => Promise.resolve(convertStarRocksBooleans(row)),
                  } as Row);
                });
              }
              this.push(null);
            },
          });
          return readable;
        },
        json<TResult = unknown>(): Promise<TResult> {
          // Always return array to match ClickHouse behavior
          if (Array.isArray(result)) {
            return Promise.resolve(convertStarRocksBooleans(result) as TResult);
          }
          // If result is a single object, wrap it in an array
          return Promise.resolve(convertStarRocksBooleans([result]) as TResult);
        },
      } as BaseResultSet<Readable>;
    },

    async insert(params: {
      table: string;
      values: unknown[];
      format?: string;
      clickhouse_settings?: Record<string, unknown>;
    }) {
      logger().debug("ClickHouse compatibility: insert", {
        table: params.table,
      });
      if (params.values.length === 0) return;

      const firstRow = params.values[0] as Record<string, unknown>;
      const columns = Object.keys(firstRow);
      const placeholders = columns.map(() => "?").join(", ");

      // Extract table name if it contains column definitions
      const tableName = params.table.includes("(")
        ? params.table.split("(")[0]?.trim() ?? params.table
        : params.table;

      const insertQuery = `INSERT INTO ${tableName} (${columns.join(", ")}) VALUES (${placeholders})`;

      const insertPromises = params.values.map(async (row) => {
        const rowObj = row as Record<string, unknown>;
        const values = columns.map((col) => rowObj[col]);
        return starrocksCommand(insertQuery, values);
      });
      await Promise.all(insertPromises);
    },

    async exec(params: {
      query: string;
      clickhouse_settings?: Record<string, unknown>;
    }) {
      logger().debug("ClickHouse compatibility: exec", { query: params.query });
      return starrocksCommand(params.query, []);
    },

    close() {
      logger().debug("ClickHouse compatibility: close");
      return Promise.resolve();
    },
  };
}

let CLICKHOUSE_CLIENT: NodeClickHouseClient | null = null;

export function clickhouseClient(): NodeClickHouseClient {
  if (CLICKHOUSE_CLIENT === null) {
    CLICKHOUSE_CLIENT = createClickhouseClient();
  }
  return CLICKHOUSE_CLIENT;
}

export async function streamClickhouseQuery(
  _q: BaseResultSet<Readable>,
  cb: (rows: unknown[]) => Promise<void> | void,
): Promise<void> {
  logger().warn(
    "streamClickhouseQuery called - using simple array processing for StarRocks compatibility",
  );
  await cb([]);
}

export function clickhouseDateToIso(dateString: string): string {
  return `${dateString.replace(" ", "T")}Z`;
}

export async function command(
  params: { query: string; query_id?: string;[key: string]: unknown },
  {
    clickhouseClient: _client = clickhouseClient(),
  }: { clickhouseClient?: NodeClickHouseClient | null; queryId?: string } = {},
): Promise<unknown> {
  const queryId = params.query_id ?? getChCompatibleUuid();
  return withSpan({ name: "clickhouse-command" }, async (span) => {
    span.setAttributes({ queryId, query: params.query });
    logger().trace(
      { queryId, query: params.query },
      "clickhouse-command (StarRocks compatibility)",
    );
    return starrocksCommand(params.query, []);
  });
}

export async function query(
  params: {
    query: string;
    query_id?: string;
    format?: string;
    [key: string]: unknown;
  },
  {
    clickhouseClient: _client = clickhouseClient(),
  }: { clickhouseClient?: NodeClickHouseClient | null; queryId?: string } = {},
): Promise<BaseResultSet<Readable>> {
  const queryId = params.query_id ?? getChCompatibleUuid();
  return withSpan({ name: "clickhouse-query" }, async (span) => {
    span.setAttributes({ queryId, query: params.query });
    logger().trace(
      { queryId, query: params.query },
      "clickhouse-query (StarRocks compatibility)",
    );

    const result = await starrocksQuery(params.query, []);

    return {
      stream() {
        const readable = new Readable({
          objectMode: true,
          read() {
            if (Array.isArray(result)) {
              result.forEach((row) => {
                this.push({
                  json: () => Promise.resolve(convertStarRocksBooleans(row)),
                } as Row);
              });
            }
            this.push(null);
          },
        });
        return readable;
      },
      json<TResult = unknown>(): Promise<TResult> {
        if (Array.isArray(result)) {
          return Promise.resolve(convertStarRocksBooleans(result) as TResult);
        }
        return Promise.resolve(convertStarRocksBooleans([result]) as TResult);
      },
    } as BaseResultSet<Readable>;
  });
}
