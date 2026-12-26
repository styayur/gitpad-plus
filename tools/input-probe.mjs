// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const distribution = values => {
  const sorted = [...values].sort((a,b)=>a-b);
  const q = fraction => sorted[Math.ceil(fraction*sorted.length)-1];
  return {n:values.length, p50:q(.5), p95:q(.95), p99:q(.99), max:q(1)};
};

export async function measureInput({page,scenario,count,record,vault,start,errors,stats = {}}) {
  const latency = [];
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
  const flush = performance.now();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(()=>document.querySelector('.local-state')?.dataset.state==='Saved' &&
    (!document.querySelector('.secondary-pane')||document.querySelector('.secondary-pane [role=status]')?.textContent==='Local: Saved'));
  record({saveShortcutToSavedMs:performance.now()-flush});
  let written=0;
  for (const [file, text] of original) {
    const occurrences = s => s.split('\n---\n').at(-1).split('q').length-1;
    const current=readFileSync(join(vault,'Journal',file),'utf8').replaceAll('\r','');
    written+=occurrences(current)-occurrences(text.replaceAll('\r',''));
  }
  if (written!==count || errors.length) throw Error(JSON.stringify({written,count,errors}));
  return {startupCalls,written,latency};
}
