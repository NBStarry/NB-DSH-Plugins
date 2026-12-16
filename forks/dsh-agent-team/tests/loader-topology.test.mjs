/** Packaging, single-row patch topology, and profile conflict tests for @local/dsh-agent-team-fork. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectProfileConflict, detectTopology, parsePatch } from '../scripts/check-package.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function checker(args) {
  return execFileSync(process.execPath, [join(root, 'scripts', 'check-package.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('pre-dist and strict single-row package checks pass', () => {
  assert.match(checker(['--pre-dist']), /check-package: ok \(pre-dist\)/)
  assert.match(checker(['--strict']), /check-package: ok \(strict\)/)
})

test('cordis.patch.yml has strictly 1 row (fork-board), zero disabled rows, and 1 Host + 1 Client export', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.main, 'dist/host/index.js')
  assert.deepEqual(Object.keys(manifest.exports).sort(), ['.', './client', './cordis.patch.yml', './icon', './package.json'])
  assert.equal(manifest.exports['.'], './dist/host/index.js')
  assert.equal(manifest.exports['./client'], './dist/client.js')
  assert.equal(existsSync(join(root, 'dist/host/index.js')), true)
  assert.equal(existsSync(join(root, 'dist/host/management.js')), false)
  assert.equal(existsSync(join(root, 'dist/host/board.js')), false)
  assert.equal(existsSync(join(root, 'node_modules')), false)

  const rows = parsePatch(readFileSync(join(root, 'cordis.patch.yml'), 'utf8'))
  assert.equal(rows.some(row => row.disabled === true), false)
  assert.deepEqual(rows.map(row => row.id), ['fork-board'])
  assert.equal(rows[0].name, manifest.name)
  assert.equal(rows[0].config?.defaultTeamEnabled, true)
  assert.equal(rows[0].config?.unifiedBoardMessaging, true)
  assert.equal(rows[0].config?.managementEnabled, true)

  const topology = detectTopology(rows, manifest.name)
  assert.deepEqual(topology.clientRows.map(row => row.id), ['fork-board'])
  assert.deepEqual(topology.bare.map(row => row.id), ['fork-board'])
})

test('profile preflight allows native 0.3.0 agent-team and rejects legacy 0.2.x experimental Team/management owners', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fork-030-profile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dependencies: { '@local/dsh-team-only': '1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-agent-team', '@local/dsh-agent-team-fork'] } },
  }))
  const clean = detectProfileConflict(dir, '@local/dsh-agent-team-fork')
  assert.deepEqual(clean.conflicts, [])
  assert.equal(clean.notes.length, 1)
  assert.match(checker(['--pre-dist', '--profile', dir]), /no active legacy 0\.2\.x Team owner/)

  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-agent-team-profile'] } },
  }))
  const legacy = detectProfileConflict(dir, '@local/dsh-agent-team-fork')
  assert.equal(legacy.conflicts.length, 1)
  assert.throws(() => checker(['--pre-dist', '--profile', dir]), /legacy 0\.2\.x Team bundle/)
})
