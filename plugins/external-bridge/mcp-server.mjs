#!/usr/bin/env node
/**
 * Zero-dependency Stdio MCP Server for @local/dsh-external-bridge.
 *
 * Connects to the DSH Host plugin over a local Unix socket or Windows named pipe
 * using the revocable bridge token. Exposes explicit, authorized session and Team tools and NEVER
 * exposes session creation.
 *
 * Configuration (environment variables):
 *   DSH_BRIDGE_ENDPOINT    Path to endpoint.json (default:
 *                          $DSH_HOME/storages/dsh-external-bridge/endpoint.json)
 *   DSH_HOME               Optional DSH home directory (default: ~/.dsh)
 *   DSH_BRIDGE_SOCKET      Explicit Unix socket or Windows named pipe path override
 *   DSH_BRIDGE_TOKEN       Explicit token override
 *   DSH_BRIDGE_TOKEN_FILE  Explicit token file path override
 */
import http from 'node:http';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { RELAY_SURFACES, validConversationId } from './push-transport.js';
import { peerTitle } from './push-content.js';
import { isWindowsPipePath } from './socket-server.js';

const SERVER_INFO = { name: 'dsh-external-bridge', version: '0.5.0' };
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const APP_EXTENSION = 'io.modelcontextprotocol/ui';
const APP_MIME = 'text/html;profile=mcp-app';
const SEND_STATUS_URI = 'ui://dsh-bridge/send-status.html';
const SEND_STATUS = { uri: SEND_STATUS_URI, name: 'DSH dispatch status', mimeType: APP_MIME, _meta: { ui: { prefersBorder: false } } };
const uiStatusTool = {
  name: 'dsh_get_dispatch_status',
  description: 'Read the current status of one accepted DSH dispatch.',
  annotations: { readOnlyHint: true },
  _meta: { ui: { visibility: ['app'] } },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['sessionId', 'messageId'],
    properties: {
      sessionId: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
      messageId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
    },
  },
};
const STATUS_FIELDS = ['sessionId', 'sessionTitle', 'messageId', 'dispatchState', 'sessionStatus', 'surface', 'relayOnline', 'pushEnabled', 'sentAt', 'elapsedMs', 'errorCode'];
const APP_FIELDS = ['sessionTitle', 'dispatchState', 'relayOnline', 'pushEnabled', 'sentAt', 'elapsedMs', 'errorCode'];
const pick = (data, keys) => Object.fromEntries(keys.filter(key => data[key] !== undefined).map(key => [key, data[key]]));

const memberTarget = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$',
  description: 'Existing teammate target from dsh_team_status, not its display name or session ID.' };
const replyTo = {
  type: 'object', description: 'Return address of your current Antigravity conversation. Required for a bound session; otherwise optional. Never guess the conversation ID.',
  required: ['conversationId'], additionalProperties: false,
  properties: {
    conversationId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
    title: { type: 'string', maxLength: 120, description: 'Display label of the originating conversation.' },
    surface: { type: 'string', enum: RELAY_SURFACES, description: 'Originating Antigravity surface.' },
  },
};
const leadSession = { type: 'string', description: 'Explicitly authorized DSH Team Lead session ID.' };

const modelId = { type: 'string', minLength: 1, maxLength: 256,
  pattern: '^[^\\s\\p{Cc}\\p{Cf}](?:[^\\p{Cc}\\p{Cf}]*[^\\s\\p{Cc}\\p{Cf}])?$' };
const selectionFields = {
  provider: modelId, model: modelId, reasoningEffort: modelId,
  serviceTier: { type: 'string', enum: ['default', 'priority'] },
};
const modelStatusFields = {
  sessionId: { ...modelId, description: 'Authorized ordinary session ID, or the Lead ID when targeting a teammate.' },
  target: memberTarget,
  action: { type: 'string', enum: ['status', 'set'] },
  callerConversationId: { ...replyTo.properties.conversationId,
    description: 'Your exact Antigravity conversation ID, if known. A conflicting binding blocks set. Never guess an ID.' },
};

export const TOOLS = [
  {
    name: 'dsh_list_authorized_sessions',
    description: 'List ONLY the DSH desktop sessions that the user has explicitly authorized for external control, along with their status, pending approvals or questions, whether reverse push is permitted, and recent Antigravity peers. Includes online relay counts by surface. Unauthorized sessions are never returned.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_send',
    description: 'Send an instruction to an explicitly authorized existing DSH session. Acceptance means queued or steered, not completed.',
    _meta: { ui: { resourceUri: SEND_STATUS_URI } },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID from dsh_list_authorized_sessions.' },
        text: { type: 'string', description: 'Instruction text to send to the session.' },
        mode: { type: 'string', enum: ['steer', 'followup'], description: 'steer (default) injects at the next step or wakes an idle session; followup queues for the next turn.' },
        requestId: { type: 'string', description: 'Optional idempotency key to prevent duplicate sends on retry.' },
        replyTo,
        waitMs: { type: 'integer', minimum: 0, maximum: 300000, description: 'Optional milliseconds to wait after sending for turn end or pending approval/question.' },
      },
      required: ['sessionId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_wait_turn',
    description: 'Wait (event-driven, no polling) until an authorized DSH session finishes its current turn, blocks on a pending approval/question, or hits timeoutMs.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID (the Lead ID when target is supplied).' },
        target: memberTarget,
        sinceSeq: { type: 'integer', minimum: -1, description: 'Wait for a turn_end after this sequence number (use beforeSeq from dsh_send).' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000, description: 'Maximum milliseconds to wait (default 60000, max 300000).' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_read_recent',
    description: 'Read recent bounded messages, assistant output, last turn-end reason, and pending approvals/questions from an explicitly authorized DSH session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID.' },
        sinceSeq: { type: 'integer', minimum: -1, description: 'Only include events with seq > sinceSeq (default -1).' },
        maxMessages: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum recent items to return (default 10).' },
        maxChars: { type: 'integer', minimum: 512, maximum: 64000, description: 'Maximum total text characters (default 16000).' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_cancel_turn',
    description: 'Immediately cancel a running/runaway turn on an explicitly authorized DSH session. Defaults to clearQueue=true so queued messages do not immediately restart it.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID (the Lead ID when target is supplied).' },
        target: memberTarget,
        clearQueue: { type: 'boolean', description: 'Whether to also clear pending queued messages (default true).' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_decide_approval',
    description: 'Approve ("allow") or reject ("reject") a specific pending tool approval on an explicitly authorized DSH session (when external approval is enabled for that session). Requires the exact approvalId.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID (the Lead ID when target is supplied).' },
        target: memberTarget,
        approvalId: { type: 'string', description: 'Exact pending approvalId from dsh_list_authorized_sessions / dsh_wait_turn / dsh_read_recent.' },
        decision: { type: 'string', enum: ['allow', 'reject'], description: '"allow" grants allowed-once; "reject" denies the action.' },
        note: { type: 'string', description: 'Optional short audit note.' },
      },
      required: ['sessionId', 'approvalId', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_answer_question',
    description: 'Answer a pending interactive question or plan review (user-questions/request) on an explicitly authorized DSH session. Requires the exact questionRequestId.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID (the Lead ID when target is supplied).' },
        target: memberTarget,
        questionRequestId: { type: 'string', description: 'Exact pending questionRequestId.' },
        answers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Question id.' },
              selected: { type: 'array', items: { type: 'string' }, description: 'Selected option label(s).' },
              custom: { type: 'string', description: 'Optional free-text custom answer.' },
            },
            required: ['id', 'selected'],
            additionalProperties: false,
          },
        },
      },
      required: ['sessionId', 'questionRequestId', 'answers'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_team_status',
    description: 'Read the Team roster, pending member requests and a bounded task board for an authorized Lead. Does not wake offline sessions.',
    inputSchema: { type: 'object', properties: { sessionId: leadSession }, required: ['sessionId'], additionalProperties: false },
  },
  {
    name: 'dsh_team_read_member',
    description: 'Read bounded recent output and pending requests for one existing teammate, without waking it.',
    inputSchema: {
      type: 'object', properties: {
        sessionId: leadSession, target: memberTarget,
        sinceSeq: { type: 'integer', minimum: -1, description: 'Return events after this member log offset.' },
        maxMessages: { type: 'integer', minimum: 1, maximum: 50, description: 'Recent message limit (default 10).' },
        maxChars: { type: 'integer', minimum: 512, maximum: 64000, description: 'Total message text limit (default 16000).' },
      }, required: ['sessionId', 'target'], additionalProperties: false,
    },
  },
  {
    name: 'dsh_team_send_member',
    description: 'Send directly to one existing teammate, without prompting the Lead. Acceptance is not completion.',
    _meta: { ui: { resourceUri: SEND_STATUS_URI } },
    inputSchema: {
      type: 'object', properties: {
        sessionId: leadSession, target: memberTarget,
        text: { type: 'string', description: 'Task text for the teammate.' },
        mode: { type: 'string', enum: ['steer', 'followup'], description: 'Use steer (default), which may wake the member. Native Team delivery rejects followup on this runtime.' },
        requestId: { type: 'string', description: 'Retry key scoped to the Lead, target and Antigravity caller.' },
        replyTo,
        waitMs: { type: 'integer', minimum: 0, maximum: 300000, description: 'Optional wait for this member’s turn end, approval or question.' },
      }, required: ['sessionId', 'target', 'text'], additionalProperties: false,
    },
  },
  {
    name: 'dsh_team_select_model',
    description: 'Save the next model for one existing direct teammate of an authorized live Lead. May restore a cold member; sends no prompt.',
    inputSchema: { type: 'object', properties: {
      sessionId: leadSession, target: memberTarget,
      provider: { type: 'string', minLength: 1, maxLength: 256 },
      model: { type: 'string', minLength: 1, maxLength: 256 },
      reasoningEffort: { type: 'string', minLength: 1, maxLength: 256, description: 'Omit to use the model default.' },
    }, required: ['sessionId', 'target', 'provider', 'model'], additionalProperties: false },
  },
  {
    name: 'dsh_list_models',
    description: 'List public model metadata for all registered DSH providers or one exact provider ID.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { provider: modelId }, additionalProperties: false },
  },
  {
    name: 'dsh_session_model',
    description: 'Read the model without waking, or set provider and model for an authorized session or teammate. Only set on user request. Applies at the next unprepared model step; never changes global defaults.',
    inputSchema: {
      type: 'object', required: ['sessionId', 'action'], additionalProperties: false,
      properties: {
        ...modelStatusFields, ...selectionFields,
        wake: { type: 'boolean', description: 'Set only. Explicit true is required for a cold root or teammate. Native maintenance restores it without sending a message or consuming model tokens.' },
        expectedSelection: { type: ['object', 'null'], properties: selectionFields, required: ['provider', 'model'], additionalProperties: false,
          description: 'Set only if the current selection still matches this exact status.selection.' },
      },
      if: { properties: { action: { const: 'set' } } },
      then: { required: ['provider', 'model'] },
      else: { properties: modelStatusFields, additionalProperties: false },
    },
  },
];

export function resolveConnectionTarget(env = process.env) {
  if (env.DSH_BRIDGE_SOCKET) {
    let token = env.DSH_BRIDGE_TOKEN ?? '';
    if (!token && env.DSH_BRIDGE_TOKEN_FILE) {
      token = readFileSync(env.DSH_BRIDGE_TOKEN_FILE, 'utf8').trim();
    }
    if (!token) throw new Error('DSH_BRIDGE_TOKEN or DSH_BRIDGE_TOKEN_FILE is required when DSH_BRIDGE_SOCKET is set');
    return { socketPath: env.DSH_BRIDGE_SOCKET, token };
  }
  const home = env.DSH_HOME || join(homedir(), '.dsh');
  const endpointPath = env.DSH_BRIDGE_ENDPOINT || join(home, 'storages', 'dsh-external-bridge', 'endpoint.json');
  let endpoint;
  try {
    endpoint = JSON.parse(readFileSync(endpointPath, 'utf8'));
  } catch (error) {
    throw new Error(`External bridge endpoint unavailable at ${endpointPath} (is DSH running with external-bridge enabled?): ${error.message}`);
  }
  if (!endpoint?.socketPath || !endpoint?.tokenPath) {
    throw new Error(`Invalid endpoint metadata in ${endpointPath}`);
  }
  let token;
  try {
    token = readFileSync(endpoint.tokenPath, 'utf8').trim();
  } catch (error) {
    throw new Error(`Unable to read bridge token at ${endpoint.tokenPath}: ${error.message}`);
  }
  return { socketPath: endpoint.socketPath, token };
}

export function callBridgeRpc(method, params = {}, { target, env = process.env, timeoutMs = 310_000, signal } = {}) {
  return new Promise((resolvePromise, reject) => {
    let conn;
    try {
      conn = target ?? resolveConnectionTarget(env);
      if (process.platform === 'win32' && !isWindowsPipePath(conn.socketPath)) {
        throw new Error('Bridge requires a local Windows named pipe');
      }
    } catch (error) {
      reject(error);
      return;
    }
    const payload = Buffer.from(JSON.stringify({ method, params }), 'utf8');
    const req = http.request({
      socketPath: conn.socketPath,
      path: '/rpc',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(payload.length),
        authorization: `Bearer ${conn.token}`,
      },
      timeout: timeoutMs,
      signal,
    }, (res) => {
      res.on('error', () => reject(new Error('Bridge RPC response interrupted')));
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          reject(new Error(`Bridge returned invalid JSON (HTTP ${res.statusCode})`));
          return;
        }
        if (body?.ok === true) {
          resolvePromise(body.result);
        } else {
          const code = body?.error?.code ?? `HTTP_${res.statusCode}`;
          const message = body?.error?.message ?? 'Bridge request failed';
          reject(Object.assign(new Error(`${code}: ${message}`), { code,
            ...(code === 'SESSION_BOUND_CONFLICT' && { boundTo: body.error.boundTo }) }));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Bridge RPC timed out'));
    });
    req.on('error', (error) => {
      reject(new Error(`Bridge socket error (${conn.socketPath}): ${error.message}`));
    });
    req.end(payload);
  });
}

export function createMcpHandler({ rpc = callBridgeRpc } = {}) {
  let appClient = false;
  async function executeTool(name, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('Tool arguments must be an object');
    }
    switch (name) {
      case 'dsh_list_authorized_sessions':
        return rpc('list_authorized_sessions', {});
      case 'dsh_get_dispatch_status': {
        if (!appClient) throw new Error('Unknown tool: dsh_get_dispatch_status');
        const { properties } = uiStatusTool.inputSchema;
        if (Object.keys(args).length !== 2 || Object.entries(properties).some(([key, p]) =>
          typeof args[key] !== 'string' || args[key].length > p.maxLength || !new RegExp(p.pattern, 'u').test(args[key]))) {
          throw Object.assign(new Error('Expected the sessionId and messageId from dsh_send or dsh_team_send_member.'), { code: 'INVALID_REQUEST' });
        }
        try {
          return pick(await rpc('get_dispatch_status', { sessionId: args.sessionId, messageId: args.messageId }), STATUS_FIELDS);
        } catch (err) {
          const code = ['FORBIDDEN', 'NOT_FOUND', 'BRIDGE_DISABLED', 'INVALID_REQUEST'].includes(err?.code) ? err.code : 'UNAVAILABLE';
          throw Object.assign(new Error('Dispatch status is not available.'), { code });
        }
      }
      case 'dsh_team_select_model':
        return rpc('team_select_model', args);
      case 'dsh_list_models':
        return rpc('list_models', args);
      case 'dsh_session_model':
        return rpc('session_model', args);
      case 'dsh_team_status':
        return rpc('team_status', args);
      case 'dsh_team_read_member':
        return rpc('team_read_member', args);
      case 'dsh_team_send_member':
      case 'dsh_send': {
        const { waitMs, ...sendParams } = args;
        const team = name === 'dsh_team_send_member';
        const sent = await rpc(team ? 'team_send_member' : 'send_message', { mode: 'steer', ...sendParams });
        if (Number.isInteger(waitMs) && waitMs > 0) {
          const wait = { sessionId: sendParams.sessionId, sinceSeq: sent.beforeSeq, timeoutMs: waitMs };
          if (!team) return { ...sent, wait: await rpc('wait_turn', wait) };
          try {
            return { ...sent, wait: await rpc('wait_turn', { ...wait, target: sendParams.target, messageId: sent.messageId }) };
          } catch (error) {
            // The write was already accepted; a failed wait is not a reason to send again.
            return { ...sent, wait: { event: 'unavailable', code: error.code ?? 'WAIT_UNAVAILABLE' } };
          }
        }
        return sent;
      }
      case 'dsh_wait_turn':
        return rpc('wait_turn', args);
      case 'dsh_read_recent':
        return rpc('read_recent', args);
      case 'dsh_cancel_turn':
        return rpc('cancel_turn', args);
      case 'dsh_decide_approval':
        return rpc('decide_approval', args);
      case 'dsh_answer_question':
        return rpc('answer_question', args);
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = msg;
    // Notifications have no id and expect no response.
    if (id === undefined) return null;

    try {
      if (method === 'initialize') {
        const extension = params?.capabilities?.extensions?.[APP_EXTENSION];
        // Some text-only clients ignore visibility, so only advertise the helper to an App-capable connection.
        appClient = Array.isArray(extension?.mimeTypes) && extension.mimeTypes.includes(APP_MIME);
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
            serverInfo: SERVER_INFO,
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: appClient ? [...TOOLS, uiStatusTool] : TOOLS } };
      }
      if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [SEND_STATUS] } };
      if (method === 'resources/read') {
        if (params?.uri !== SEND_STATUS_URI) return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Unknown resource' } };
        const text = readFileSync(new URL('./ui/send-status.html', import.meta.url), 'utf8');
        return { jsonrpc: '2.0', id, result: { contents: [{ uri: SEND_STATUS_URI, mimeType: APP_MIME, text, _meta: SEND_STATUS._meta }] } };
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        try {
          const result = await executeTool(toolName, toolArgs);
          let text = result, structuredContent;
          if (toolName === 'dsh_send' || toolName === 'dsh_team_send_member') {
            text = Object.fromEntries(Object.entries(result).filter(([key]) => !APP_FIELDS.includes(key)));
            const address = toolArgs.replyTo, title = peerTitle(address?.title);
            structuredContent = { ...pick(result, ['sessionId', 'messageId', 'mode', ...APP_FIELDS]),
              ...(typeof toolArgs.requestId === 'string' && { requestId: toolArgs.requestId }),
              ...(validConversationId(address?.conversationId) && { replyTo: { conversationId: address.conversationId,
                ...(RELAY_SURFACES.includes(address.surface) && { surface: address.surface }),
                ...(title && { title }) } }) };
          } else if (toolName === uiStatusTool.name) structuredContent = result;
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(text, null, 2) }],
              ...(structuredContent && { structuredContent }),
              isError: false,
            },
          };
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code ?? 'TOOL_ERROR',
                ...(toolName === 'dsh_session_model' && error.code === 'SESSION_BOUND_CONFLICT' && { boundTo: error.boundTo }) }) }],
              isError: true,
            },
          };
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(error?.message ?? error) } };
    }
  };
}

function startStdio() {
  const handle = createMcpHandler();
  process.stdout.on('error', (err) => {
    if (err?.code === 'EPIPE') process.exit(0);
  });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    Promise.resolve()
      .then(() => handle(parsed))
      .then((response) => {
        if (response !== null) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((error) => {
        if (parsed && typeof parsed === 'object' && parsed.id !== undefined) {
          process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: String(error?.message ?? error) } })}\n`);
        }
      });
  });
}

function isInvokedAsMain() {
  if (!process.argv[1]) return false;
  const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  try {
    return samePath(realpathSync(fileURLToPath(import.meta.url)), realpathSync(resolve(process.argv[1])));
  } catch {
    return samePath(fileURLToPath(import.meta.url), resolve(process.argv[1]));
  }
}

if (isInvokedAsMain()) startStdio();
