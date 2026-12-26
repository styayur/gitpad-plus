// SPDX-License-Identifier: AGPL-3.0-only
// Run against built assets in Chromium. A test-only shim forwards the native
// envelope to the Release DevHost, never to a user's application or vault.
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { platform, release, cpus, totalmem } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [directory, scenario, repetitions = '31', bundle = 'web-dist',
  host = 'apps/GitPadPlus.DevHost/bin/Release/net11.0/GitPadPlus.DevHost.dll',
  generator = 'tools/GitPadPlus.Benchmarks/bin/Release/net11.0/GitPadPlus.Benchmarks.dll'] = process.argv.slice(2);
const count = Number(repetitions);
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
const distribution = values => {
  const sorted = [...values].sort((a,b)=>a-b);
  const q = fraction => sorted[Math.ceil(fraction*sorted.length)-1];
  return {n:values.length, p50:q(.5), p95:q(.95), p99:q(.99), max:q(1)};
};
const stats = {}, latency = [];
try {
  for (let i=0;i<1200;i++) {
    if (child.exitCode!==null) throw Error('Release DevHost exited during setup');
    if (await fetch(origin+'/health').then(r=>r.ok).catch(()=>false)) break;
    await sleep(100);
  }
  if (!(await fetch(origin+'/health')).ok) throw Error('Release DevHost unavailable');
  browser = await chromium.launch();
  const env = {scenario, count, scope:'Chromium + production bundle + Release loopback Core. Keydown to post-rAF task after DOM input, a paint proxy. Excludes hardware input and compositor presentation.',
    os: [platform(), release()], cpu: cpus()[0].model, memory:totalmem(), browser:browser.version(), node:process.version,
    host:hash(host), core:hash(resolve(host,'../GitPadPlus.Core.dll')), generator:hash(generator), index:hash(join(root,'index.html')),
    timestamp:new Date().toISOString()};
  writeFileSync(join(out,'environment.json'), JSON.stringify(env,null,2));
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(120000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('testBridge', async body => {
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
  });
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
  const editors = page.locator('.ProseMirror[contenteditable=true]');
  const panes = ['dual','disabled'].includes(scenario) ? 2 : 1;
  await editors.nth(panes-1).waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('.local-state')?.dataset.state==='Saved' && !document.querySelector('.secondary-pane [role=status]')?.textContent.includes('Unsaved'));
  record({workspaceAndSavedMs:performance.now()-start});
  if (scenario==='images') await page.waitForFunction(()=>Array.from(document.images).filter(img=>img.complete && img.naturalWidth>0).length>=256);
  const startupCalls={...stats};
  const original = new Map(readdirSync(join(vault,'Journal')).map(f=>[f,readFileSync(join(vault,'Journal',f),'utf8')]));
  await page.evaluate(()=>{
    window.samples=[];
    let down;
    document.addEventListener('keydown',event=>{
      if (event.key==='q') down=performance.now();
    },true);
    document.addEventListener('input',event=>{
      if (!down || event.data!=='q' || !event.target.closest('.ProseMirror')) return;
      const t = down;
      down=0;
      requestAnimationFrame(()=>setTimeout(()=>window.samples.push(performance.now()-t),0));
    },true);
  });
  for (let i=0;i<count;i++) {
    const editor=editors.nth(i%panes);
    if (i<panes || panes>1) {
      await editor.focus();
      if (i<panes) await page.keyboard.press('Control+Home');
    }
    await page.keyboard.press('q');
    await page.waitForFunction(i=>window.samples.length>i,i);
    const ms = await page.evaluate(i=>window.samples[i],i);
    latency.push(ms);
    record({iteration:i,pane:i%panes,keydownToFrameTaskMs:ms});
  }
  await page.keyboard.press('Control+s');
  await page.waitForFunction(()=>document.querySelector('.local-state')?.dataset.state==='Saved' &&
    (!document.querySelector('.secondary-pane')||document.querySelector('.secondary-pane [role=status]')?.textContent==='Local: Saved'));
  let written=0;
  for (const [file, text] of original) {
    const occurrences = s => s.split('\n---\n').at(-1).split('q').length-1;
    const current=readFileSync(join(vault,'Journal',file),'utf8').replaceAll('\r','');
    written+=occurrences(current)-occurrences(text.replaceAll('\r',''));
  }
  if (written!==count || errors.length) throw Error(JSON.stringify({written,count,errors}));
  const summary = {env, startupCalls, totalCalls:stats, written, keydownToFrameTaskMs:distribution(latency)};
  writeFileSync(join(out,'summary.json'),JSON.stringify(summary,null,2));
  console.log(JSON.stringify(summary));
} catch(error) {
  record({failed:true,message:String(error)});
  throw error;
} finally {
  await browser?.close();
  if (child.exitCode===null) child.kill();
}
