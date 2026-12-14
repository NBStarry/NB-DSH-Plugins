// Launched only by workspace-write.test.mjs in a fresh synthetic HOME.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { createReadStream, constants, lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const { HOME: home, FIXTURE_BINARY: binary, FIXTURE_SHA: cliSha256, FIXTURE_WORKSPACE: workspacePath, FIXTURE_CREDENTIAL: credential } = process.env;
assert.ok(/^renew-only-sandbox-/.test(basename(dirname(binary))));
assert.equal(dirname(home), dirname(binary));
assert.equal(credential, join(home, 'anonymous-credential'));
const cliPath = '/opt/homebrew/lib/node_modules/@larksuite/cli/bin/lark-cli';
const sessionId = 'session-20000000-0000-4000-8000-000000000001';
const scheduleId = 'schedule-10000000-0000-4000-8000-000000000001';
const tasklistGuid = '30000000-0000-4000-8000-000000000001', profile = 'synthetic-profile';
const rrule = 'DTSTART:20260101T000000Z\nRRULE:FREQ=HOURLY';
const cfg = {sessionId,scheduleId,workspacePath,home,cliPath,cliSha256,tasklistGuid,profile,rrule};
let children = 0;
// Remap only the binary in the fixture process; product code still verifies the pinned spelling/hash.
const bridge = 'renew-fixture:binary';
const shims = {
  'node:fs': `export const {constants,createReadStream,lstatSync,realpathSync,openSync,fstatSync,readSync,closeSync}=hooks;`,
  'node:fs/promises': `export const {lstat,realpath}=hooks;`,
  'node:child_process': `export const {spawn}=hooks;`,
};
const shimKey = Symbol.for(bridge);
globalThis[shimKey] = {
  constants, lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync, createReadStream: (path, ...args) => createReadStream(path === cliPath ? binary : path,...args),
  lstat: (path,...args) => lstat(path === cliPath ? binary : path,...args),
  async realpath(path,...args) { return path === cliPath ? (await realpath(binary), cliPath) : realpath(path,...args); },
  spawn(file, args, options) {
    assert.equal(file,cliPath);
    assert.deepEqual(args,['task','tasklists','get','--tasklist-guid',tasklistGuid,'--as','user','--profile',profile,'--format','json']);
    assert.equal(options.cwd,'/'); assert.equal(options.shell,false); assert.equal(options.stdio,'ignore');
    assert.deepEqual(options.env,{ HOME:home, PATH:'/usr/bin:/bin' });
    children++;
    return spawn('/usr/bin/sandbox-exec',['-p',`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal ${JSON.stringify(credential)}))`,binary,...args],options);
  },
};
const hooks=registerHooks({resolve(specifier, context, next){
  if (context.parentURL?.endsWith('/feishu-renew-only/index.js') && Object.hasOwn(shims,specifier)) {
    const source=`const hooks=globalThis[Symbol.for(${JSON.stringify(bridge)})];${shims[specifier]}`;
    return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
  }
  return next(specifier,context);
}});
let createHandler;
try { ({createHandler}=await import('../index.js')); } finally {hooks.deregister();delete globalThis[shimKey];}
const at = new Date(Math.floor(Date.now()/3600000)*3600000).toISOString(), message = {id:'synthetic-delivery',role:'user',source:{kind:'schedule'},content:[{type:'text',text:`[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ${JSON.stringify([{schedule_id:scheduleId,occurrence_at:at,reminder_prompt:'not an argument'}])}`}]};
const agent={id:sessionId,session:{id:sessionId,header:{id:sessionId,cwd:workspacePath,isSeeded:false}}};
const record={id:scheduleId,kind:'rrule',rrule,status:'active',scheduledAt:new Date(Date.parse(at)+3_600_000).toISOString(),target:{kind:'session',sessionId},lastDelivery:{messageId:message.id,targetSessionId:sessionId,scheduledAt:at}};
const logs=[], ctx={agents:new Map([[sessionId,agent]]),workspaceRegistry:{archivedSessionIds:[]},workingDirectory:{get:()=>workspacePath},schedule:{view:async()=>record},on:()=>()=>{},logger:{info:x=>logs.push(x),warn:x=>logs.push(x)}};
const handler=createHandler(ctx,cfg,{now:()=>Date.parse(at)+60_000});
const decision={kind:'enter',messages:[message]};
assert.equal(await handler({agent,messages:[message],signal:new AbortController().signal},async()=>decision),decision);
assert.equal(children,1);assert.doesNotMatch(JSON.stringify(logs),/SYNTHETIC_(?:STDOUT|STDERR)/);
handler.close();
process.stdout.write('runner ok\n');
