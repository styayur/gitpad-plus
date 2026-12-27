// SPDX-License-Identifier: AGPL-3.0-only
import {monitorPair} from './writer-integrity.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

// Keep both writers mounted. Count only visibility transitions actually
// observed by Chromium. A headless run cannot prove OS lifecycle behavior.
export async function exerciseWriters({page,vault,seconds,record,errors,driver}) {
  const renderer=driver??await page.context().newCDPSession(page);
  await renderer.send('Performance.enable');
  const other=driver?null:await page.context().newPage();
  const show=driver?.show??(()=>page.bringToFront());
  const evaluate=driver?.evaluate??page.evaluate.bind(page);
  const wait=driver?.wait??page.waitForFunction.bind(page);
  await show();
  await evaluate(()=>{
    window.tabTransitions={hidden:0,visible:0};
    document.addEventListener('visibilitychange',()=>{
      window.tabTransitions[document.hidden?'hidden':'visible']++;
    });
  });
  const counters=async()=>{
    const memory=await renderer.send('Memory.getDOMCounters');
    const metrics=(await renderer.send('Performance.getMetrics')).metrics;
    const heap=metrics.find(x=>x.name==='JSHeapUsedSize')?.value;
    const doc=await evaluate(()=>({liveElements:document.querySelectorAll('*').length,...window.tabTransitions}));
    return {heap,...memory,liveElements:doc.liveElements,transitions:{hidden:doc.hidden,visible:doc.visible}};
  };
  const active=!driver&&page.locator('.ProseMirror[contenteditable=true]');
  const meta=JSON.parse(readFileSync(join(vault,'.gitpad','session.json'),'utf8'));
  const ids=[meta.activeId,meta.secondaryId];
  if(ids.some(id=>!id||!/^[a-f0-9-]{36}$/.test(id))||new Set(ids).size!==2)
    throw Error('Two fixture writers must be active');
  const readPane=p=>readFileSync(join(vault,'Journal',ids[p]+'.md'),'utf8').replaceAll('\r','').split('\n---\n').at(-1);
  const marks=p=>(readPane(p).match(/λ/g)??[]).length;
  const expected=ids.map((_,i)=>marks(i));
  const verify=monitorPair(vault),added=[0,0];
  let events=0,switches=0,hidden=0;
  const start=performance.now();
  while(performance.now()-start<seconds*1000) {
    const pane=events%2;
    if(driver)await driver.insert(pane);
    else{
      await active.nth(pane).focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('λ');
    }
    expected[pane]++;
    added[pane]++;
    if(events%12===0){
      if(driver)await driver.hide();else await other.bringToFront();
      switches++;
      await sleep(400);
      if(await evaluate(()=>document.hidden))hidden++;
      await show();
      await wait(()=>!document.hidden);
      if(driver&&hidden!==switches)throw Error('Writer tab did not become hidden');
      if(driver)await wait(n=>window.tabTransitions.visible>=n,switches);
    }
    await wait(()=>document.querySelector('.local-state')?.dataset.state==='Saved'&&
      document.querySelector('.secondary-pane [role=status]')?.textContent==='Local: Saved');
    if (errors.length||marks(0)!==expected[0]||marks(1)!==expected[1])
      throw Error('Persisted edits or error state diverged at '+events);
    const verified=verify(added);
    const sample=await counters();
    events++;
    record({kind:'writer-soak',events,pane,seconds:(performance.now()-start)/1000,switches,hidden,verified,...sample});
    await sleep(4000);
  }
  const elapsed=(performance.now()-start)/1000;
  await other?.close();
  await renderer.send('HeapProfiler.collectGarbage');
  record({kind:'collected',events,...await counters()});
  if(driver)await driver.close();else await renderer.detach();
  return {seconds:elapsed,events,expected,switches,hidden};
}
