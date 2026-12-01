#!/usr/bin/env node
/**
 * Zero-dependency Stdio MCP Server for @local/dsh-external-bridge.
 *
 * Connects to the DSH Host plugin over its private local Unix Domain Socket
 * using the revocable 0600 bridge token. Exposes 7 explicit tools and NEVER
 * exposes session creation.
 *
 * Configuration (environment variables):
 *   DSH_BRIDGE_ENDPOINT    Path to endpoint.json (default:
 *                          $DSH_HOME/storages/dsh-external-bridge/endpoint.json)
 *   DSH_HOME               Optional DSH home directory (default: ~/.dsh)
 *   DSH_BRIDGE_SOCKET      Explicit Unix socket path override
 *   DSH_BRIDGE_TOKEN       Explicit token override
 *   DSH_BRIDGE_TOKEN_FILE  Explicit token file path override
 */
import http from 'node:http';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { RELAY_SURFACES } from './push-transport.js';

const SERVER_INFO = { name: 'dsh-external-bridge', version: '0.3.0' };
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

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
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID from dsh_list_authorized_sessions.' },
        text: { type: 'string', description: 'Instruction text to send to the session.' },
        mode: { type: 'string', enum: ['steer', 'followup'], description: 'steer (default) injects at the next step or wakes an idle session; followup queues for the next turn.' },
        requestId: { type: 'string', description: 'Optional idempotency key to prevent duplicate sends on retry.' },
        replyTo: {
          type: 'object', description: 'Optional return address of your current Antigravity conversation. Omit if its exact ID is unknown; never guess a recent conversation.',
          required: ['conversationId'], additionalProperties: false,
          properties: {
            conversationId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*(?![\\s\\S])' },
            title: { type: 'string', maxLength: 120, description: 'Display label of the originating conversation.' },
            surface: { type: 'string', enum: RELAY_SURFACES, description: 'Originating Antigravity surface.' },
          },
        },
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
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID.' },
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
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID.' },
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
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID.' },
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
        sessionId: { type: 'string', description: 'Exact authorized DSH session ID.' },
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
          reject(Object.assign(new Error(`${code}: ${message}`), { code }));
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
  async function executeTool(name, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('Tool arguments must be an object');
    }
    switch (name) {
      case 'dsh_list_authorized_sessions':
        return rpc('list_authorized_sessions', {});
      case 'dsh_send': {
        const { waitMs, ...sendParams } = args;
        const sent = await rpc('send_message', { mode: 'steer', ...sendParams });
        if (Number.isInteger(waitMs) && waitMs > 0) {
          const waited = await rpc('wait_turn', {
            sessionId: sendParams.sessionId,
            sinceSeq: sent.beforeSeq,
            timeoutMs: waitMs,
          });
          return { ...sent, wait: waited };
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
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        try {
          const result = await executeTool(toolName, toolArgs);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              isError: false,
            },
          };
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code ?? 'TOOL_ERROR' }) }],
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
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isInvokedAsMain()) startStdio();
