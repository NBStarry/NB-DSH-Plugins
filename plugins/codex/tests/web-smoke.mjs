// Run explicitly against a fixed Git commit. Never use a user's profile or a signed-in browser.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

const cli = process.argv[2];
assert.ok(cli && isAbsolute(cli), 'Pass the absolute path to dsh as the first argument.');
const root = realpathSync(tmpdir());
const dir = mkdtempSync(join(root, 'dsh-codex-'));
const cwd = join(dir, 'workspace');
const env = {
  USER: userInfo().username, LOGNAME: userInfo().username, LANG: 'en_US.UTF-8',
  PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: join(dir, 'home'), DSH_HOME: join(dir, 'dsh'), DSH_AGENTS_HOME: join(dir, 'agents'),
  TMPDIR: join(dir, 'tmp'), XDG_CACHE_HOME: join(dir, 'cache'), XDG_CONFIG_HOME: join(dir, 'config'),
  XDG_DATA_HOME: join(dir, 'data'), npm_config_cache: join(dir, 'npm'),
};

function install() {
  const opts = { cwd, env, encoding: 'utf8', timeout: 90000 };
  const repo = join(import.meta.dirname, '../../..');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], opts).trim();
  const commit = git('rev-parse', 'HEAD');
  const source = join(dir, 'source');
  mkdirSync(source);
  git('archive', '--output=' + join(dir, 'source.tar'), commit + ':plugins/codex');
  execFileSync('tar', ['-xf', join(dir, 'source.tar'), '-C', source], opts);
  const file = execFileSync('npm', ['pack', '--silent', '--ignore-scripts'], { ...opts, cwd: source }).trim();
  execFileSync(cli, ['plugin', '--profile', 'web', 'add', join(source, file)], opts);
  console.log('Installed', file, 'from', commit, 'DSH', execFileSync(cli, ['--version'], opts).trim());
}

async function check(page, accounts) {
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const text = label => page.getByText(label, { exact: true }).first();
  const fast = page.getByTestId('codex-fast-toggle');
  const persistent = page.getByTestId('codex-persistent-toggle');
  await fast.or(button('继续')).first().waitFor();
  if (await button('继续').isVisible()) await button('继续').click();
  await fast.waitFor();
  await persistent.waitFor();
  const flip = async (id, enabled) => {
    await page.getByTestId(id).click();
    await page.locator(`[data-testid=${id}][aria-pressed=${enabled}][data-error=false]:enabled`).waitFor();
  };
  assert.equal(await fast.getAttribute('aria-pressed'), 'true');
  assert.equal(await persistent.getAttribute('aria-pressed'), 'false');
  await flip('codex-fast-toggle', false);
  await flip('codex-persistent-toggle', true);
  await flip('codex-fast-toggle', true);
  await flip('codex-persistent-toggle', false);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  const a = await fast.boundingBox(), b = await persistent.boundingBox();
  assert.ok(a.x >= 0 && a.x + a.width <= b.x && b.x + b.width <= 390);
  await page.setViewportSize({ width: 1410, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await button('账号菜单').click();
  await text('设置').click();
  await text('模型').click();
  const card = page.locator('.nbstarry-accounts[aria-busy=false]');
  await card.getByText(accounts ? '暂无已保存账号' : '账号管理不可用', { exact: accounts }).waitFor();
  assert.equal(await card.locator('[role=alert]').count(), 0);
  await button('关闭').click();
  await button('插件').click();
  await button('查看 Codex').click();
  const row = page.locator('[data-plugin-row]').filter({ hasText: 'nbstarry-codex' });
  await row.getByText('运行中', { exact: true }).waitFor();
  assert.equal(await row.count(), 1);
  await row.locator('button:not([role=switch])').click();
  const form = page.locator('.codex-settings');
  const ms = form.locator('[type=number]');
  const flags = form.locator('[type=checkbox]');
  await ms.waitFor();
  assert.equal(await ms.inputValue(), accounts ? '10000' : '1234');
  assert.deepEqual(await flags.evaluateAll(xs => xs.map(x => x.checked)), Array(3).fill(accounts));
  await ms.fill('120001');
  assert.equal(await ms.evaluate(x => x.checkValidity()), false);
  for (let i = 0; i < 3; i++) await flags.nth(i).setChecked(!accounts);
  await ms.fill(accounts ? '1234' : '10000');
  await button('保存').click();
  await text('已保存').waitFor();
  await page.locator('button[aria-label="新建会话"]').last().click();
  await fast.waitFor();
  assert.match(await fast.getAttribute('title'), accounts ? /不会继承/ : /会继承/);
  console.log('PASS rows=1 toggles=4 narrow=390 settings=4 accounts=' + (accounts ? 'empty' : 'unavailable'));
}

async function boot(browser, accounts) {
  const patch = join(dir, 'test.yml');
  writeFileSync(patch, [
    "- id: connection",
    "  config:",
    "    trustedHosts: !!js ctx.webStartup.trustedHosts.concat(['directory-picker.preview.invalid'])",
    "- id: agent-default-model",
    "  config:",
    "    provider: openai-codex",
    "    model: gpt-6.3-astra",
    "- id: llm-pi-ai",
    "  config:",
    `    codexAccounts: ${accounts}`,
    "    providers:",
    "      openai-codex:",
    "        models:",
    "          - id: gpt-6.3-astra",
    '',
  ].join('\n'));
  const child = spawn(cli, ['web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
    { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'exit');
  const launch = Promise.withResolvers();
  let errors = 0;
  for (const input of [child.stdout, child.stderr]) createInterface({ input }).on('line', line => {
    const match = line.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\S*)/);
    if (match) launch.resolve(new URL(match[1]));
    else if (/error|crashed|failed to activate/i.test(line)) {
      errors++;
      if (errors < 4) console.error(line.replace(/https?:\S+/g, '<url>').slice(0, 320));
    }
  });
  const timeout = setTimeout(() => launch.reject(new Error('Host start timed out')), 20000);
  let url, context;
  try {
    url = await Promise.race([launch.promise, exit.then(() => { throw new Error('Host exited early'); })]);
    context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1410, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', () => errors++);
    page.on('console', message => { if (message.type() === 'error') errors++; });
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await check(page, accounts);
  } finally {
    clearTimeout(timeout);
    try { await context?.close(); } finally {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    const force = setTimeout(() => child.kill('SIGKILL'), 8000);
    const [code] = await exit;
    clearTimeout(force);
    assert.equal(code, 0);
    if (url) await new Promise((ok, fail) => {
      const socket = createConnection({ host: url.hostname, port: Number(url.port) });
      socket.on('error', err => err.code === 'ECONNREFUSED' ? ok() : fail(err));
      socket.on('connect', () => { socket.end(); fail(new Error('Host port still listening')); });
    });
    console.log('STOPPED', url?.origin, 'errors=' + errors);
    assert.equal(errors, 0);
  }
}

let browser;
try {
  for (const path of [cwd, env.HOME, env.TMPDIR, env.DSH_HOME, env.DSH_AGENTS_HOME]) mkdirSync(path);
  install();
  browser = await chromium.launch({ channel: 'chrome', headless: true, env });
  await boot(browser, true);
  await boot(browser, false);
} finally {
  await browser?.close();
  assert.ok(dirname(realpathSync(dir)) === root && basename(dir).startsWith('dsh-codex-'));
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
