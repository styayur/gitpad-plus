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
import { exerciseNativePair, rotationMetrics } from './windows-lifecycle.mjs';

const [dir, scenario, n, binary, generator, duration, ...extra] = process.argv.slice(2);
const count = Number(n);
const seconds = duration === undefined ? 0 : Number(duration);
if (extra.length || (duration !== undefined && (scenario !== 'dual' || !Number.isInteger(seconds) || seconds < 20 || seconds > 86400)))
  throw Error('Optional duration requires dual and 20 to 86400 whole seconds');
if (platform()!=='win32' || !dir || existsSync(dir) || !Number.isInteger(count) || count<1 || count>10000 ||
    !binary || basename(binary)!=='GitPadPlus.App.exe' || !generator ||
    !['1','resize','100','10000','dual','disabled','250k','1m','mixed','images','photos','anchors'].includes(scenario))
  throw Error('Expected Windows, new directory, supported fixture, positive sample count, app exe and Release generator DLL');
const exe = resolve(binary), out = resolve(dir), seed = join(out,'seed'), vault = join(seed,'Vault');
const powershell = (...args) => execFileSync('pwsh.exe',['-NoProfile','-NonInteractive',...args],
  {encoding:'utf8',windowsHide:true,timeout:45000}).trim();
powershell('-Command',"if(Get-Process -Name GitPadPlus.App -ErrorAction SilentlyContinue){throw 'Already running'}");
mkdirSync(out,{recursive:true});
for (const mode of ['--fixture','--verify-fixture'])
  execFileSync('dotnet',[generator,mode,seed,scenario==='resize'?'1':scenario],{windowsHide:true});
const profile = join(out,'Profile');
const raw = entry=>appendFileSync(join(out,'samples.jsonl'),JSON.stringify(entry)+'\n');
const hash = path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const env = {scope:'Visible MAUI Windows Release app with loopback WebView2 CDP, disposable vault. DOM keydown through input to rAF task proxy, no hardware or compositor timestamps.',
  scenario,count,...(seconds ? {seconds} : {}),cpu:cpus()[0].model,memory:totalmem(),os:release(),app:hash(exe),assembly:hash(join(dirname(exe),'GitPadPlus.App.dll')),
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
  if(scenario==='photos') await visitPhotos(page);
  const {latency,written}=await measureInput({page,scenario,count,record:raw,vault,start,errors});
  sample('saved');
  const lifetime = seconds ? await exerciseNativePair({page, vault, seconds, raw, sample, errors}) : undefined;
  const switches=[];
  const tabCount=8;
  if(scenario==='100') {
    const tabs=page.getByRole('tab');
    for(let i=0;i<count;i++){
      const index=(i+1)%tabCount;
      const t=performance.now();
      await tabs.nth(index).click();
      await page.waitForFunction(index=>document.querySelector('.ProseMirror[contenteditable=true]')?.textContent.includes('token'+index+' '),index);
      const ms=performance.now()-t;
      raw({iteration:i,switchToEditableMs:ms});
      switches.push(ms);
    }
    sample('switched');
  }
  const catalog=scenario==='10000'?await measureCatalog(page):undefined;
  if(catalog)sample('catalog');
  const windowSizes=scenario==='resize'?await measureWindowChanges(page):undefined;
  if(errors.length) throw Error(JSON.stringify(errors));
  result={env,webview:browser.version(),written,catalog,windowSizes,keydownToFrameTaskMs:distribution(latency),
    lifetime,...rotationMetrics(switches,tabCount)};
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

async function measureCatalog(page) {
  // A restored editor and an up-to-date search index are independent signals.
  const trace = join(out,'native.jsonl');
  const deadline = Date.now()+3600000;
  for (;;) {
    if (existsSync(trace) && readFileSync(trace,'utf8').includes('"Phase":"index.ready"')) break;
    if (Date.now()>=deadline || child.exitCode!==null) throw Error('Index did not complete');
    await sleep(1000);
  }
  raw({indexObservedMs:performance.now()-start});
  const metrics = {};
  await page.exposeFunction('recordCatalog', row=>{
    raw(row);
    (metrics[row.metric] ??= []).push(row.ms);
  });
  await page.evaluate(async iterations=>{
    const call=(method,params)=>new Promise((resolve,reject)=>{
      const requestId=crypto.randomUUID();
      const onMessage=event=>{
        const r=JSON.parse(event.detail.message);
        if(r.requestId!==requestId)return;
        clearTimeout(timer);
        window.removeEventListener('HybridWebViewMessageReceived',onMessage);
        if(r.error)reject(Error(r.error.message));else resolve(r.result);
      };
      const timer=setTimeout(()=>{
        window.removeEventListener('HybridWebViewMessageReceived',onMessage);
        reject(Error('Native RPC timeout '+method));
      },30000);
      window.addEventListener('HybridWebViewMessageReceived',onMessage);
      window.HybridWebView.SendRawMessage(JSON.stringify({protocolVersion:1,requestId,method,params}));
    });
    const observed=async predicate=>{
      const end=performance.now()+30000;
      while(!predicate()){
        if(performance.now()>end) throw Error('Display did not match the requested result');
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
    };
    const input=document.querySelector('aside input[type=search]');
    if(!input?.checkVisibility())throw Error('Desktop search must be visible');
    const heading=()=>document.querySelector('aside .month h2').textContent;
    const totals=await call('calendar.month',{month:'2026-01'});
    if(totals.reduce((n,x)=>n+x.count,0)!==868)throw Error('Incomplete January projection');
    const seed=await call('documents.page',{limit:2,search:'token8'});
    if(seed.length!==1 || seed[0].title!=='Entry 8')throw Error('Missing fixture');
    let note=await call('documents.load',{id:seed[0].id});
    if(note.sidecar.blocks.length||note.sidecar.selections.length)throw Error('Expected unopened synthetic note');
    for(let iteration=0;iteration<iterations;iteration++){
      const measure=async(metric,action)=>{
        const start=performance.now();
        const result=await action();
        await window.recordCatalog({iteration,metric,ms:performance.now()-start});
        return result;
      };
      const index=9+iteration%100,search='token'+index,title='Entry '+index;
      const matches=await measure('pageRpc',()=>call('documents.page',{limit:50,search}));
      if(matches.length!==1||matches[0].title!==title)throw Error('Query result mismatch');
      const month=await measure('monthRpc',()=>call('calendar.month',{month:'2026-01'}));
      if(month.reduce((n,x)=>n+x.count,0)!==868)throw Error('Month mismatch');
      const headingBefore=heading();
      await measure('monthToFrameTask',async()=>{
        const direction=iteration%2?'Previous month':'Next month';
        const button=document.querySelector('aside button[aria-label="'+direction+'"]');
        if(!button?.checkVisibility())throw Error('Month control unavailable');
        button.click();
        await observed(()=>heading()!==headingBefore);
      });
      await measure('searchToFrameTask',async()=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,search);
        input.dispatchEvent(new InputEvent('input',{bubbles:true,data:search,inputType:'insertText'}));
        await observed(()=>document.querySelector('aside .open-note strong')?.textContent===title);
      });
      const body=note.body+'.',id=note.header.id;
      const saved=await measure('durableSaveRpc',()=>call('documents.save',{
        id,body,title:note.header.title,tags:note.header.tags,expectedRevision:note.sidecar.revision,
        expectedHash:note.sidecar.contentHash,blocks:note.sidecar.blocks,selections:note.sidecar.selections
      }));
      if(saved.sidecar.revision!==note.sidecar.revision+1)throw Error('Unacknowledged save');
      note=await call('documents.load',{id});
      if(note.body!==body||note.sidecar.contentHash!==saved.sidecar.contentHash)throw Error('Readback mismatch');
    }
  },count);
  return Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,distribution(v)]));
}

async function measureWindowChanges(page) {
  const rows=[];
  const writer=page.locator('.ProseMirror[contenteditable=true]:visible');
  const saved=await writer.textContent();
  if(!saved)throw Error('Expected nonempty saved note');
  for(const width of [1120,660,920]) {
    const info=JSON.parse(powershell('-File','scripts/size-test-window.ps1',
      '-HostProcessId',String(child.pid),'-Executable',exe,'-Width',String(width)));
    await page.waitForFunction(previous=>innerWidth!==previous,rows.at(-1)?.innerWidth);
    await sleep(500);
    await writer.waitFor({state:'visible'});
    const view=await writer.evaluate(element=>{
      const pane=element.closest('.editor-pane').getBoundingClientRect();
      return {innerWidth,innerHeight,devicePixelRatio,pane:pane.toJSON(),
        mobile:!!document.querySelector('.shell[data-mobile=true]'),
        overflow:document.documentElement.scrollWidth-innerWidth};
    });
    const row={...info,...view,unchanged:saved===await writer.textContent()};
    raw({windowSize:row});
    rows.push(row);
    if(!row.unchanged||row.pane.height<120||row.pane.width<=0||row.overflow>1||
       row.mobile!==(width===660)||row.mobile!==(row.innerWidth<=760))
      throw Error('Visible native layout or saved contents did not survive resize');
  }
  return rows;
}

// Sample only after an actual full-resolution decode. A thumbnail, missing
// image or a partially visited document can never count as a completed pass.
async function visitPhotos(page) {
  const photos=page.locator('.ProseMirror img');
  await photos.nth(15).waitFor({state:'attached'});
  if(await photos.count()!==16) throw Error('Expected 16 different photo nodes');
  for(const index of [...Array(16).keys(),0]) {
    const started=performance.now();
    await photos.nth(index).evaluate(img=>img.scrollIntoView({block:'center'}));
    await page.waitForFunction(i=>{
      const img=document.querySelectorAll('.ProseMirror img')[i];
      return img.complete && img.naturalWidth===2048 && img.naturalHeight===1536;
    },index);
    const live=await photos.evaluateAll(images=>images.filter(img=>img.complete && img.naturalWidth===2048).length);
    raw({kind:'photo',index,live,scrollToOriginalMs:performance.now()-started});
    if(index===0 || index===7 || index===15) sample('photo-'+index);
  }
}
