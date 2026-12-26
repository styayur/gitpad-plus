// SPDX-License-Identifier: AGPL-3.0-only
// Actual extracted MAUI executable + native WebView2 transport; no DevHost/Vite.
import {chromium,expect} from '@playwright/test';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync,readdirSync,existsSync,realpathSync,cpSync,renameSync} from 'node:fs';
import {resolve,join,dirname,basename,sep} from 'node:path';
import {createServer} from 'node:net';
import {platform,release} from 'node:os';

if(process.platform!=='win32')throw Error('Native Windows qualification requires Windows');
const [exeArg,outArg,sourceCommit,baselineArg]=process.argv.slice(2);
if(!exeArg||!outArg||!/^[a-f0-9]{40}$/.test(sourceCommit??''))throw Error('Usage: node tests/windows/qualify-package.mjs <extracted.exe> <new evidence directory> <source SHA> [extracted Alpha.2 exe]');
const exe=realpathSync(resolve(exeArg)),out=resolve(outArg);
if(basename(exe)!=='GitPadPlus.App.exe'||out.startsWith(dirname(exe)+sep)||existsSync(out))throw Error('Use the extracted executable and a fresh external evidence directory');
if(!readFileSync(join(dirname(exe),'GitPadPlus.App.dll')).includes(Buffer.from(sourceCommit)))throw Error('Packaged assembly source stamp mismatch');
mkdirSync(out,{recursive:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const vault=join(out,'Vault'),profile=join(out,'webview-profile'),checks=[];
let child,browser,page,activeProfile,upgrade;
const check=(name,ok)=>{checks.push({name,passed:!!ok});if(!ok)throw Error(name);};
const rpc=(method,params={})=>page.evaluate(({method,params})=>new Promise((resolve,reject)=>{
  const requestId=crypto.randomUUID();
  const onMessage=event=>{const r=JSON.parse(event.detail.message);if(r.requestId!==requestId)return;clearTimeout(timer);window.removeEventListener('HybridWebViewMessageReceived',onMessage);if(r.error)reject(Error(r.error.message));else resolve(r.result);};
  const timer=setTimeout(()=>{window.removeEventListener('HybridWebViewMessageReceived',onMessage);reject(Error('Native RPC timeout '+method));},30000);
  window.addEventListener('HybridWebViewMessageReceived',onMessage);
  window.HybridWebView.SendRawMessage(JSON.stringify({protocolVersion:1,requestId,method,params}));
}),{method,params});
const pair=(id,root=vault)=>({markdown:hash(readFileSync(join(root,'Journal',id+'.md'))),sidecar:hash(readFileSync(join(root,'.gitpad/anchors',id+'.json')))});
async function activate(uri){
  const forwarded=spawn(exe,[uri],{cwd:dirname(exe),env:{...process.env,GITPAD_ACCEPTANCE_VAULT:vault},stdio:'ignore'});
  const code=await new Promise((done,reject)=>{forwarded.once('error',reject);forwarded.once('exit',done);setTimeout(()=>reject(Error('Native activation forwarding timed out')),30000).unref();});
  check('Native single-instance activation forwarded and exited',code===0);
}
async function action(name){await page.getByLabel('Note actions',{exact:true}).click();await page.getByRole('button',{name,exact:true}).click();}
async function launch(binary=exe,vaultRoot=vault,browserProfile=profile){
  activeProfile=browserProfile;
  const server=createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done));
  const scoped=process.env.GITPAD_HOSTED_QUALIFICATION==='1';
  const configure=action=>execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',
    resolve('tests/windows/hosted-webview.ps1'),'-Action',action,'-TestProfile',browserProfile,'-Port',String(port)],
    {windowsHide:true,timeout:20000,stdio:'inherit'});
  if(scoped)configure('Apply');
  try {
    await connect(binary,vaultRoot,browserProfile,port);
  } finally {
    if(scoped)configure('Clear');
  }
}
async function connect(binary,vaultRoot,browserProfile,port){
  child=spawn(binary,[],{cwd:dirname(binary),env:{...process.env,GITPAD_ACCEPTANCE_VAULT:vaultRoot,WEBVIEW2_USER_DATA_FOLDER:browserProfile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`},stdio:'ignore'});
  child.on('error',error=>writeFileSync(join(out,'process-error.txt'),String(error)));
  // WebView may open its local port before it can answer the full CDP
  // handshake. Bound the whole operation and retain the failing stage.
  const connection={baseline:binary!==exe,attempts:0,outcomes:{}};
  const started=performance.now(),deadline=started+120000;
  while(performance.now()<deadline){
    if(child.exitCode!==null)throw Error('Native application exited before its WebView initialized: '+child.exitCode);
    connection.attempts++;
    try{
      browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`,{timeout:Math.max(1,Math.min(5000,deadline-performance.now()))});
      break;
    }catch(error){
      const kind=String(error).match(/ECONNREFUSED|ECONNRESET|ETIMEDOUT|Timeout|socket hang up/i)?.[0]??'other';
      connection.outcomes[kind]=(connection.outcomes[kind]??0)+1;
      await wait(500);
    }
  }
  if(!browser?.isConnected()){
    connection.elapsedMs=performance.now()-started;
    try{
      // Only emit window state and counts belonging to this test profile.
      const script=[
        '$app=Get-Process -Id '+child.pid,
        "$owned=@(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object {$_.CommandLine -and $_.CommandLine.IndexOf($env:GITPAD_TEST_PROFILE,[StringComparison]::OrdinalIgnoreCase) -ge 0})",
        '@{window=($app.MainWindowHandle -ne 0);responding=$app.Responding;webviewProcesses=$owned.Count;session=$app.SessionId}|ConvertTo-Json -Compress'
      ].join(';');
      connection.host=JSON.parse(execFileSync('pwsh.exe',['-NoProfile','-Command',script],
        {windowsHide:true,timeout:10000,encoding:'utf8',env:{...process.env,GITPAD_TEST_PROFILE:browserProfile}}));
    }catch{connection.host=null;}
    writeFileSync(join(out,'webview-connection-failure.json'),JSON.stringify(connection,null,2));
    throw Error('Native WebView2 CDP endpoint missing');
  }
  for(let attempt=0;attempt<60;attempt++){page=browser.contexts().flatMap(context=>context.pages()).find(item=>item.url()!=='about:blank');if(page)break;await wait(500);}
  if(!page)throw Error('Native application page missing');
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
  check('Native HybridWebView loaded without browser development servers',await page.evaluate(()=>!!window.HybridWebView));
}
async function close(){
  const pid=child.pid;
  execFileSync('pwsh.exe',['-NoProfile','-Command',`$p=Get-Process -Id ${pid};if(!$p.CloseMainWindow()){throw 'Native window close was refused'}`],{windowsHide:true,timeout:10000});
  for(let attempt=0;attempt<300&&child.exitCode===null;attempt++)await wait(100);
  check('Native window close flushed and exited without termination',child.exitCode===0);
  let owned=1;
  for(let attempt=0;attempt<50&&owned;attempt++){
    owned=Number(execFileSync('pwsh.exe',['-NoProfile','-Command',"@(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object {$_.CommandLine -and $_.CommandLine.IndexOf($env:GITPAD_TEST_PROFILE,[StringComparison]::OrdinalIgnoreCase) -ge 0}).Count"],{encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,GITPAD_TEST_PROFILE:activeProfile}}).trim());
    if(owned)await wait(200);
  }
  check('Owned WebView2 profile processes exited',owned===0);browser=undefined;page=undefined;child=undefined;
}
async function qualifyUpgrade() {
  const baseline=realpathSync(resolve(baselineArg));
  const baselineSource='27f498c6d6c9968d899c4aefdbe93c91c98d79db';
  const baselineSha=hash(readFileSync(baseline));
  check('Baseline executable and source match public Alpha.2',basename(baseline)===basename(exe)
    && baselineSha==='eefa3e4cb276baa571941a9700de9a473f9f762bc1e551dd318911b14e816fc4'
    && readFileSync(join(dirname(baseline),'GitPadPlus.App.dll')).includes(Buffer.from(baselineSource)));

  const original=join(out,'alpha2-original','Vault'),copy=join(out,'alpha2-copy','Vault');
  const upgradedProfile=join(out,'upgrade-webview-profile');
  await launch(baseline,original,join(out,'alpha2-webview-profile'));
  const newNote=page.getByRole('button',{name:'New note',exact:true});
  if(!await newNote.isVisible())await page.getByRole('button',{name:'Calendar',exact:true}).click();
  await newNote.click();

  const primary=await page.getByRole('tab',{selected:true}).getAttribute('title');
  const date=(await rpc('documents.load',{id:primary})).header.date;
  const secondary=(await rpc('documents.create',{date,title:'Alpha.2 second pane'})).header.id;
  // Refresh the note selector so it sees the note created through the native RPC.
  await page.reload();
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
  await page.getByRole('combobox',{name:'Open beside'}).selectOption(secondary);
  const editors=()=>page.locator('.ProseMirror');
  const primaryText='Alpha.2 portabilityfixture 中文';
  const secondaryText='Second pane 👩🏽‍💻';
  await expect(editors()).toHaveCount(2);
  await editors().first().fill(primaryText);
  await editors().last().fill(secondaryText);
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect.poll(async()=>(await rpc('documents.load',{id:primary})).body).toContain(primaryText);
  await expect.poll(async()=>(await rpc('documents.load',{id:secondary})).body).toContain(secondaryText);
  await expect.poll(async()=>(await rpc('workspace.get')).secondaryId).toBe(secondary);

  const pluginId='official-calendar-stats';
  const pluginObject=async()=>(await rpc('plugins.storage.read',{pluginId}))?.objectIds['calendar-statistics'];
  const objectId=await pluginObject();
  check('Alpha.2 created durable Plugin SDK and SQLite state',!!objectId&&existsSync(join(original,'.gitpad','index.sqlite')));
  await close();
  const originalPairs=[primary,secondary].map(id=>pair(id,original));
  cpSync(original,copy,{recursive:true,errorOnExist:true,force:false});
  await launch(exe,copy,upgradedProfile);
  await expect(editors()).toHaveCount(2);
  await expect(editors().first()).toContainText(primaryText);
  await expect(editors().last()).toContainText(secondaryText);
  const search=async()=>(await rpc('documents.list',{search:'portabilityfixture'})).some(note=>note.id===primary);
  check('Migrated copy reopens both editor panes, Plugin SDK state and existing search index',await pluginObject()===objectId&&await search());
  check('Migrated Markdown and sidecars retain both exact source pairs',JSON.stringify([primary,secondary].map(id=>pair(id,copy)))===JSON.stringify(originalPairs));
  await close();

  // Move aside only the copied projections after both WebView and app shut down.
  for(const suffix of ['','-wal','-shm']){
    const path=join(copy,'.gitpad','index.sqlite'+suffix);
    if(existsSync(path))renameSync(path,join(out,'upgrade-index.sqlite'+suffix));
  }
  await launch(exe,copy,upgradedProfile);
  check('SQLite index rebuild finds old notes without rewriting the copied or original source pairs',
    await search()&&JSON.stringify([primary,secondary].map(id=>pair(id,copy)))===JSON.stringify(originalPairs)
    &&JSON.stringify([primary,secondary].map(id=>pair(id,original)))===JSON.stringify(originalPairs));
  await close();
  upgrade={baselineSource,baselineSha,originalPairs};
}
try{
  if(Number(execFileSync('pwsh.exe',['-NoProfile','-Command',"@(Get-Process -Name GitPadPlus.App -ErrorAction SilentlyContinue).Count"],{encoding:'utf8',windowsHide:true}).trim()))throw Error('Close the existing GitPad+ instance before isolated native qualification');
  if(baselineArg)await qualifyUpgrade();
  await launch();
  const newNote=page.getByRole('button',{name:'New note',exact:true});
  if(!await newNote.isVisible())await page.getByRole('button',{name:'Calendar',exact:true}).click();
  await newNote.click();
  const editor=page.locator('.ProseMirror');await expect(editor).toBeVisible();
  await editor.fill('Windows exact-package native 中文 👩🏽‍💻\n\nStable source and block identity.');
  const id=await page.getByRole('tab',{selected:true}).getAttribute('title');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect.poll(async()=>(await rpc('documents.load',{id})).body).toContain('Windows exact-package native 中文 👩🏽‍💻');
  await expect(page.locator('footer [role=status]').first()).toHaveText('Local: Saved');
  const saved=await rpc('documents.load',{id}),source=pair(id);
  check('Native storage persisted UUIDv7 block identities',saved.sidecar.blocks.some(block=>!block.deleted));
  const plugin=await rpc('plugins.storage.read',{pluginId:'official-calendar-stats'});
  check('Bundled plugin persisted its native object UUID',!!plugin?.objectIds['calendar-statistics']);
  await page.screenshot({path:join(out,'native-saved.png')});await close();
  await launch();await expect(page.locator('.ProseMirror')).toContainText('Windows exact-package native 中文 👩🏽‍💻');
  const restarted=await rpc('documents.load',{id}),afterPlugin=await rpc('plugins.storage.read',{pluginId:'official-calendar-stats'});
  check('Source body and block UUIDs survived native process restart',restarted.body===saved.body&&JSON.stringify(restarted.sidecar.blocks)===JSON.stringify(saved.sidecar.blocks));
  check('Plugin UUID survived native restart',afterPlugin.objectIds['calendar-statistics']===plugin.objectIds['calendar-statistics']);
  // Rich Markdown and media traverse the actual packaged Core/WebView bridge.
  const rich=await rpc('documents.create',{date:new Date().toISOString().slice(0,10),title:'Native rich fixture'});
  const asset=await rpc('media.import',{filename:'native-pixel.png',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZyoAAAAASUVORK5CYII='});
  const body='## Native rich fixture\n\nSelection quote 中文 👩🏽‍💻 context\n\n> [!NOTE]\n> Retained callout\n\n:::fold[Details]{default="open"}\nFold content\n:::\n\n![Native pixel]('+asset+')\n';
  await rpc('documents.save',{id:rich.header.id,body,title:rich.header.title,tags:[],expectedRevision:rich.sidecar.revision,expectedHash:rich.sidecar.contentHash,blocks:[],selections:[]});
  await activate('gitpadplus://note/'+rich.header.id);
  await expect(page.locator('.ProseMirror h2')).toHaveText('Native rich fixture');
  await expect(page.locator('.ProseMirror blockquote[data-callout=note]')).toBeVisible();await expect(page.locator('.ProseMirror details[data-gitpad-fold]')).toBeVisible();
  await expect.poll(()=>page.locator('.ProseMirror img').evaluate(image=>image.complete&&image.naturalWidth>0)).toBe(true);
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect(page.locator('footer [role=status]').first()).toHaveText('Local: Saved');
  const richBefore=await rpc('documents.load',{id:rich.header.id});check('Complete rich Markdown retained exact source',richBefore.body===body);await action('Source peek');
  // Source peek shows the active block, whose initial selection is the heading.
  await expect(page.getByRole('textbox',{name:'Original Markdown source'})).toHaveValue('## Native rich fixture');await page.getByRole('button',{name:'Close peek',exact:true}).click();
  await page.locator('.ProseMirror').evaluate(editor=>{const text=[...editor.querySelectorAll('p')].find(node=>node.textContent.startsWith('Selection quote')).firstChild;const range=document.createRange();range.setStart(text,10);range.setEnd(text,18);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));});
  await action('Selection link');await expect(page.getByRole('alert')).toContainText('Link copied');
  const link=execFileSync('pwsh.exe',['-NoProfile','-Command','Get-Clipboard -Raw'],{encoding:'utf8',windowsHide:true}).trim();check('Native clipboard contains persistent selection URI',link.startsWith('gitpadplus://note/'+rich.header.id)&&link.includes('?selection='));
  await activate(link);await expect(page.getByRole('alert')).toContainText('Selection located.');await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('quote 中文');
  const anchored=await rpc('documents.load',{id:rich.header.id});check('Selection anchor persisted through native transport',anchored.sidecar.selections.some(item=>item.exact==='quote 中文'));
  await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByLabel('Official toolbar',{exact:true}).uncheck();await page.getByRole('button',{name:'Close settings',exact:true}).click();
  await expect(page.getByRole('toolbar',{name:'Formatting'}).getByRole('button')).toHaveCount(0);await close();await launch();
  await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(page.getByLabel('Official toolbar',{exact:true})).not.toBeChecked();
  await page.getByLabel('Official toolbar',{exact:true}).check();await page.getByRole('button',{name:'Close settings',exact:true}).click();
  await expect(page.getByRole('button',{name:'Bold',exact:true})).toBeVisible();check('Plugin disposal and preference survived native process restart',true);
  let denied=false;try{await rpc('plugins.storage.read',{pluginId:'../outside-vault'});}catch{denied=true;}check('Native plugin storage rejects path escape',denied);
  appendFileSync(join(vault,'Journal',rich.header.id+'.md'),'External native recovery 中文\n');
  await page.getByRole('button',{name:'Check recovery',exact:true}).click();await page.getByRole('button',{name:'Compare retained versions',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Merged Markdown'})).toContainText('External native recovery 中文');await page.getByRole('button',{name:'Archive versions and apply',exact:true}).click();
  await expect(page.locator('.ProseMirror')).toContainText('External native recovery 中文');check('Native recovery archived source versions',readdirSync(join(vault,'.gitpad/recovery')).length>0);
  await page.screenshot({path:join(out,'native-rich-recovery.png')});await activate('gitpadplus://note/'+id);await expect(page.locator('.ProseMirror')).toContainText('Windows exact-package native');
  const beforeTrash=pair(id);
  await page.getByLabel('Note actions',{exact:true}).click();await page.getByRole('button',{name:'Move to trash',exact:true}).click();
  await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'Trash',exact:true}).click();
  await page.getByRole('dialog',{name:'Trash',exact:true}).getByRole('button',{name:/^Restore /}).click();
  // Wait for the actual asynchronous native restore before reading its files.
  await expect(page.getByRole('dialog',{name:'Trash',exact:true}).getByRole('button',{name:/^Restore /})).toHaveCount(0);
  check('Native Trash restore retained exact Markdown and sidecar bytes',JSON.stringify(pair(id))===JSON.stringify(beforeTrash));
  await page.getByRole('button',{name:'Close trash',exact:true}).click();
  const sentinel=join(out,'outside-vault-sentinel.txt');writeFileSync(sentinel,'Synthetic native clear sentinel');
  await page.getByRole('button',{name:'Clear Local GitPad+ Data',exact:true}).click();await page.getByRole('button',{name:'Cancel',exact:true}).click();
  check('Clear cancellation retained the native document',(await rpc('documents.list')).some(note=>note.id===id));
  await page.getByRole('button',{name:'Clear Local GitPad+ Data',exact:true}).click();await page.getByRole('button',{name:'Confirm permanent deletion',exact:true}).click();
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  // The restored note is closed, so no editor is not a clear-completion signal.
  await expect.poll(()=>{try{return readdirSync(join(vault,'Journal')).length;}catch(error){if(error.code==='ENOENT')return -1;throw error;}}).toBe(0);
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
  await expect.poll(async()=>{try{return (await rpc('documents.list')).length;}catch{return -1;}}).toBe(0);
  check('Explicit native clear removed notes and retained external sentinel',readdirSync(join(vault,'Journal')).length===0&&readFileSync(sentinel,'utf8')==='Synthetic native clear sentinel');
  await page.screenshot({path:join(out,'native-cleared.png')});await close();
  writeFileSync(join(out,'windows-native.json'),JSON.stringify({passed:true,sourceCommit,scope:'Exact extracted native MAUI Windows executable, actual WebView2 and Core transport; no DevHost/Vite',os:platform()+' '+release(),packagedExecutableSha256:hash(readFileSync(exe)),savedPair:source,upgrade,checks},null,2)+'\n');
}catch(error){
  if(page)await page.screenshot({path:join(out,'native-failure.png')}).catch(()=>{});
  writeFileSync(join(out,'windows-native-failure.json'),JSON.stringify({passed:false,sourceCommit,checks,error:String(error)},null,2));
  if(child?.exitCode===null)await close().catch(()=>{});
  throw error;
}
