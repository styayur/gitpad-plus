// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

// Keep both writers mounted. Count only visibility transitions actually
// observed by Chromium. A headless run cannot prove OS lifecycle behavior.
export async function exerciseWriters({page,vault,seconds,record,errors}) {
  const renderer=await page.context().newCDPSession(page);
  await renderer.send('Performance.enable');
  const other=await page.context().newPage();
  await page.bringToFront();
  const active=page.locator('.ProseMirror[contenteditable=true]');
  const meta=JSON.parse(readFileSync(join(vault,'.gitpad','session.json'),'utf8'));
  const ids=[meta.activeId,meta.secondaryId];
  if(ids.some(id=>!id||!/^[a-f0-9-]{36}$/.test(id))||new Set(ids).size!==2)
    throw Error('Two fixture writers must be active');
  const readPane=p=>readFileSync(join(vault,'Journal',ids[p]+'.md'),'utf8').replaceAll('\r','').split('\n---\n').at(-1);
  const marks=p=>(readPane(p).match(/λ/g)??[]).length;
  const expected=ids.map((_,i)=>marks(i));
  let events=0,switches=0,hidden=0;
  const start=performance.now();
  while(performance.now()-start<seconds*1000) {
    const pane=events%2;
    const writer=active.nth(pane);
    await writer.focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('λ');
    expected[pane]++;
    if(events%12===0){
      await other.bringToFront();
      switches++;
      await sleep(400);
      if(await page.evaluate(()=>document.hidden))hidden++;
      await page.bringToFront();
      await page.waitForFunction(()=>!document.hidden);
    }
    await page.waitForFunction(()=>document.querySelector('.local-state')?.dataset.state==='Saved'&&
      document.querySelector('.secondary-pane [role=status]')?.textContent==='Local: Saved');
    if (errors.length||marks(0)!==expected[0]||marks(1)!==expected[1])
      throw Error('Persisted edits or error state diverged at '+events);
    const memory=await renderer.send('Memory.getDOMCounters');
    const metrics=(await renderer.send('Performance.getMetrics')).metrics;
    const heap=metrics.find(x=>x.name==='JSHeapUsedSize')?.value;
    events++;
    record({kind:'writer-soak',events,pane,seconds:(performance.now()-start)/1000,switches,hidden,heap,...memory});
    await sleep(4000);
  }
  await other.close();
  await renderer.detach();
  return {seconds:(performance.now()-start)/1000,events,expected,switches,hidden};
}
