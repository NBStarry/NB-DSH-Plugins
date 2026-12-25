import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { win32 } from 'node:path';
import { test } from 'node:test';
import { deliverAgentapi, validAgentapiPath, PUSH_ERRORS } from '../push-transport.js';

const home = 'C:\\Users\\example';
const shim = win32.join(home, '.gemini/antigravity/bin/agentapi.bat');
const exe = win32.join(home, 'AppData/Local/Programs/antigravity/resources/bin/language_server.exe');
const command = `"${exe}" agentapi %*`;
const job = { agentapiPath: shim, conversationId: 'example:1', title: 'a" & %PATH% !x!', body: '--arg | ^ < >\n$(x)' };

test('Windows CLI paths require a home or drive root, safe components and explicit extension', () => {
  for (const path of [shim, exe, '~/bin/agentapi.Cmd', '~\\bin\\AGENTAPI.EXE', 'd:/Program Files/agentapi.bat']) {
    assert.equal(validAgentapiPath(path, 'win32'), true, path);
  }
  for (const path of [null, '', 'agentapi.exe', 'x/agentapi.exe', 'C:agentapi.exe', '/bin/tool.exe',
    '\\\\host\\share\\a.exe', '\\\\?\\C:\\a.exe', '\\\\.\\pipe\\a.exe', 'C:/a//b.exe', '~\\..\\x.exe', '~/./x.exe',
    'C:/bad./x.exe', 'C:/bad /x.exe', 'C:/a:b.exe', 'C:/NUL.exe', 'C:/com1/x.exe', 'C:/a.ps1', 'C:/cmd.EXE',
    ...[...'<>"|?*', '\0', '\n', '\x7f', '\u2028', 'x'.repeat(1024)].map(ch => `C:/a${ch}b.exe`)]) {
    assert.equal(validAgentapiPath(path, 'win32'), false, String(path));
  }
  assert.equal(validAgentapiPath('/bin/agentapi', 'linux'), true);
  assert.equal(validAgentapiPath(exe, 'darwin'), false);
});

// Mock the OS boundary in this test worker; no real executable, profile or file access.
function fixture(t) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => { Object.defineProperty(process, 'platform', platform); t.mock.restoreAll(); syncBuiltinESMExports(); });
  const files = new Map([[shim, Buffer.from(`@echo off\r\n${command}\r\n`)], [exe, Buffer.alloc(0)]]);
  const calls = [], reads = [];
  function stat(path) {
    const data = files.get(path);
    if (!data) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return { size: data.length, isFile: () => Buffer.isBuffer(data), isSymbolicLink: () => data === 'link' };
  }
  t.mock.method(os, 'homedir', () => home);
  t.mock.method(fs, 'lstat', stat);
  t.mock.method(fs, 'realpath', path => win32.normalize(path));
  t.mock.method(fs, 'open', path => ({
    stat: () => stat(path), close() {},
    read(buffer) { reads.push(buffer.length); return { bytesRead: files.get(path).copy(buffer) }; },
  }));
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    calls.push({ file, args, options });
    queueMicrotask(() => done(null));
    return { once() {} };
  });
  syncBuiltinESMExports();
  return { files, calls, reads };
}

test('only the executable runs, with exact literal argv for direct and forwarded messages', async t => {
  const { files, calls } = fixture(t);
  const direct = 'D:\\Program Files\\agentapi.EXE', cmd = win32.join(home, 'bin/agentapi.CmD');
  files.set(direct, Buffer.alloc(0)); files.set(cmd, Buffer.from(command));
  const { signal } = new AbortController();
  for (const agentapiPath of [direct, '~/.gemini/antigravity/bin/agentapi.bat', '~\\bin\\agentapi.CmD']) {
    await deliverAgentapi({ ...job, agentapiPath }, signal);
  }
  const args = ['send-message', `--title=${job.title}`, '--', job.conversationId, job.body];
  const options = { windowsHide: true, shell: false, signal, killSignal: 'SIGKILL', timeout: 15_000, maxBuffer: 16 * 1024 };
  const forwarded = { file: exe, args: ['agentapi', ...args], options };
  assert.deepEqual(calls, [{ file: direct, args, options }, forwarded, forwarded]);
});

test('rejects extra commands, unsafe targets and malformed or oversized shims before exec', async t => {
  const { files, calls, reads } = fixture(t);
  for (const text of ['', `${command} & other`, `${command}\r\nother`, `echo hi\n${command}`,
    `"${exe}" agentapi %1`, `"${exe}" other %*`, `${exe} agentapi %*`, `"${exe}" agentapi %* > out`,
    ...['agentapi.exe', '~/.bin/x.exe', '//server/x.exe', 'C:/../x.exe', 'C:/bad.cmd', 'C:/cmd.exe',
      'C:/%VAR%/x.exe', 'C:/!VAR!/x.exe', 'C:/a:stream.exe'].map(path => `"${path}" agentapi %*`)]) {
    files.set(shim, Buffer.from(text));
    await assert.rejects(deliverAgentapi(job), { code: 'INVALID_JOB', message: PUSH_ERRORS.INVALID_JOB });
  }
  files.set(shim, Buffer.alloc(4096));
  await assert.rejects(deliverAgentapi(job), { code: 'INVALID_JOB' });
  assert.equal(reads.at(-1), 4096);
  const count = reads.length;
  files.set(shim, Buffer.alloc(4097));
  await assert.rejects(deliverAgentapi(job), { code: 'INVALID_JOB' });
  assert.equal(reads.length, count);
  assert.deepEqual(calls, []);
});

test('missing files, links, directories and cancellation never launch a child', async t => {
  const { files, calls } = fixture(t);
  for (const [path, data] of [...files]) {
    for (const kind of ['link', 'directory']) {
      files.set(path, kind);
      await assert.rejects(deliverAgentapi(job), { code: 'INVALID_JOB' });
    }
    files.delete(path);
    await assert.rejects(deliverAgentapi(job), { code: 'CLI_NOT_FOUND' });
    files.set(path, data);
  }
  const controller = new AbortController();
  const pending = deliverAgentapi(job, controller.signal);
  controller.abort();
  await assert.rejects(pending, { code: 'ABORTED' });
  assert.deepEqual(calls, []);
});
