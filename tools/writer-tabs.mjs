// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync,realpathSync} from 'node:fs';
import {resolve,sep,extname} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

// Playwright-managed pages emulate focus even behind another tab. Create an
// independent browser context in our disposable Chromium process. No debugging
// port, external origins or profile are used. Only the app tab receives RPC.
export async function writerTabs({browser,root,origin,bridge,errors}) {
  const control=await browser.newBrowserCDPSession();
  const context=await control.send('Target.createBrowserContext',{disposeOnDetach:true});
  const create=()=>control.send('Target.createTarget',{...context,url:'about:blank'});
  const other=await create(),app=await create();
  const {sessionId}=await control.send('Target.attachToTarget',app);
  const pending=new Map();
  let seq=0;
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Browser timeout '+method));},30000);
    pending.set(id,reply=>{
      clearTimeout(timer);
      pending.delete(id);
      if(reply.error)reject(Error(reply.error.message));
      else resolve(reply.result);
    });
    const message=JSON.stringify({id,method,params});
    control.send('Target.sendMessageToTarget',{sessionId,message}).catch(error=>pending.get(id)?.({error}));
  });
  const types={'.html':'text/html','.css':'text/css','.js':'text/javascript',
    '.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.svg':'image/svg+xml','.png':'image/png'};
  const shim="window.HybridWebView={SendRawMessage(body){fetch('/rpc',{method:'POST',body}).then(r=>r.text()).then(message=>window.dispatchEvent(new CustomEvent('HybridWebViewMessageReceived',{detail:{message}})))}};";
  const base=realpathSync(root);
  const intercept=async({requestId,request})=>{
    const url=new URL(request.url);
    const block=()=>send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    const reply=(type,body)=>send('Fetch.fulfillRequest',{requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:type}],body:Buffer.from(body).toString('base64')});
    if(url.origin!==origin)return block();
    if(request.method==='POST'&&url.pathname==='/rpc')
      return reply('application/json',await bridge(request.postData));
    if(request.method!=='GET')return block();
    if(url.pathname==='/HybridWebView.js')return reply(types['.js'],shim);
    const path=url.pathname==='/'?'/index.html':url.pathname;
    if(path!=='/index.html'&&!/^\/assets\/[A-Za-z0-9._-]+$/.test(path))return block();
    const file=realpathSync(resolve(base,'.'+path));
    if(!file.startsWith(base+sep)||!types[extname(file)])return block();
    return reply(types[extname(file)],readFileSync(file));
  };
  control.on('Target.receivedMessageFromTarget',event=>{
    if(event.sessionId!==sessionId)return;
    const msg=JSON.parse(event.message);
    if(msg.id)pending.get(msg.id)?.(msg);
    if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text);
    if(msg.method==='Fetch.requestPaused')void intercept(msg.params).catch(e=>errors.push(e.message));
  });
  const evaluate=async(fn,value)=>{
    const response=await send('Runtime.evaluate',{expression:'('+fn.toString()+')('+JSON.stringify(value)+')',returnByValue:true});
    if(response.exceptionDetails)throw Error(response.exceptionDetails.text);
    return response.result.value;
  };
  const wait=async(fn,value)=>{
    const end=performance.now()+30000;
    while(!await evaluate(fn,value)){
      if(errors.length||performance.now()>end)throw Error('Writer condition failed '+fn+' '+errors.join(','));
      await sleep(60);
    }
  };
  const activate=target=>control.send('Target.activateTarget',target);
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await send('Fetch.enable');
  await activate(app);
  await send('Page.navigate',{url:origin});
  await wait(()=>document.documentElement?.dataset.workspaceReady==='true'&&
    document.querySelectorAll('.ProseMirror[contenteditable=true]').length===2&&
    document.querySelector('.local-state')?.dataset.state==='Saved'&&
    document.querySelector('.secondary-pane [role=status]')?.textContent==='Local: Saved');
  return {send,evaluate,wait,hide:()=>activate(other),show:()=>activate(app),
    async insert(pane){
      await evaluate(index=>{
        const editor=document.querySelectorAll('.ProseMirror[contenteditable=true]')[index];
        editor.focus();
        getSelection().collapse(editor.querySelector('p'),0);
      },pane);
      await send('Input.insertText',{text:'λ'});
    },
    close:()=>control.send('Target.disposeBrowserContext',context)};
}
