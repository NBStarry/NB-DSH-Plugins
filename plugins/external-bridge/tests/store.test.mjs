import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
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
