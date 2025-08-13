import {
  ChannelType,
  type ChartDataPoint,
  type GetChartDataRequest,
  type GetChartDataResponse,
  type GetJourneyEditorStatsRequest,
  type GetJourneyEditorStatsResponse,
  type GetSummarizedDataRequest,
  type GetSummarizedDataResponse,
  type ResolvedChartGranularity,
} from "isomorphic-lib/src/types";

import logger from "./logger";
import { query as srQuery } from "./starrocks";
import { InternalEventType } from "./types";

/**
 * Auto-select granularity based on time range width
 */
function selectAutoGranularity({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}): string {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const diffMs = end.getTime() - start.getTime();
  const diffHours = diffMs / (1000 * 60 * 60);
  const diffDays = diffHours / 24;

  // Select granularity to aim for roughly 50-200 data points
  if (diffHours <= 2) {
    return "1minute";
  }
  if (diffHours <= 8) {
    return "5minutes";
  }
  if (diffHours <= 24) {
    return "30minutes";
  }
  if (diffDays <= 7) {
    return "1hour";
  }
  if (diffDays <= 30) {
    return "6hours";
  }
  if (diffDays <= 90) {
    return "1day";
  }
  if (diffDays <= 365) {
    return "7days";
  }
  return "30days";
}

/**
 * Convert granularity to StarRocks time function
 */
function getStarRocksTimeFunction({
  granularity,
  startDate,
  endDate,
}: {
  granularity: string;
  startDate?: string;
  endDate?: string;
}): string {
  let actualGranularity = granularity;

  if (granularity === "auto" && startDate && endDate) {
    actualGranularity = selectAutoGranularity({ startDate, endDate });
  }

  switch (actualGranularity) {
    case "30second":
      return "date_trunc('minute', processing_time)"; // StarRocks doesn't have 30-second intervals, use minute
    case "1minute":
      return "date_trunc('minute', processing_time)";
    case "5minutes":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/300)*300), '%Y-%m-%d %H:%i:%s')";
    case "10minutes":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/600)*600), '%Y-%m-%d %H:%i:%s')";
    case "30minutes":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/1800)*1800), '%Y-%m-%d %H:%i:%s')";
    case "1hour":
      return "date_trunc('hour', processing_time)";
    case "6hours":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/21600)*21600), '%Y-%m-%d %H:%i:%s')";
    case "12hours":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/43200)*43200), '%Y-%m-%d %H:%i:%s')";
    case "1day":
      return "date_trunc('day', processing_time)";
    case "7days":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/604800)*604800), '%Y-%m-%d %H:%i:%s')";
    case "30days":
      return "date_format(from_unixtime(floor(unix_timestamp(processing_time)/2592000)*2592000), '%Y-%m-%d %H:%i:%s')";
    case "auto":
    default:
      // Fallback to hourly
      return "toStartOfHour(processing_time)";
  }
}

/**
 * Get chart data for the analysis dashboard.
 *
 * This method aggregates message events into time-bucketed counts, with support for:
 * - Cascading event logic: clicks count as opens+deliveries, opens count as deliveries
 * - Deduplication: each message can only contribute once to each state type
 * - Flexible grouping: by journey, broadcast, template, channel, provider, or message state
 * - When grouping by state, counts are disaggregated by event type
 * - When not grouping by state, all events aggregate into a single count
 *
 * Event hierarchy (higher events include lower events):
 * - Click events count as: click + open + delivery
 * - Open events count as: open + delivery
 * - Delivery events count as: delivery
 * - But each message can only be counted once per state type
 */
export async function getChartData({
  workspaceId,
  startDate,
  endDate,
  granularity = "auto",
  groupBy,
  filters,
}: GetChartDataRequest): Promise<GetChartDataResponse> {
  // Build filter clauses using parameterized queries
  const params: unknown[] = [workspaceId];
  let filterClauses = "";

  if (filters) {
    const conditions: string[] = [];

    if (filters.journeyIds && filters.journeyIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.journeyId') IN (${filters.journeyIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.journeyIds);
    }

    if (filters.broadcastIds && filters.broadcastIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.broadcastId') IN (${filters.broadcastIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.broadcastIds);
    }

    if (filters.channels && filters.channels.length > 0) {
      const channelConditions: string[] = [];

      filters.channels.forEach((channel) => {
        if (channel === "Email") {
          channelConditions.push(`(
            (event = '${InternalEventType.MessageSent}' AND JSON_QUERY(properties, '$.variant.type') = '"Email"') OR
            event IN ('${InternalEventType.EmailDelivered}', '${InternalEventType.EmailOpened}', '${InternalEventType.EmailClicked}', '${InternalEventType.EmailBounced}', '${InternalEventType.EmailMarkedSpam}', '${InternalEventType.EmailDropped}')
          )`);
        } else if (channel === "Sms") {
          channelConditions.push(`(
            (event = '${InternalEventType.MessageSent}' AND JSON_QUERY(properties, '$.variant.type') = '"Sms"') OR
            event IN ('${InternalEventType.SmsDelivered}', '${InternalEventType.SmsFailed}')
          )`);
        } else {
          // For other channels, only include sent messages of that type
          channelConditions.push(
            `(event = '${InternalEventType.MessageSent}' AND JSON_QUERY(properties, '$.variant.type') = ?)`,
          );
          params.push(`"${channel}"`); // JSON_QUERY returns values with quotes
        }
      });

      if (channelConditions.length > 0) {
        conditions.push(`(${channelConditions.join(" OR ")})`);
      }
    }

    if (filters.providers && filters.providers.length > 0) {
      conditions.push(
        `JSON_QUERY(properties, '$.variant.provider.type') IN (${filters.providers.map(() => "?").join(", ")})`,
      );
      params.push(...filters.providers.map((p) => `"${p}"`)); // JSON_QUERY returns values with quotes
    }

    if (filters.messageStates && filters.messageStates.length > 0) {
      conditions.push(
        `event IN (${filters.messageStates.map(() => "?").join(", ")})`,
      );
      params.push(...filters.messageStates);
    }

    if (filters.templateIds && filters.templateIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.templateId') IN (${filters.templateIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.templateIds);
    }

    if (conditions.length > 0) {
      filterClauses = `AND ${conditions.join(" AND ")}`;
    }
  }

  // Build select clause for grouping
  let selectClause = "'' as groupKey";

  if (groupBy) {
    switch (groupBy) {
      case "journey":
        selectClause = "GET_JSON_STRING(properties, '$.journeyId') as groupKey";
        break;
      case "broadcast":
        selectClause =
          "GET_JSON_STRING(properties, '$.broadcastId') as groupKey";
        break;
      case "messageTemplate":
        selectClause =
          "GET_JSON_STRING(properties, '$.templateId') as groupKey";
        break;
      case "channel":
        selectClause =
          "CAST(JSON_QUERY(properties, '$.variant.type') AS VARCHAR) as groupKey";
        break;
      case "provider":
        selectClause =
          "CAST(JSON_QUERY(properties, '$.variant.provider.type') AS VARCHAR) as groupKey";
        break;
      case "messageState":
        selectClause = "event as groupKey";
        break;
    }
  }

  // Resolve the actual granularity used
  const resolvedGranularity: ResolvedChartGranularity =
    granularity === "auto"
      ? (selectAutoGranularity({
        startDate,
        endDate,
      }) as ResolvedChartGranularity)
      : granularity;

  const timeFunction = getStarRocksTimeFunction({
    granularity,
    startDate,
    endDate,
  });

  // Determine the event types to include based on groupBy
  let eventStates: string[];
  if (groupBy === "messageState") {
    // When grouping by state, we need to handle each state separately
    eventStates = [
      InternalEventType.MessageSent,
      InternalEventType.EmailDelivered,
      InternalEventType.SmsDelivered,
      InternalEventType.EmailOpened,
      InternalEventType.EmailClicked,
      InternalEventType.EmailBounced,
      InternalEventType.SmsFailed,
    ];
  } else {
    // When not grouping by state, aggregate all events into a single count
    eventStates = [
      InternalEventType.MessageSent,
      InternalEventType.EmailDelivered,
      InternalEventType.SmsDelivered,
      InternalEventType.EmailOpened,
      InternalEventType.EmailClicked,
      InternalEventType.EmailBounced,
      InternalEventType.SmsFailed,
    ];
  }

  // Simplify query structure based on whether we're grouping by message state or not
  let groupSelectClause = selectClause;
  let groupBySQL = "";

  if (groupBy) {
    if (groupBy === "messageState") {
      groupSelectClause = "'' as groupKey";
      groupBySQL = "GROUP BY timestamp, groupKey";
    } else {
      groupBySQL = "GROUP BY timestamp, groupKey";
    }
  } else {
    groupSelectClause = "'' as groupKey";
    groupBySQL = "GROUP BY timestamp";
  }

  // Build a simpler query that handles cascading logic correctly
  const query = `
    WITH message_events AS (
      SELECT
        processing_time,
        event,
        properties,
        CASE 
          WHEN event = '${InternalEventType.MessageSent}' THEN message_id 
          ELSE GET_JSON_STRING(properties, '$.messageId') 
        END as origin_message_id,
        ${groupSelectClause.replace(/properties/g, "uev.properties")}
      FROM user_events_v2 AS uev
      WHERE
        workspace_id = ?
        AND processing_time >= ?
        AND processing_time <= ?
        AND event_type = 'track'
        AND event IN (${eventStates.map((e) => `'${e}'`).join(", ")})
        ${filterClauses.replace(/properties/g, "uev.properties")}
    ),
    message_states_per_message AS (
      SELECT
        origin_message_id,
        groupKey,
        ${timeFunction} as timestamp,
        SUM(CASE WHEN event = '${InternalEventType.MessageSent}' THEN 1 ELSE 0 END) > 0 as has_sent,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailDelivered}', '${InternalEventType.SmsDelivered}') THEN 1 ELSE 0 END) > 0 as has_delivered,
        SUM(CASE WHEN event = '${InternalEventType.EmailOpened}' THEN 1 ELSE 0 END) > 0 as has_opened,
        SUM(CASE WHEN event = '${InternalEventType.EmailClicked}' THEN 1 ELSE 0 END) > 0 as has_clicked,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailBounced}', '${InternalEventType.SmsFailed}') THEN 1 ELSE 0 END) > 0 as has_bounced
      FROM message_events
      WHERE origin_message_id != ''
      GROUP BY origin_message_id, groupKey, timestamp
    )
    ${groupBy === "messageState"
      ? `
    SELECT
      timestamp,
      event_type as groupKey,
      sum(count) as count
    FROM (
      SELECT timestamp, 'sent' as event_type, SUM(CAST(has_sent AS INT)) as count
      FROM message_states_per_message
      WHERE has_sent = 1
      GROUP BY timestamp

      UNION ALL

      SELECT timestamp, 'delivered' as event_type, SUM(CAST(has_delivered AS INT)) as count
      FROM message_states_per_message
      WHERE has_delivered = 1
      GROUP BY timestamp

      UNION ALL

      SELECT timestamp, 'opened' as event_type, SUM(CAST(has_opened AS INT)) as count
      FROM message_states_per_message
      WHERE has_opened = 1
      GROUP BY timestamp

      UNION ALL

      SELECT timestamp, 'clicked' as event_type, SUM(CAST(has_clicked AS INT)) as count
      FROM message_states_per_message
      WHERE has_clicked = 1
      GROUP BY timestamp

      UNION ALL

      SELECT timestamp, 'bounced' as event_type, SUM(CAST(has_bounced AS INT)) as count
      FROM message_states_per_message
      WHERE has_bounced = 1
      GROUP BY timestamp
    ) all_states
    GROUP BY timestamp, event_type
    `
      : `
    SELECT
      timestamp,
      ${groupBy ? "groupKey" : "'' as groupKey"},
      count(*) as count
    FROM message_states_per_message
    ${groupBySQL}
    `
    }
    ORDER BY timestamp ASC
  `;

  logger().debug(
    {
      query,
      workspaceId,
      startDate,
      endDate,
      granularity,
      groupBy,
      filters,
    },
    "Executing chart data query",
  );

  params.push(workspaceId, startDate, endDate);

  const result = await srQuery(query, params);

  const rows = result as {
    timestamp: string;
    count: string | number;
    groupKey?: string;
  }[];

  // For this stage, we return IDs only without resolving names
  // This removes the resource name lookup logic as specified in Stage 4

  const data: ChartDataPoint[] = rows.map((row) => {
    return {
      timestamp: row.timestamp,
      count:
        typeof row.count === "string" ? parseInt(row.count, 10) : row.count,
      groupKey: row.groupKey ?? undefined,
      groupLabel: row.groupKey ?? undefined, // Use ID as label since we're not resolving names
    };
  });

  return { data, granularity: resolvedGranularity };
}

/**
 * Get summarized metrics for the analysis dashboard
 */
export async function getSummarizedData({
  workspaceId,
  startDate,
  endDate,
  filters,
}: GetSummarizedDataRequest): Promise<GetSummarizedDataResponse> {
  // Build filter clauses using parameterized queries
  const params: unknown[] = [workspaceId];
  let filterClauses = "";

  if (filters) {
    const conditions: string[] = [];

    if (filters.journeyIds && filters.journeyIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.journeyId') IN (${filters.journeyIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.journeyIds);
    }

    if (filters.broadcastIds && filters.broadcastIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.broadcastId') IN (${filters.broadcastIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.broadcastIds);
    }

    if (filters.channel) {
      conditions.push(
        `(event != '${InternalEventType.MessageSent}' OR JSON_QUERY(properties, '$.variant.type') = ?)`,
      );
      params.push(`"${filters.channel}"`); // JSON_QUERY returns values with quotes
    }

    if (filters.providers && filters.providers.length > 0) {
      conditions.push(
        `JSON_QUERY(properties, '$.variant.provider.type') IN (${filters.providers.map(() => "?").join(", ")})`,
      );
      params.push(...filters.providers.map((p) => `"${p}"`)); // JSON_QUERY returns values with quotes
    }

    if (filters.messageStates && filters.messageStates.length > 0) {
      conditions.push(
        `event IN (${filters.messageStates.map(() => "?").join(", ")})`,
      );
      params.push(...filters.messageStates);
    }

    if (filters.templateIds && filters.templateIds.length > 0) {
      conditions.push(
        `GET_JSON_STRING(properties, '$.templateId') IN (${filters.templateIds.map(() => "?").join(", ")})`,
      );
      params.push(...filters.templateIds);
    }

    if (conditions.length > 0) {
      filterClauses = `AND ${conditions.join(" AND ")}`;
    }
  }

  // Determine which events to track based on channel
  let eventsToTrack: string[];
  const channel = filters?.channel;

  if (!channel) {
    // Default behavior: only track sent messages
    eventsToTrack = [InternalEventType.MessageSent];
  } else {
    switch (channel) {
      case ChannelType.Email:
        eventsToTrack = [
          InternalEventType.MessageSent,
          InternalEventType.EmailDelivered,
          InternalEventType.EmailOpened,
          InternalEventType.EmailClicked,
          InternalEventType.EmailBounced,
          InternalEventType.EmailMarkedSpam,
          InternalEventType.EmailDropped,
        ];
        break;
      case ChannelType.Sms:
        eventsToTrack = [
          InternalEventType.MessageSent,
          InternalEventType.SmsDelivered,
          InternalEventType.SmsFailed,
        ];
        break;
      case ChannelType.MobilePush:
      case ChannelType.Webhook:
      default:
        // For other channels, only track sent messages for now
        eventsToTrack = [InternalEventType.MessageSent];
        break;
    }
  }

  const eventsInClause = eventsToTrack.map((event) => `'${event}'`).join(", ");

  // Build channel-specific summary fields with cascading logic
  let summaryFields: string;
  if (!channel) {
    // Default: only sent messages
    summaryFields = `
      SUM(CAST(has_sent AS INT)) as sent,
      0 as deliveries,
      0 as opens,
      0 as clicks,
      0 as bounces`;
  } else if (channel === ChannelType.Email) {
    summaryFields = `
      SUM(CAST(has_delivered OR has_opened OR has_clicked AS INT)) as deliveries,
      SUM(CAST(has_sent AS INT)) as sent,
      SUM(CAST(has_opened OR has_clicked AS INT)) as opens,
      SUM(CAST(has_clicked AS INT)) as clicks,
      SUM(CAST(has_bounced AS INT)) as bounces`;
  } else if (channel === ChannelType.Sms) {
    summaryFields = `
      SUM(CAST(has_delivered AS INT)) as deliveries,
      SUM(CAST(has_sent AS INT)) as sent,
      0 as opens,
      0 as clicks,
      SUM(CAST(has_bounced AS INT)) as bounces`;
  } else {
    // Other channels: only sent messages
    summaryFields = `
      SUM(CAST(has_sent AS INT)) as sent,
      0 as deliveries,
      0 as opens,
      0 as clicks,
      0 as bounces`;
  }

  const query = `
    WITH message_events AS (
      SELECT
        event,
        CASE 
          WHEN event = '${InternalEventType.MessageSent}' THEN message_id 
          ELSE GET_JSON_STRING(properties, '$.messageId') 
        END as origin_message_id
      FROM user_events_v2
      WHERE
        workspace_id = ?
        AND event_time >= ?
        AND event_time <= ?
        AND event_type = 'track'
        AND event IN (${eventsInClause})
        ${filterClauses}
    ),
    message_final_states AS (
      SELECT
        origin_message_id,
        SUM(CASE WHEN event = '${InternalEventType.MessageSent}' THEN 1 ELSE 0 END) > 0 as has_sent,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailDelivered}', '${InternalEventType.SmsDelivered}') THEN 1 ELSE 0 END) > 0 as has_delivered,
        SUM(CASE WHEN event = '${InternalEventType.EmailOpened}' THEN 1 ELSE 0 END) > 0 as has_opened,
        SUM(CASE WHEN event = '${InternalEventType.EmailClicked}' THEN 1 ELSE 0 END) > 0 as has_clicked,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailBounced}', '${InternalEventType.SmsFailed}') THEN 1 ELSE 0 END) > 0 as has_bounced
      FROM message_events
      WHERE origin_message_id != ''
      GROUP BY origin_message_id
    )
    SELECT
      ${summaryFields}
    FROM message_final_states
  `;

  logger().debug(
    {
      query,
      workspaceId,
      startDate,
      endDate,
      channel,
      filters,
      eventsToTrack,
    },
    "Executing summarized data query",
  );

  params.push(workspaceId, startDate, endDate);

  const result = await srQuery(query, params);

  const rows = result as {
    deliveries: string | number;
    sent: string | number;
    opens: string | number;
    clicks: string | number;
    bounces: string | number;
  }[];

  const rawSummary = rows[0] ?? {
    deliveries: "0",
    sent: "0",
    opens: "0",
    clicks: "0",
    bounces: "0",
  };

  const summary = {
    deliveries:
      typeof rawSummary.deliveries === "string"
        ? parseInt(rawSummary.deliveries, 10)
        : rawSummary.deliveries,
    sent:
      typeof rawSummary.sent === "string"
        ? parseInt(rawSummary.sent, 10)
        : rawSummary.sent,
    opens:
      typeof rawSummary.opens === "string"
        ? parseInt(rawSummary.opens, 10)
        : rawSummary.opens,
    clicks:
      typeof rawSummary.clicks === "string"
        ? parseInt(rawSummary.clicks, 10)
        : rawSummary.clicks,
    bounces:
      typeof rawSummary.bounces === "string"
        ? parseInt(rawSummary.bounces, 10)
        : rawSummary.bounces,
  };

  return { summary };
}

/**
 * Get journey editor statistics for a specific journey
 *
 * Returns counts for each node in the journey, with cascading logic:
 * - Click events count as: click + open + delivery
 * - Open events count as: open + delivery
 * - Delivery events count as: delivery
 * - Each message can only be counted once per state type per node
 */
export async function getJourneyEditorStats({
  workspaceId,
  journeyId,
  startDate,
  endDate,
}: GetJourneyEditorStatsRequest): Promise<GetJourneyEditorStatsResponse> {
  const params: unknown[] = [workspaceId, journeyId, startDate, endDate];

  const query = `
    WITH message_events AS (
      SELECT
        event,
        CASE 
          WHEN event = '${InternalEventType.MessageSent}' THEN message_id 
          ELSE GET_JSON_STRING(properties, '$.messageId') 
        END as origin_message_id,
        GET_JSON_STRING(properties, '$.nodeId') as node_id
      FROM user_events_v2
      WHERE
        workspace_id = ?
        AND processing_time >= ?
        AND processing_time <= ?
        AND event_type = 'track'
        AND GET_JSON_STRING(properties, '$.journeyId') = ?
        AND event IN (
          '${InternalEventType.MessageSent}',
          '${InternalEventType.EmailDelivered}',
          '${InternalEventType.SmsDelivered}',
          '${InternalEventType.EmailOpened}',
          '${InternalEventType.EmailClicked}',
          '${InternalEventType.EmailBounced}',
          '${InternalEventType.SmsFailed}'
        )
        AND GET_JSON_STRING(properties, '$.nodeId') != ''
    ),
    message_states_per_node AS (
      SELECT
        origin_message_id,
        node_id,
        SUM(CASE WHEN event = '${InternalEventType.MessageSent}' THEN 1 ELSE 0 END) > 0 as has_sent,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailDelivered}', '${InternalEventType.SmsDelivered}') THEN 1 ELSE 0 END) > 0 as has_delivered,
        SUM(CASE WHEN event = '${InternalEventType.EmailOpened}' THEN 1 ELSE 0 END) > 0 as has_opened,
        SUM(CASE WHEN event = '${InternalEventType.EmailClicked}' THEN 1 ELSE 0 END) > 0 as has_clicked,
        SUM(CASE WHEN event IN ('${InternalEventType.EmailBounced}', '${InternalEventType.SmsFailed}') THEN 1 ELSE 0 END) > 0 as has_bounced
      FROM message_events
      WHERE origin_message_id != '' AND node_id != ''
      GROUP BY origin_message_id, node_id
    ),
    node_stats AS (
      SELECT
        node_id,
        'sent' as state,
        SUM(CAST(has_sent AS INT)) as count
      FROM message_states_per_node
      WHERE has_sent = 1
      GROUP BY node_id

      UNION ALL

      SELECT
        node_id,
        'delivered' as state,
        SUM(CAST(has_delivered OR has_opened OR has_clicked AS INT)) as count
      FROM message_states_per_node
      WHERE has_delivered = 1 OR has_opened = 1 OR has_clicked = 1
      GROUP BY node_id

      UNION ALL

      SELECT
        node_id,
        'opened' as state,
        SUM(CAST(has_opened OR has_clicked AS INT)) as count
      FROM message_states_per_node
      WHERE has_opened = 1 OR has_clicked = 1
      GROUP BY node_id

      UNION ALL

      SELECT
        node_id,
        'clicked' as state,
        SUM(CAST(has_clicked AS INT)) as count
      FROM message_states_per_node
      WHERE has_clicked = 1
      GROUP BY node_id

      UNION ALL

      SELECT
        node_id,
        'bounced' as state,
        SUM(CAST(has_bounced AS INT)) as count
      FROM message_states_per_node
      WHERE has_bounced = 1
      GROUP BY node_id
    )
    SELECT
      node_id,
      state,
      count
    FROM node_stats
    ORDER BY node_id, state
  `;

  logger().debug(
    {
      query,
      workspaceId,
      journeyId,
      startDate,
      endDate,
    },
    "Executing journey editor stats query",
  );

  const result = await srQuery(query, params);

  const rows = result as {
    node_id: string;
    state: string;
    count: string | number;
  }[];

  // Transform rows into the required format: Record<NodeId, Record<MessageState, number>>
  const nodeStats: Record<string, Record<string, number>> = {};

  // First, collect all unique node IDs from the raw results
  const nodeIds = new Set<string>();
  for (const row of rows) {
    nodeIds.add(row.node_id);
  }

  // Initialize all nodes with all possible states set to 0
  for (const nodeId of nodeIds) {
    nodeStats[nodeId] = {
      sent: 0,
      delivered: 0,
      opened: 0,
      clicked: 0,
      bounced: 0,
    };
  }

  // Populate with actual data
  for (const row of rows) {
    const nodeId = row.node_id;
    const { state } = row;
    const count =
      typeof row.count === "string" ? parseInt(row.count, 10) : row.count;

    const individualNode = nodeStats[nodeId];
    if (individualNode) {
      individualNode[state] = count;
    }
  }

  return { nodeStats };
}
