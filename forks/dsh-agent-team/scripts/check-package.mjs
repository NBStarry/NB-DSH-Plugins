#!/usr/bin/env node
/** Pre-install checks for the @local/dsh-agent-team-fork single-row bundle (no install, no network). */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []
const ok = message => notes.push(`ok   ${message}`)
const fail = message => failures.push(`FAIL ${message}`)

/** Minimal parser for this bundle's Cordis patch subset (lists of mappings with scalar fields and one config map). */
export function parsePatch(text) {
  const rows = []
  let row
  let inInsert = false
  let inConfig = false
  let config = {}
  const flush = () => {
    if (!row) return
    if (Object.keys(config).length) row.config = config
    rows.push(row)
    row = undefined
    config = {}
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim() || line.trim().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const body = line.trim()
    const scalar = value => {
      const trimmed = value.trim()
      if (trimmed === 'true') return true
      if (trimmed === 'false') return false
      if (/^-?\d+$/.test(trimmed)) return Number(trimmed)
      return trimmed.replace(/^['"]|['"]$/g, '')
    }
    if (indent === 0) {
      inInsert = false
      inConfig = false
      if (body.startsWith('- ')) {
        flush()
        const [key, ...rest] = body.slice(2).split(':')
        if (key.trim() === 'insert') {
          inInsert = true
          continue
        }
        row = {}
        row[key.trim()] = scalar(rest.join(':'))
      } else if (body === 'insert:') {
        flush()
        inInsert = true
      }
      continue
    }
    if (body.startsWith('- ') && inInsert) {
      flush()
      row = {}
      const [key, ...rest] = body.slice(2).split(':')
      row[key.trim()] = scalar(rest.join(':'))
      continue
    }
    if (!row) continue
    if (body === 'insert:') continue
    if (body === 'config:') { inConfig = true; config = {}; continue }
    if (inConfig && indent >= 8 && body.includes(':')) {
      const [key, ...rest] = body.split(':')
      config[key.trim()] = scalar(rest.join(':'))
      continue
    }
    const [key, ...rest] = body.split(':')
    if (key === 'name') { row.name = scalar(rest.join(':')); inConfig = false }
    else if (key === 'disabled') { row.disabled = scalar(rest.join(':')); inConfig = false }
  }
  flush()
  return rows
}

export function exactPackageSpecifier(specifier) {
  if (typeof specifier !== 'string' || !specifier) return undefined
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    return parts.length === 2 && parts.every(Boolean) ? specifier : undefined
  }
  return specifier.includes('/') || specifier.includes(':') ? undefined : specifier
}

/** Rows that could own the Web client bundle or host entries. */
export function detectTopology(entries, packageName) {
  const active = entries.filter(row => row.disabled !== true)
  const bare = active.filter(row => exactPackageSpecifier(row.name) !== undefined)
  return {
    active,
    bare,
    clientRows: bare.filter(row => row.name === packageName),
    serviceCandidates: bare,
  }
}

/**
 * Profile preflight for DSH 0.3.0+: native `@deepseek-ai/dsh-agent-team` is
 * expected and coexists cleanly, while legacy 0.2.x experimental Team/management
 * bundles must be removed before installing this 0.3.0 extension.
 */
export function detectProfileConflict(profileDir, packageName) {
  const manifestPath = join(profileDir, 'package.json')
  if (!existsSync(manifestPath)) return { conflicts: [`profile ${profileDir} has no package.json`], notes: [] }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = manifest?.dsh?.profile?.bundles ?? []
  const dependencies = Object.keys(manifest?.dependencies ?? {})
  const conflicts = []
  const notes = []
  const oldTeamBundle = '@deepseek-ai/dsh-experimental-agent-team-profile'
  if (bundles.includes(oldTeamBundle)) {
    conflicts.push(`profile still selects legacy 0.2.x Team bundle ${oldTeamBundle}; remove it before installing ${packageName}`)
  }
  const isOldManagement = name => name.includes('dsh-team-only') || name === '@local/dsh-team-capacity' || name.includes('local-team-capacity')
  for (const name of bundles) {
    if (isOldManagement(name)) conflicts.push(`profile still selects legacy Team management bundle ${name}; remove it before installing ${packageName}`)
  }
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (existsSync(patchPath)) {
    for (const row of parsePatch(readFileSync(patchPath, 'utf8'))) {
      if (row.name === undefined || row.disabled === true) continue
      if (row.name.includes('dsh-team-only') || row.name.includes('dsh-experimental-agent-team')
        || row.name.includes('dsh-experimental-tool-agent-team') || row.name.includes('dsh-experimental-client-ui-agent-team')) {
        conflicts.push(`profile still activates legacy 0.2.x Team row ${row.id} (${row.name}); stop it before installing ${packageName}`)
      }
    }
  }
  for (const name of dependencies) {
    if (isOldManagement(name) || name === oldTeamBundle) {
      notes.push(`profile dependency ${name} is kept for rollback but is not selected/active; it is not treated as a conflict`)
    }
  }
  return { conflicts, notes }
}

function checkManifest() {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (manifest.name !== '@local/dsh-agent-team-fork') fail(`manifest name is ${manifest.name}`)
  if (manifest.version !== '0.3.2') fail(`manifest version must be 0.3.2 (got ${manifest.version})`)
  if (manifest.private !== true) fail('manifest must stay private (local installable bundle)')
  if (manifest.type !== 'module') fail('manifest type must be module')
  if (manifest.engines?.dsh !== '^0.3.0-alpha.1') fail(`engines.dsh must be ^0.3.0-alpha.1 (got ${manifest.engines?.dsh})`)
  if (manifest.main !== 'dist/host/index.js') fail(`main must be dist/host/index.js (got ${manifest.main})`)
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must be ./cordis.patch.yml')
  if (typeof manifest.icon !== 'string' || !existsSync(join(root, manifest.icon))) {
    fail('manifest icon must point at the packaged profile icon')
  }
  if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web')
  const clientInject = manifest.dsh?.client?.inject
  if (!Array.isArray(clientInject) || !clientInject.includes('@deepseek-ai/dsh-client-ui-primitives')
    || !clientInject.includes('@deepseek-ai/dsh-api-remotes')
    || !clientInject.includes('@deepseek-ai/dsh-client-ui-sidebar-right')
    || !clientInject.includes('@deepseek-ai/dsh-client-ui-plugin-manager')
    || clientInject.includes('@deepseek-ai/dsh-client-ui-settings-plugins')) {
    fail('dsh.client.inject must include primitives, api-remotes, sidebar-right, and client-ui-plugin-manager (not ui-settings-plugins)')
  }
  const expectedExports = {
    '.': './dist/host/index.js',
    './client': './dist/client.js',
    './cordis.patch.yml': './cordis.patch.yml',
    './package.json': './package.json',
    './icon': './packages/experimental/agent-team-profile/icon.svg',
  }
  for (const [key, value] of Object.entries(expectedExports)) {
    if (manifest.exports?.[key] !== value) fail(`exports[${key}] must be ${value}`)
  }
  for (const key of Object.keys(manifest.exports ?? {})) {
    if (expectedExports[key] === undefined) fail(`unexpected export ${key} (single-row bundle ships only . and ./client)`)
  }
  if (!manifest.files?.includes('dist/**') || !manifest.files?.includes('management/**') || !manifest.files?.includes('board/**')
    || !manifest.files?.includes('LICENSE') || !manifest.files?.includes('NOTICE.md')) {
    fail('files must ship dist, board, management, LICENSE, and NOTICE')
  }
  if (JSON.stringify(manifest.files).includes('node_modules')) fail('files must not ship node_modules')
  if (existsSync(join(root, 'node_modules'))) fail('forks/dsh-agent-team/node_modules must not exist')
  const peers = manifest.peerDependencies ?? {}
  if (peers.zod !== '>=4.0.0') fail(`peer zod must be >=4.0.0 (got ${peers.zod})`)
  for (const [peer, range] of Object.entries(peers)) {
    if (peer.startsWith('@deepseek-ai/') && range !== '>=0.0.0-0') {
      fail(`peer ${peer} must use >=0.0.0-0 for DSH 0.3.0 compatibility (got ${range})`)
    }
  }
  if (manifest.dependencies !== undefined) fail('the build externalizes peers and inlines the rest; do not ship runtime dependencies')
  return manifest
}

function checkPatch(manifest) {
  const rows = parsePatch(readFileSync(join(root, 'cordis.patch.yml'), 'utf8'))
  const disabled = rows.filter(row => row.disabled === true)
  if (disabled.length) {
    fail(`patch must not disable any upstream rows in DSH 0.3.0 (found: ${disabled.map(r => r.id).join(', ')})`)
  }
  for (const id of ['tool-subagent-control', 'tool-subagent', 'tool-subagent-fork', 'agent-team', 'tool-agent-team', 'ui-agent-team']) {
    if (rows.some(candidate => candidate.id === id)) fail(`patch must not touch upstream row ${id}`)
  }
  const inserts = rows.filter(row => row.name !== undefined)
  if (inserts.length !== 1) {
    fail(`single-row bundle must insert strictly 1 row (found ${inserts.length}: ${inserts.map(r => r.id).join(', ')})`)
  }
  const [row] = inserts
  if (!row || row.id !== 'fork-board' || row.name !== manifest.name) {
    fail(`single patch row must be id=fork-board name=${manifest.name} (got id=${row?.id} name=${row?.name})`)
  }
  if (row?.config?.defaultTeamEnabled !== true) {
    fail('fork-board must enable defaultTeamEnabled: true')
  }
  if (row?.config?.unifiedBoardMessaging !== true) {
    fail('fork-board must enable unifiedBoardMessaging: true')
  }
  if (row?.config?.managementEnabled !== true) {
    fail('fork-board must enable managementEnabled: true')
  }
  const bare = inserts.filter(r => exactPackageSpecifier(r.name) === r.name)
  if (bare.length !== 1 || bare[0].id !== 'fork-board') {
    fail('exactly one exact package-root row (fork-board) is required')
  }
  return rows
}

function checkSources() {
  const markers = [
    ['board/index.js', 'Unified Host entry source'],
    ['board/contract.js', 'Board wire contract'],
    ['board/team-runtime.js', 'Native 0.3.0 team runtime helper'],
    ['board/host-tools.js', 'Board tools source'],
    ['board/host-events.js', 'Board events source'],
    ['board/host-images.js', 'Board images source'],
    ['management/index.js', 'Management subsystem source'],
    ['management/config.js', 'Unified volatile Config source'],
    ['management/model.js', 'Team model wrapper source'],
    ['packages/experimental/client-ui-agent-team/src/client/mount.ts', 'Client mount source'],
    ['packages/experimental/client-ui-agent-team/src/client/management.js', 'Unified settings card source'],
    ['packages/experimental/agent-team-profile/icon.svg', 'Bundle icon'],
  ]
  for (const [path, label] of markers) {
    if (!existsSync(join(root, path))) fail(`missing ${label}: ${path}`)
  }
  const boardHost = readFileSync(join(root, 'board/index.js'), 'utf8')
  if (!boardHost.includes("name: 'local_team_board'") || !boardHost.includes('version: 1')) {
    fail('board host must keep the original local_team_board domain at version 1')
  }
  const roleHost = readFileSync(join(root, 'management/index.js'), 'utf8')
  if (!roleHost.includes("name: 'local_team_roles'") || !roleHost.includes('version: 1')) {
    fail('management host must keep the original local_team_roles domain at version 1')
  }
  const mount = readFileSync(join(root, 'packages/experimental/client-ui-agent-team/src/client/mount.ts'), 'utf8')
  if (!mount.includes('@local/dsh-agent-team-fork#fork-board')) {
    fail('client mount must bind plugins.row.config to @local/dsh-agent-team-fork#fork-board')
  }
  if (mount.includes('fork-management')) {
    fail('client mount must not reference the retired fork-management row')
  }
  const locales = readFileSync(join(root, 'packages/experimental/client-ui-agent-team/src/client/locales.ts'), 'utf8')
  if (!locales.includes("'local.teamBoard'")) fail('client locales must use the non-conflicting local.teamBoard namespace')
}

const ALLOWED_CLIENT_EXTERNALS = new Set(['react', 'react-dom', 'react/jsx-runtime', 'zod'])

function fileList(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? fileList(path) : [path]
  })
}

function checkDist(manifest, strict) {
  const required = Object.values(manifest.exports).filter(value => value.startsWith('./dist/'))
  const missing = required.filter(value => !existsSync(join(root, value)))
  if (missing.length) {
    const message = `missing generated artifacts (owners: host=host-eng client=client-eng): ${missing.join(', ')}`
    if (strict) fail(message)
    else notes.push(`pending ${message}`)
    return
  }
  ok('all exports resolve to generated artifacts')
  const hostFiles = fileList(join(root, 'dist', 'host'))
  const expectedHostFile = join(root, 'dist', 'host', 'index.js')
  if (hostFiles.length !== 1 || hostFiles[0] !== expectedHostFile) {
    fail(`dist/host must contain strictly one unified bundle dist/host/index.js (found: ${hostFiles.map(f => f.slice(root.length + 1)).join(', ')})`)
  }
  const hostSource = readFileSync(expectedHostFile, 'utf8')
  if (!/export\s*\{[^}]*\bas default\b/.test(hostSource) && !hostSource.includes('export default')) {
    fail('dist/host/index.js root entry does not export default TeamBoard service')
  }
  for (const marker of ['defaultTeamEnabled', 'unifiedBoardMessaging', 'managementEnabled', 'local_team_board', 'local_team_roles']) {
    if (!hostSource.includes(marker)) {
      fail(`dist/host/index.js is missing unified single-row marker ${marker}`)
    }
  }
  const allowedInstalled = new Set(Object.keys(manifest.peerDependencies ?? {}))
  const hostImportedPeers = new Set()
  for (const file of fileList(join(root, 'dist'))) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/(?:from\s*|require\()\s*["']([^"']+)["']/g)) {
      const specifier = match[1]
      if (specifier.startsWith('.') || specifier.startsWith('node:') || specifier.startsWith('file:')) continue
      const owner = file.includes(`${join('dist', 'client')}`) ? 'client' : 'host'
      const packageName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0]
      if (owner === 'client') {
        if (allowedInstalled.has(packageName) || ALLOWED_CLIENT_EXTERNALS.has(specifier) || packageName.startsWith('@deepseek-ai/dsh-client-')) continue
        fail(`client bundle imports non-external ${specifier}`)
        continue
      }
      hostImportedPeers.add(packageName)
      if (!allowedInstalled.has(packageName)) {
        fail(`host bundle imports non-peer ${specifier}`)
      }
    }
  }
  for (const peer of allowedInstalled) {
    if (!hostImportedPeers.has(peer)) {
      fail(`peerDependencies declares unused host peer ${peer}`)
    }
  }
}

function main() {
  const args = process.argv.slice(2)
  const strict = args.includes('--strict')
  const profileIndex = args.indexOf('--profile')
  const profileDir = profileIndex >= 0 ? args[profileIndex + 1] : undefined
  const manifest = checkManifest()
  checkPatch(manifest)
  checkSources()
  checkDist(manifest, strict)
  if (profileDir) {
    const profile = detectProfileConflict(profileDir, manifest.name)
    for (const conflict of profile.conflicts) fail(conflict)
    for (const note of profile.notes) notes.push(`note ${note}`)
    if (profile.conflicts.length === 0) ok(`profile ${profileDir} has no active legacy 0.2.x Team owner to stop`)
  }
  for (const note of notes) console.log(note)
  for (const failure of failures) console.error(failure)
  if (failures.length) {
    console.error(`check-package: ${failures.length} failure(s)`)
    process.exitCode = 1
  } else {
    console.log(`check-package: ok (${strict ? 'strict' : 'pre-dist'})`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
