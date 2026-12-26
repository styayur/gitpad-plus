// SPDX-License-Identifier: AGPL-3.0-only
import {test,expect} from '@playwright/test';

test('a large result list supports scrolling, resizing and replacement without creating all DOM nodes',async({page})=>{
  const notes = Array.from({length:2000},(_,index)=>({
    id:`01000000-0000-7000-8000-${String(index).padStart(12,'0')}`,
    date:'2026-01-01',title:'Result '+index,tags:[]
  }));
  await page.route('**/rpc',async route=>{
    const data=route.request().postDataJSON();
    const send = (result:unknown) => route.fulfill({json:{result,error:null,protocolVersion:1,requestId:data.requestId}});
    if (data.method==='workspace.get') return send({tabs:[],activeId:null,sequence:0});
    if (data.method==='workspace.save') return send(data.params);
    if (data.method==='documents.list' || data.method==='documents.search') return send(data.params.search==='last' ? notes.slice(-1) : notes);
    await route.continue();
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const search = page.getByRole('searchbox',{name:'Search notes'});
  await search.fill('Result');
  const rows=page.locator('nav[aria-label=Notes] .note-row');
  await expect(rows.first()).toContainText('Result 0');
  await expect.poll(()=>rows.count()).toBeLessThan(100);
  await page.locator('aside').evaluate(node=>{node.scrollTop=node.scrollHeight;});
  await expect(rows.last()).toContainText('Result 1999');
  await page.setViewportSize({width:1150,height:600});
  await expect(rows.last()).toContainText('Result 1999');
  await search.fill('last');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Result 1999');
});

test('composition keeps intermediate text out of search and marks earlier results pending',async({page})=>{
  const terms:string[]=[];
  await page.route('**/rpc',async route=>{
    const data=route.request().postDataJSON();
    if(data.method!=='documents.search')return route.continue();
    terms.push(data.params.search);
    await route.fulfill({json:{requestId:data.requestId,protocolVersion:1,error:null,
      result:[{id:'01000000-0000-7000-8000-000000000001',date:'2026-01-01',title:data.params.search,tags:[]}]}});
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const input=page.getByRole('searchbox',{name:'Search notes'});
  await input.focus();
  await input.dispatchEvent('compositionstart',{data:''});
  await input.fill('zhong');
  await expect(input).toHaveAttribute('aria-busy','true');
  await expect(page.getByText('Finish composing to search')).toBeVisible();
  await page.waitForTimeout(150);
  expect(terms).toEqual([]);
  await input.fill('中文');
  await input.dispatchEvent('compositionend',{data:'中文'});
  await expect(page.locator('nav[aria-label=Notes] .open-note').first()).toContainText('中文');
  await expect(input).toHaveAttribute('aria-busy','false');
  expect(terms).toEqual(['中文']);
});

test('a pending search cannot open an earlier result when rows move',async({page})=>{
  let release!:()=>void;
  const delayed=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/rpc',async route=>{
    const data=route.request().postDataJSON();
    if(data.method!=='documents.search')return route.continue();
    if(data.params.search==='Next')await delayed;
    await route.fulfill({json:{requestId:data.requestId,protocolVersion:1,error:null,
      result:[{id:'01000000-0000-7000-8000-000000000002',date:'2026-01-02',title:data.params.search,tags:[]}]}});
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const input=page.getByRole('searchbox',{name:'Search notes'});
  const row=page.locator('nav[aria-label=Notes] .open-note');
  await input.fill('Earlier');
  await expect(row).toContainText('Earlier');
  try {
    await input.fill('Next');
    await expect(page.getByText('Updating results…')).toBeVisible();
    await expect(row).toHaveCount(0);
  } finally { release(); }
  await expect(row).toContainText('Next');
  await expect(input).toHaveAttribute('aria-busy','false');
});
