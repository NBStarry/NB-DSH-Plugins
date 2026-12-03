import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBridgeCore } from '../core.js';
import { createBridgeStore } from '../store.js';

// Desktop's released codec is inside app.asar; ordinary Node tests do not need it.
const codecPath = process.env.DSH_SESSION_V4_CODEC;
test('released V4 logs preserve Antigravity origin, message ID and exact envelope through inbox and user events', { skip: !codecPath }, async () => {
  const { releasedV4SessionFormatCodec: codec } = await import(pathToFileURL(codecPath).href);
  const id = 'session-test', time = Date.now();
  let message;
  const agent = { id, status: 'idle', session: { id, header: { id }, seq: 0 },
    steer(msg) { message = msg; }, followup() { assert.fail('unexpected followup'); } };
  const directory = await mkdtemp(join(tmpdir(), 'bridge-native-codec-'));
  const store = createBridgeStore({ directory });
  await store.setEnabled(true);
  await store.setSessionAuthorization(id, { authorized: true });
  const core = createBridgeCore({ agents: new Map([[id, agent]]), workspaceRegistry: { archivedSessionIds: [] } }, store);
  try {
    const receipt = await core.sendMessage({ sessionId: id, text: 'Synthetic dispatch', requestId: 'synthetic-request',
      replyTo: { conversationId: 'synthetic-origin', title: 'Synthetic origin', surface: 'ide' } });
    assert.equal(receipt.accepted, true);
    const expected = { id: receipt.messageId, role: 'user',
      source: { kind: 'plugin:@local/dsh-external-bridge', mode: 'steer', requestId: 'synthetic-request',
        senderConversationId: 'synthetic-origin', senderTitle: 'Synthetic origin', senderSurface: 'ide' },
      content: [{ type: 'text', text: '[From Antigravity: synthetic-origin]\n\nSynthetic dispatch' }] };
    const decoder = codec.createDecoder(codec.encodeHeader({ version: 4, id, createdAt: time, isSeeded: false, delegationDepth: 0 }, 0));
    const decoded = [];
    for (const event of [
      { seq: 0, time, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [message] } },
      { seq: 1, time, type: 'user/message', data: message, surfaceOp: 'append' },
    ]) {
      const wire = JSON.parse(JSON.stringify(codec.encodeEvent(event)));
      decoder.decodeRow(wire, { emitRun() {}, emitEvent(value) { decoded.push(value); } });
    }
    assert.deepEqual(decoded.map(event => event.type), ['agent/inbox/spliced', 'user/message']);
    assert.deepEqual(decoded[0].data.inserted[0], expected);
    assert.deepEqual(decoded[1].data, expected);
    assert.equal(decoded[1].surfaceOp, 'append');
  } finally { core.close(); await rm(directory, { recursive: true, force: true }); }
});
