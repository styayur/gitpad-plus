// SPDX-License-Identifier: AGPL-3.0-only
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { platform, release, cpus, totalmem } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { measureInput, distribution } from './input-probe.mjs';

const [dir, scenario, n, binary, generator] = process.argv.slice(2);
const count = Number(n);
if (platform()!=='win32' || !dir || existsSync(dir) || !Number.isInteger(count) || count<1 || count>10000 ||
    !binary || basename(binary)!=='GitPadPlus.App.exe' || !generator ||
    !['1','100','dual','disabled','250k','1m','mixed','images','anchors'].includes(scenario))
  throw Error('Expected Windows, new directory, small fixture, positive sample count, app exe and Release generator DLL');
const exe = resolve(binary), out = resolve(dir), seed = join(out,'seed'), vault = join(seed,'Vault');
const powershell = (...args) => execFileSync('pwsh.exe',['-NoProfile','-NonInteractive',...args],
  {encoding:'utf8',windowsHide:true,timeout:45000}).trim();
powershell('-Command',"if(Get-Process -Name GitPadPlus.App -ErrorAction SilentlyContinue){throw 'Already running'}");
mkdirSync(out,{recursive:true});
for (const mode of ['--fixture','--verify-fixture'])
  execFileSync('dotnet',[generator,mode,seed,scenario],{windowsHide:true});
const profile = join(out,'Profile');
const raw = entry=>appendFileSync(join(out,'samples.jsonl'),JSON.stringify(entry)+'\n');
const hash = path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const env = {scope:'Visible MAUI Windows Release app with loopback WebView2 CDP, disposable vault. DOM keydown through input to rAF task proxy, no hardware or compositor timestamps.',
  scenario,count,cpu:cpus()[0].model,memory:totalmem(),os:release(),app:hash(exe),assembly:hash(join(dirname(exe),'GitPadPlus.App.dll')),
  generator:hash(generator),fixture:JSON.parse(readFileSync(join(seed,'fixture.json'),'utf8'))};
writeFileSync(join(out,'environment.json'),JSON.stringify(env,null,2));
const server=createServer();
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const port=server.address().port;
await new Promise(done=>server.close(done));
const start=performance.now();
const child=spawn(exe,[],{cwd:dirname(exe),stdio:'ignore',env:{...process.env,
  GITPAD_ACCEPTANCE_VAULT:vault,WEBVIEW2_USER_DATA_FOLDER:profile,GITPAD_STARTUP_TRACE:join(out,'native.jsonl'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}});
const sample = stage=>raw({stage,...JSON.parse(powershell('-File','scripts/sample-processes.ps1','-HostProcessId',String(child.pid),'-Profile',profile))});
const errors=[];
let browser, result, closed=false;
try {
  for(let i=0;i<120;i++){
    if(child.exitCode!==null) throw Error('Application exited before WebView initialization');
    try {browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1500});break;}
    catch {await sleep(500);}
  }
  if(!browser) throw Error('WebView2 endpoint missing');
  let page;
  for(let i=0;i<60;i++){
    page=browser.contexts().flatMap(context=>context.pages()).find(p=>p.url()!=='about:blank');
    if(page)break;
    await sleep(500);
  }
  if(!page)throw Error('No application page');
  page.on('pageerror',e=>errors.push(e.message));
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true' && !!window.HybridWebView);
  raw({workspaceMs:performance.now()-start,webview:browser.version()});
  sample('open');
  const {latency,written}=await measureInput({page,scenario,count,record:raw,vault,start,errors});
  sample('saved');
  const switches=[];
  if(scenario==='100') {
    const tabs=page.getByRole('tab');
    for(let i=0;i<count;i++){
      const index=(i+1)%8;
      const t=performance.now();
      await tabs.nth(index).click();
      await page.waitForFunction(index=>document.querySelector('.ProseMirror[contenteditable=true]')?.textContent.includes('token'+index+' '),index);
      const ms=performance.now()-t;
      raw({iteration:i,switchToEditableMs:ms});
      switches.push(ms);
    }
    sample('switched');
  }
  if(errors.length) throw Error(JSON.stringify(errors));
  result={env,webview:browser.version(),written,keydownToFrameTaskMs:distribution(latency),
    ...(switches.length?{switchToEditableMs:distribution(switches)}:{})};
} catch(error) {
  raw({failed:true,message:String(error)});
  throw error;
} finally {
  if(child.pid && child.exitCode===null) {
    const closeStart=performance.now();
    powershell('-Command','$p=Get-Process -Id '+child.pid+';if(!$p.CloseMainWindow()){throw "Close refused"}');
    for(let i=0;i<300 && child.exitCode===null;i++) await sleep(100);
    closed=child.exitCode===0;
    raw({closed,closeRequestAndExitMs:performance.now()-closeStart,exitCode:child.exitCode});
  }
  if(!closed) throw Error('Native close did not finish cleanly');
}
writeFileSync(join(out,'summary.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({scenario,input:result.keydownToFrameTaskMs,switch:result.switchToEditableMs}));
