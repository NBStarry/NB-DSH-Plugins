import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBridgeStore } from '../store.js';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'eb-store-test-'));
}

test('bridge defaults disabled, persists authorization until manually revoked, and rotates 0600 tokens', async () => {
  const dir = tempDir();
  try {
    const store = createBridgeStore({ directory: dir });
    assert.equal(store.isEnabled(), false);
    assert.equal(store.isAuthorized('session-1'), false);

    await store.setEnabled(true);
    assert.equal(store.isEnabled(), true);
    const token1 = readFileSync(store.tokenPath, 'utf8').trim();
    assert.ok(token1.length >= 32);
    assert.equal(statSync(store.tokenPath).mode & 0o777, 0o600);
    assert.equal(statSync(store.statePath).mode & 0o777, 0o600);
    assert.equal(store.verifyToken(token1), true);
    assert.equal(store.verifyToken('wrong-token-value-123456789012345678901234'), false);

    await store.setSessionAuthorization('session-1', { authorized: true });
    assert.equal(store.isAuthorized('session-1'), true);
    assert.equal(store.isApprovalAllowed('session-1'), true);

    // Reload from disk: authorization persists until explicitly revoked.
    const reloaded = createBridgeStore({ directory: dir });
    assert.equal(reloaded.isEnabled(), true);
    assert.equal(reloaded.isAuthorized('session-1'), true);
    assert.equal(reloaded.isApprovalAllowed('session-1'), true);
    assert.equal(reloaded.verifyToken(token1), true);

    // Rotate token invalidates previous token immediately.
    await reloaded.rotateToken();
    const token2 = readFileSync(reloaded.tokenPath, 'utf8').trim();
    assert.notEqual(token2, token1);
    assert.equal(reloaded.verifyToken(token1), false);
    assert.equal(reloaded.verifyToken(token2), true);

    // Toggle allowApproval off without revoking session.
    await reloaded.setSessionAuthorization('session-1', { authorized: true, allowApproval: false });
    assert.equal(reloaded.isAuthorized('session-1'), true);
    assert.equal(reloaded.isApprovalAllowed('session-1'), false);

    // Manual revoke clears authorization.
    await reloaded.setSessionAuthorization('session-1', { authorized: false });
    assert.equal(reloaded.isAuthorized('session-1'), false);

    await reloaded.setSessionAuthorization('session-2', { authorized: true });
    await reloaded.setSessionAuthorization('session-3', { authorized: true });
    assert.equal(reloaded.authorizedSessionIds().length, 2);
    await reloaded.revokeAllSessions();
    assert.deepEqual(reloaded.authorizedSessionIds(), []);

    // Disabling causes verifyToken to fail closed.
    await reloaded.setEnabled(false);
    assert.equal(reloaded.verifyToken(token2), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('existing v1 grants are not push consent; patches and overrides survive private atomic writes', async t => {
  const directory = tempDir(); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const statePath = join(directory, 'state.json');
  const v1 = { version: 1, enabled: true, authorizedSessions: { existing: { authorizedAt: 123, allowApproval: false } } };
  writeFileSync(statePath, JSON.stringify(v1), { mode: 0o600 });
  const store = createBridgeStore({ directory });
  assert.equal(store.getPushConfig().enabled, false);
  assert.equal(store.getPushConfig().mode, 'direct');
  assert.equal(store.getPushConfig().defaultConversationId, '');
  assert.deepEqual(store.getAuthorization('existing'), { authorizedAt: 123, allowApproval: false, push: { mode: 'inherit', conversationId: '' } });
  assert.equal(store.isAuthorized('private'), false);
  await Promise.all([store.setPushConfig({ enabled: true, mode: 'sidecar', defaultConversationId: 'default-42' }),
    store.setPushConfig({ events: { questionRequest: false } }), store.setSessionPush('existing', { conversationId: 'origin-8' })]);
  const reloaded = createBridgeStore({ directory });
  assert.deepEqual(reloaded.getPushConfig().events, { turnEnd: true, approvalRequest: true, questionRequest: false });
  assert.equal(reloaded.getPushConfig().enabled, true);
  assert.equal(reloaded.getPushConfig().mode, 'sidecar');
  assert.equal(reloaded.getAuthorization('existing').push.conversationId, 'origin-8');
  await reloaded.setSessionPush('existing', { mode: 'off' });
  assert.deepEqual(reloaded.getAuthorization('existing').push, { mode: 'off', conversationId: 'origin-8' });
  await reloaded.setSessionPush('existing', { mode: 'inherit', conversationId: '' });
  const before = readFileSync(statePath, 'utf8');
  for (const patch of [{ enabled: 1 }, { mode: 'mcp' }, { defaultConversationId: '-target' }, { agentapiPath: 'agentapi' },
    { events: { questionRequest: 1 } }, { events: { imaginary: true } }, { token: 'not-a-setting' }]) {
    await assert.rejects(reloaded.setPushConfig(patch), { statusCode: 400 });
  }
  await assert.rejects(reloaded.setSessionPush('existing', { conversationId: 'bad\nid' }), { statusCode: 400 });
  assert.equal(readFileSync(statePath, 'utf8'), before);
  await reloaded.setSessionAuthorization('existing', { authorized: false });
  await assert.rejects(reloaded.setSessionPush('existing', { conversationId: 'never' }), { statusCode: 403 });
  await assert.rejects(reloaded.setSessionAuthorization('existing', { authorized: true, allowApproval: true, requireAuthorized: true }));
  assert.equal(reloaded.isAuthorized('existing'), false);
  assert.equal(statSync(statePath).mode & 0o777, 0o600);
});

test('malformed private settings fail closed instead of falling back to a different recipient', t => {
  const directory = tempDir(); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'state.json'), state = { version: 1, enabled: true,
    push: { enabled: true, defaultConversationId: 'global' },
    authorizedSessions: { work: { authorizedAt: 1, allowApproval: 'no', push: { mode: 'inherit', conversationId: 'bad id' } } } };
  writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
  assert.deepEqual(createBridgeStore({ directory }).getAuthorization('work'), {
    authorizedAt: 1, allowApproval: false, push: { mode: 'off', conversationId: '' } });
  state.push.defaultConversationId = '-bad'; writeFileSync(path, JSON.stringify(state));
  assert.equal(createBridgeStore({ directory }).getPushConfig().enabled, false);
  chmodSync(path, 0o644);
  const unsafe = createBridgeStore({ directory }); assert.equal(unsafe.isEnabled(), false); assert.equal(unsafe.isAuthorized('work'), false);
});
