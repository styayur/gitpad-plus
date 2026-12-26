// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type APIRequestContext } from '@playwright/test';

const fixtureDate=()=>{const date=new Date();return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');};
async function call(request:APIRequestContext,method:string,params:unknown={}) {
  const response=await request.post('/rpc',{data:{protocolVersion:1,requestId:crypto.randomUUID(),method,params}});
  expect(response.ok()).toBe(true);const json=await response.json();expect(json.error).toBeNull();return json.result;
}
test.beforeEach(async({request})=>{
  await call(request,'documents.dirty',false);const preview=await call(request,'app.previewClear');
  await call(request,'app.clearLocalData',{confirmation:preview.confirmation});
});

test('settings traps keyboard focus, nested confirmation cancels, Escape returns to its trigger',async({page})=>{
  await page.goto('/');const trigger=page.getByRole('button',{name:'Settings',exact:true});await trigger.click();
  const settings=page.getByRole('dialog',{name:'Settings',exact:true});await expect(settings).toBeVisible();
  for(let i=0;i<14;i++){await page.keyboard.press('Tab');expect(await settings.evaluate(node=>node.contains(document.activeElement))).toBe(true);}
  await settings.getByRole('button',{name:'Clear Local GitPad+ Data',exact:true}).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);await expect(settings).toBeVisible();
  await expect(settings.getByRole('button',{name:'Clear Local GitPad+ Data',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(settings).toHaveCount(0);await expect(trigger).toBeFocused();
});

test('calendar keyboard crosses month boundaries and selects the focused day',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'Today',exact:true}).click();
  const selected=page.locator('.calendar button[aria-pressed=true]');const value=await selected.getAttribute('data-date');
  const date=new Date(value!+'T12:00:00');date.setDate(1);date.setMonth(date.getMonth()+1);date.setDate(0);
  const iso=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  await page.getByRole('button',{name:iso(date),exact:true}).focus();await page.keyboard.press('ArrowRight');date.setDate(date.getDate()+1);
  const next=page.getByRole('button',{name:iso(date),exact:true});await expect(next).toBeFocused();
  await page.keyboard.press('Enter');await expect(next).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('ArrowDown');date.setDate(date.getDate()+7);await expect(page.getByRole('button',{name:iso(date),exact:true})).toBeFocused();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('HybridWebViewMessageReceived',{detail:{message:JSON.stringify({type:'native-date',date:'2026-02-10'})}})));
  await expect(page.getByRole('button',{name:'2026-02-10',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('tabs and note action menu remain keyboard accessible',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'New note',exact:true}).click();await expect(page.locator('.ProseMirror')).toBeVisible();
  await page.getByRole('button',{name:'New note',exact:true}).click();await expect(page.getByRole('tab')).toHaveCount(2);
  await page.getByRole('tab',{selected:true}).focus();await page.keyboard.press('Home');await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected','true');
  const menu=page.getByLabel('Note actions',{exact:true});await menu.focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('button',{name:'Source peek',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Source peek',exact:true})).toBeHidden();await expect(menu).toBeFocused();
});

test('plugin controls wait for the native operation before accepting another change',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'Settings',exact:true}).click();
  let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/rpc',async route=>{
    if(route.request().postDataJSON()?.method==='plugins.deactivate'){const response=await route.fetch();await held;await route.fulfill({response});}
    else await route.continue();
  });
  const toolbar=page.getByLabel('Official toolbar',{exact:true});await toolbar.uncheck();
  try{
    await expect(toolbar).toBeDisabled();await expect(page.getByLabel('Calendar statistics',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save settings',exact:true})).toBeDisabled();
    for(const name of ['Theme','Markdown Peek','Native word selection'])await expect(page.getByLabel(name,{exact:true})).toBeDisabled();
  }finally{release();}
  await expect(toolbar).toBeEnabled();
  for(const name of ['Theme','Markdown Peek','Native word selection'])await expect(page.getByLabel(name,{exact:true})).toBeEnabled();
  await toolbar.check();await expect(toolbar).toBeEnabled();
  await page.getByRole('button',{name:'Save settings',exact:true}).click();await expect(page.getByRole('dialog',{name:'Settings',exact:true})).toHaveCount(0);
  await page.reload();await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(page.getByLabel('Official toolbar',{exact:true})).toBeChecked();
});

test('editor, toolbar and status fit desktop and narrow desktop viewports',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'New note',exact:true}).click();await expect(page.locator('.ProseMirror')).toBeVisible();
  await page.locator('.ProseMirror').fill('A page with 中文 and a long line that should wrap at every writing width.');
  for(const [width,height]of [[1920,1080],[1440,960],[1366,768],[1280,720],[1000,720],[960,720],[800,720],[761,850]]){
    await page.setViewportSize({width,height});
    const rect=await page.locator('.editor-pane').boundingBox();expect(rect,`${width}x${height}`).not.toBeNull();expect(rect!.height).toBeGreaterThan(80);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await expect(page.getByRole('textbox',{name:'Note title',exact:true})).toBeVisible();
    const toolbar=await page.getByRole('toolbar',{name:'Formatting'}).boundingBox();
    expect(toolbar!.y+toolbar!.height).toBeLessThanOrEqual(rect!.y+1);
    await expect(page.locator('footer [role=status]')).toBeVisible();
  }
});

test('mobile dual panes stay editable and keyboard-safe on narrow and short screens',async({page,request},testInfo)=>{
  const now=new Date(),date=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const first=await call(request,'documents.create',{date,title:'Primary narrow page'}),second=await call(request,'documents.create',{date,title:'Secondary narrow page'});
  await page.setViewportSize({width:320,height:640});
  await page.goto('/');await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.locator('.open-note').filter({hasText:'Primary narrow page'}).click();
  await page.getByLabel('Note actions',{exact:true}).click();await page.getByRole('combobox',{name:'Open beside in menu',exact:true}).selectOption(second.header.id);
  await page.getByRole('button',{name:'First document',exact:true}).click();
  await expect(page.locator('.ProseMirror')).toHaveCount(2);
  for(const [width,height]of [[320,640],[393,430]]){
    await page.setViewportSize({width,height});
    const visible=page.locator('.mobile-editor-slot:not([hidden])');
    expect((await visible.locator('.editor-pane').boundingBox())!.height).toBeGreaterThanOrEqual(120);
    for(const [pane,label,title]of [['First document','Primary','Primary narrow page'],['Second document','Secondary','Secondary narrow page']] as const){
      await page.getByRole('button',{name:pane,exact:true}).click();
      await expect(page.getByRole('textbox',{name:'Note title',exact:true})).toHaveValue(title);
      await expect(visible.locator('.ProseMirror')).toBeVisible();
      await visible.locator('.ProseMirror').fill(`${label} ${width}`);
    }
    await page.keyboard.press('Control+s');
    await expect.poll(async()=>(await call(request,'documents.load',{id:second.header.id})).body).toContain(`Secondary ${width}`);
    await expect.poll(async()=>(await call(request,'documents.load',{id:first.header.id})).body).toContain(`Primary ${width}`);
    await expect(page.getByRole('navigation',{name:'Primary'})).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`mobile-dual-${width}-${height}.png`)});
  }
});

test('explicit themes, system theme and forced colors keep writing surfaces legible',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'New note',exact:true}).click();await expect(page.locator('.ProseMirror')).toBeVisible();
  await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption('dark');await page.getByRole('button',{name:'Save settings'}).click();
  await expect(page.getByRole('dialog',{name:'Settings',exact:true})).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  const dark=await page.locator('main').evaluate(node=>({background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color}));expect(dark.background).not.toBe(dark.color);
  await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.emulateMedia({forcedColors:'active'});await expect(page.locator('main')).toHaveCSS('background-color','rgb(255, 255, 255)');await expect(page.locator('main')).toHaveCSS('color','rgb(0, 0, 0)');
  await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(page.getByRole('dialog',{name:'Settings',exact:true})).toBeVisible();await page.keyboard.press('Escape');
  await page.emulateMedia({forcedColors:'none',colorScheme:'light'});await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption('system');await page.getByRole('button',{name:'Save settings'}).click();
  const light=await page.locator('main').evaluate(node=>getComputedStyle(node).backgroundColor);await page.emulateMedia({colorScheme:'dark'});expect(await page.locator('main').evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe(light);
});

test('native appearance notifications preserve content and choose readable accent ink',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'New note',exact:true}).click();await expect(page.locator('.ProseMirror')).toBeVisible();await page.locator('.ProseMirror').fill('Keep my writing.');
  for(const accent of ['#ffeecc','#102030']){
    await page.evaluate(accent=>window.dispatchEvent(new CustomEvent('HybridWebViewMessageReceived',{detail:{message:JSON.stringify({type:'appearance',accent,highContrast:false})}})),accent);
    await expect(page.locator('.ProseMirror')).toHaveText('Keep my writing.');
    expect(await page.locator('html').evaluate(node=>getComputedStyle(node).getPropertyValue('--system-accent-ink').trim())).toBe(accent==='#ffeecc'?'#000000':'#ffffff');
  }
});

test('writing chrome stays reachable at 100, 125, 150 and 200 percent render scale',async({browser},testInfo)=>{
  test.setTimeout(150_000);
  for(const scale of [1,1.25,1.5,2]){
    const context=await browser.newContext({viewport:{width:Math.floor(1920/scale),height:Math.floor(1080/scale)},deviceScaleFactor:scale});
    const page=await context.newPage();await page.goto('/');await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
    const openCount=await page.getByRole('tab').count();await page.getByRole('button',{name:'New note',exact:true}).click();
    await expect(page.getByRole('tab')).toHaveCount(openCount+1);await expect(page.locator('.ProseMirror')).toBeVisible();
    await page.getByRole('textbox',{name:'Note title',exact:true}).fill('A day, clearly remembered');
    const rect=await page.locator('.editor-pane').boundingBox();expect(rect!.height).toBeGreaterThan(160);
    await expect(page.getByRole('button',{name:'Save',exact:true})).toBeInViewport();await expect(page.getByLabel('Note actions',{exact:true})).toBeInViewport();
    await page.getByRole('button',{name:'Save',exact:true}).click();await expect(page.locator('footer [role=status]')).toHaveText('Local: Saved');
    await page.screenshot({path:testInfo.outputPath(`render-scale-${scale}.png`)});await context.close();
  }
});


test('mobile zero-scroll workspace keeps month calendar, day list and docked commands reachable',async({page,request})=>{
  await page.setViewportSize({width:320,height:640});
  const note=await call(request,'documents.create',{date:fixtureDate(),title:'A long mobile journal title that must yield to its actions'});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const calendarPage=page.locator('.calendar-page');
  await expect(calendarPage).toBeVisible();
  expect(await calendarPage.locator('.calendar button').count()).toBeGreaterThanOrEqual(28);
  expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
  await page.getByRole('button',{name:'Notes',exact:true}).click();
  await page.locator('nav[aria-label=Notes] button').filter({hasText:note.header.title}).click();
  const title=page.getByRole('textbox',{name:'Note title',exact:true});
  await expect(title).toHaveValue(note.header.title);
  await expect(page.locator('.app-header')).toHaveCount(0);
  await expect(page.locator('footer')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Save',exact:true})).toBeVisible();
  await expect(page.getByLabel('Note actions',{exact:true})).toBeVisible();
  const toolbar=page.getByRole('toolbar',{name:'Formatting'});
  await expect(toolbar).toBeVisible();
  for(const category of ['Text','Block','Insert','View'])await expect(toolbar.getByRole('button',{name:category+' commands'})).toBeVisible();
  await toolbar.getByRole('button',{name:'Insert commands'}).click();
  const panel=page.locator('.command-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button',{name:'Image',exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'Close command panel'}).click();
  await expect(panel).toHaveCount(0);
  for(const height of [640,430,640]){
    await page.setViewportSize({width:320,height});
    const metrics=await page.evaluate(()=>{
      const dock=document.querySelector('.mobile-command-dock')!.getBoundingClientRect();
      const nav=document.querySelector('.mobile-nav')!.getBoundingClientRect();
      const body=document.querySelector('.mobile-body')!.getBoundingClientRect();
      return {dockBottom:dock.bottom,navTop:nav.top,navBottom:nav.bottom,bodyHeight:body.height,viewport:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth};
    });
    expect(metrics.navBottom).toBeCloseTo(metrics.viewport,0);
    expect(metrics.dockBottom).toBeLessThanOrEqual(metrics.navTop+1);
    expect(metrics.bodyHeight).toBeGreaterThan(120);
    expect(metrics.overflow).toBe(false);
  }
  await page.screenshot({path:'artifacts/ui-alpha3-mobile-320.png'});
});

test('mobile more page exposes settings and calendar returns to writing',async({page,request})=>{
  await page.setViewportSize({width:320,height:640});
  const note=await call(request,'documents.create',{date:fixtureDate(),title:'Mobile navigation'});
  await page.goto('/');
  await page.getByRole('button',{name:'More',exact:true}).click();
  await expect(page.locator('.more-page')).toBeVisible();
  await page.getByRole('button',{name:'Settings, plugins and appearance'}).click();
  await expect(page.getByRole('dialog',{name:'Settings',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog',{name:'Settings',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Calendar',exact:true}).click();
  await expect(page.locator('.calendar-page')).toBeVisible();
  await page.getByRole('button',{name:'Notes',exact:true}).click();
  await expect(page.locator('nav[aria-label=Notes] button').filter({hasText:note.header.title})).toBeVisible();
  await page.locator('nav[aria-label=Notes] button').filter({hasText:note.header.title}).click();
  await expect(page.getByRole('textbox',{name:'Note title',exact:true})).toHaveValue(note.header.title);
});

test('mobile dual-document panes switch between first and second notes',async({page,request})=>{
  await page.setViewportSize({width:393,height:700});
  const first=await call(request,'documents.create',{date:fixtureDate(),title:'First mobile note'});
  const second=await call(request,'documents.create',{date:fixtureDate(),title:'Second mobile note'});
  await page.goto('/');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.locator('nav[aria-label=Notes] button').filter({hasText:first.header.title}).click();
  await page.getByLabel('Note actions',{exact:true}).click();
  await page.getByRole('combobox',{name:'Open beside in menu',exact:true}).selectOption(second.header.id);
  const title=page.getByRole('textbox',{name:'Note title',exact:true});
  await expect(page.locator('.mobile-editor-slot .ProseMirror')).toHaveCount(2);
  await expect(page.getByRole('button',{name:'Second document',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(title).toHaveValue(second.header.title);
  await page.getByRole('button',{name:'First document',exact:true}).click();
  await expect(title).toHaveValue(first.header.title);
  await page.getByRole('button',{name:'Second document',exact:true}).click();
  await page.getByRole('button',{name:'Close second pane',exact:true}).click();
  await expect(page.locator('.mobile-editor-slot .ProseMirror')).toHaveCount(1);
  await expect(page.getByRole('button',{name:'First document',exact:true})).toHaveCount(0);
});


test('trash and undo retain the original document identity',async({page,request})=>{
  const note=await call(request,'documents.create',{date:fixtureDate(),title:'Recycle fixture'});
  await page.goto('/');
  const row=page.locator('.note-row').filter({hasText:'Recycle fixture'});
  await row.locator('.recycle-note').focus();
  await row.locator('.recycle-note').press('Enter');
  await expect(row).toHaveCount(0);
  const retained=await call(request,'documents.trash');
  expect(retained.map((item:{id:string})=>item.id)).toContain(note.header.id);
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  await expect(page.locator('.note-row').filter({hasText:'Recycle fixture'})).toBeVisible();
  expect(await call(request,'documents.load',{id:note.header.id})).toEqual(note);
});

test('mobile swipe reveals trash while vertical movement and short drags preserve the note',async({page,request})=>{
  await page.setViewportSize({width:393,height:700});
  await call(request,'documents.create',{date:fixtureDate(),title:'Swipe fixture'});
  await page.goto('/');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  const row=page.locator('.note-row').filter({hasText:'Swipe fixture'});
  for(const end of [{x:290,y:210},{x:280,y:110},{x:200,y:110}]){
    await row.dispatchEvent('pointerdown',{pointerType:'touch',clientX:300,clientY:110});
    await row.dispatchEvent('pointermove',{pointerType:'touch',clientX:end.x,clientY:end.y});
    await row.dispatchEvent('pointerup',{pointerType:'touch'});
    await expect(row).toBeVisible();
    expect(await call(request,'documents.trash')).toHaveLength(0);
  }
  await expect(row.locator('.open-note')).toHaveCSS('transform','matrix(1, 0, 0, 1, -88, 0)');
  await row.locator('.recycle-note').click();
  await expect(row).toHaveCount(0);
});

test('verifying a large index keeps mobile journal controls reachable',async({page})=>{
  await page.setViewportSize({width:320,height:640});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const sendIndex = (state:string)=>page.evaluate(state=>window.dispatchEvent(
    new CustomEvent('HybridWebViewMessageReceived',{detail:{message:JSON.stringify({
      type:'index-state',state,count:512,total:100000,changed:false
    })}})),state);
  await sendIndex('checking');
  await expect(page.getByRole('status').filter({hasText:'Verifying index'})).toContainText('512/100000');
  await page.getByRole('button',{name:'Notes',exact:true}).click();
  await expect(page.getByRole('button',{name:'‹ Month'})).toBeVisible();
  await page.getByRole('button',{name:'More',exact:true}).click();
  await expect(page.getByRole('button',{name:'Settings, plugins and appearance',exact:true})).toBeVisible();
  await sendIndex('ready');
  await expect(page.getByText(/Verifying index/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
});

test('phone layout exposes actual save state and the second writer can save from its toolbar',async({page,request})=>{
  await page.setViewportSize({width:320,height:716});
  const a=await call(request,'documents.create',{date:fixtureDate(),title:'First mobile'});
  const b=await call(request,'documents.create',{date:fixtureDate(),title:'Second mobile'});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-workspace-ready','true');
  const day=await page.locator('.calendar button').first().boundingBox();
  expect(day!.width).toBeGreaterThanOrEqual(44);
  expect(day!.height).toBeGreaterThanOrEqual(44);
  await page.getByRole('button',{name:'Notes',exact:true}).click();
  await page.locator('.open-note').filter({hasText:a.header.title}).click();
  await expect(page.locator('.mobile-save-state')).toHaveAttribute('aria-label','Local: Saved · Git: NotConfigured');
  await page.getByLabel('Note actions',{exact:true}).click();
  await page.getByLabel('Open beside in menu',{exact:true}).selectOption(b.header.id);
  const active=page.locator('.mobile-editor-slot:not([hidden]) .ProseMirror');
  await active.click();
  await page.keyboard.insertText('Second writer 中文 👋');
  const save=page.getByRole('button',{name:'Save second pane',exact:true});
  await save.click();
  await expect(page.locator('.mobile-save-state')).toHaveAttribute('data-state','Saved');
  expect((await call(request,'documents.load',{id:b.header.id})).body).toContain('Second writer 中文 👋');
  expect((await call(request,'documents.load',{id:a.header.id})).body).not.toContain('Second writer');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('resizing a live writer keeps the edited pane and its pending Markdown',async({page,request})=>{
  await page.setViewportSize({width:1440,height:800});
  const b=await call(request,'documents.create',{date:fixtureDate(),title:'Side writer'});
  await page.goto('/');
  await page.getByRole('button',{name:'New note',exact:true}).click();
  const primary=page.locator('.primary-pane .ProseMirror');
  await primary.click();
  const first=await page.getByRole('tab',{selected:true}).getAttribute('title');
  await page.keyboard.insertText('First 调整窗口');
  const active=page.locator('.mobile-editor-slot:not([hidden]) .ProseMirror');
  await page.setViewportSize({width:660,height:680});
  await expect(active).toHaveText('First 调整窗口');
  await page.setViewportSize({width:1440,height:800});
  await expect(primary).toHaveText('First 调整窗口');
  await page.getByRole('combobox',{name:'Open beside',exact:true}).selectOption(b.header.id);
  const other=page.locator('.secondary-pane .ProseMirror');
  await other.click();
  await page.keyboard.insertText('Second ✨');
  await page.setViewportSize({width:660,height:680});
  await expect(active).toHaveText('Second ✨');
  await page.getByRole('button',{name:'Save second pane',exact:true}).click();
  await expect(page.locator('.mobile-save-state')).toHaveAttribute('data-state','Saved');
  await page.setViewportSize({width:1440,height:800});
  await expect(other).toHaveText('Second ✨');
  await expect(primary).toHaveText('First 调整窗口');
  expect((await call(request,'documents.load',{id:first})).body).toContain('First 调整窗口');
  expect((await call(request,'documents.load',{id:b.header.id})).body).toContain('Second ✨');
});
