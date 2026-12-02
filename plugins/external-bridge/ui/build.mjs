// Build only, with the published @modelcontextprotocol/ext-apps@2.0.4 tarball extracted in a scratch directory.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const [packageDir] = process.argv.slice(2);
if (!packageDir) throw new Error('Usage: node ui/build.mjs /absolute/path/to/extracted/package');
const sdk = resolve(packageDir, 'dist/src/app-with-deps.js');
const sha256 = (raw, encoding) => createHash('sha256').update(raw).digest(encoding);
if (sha256(await readFile(sdk), 'hex') !== 'd24b6ae50dbc989539db8287e217f41f0833f2b0a81ac4c6dbde444715ef5cd0') throw new Error('Unexpected MCP Apps SDK bytes');
const scratch = await mkdtemp(join(tmpdir(), 'dsh-inline-app-build-'));
try {
  const here = name => new URL(name, import.meta.url);
  const entry = join(scratch, 'entry.js'), output = join(scratch, 'inline.js');
  const input = await readFile(here('send-status.js'), 'utf8');
  await writeFile(entry, input.replace("'@modelcontextprotocol/ext-apps/app-with-deps'", JSON.stringify(sdk)));
  execFileSync('bun', ['build', '--target=browser', '--format=iife', '--minify', '--sourcemap=none', '--outfile=' + output, entry]);
  const script = (await readFile(output, 'utf8')).trim();
  if (/<\/script|\beval\(|\bnew Function\(|\bimport\(/i.test(script)) throw new Error('Unexpected dynamic or non-inline browser code');
  const template = await readFile(here('send-status.template.html'), 'utf8');
  const style = template.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  if (!style) throw new Error('Missing app stylesheet');
  const csp = `default-src 'none'; script-src 'sha256-${sha256(script, 'base64')}'; style-src 'sha256-${sha256(style, 'base64')}'; base-uri 'none'; form-action 'none'`;
  const html = template.replace('<!-- CSP -->', `<meta http-equiv="Content-Security-Policy" content="${csp}">`)
    .replace('<!-- APP -->', () => `<script>${script}</script>`);
  await writeFile(here('send-status.html'), html);
} finally { await rm(scratch, { recursive: true, force: true }); }
