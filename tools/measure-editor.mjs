// SPDX-License-Identifier: AGPL-3.0-only
// Run against built assets in Chromium. A test-only shim forwards the native
// envelope to the Release DevHost, never to a user's application or vault.
import {writerTabs} from './writer-tabs.mjs';
import {exerciseWriters} from './exercise-writers.mjs';
import { distribution, measureInput } from './input-probe.mjs';
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { platform, release, cpus, totalmem } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [directory, scenario, repetitions = '31', bundle = 'web-dist',
  host = 'apps/GitPadPlus.DevHost/bin/Release/net11.0/GitPadPlus.DevHost.dll',
  generator = 'tools/GitPadPlus.Benchmarks/bin/Release/net11.0/GitPadPlus.Benchmarks.dll'] = process.argv.slice(2);
const count = Number(repetitions);
const seconds = Number(process.argv[8]??0);
const tabs=process.argv[9]==='tabs';
if((tabs&&!seconds)||(process.argv[9]&&!tabs))throw Error('Use tabs only with a dual-writer duration');
if(!Number.isInteger(seconds)||seconds<0||seconds>604800||(seconds&&scenario!=='dual'))throw Error('Soak requires dual and 1..604800 seconds');
if (!directory || existsSync(directory) || !Number.isInteger(count) || count < 1 || count > 10000)
  throw Error('Expected a new directory, scenario and optional positive sample count, bundle, host and generator paths');
const out = resolve(directory);
const root = resolve(bundle);
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
mkdirSync(out, {recursive:true});
const fixture = join(out, 'seed');
execFileSync('dotnet', [generator, '--fixture', fixture, scenario], {windowsHide:true});
execFileSync('dotnet', [generator, '--verify-fixture', fixture, scenario], {windowsHide:true});
const vault = join(fixture, 'Vault');
const server = createServer();
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
await new Promise(done => server.close(done));
const child = spawn('dotnet', [host, '--urls', origin], {
  env:{...process.env, GITPAD_TEST_VAULT:vault}, windowsHide:true, stdio:'ignore'
});
let browser;
const record = value => appendFileSync(join(out, 'samples.jsonl'), JSON.stringify(value)+'\n');
const stats = {};
try {
  for (let i=0;i<1200;i++) {
    if (child.exitCode!==null) throw Error('Release DevHost exited during setup');
    if (await fetch(origin+'/health').then(r=>r.ok).catch(()=>false)) break;
    await sleep(100);
  }
  if (!(await fetch(origin+'/health')).ok) throw Error('Release DevHost unavailable');
  browser = await chromium.launch(tabs?{channel:'chromium'}:{});
  const env = {scenario, count, tabs, scope:'Chromium + production bundle + Release loopback Core. Keydown to post-rAF task after DOM input, a paint proxy. Excludes hardware input and compositor presentation.',
    os: [platform(), release()], cpu: cpus()[0].model, memory:totalmem(), browser:browser.version(), node:process.version,
    host:hash(host), core:hash(resolve(host,'../GitPadPlus.Core.dll')), generator:hash(generator), index:hash(join(root,'index.html')),
    timestamp:new Date().toISOString()};
  writeFileSync(join(out,'environment.json'), JSON.stringify(env,null,2));
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const bridge=async body => {
    const {method} = JSON.parse(body);
    const t = performance.now();
    const response = await fetch(origin+'/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body});
    if (!response.ok) throw Error('Bridge transport failed '+response.status);
    const reply = await response.text();
    const failed = !!JSON.parse(reply).error;
    if (failed) errors.push(method+' RPC failed');
    record({method, elapsed:performance.now()-t, sent:Buffer.byteLength(body), received:Buffer.byteLength(reply), failed});
    stats[method] = (stats[method]??0)+1;
    return reply;
  };
  await page.exposeFunction('testBridge',bridge);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin!==origin) return route.abort();
    if (url.pathname==='/HybridWebView.js') return route.fulfill({contentType:'application/javascript',
      body:"window.HybridWebView={SendRawMessage(message){window.testBridge(message).then(message=>window.dispatchEvent(new CustomEvent('HybridWebViewMessageReceived',{detail:{message}})))}};"});
    const path = resolve(root, '.'+(url.pathname==='/'?'/index.html':url.pathname));
    if (!path.startsWith(root+sep)) return route.abort();
    // A transient relative image URL may be requested before the verified
    // media.read result arrives. Never serve the vault as a static asset.
    if (!existsSync(path)) return route.fulfill({status:404,body:''});
    await route.fulfill({path});
  });
  const start = performance.now();
  await page.goto(origin);
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
  const {startupCalls,written,latency}=await measureInput({page,scenario,count,record,vault,start,errors,stats});
  const commits = await page.evaluate(() => window.__foundationCommits);
  if(tabs)await context.close();
  const driver=tabs?await writerTabs({browser,root,origin,bridge,errors}):undefined;
  const soak = seconds ? await exerciseWriters({page,vault,seconds,record,errors,driver}) : undefined;
  if (commits !== undefined) {
    if (!commits.length) throw Error('Empty React profile');
    writeFileSync(join(out,'commits.json'),JSON.stringify(commits,null,2));
  }
  const summary = {soak,...(commits ? {reactRenderMs:distribution(commits.map(item=>item.actualMs))} : {}),env, startupCalls, totalCalls:stats, written, keydownToFrameTaskMs:distribution(latency)};
  writeFileSync(join(out,'summary.json'),JSON.stringify(summary,null,2));
  console.log(JSON.stringify(summary));
} catch(error) {
  record({failed:true,message:String(error)});
  throw error;
} finally {
  await browser?.close();
  if (child.exitCode===null) child.kill();
}
