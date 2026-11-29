import {test as base,expect,chromium} from '@playwright/test';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const test=base.extend({vault:async({},use)=>{
  const profile=await mkdtemp(join(tmpdir(),'chatvault-test-'));
  const extension=resolve('dist');
  const context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
  try {
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
    const id=new URL(worker.url()).host;
    const popup=await context.newPage();await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.locator('#badge')).not.toHaveText('Загрузка');
    await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_SAVE_SETTINGS',settings:{enabled:false,autoDownload:false,theme:'dark'}}));
    await use({context,id,popup});
  } finally {await context.close();await rm(profile,{recursive:true,force:true});}
}});
async function seed(page,size=0) {
  return page.evaluate(async size=>{
    const {putOne,STORE}=await import('./db.js');
    const raw={title:'Одинаковое имя 😀',current_node:'m',mapping:{m:{parent:null,message:{author:{role:'user'},content:{parts:['Привет 😀'+('x'.repeat(size))]}}}}};
    const snapshot={id:'legacy',createdAt:'2026-11-01T10:00:00.000Z',status:'partial',entries:[{chatId:'A',hash:'h'},{chatId:'B',hash:'h'}],discovered:3,added:2,changed:0,unchanged:0,missingAttachments:0,errors:['Fixture partial']};
    await putOne(STORE.snapshots,snapshot);
    for(const chatId of ['A','B'])await putOne(STORE.revisions,{key:chatId+':h',chatId,hash:'h',raw});
  },size);
}
async function exportPage(vault) {
  const ready=vault.context.waitForEvent('page');await vault.popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_EXPORT',snapshotId:'legacy'}));
  const page=await ready;await page.waitForLoadState();return page;
}
async function picker(page,mode='success') {
  await page.evaluate(async mode=>{
    const root=await navigator.storage.getDirectory(),handle=await root.getFileHandle('export-test.zip',{create:true});
    const w=await handle.createWritable();await w.write('previous file');await w.close();
    window.pickerCalls=0;window.abortCalls=0;window.activated=false;
    window.showSaveFilePicker=async()=>{
      window.pickerCalls++;window.activated=navigator.userActivation.isActive;
      if(mode==='picker-cancel')throw new DOMException('cancelled','AbortError');
      return {async createWritable(){
        const stream=await handle.createWritable();
        return {
          async write(b){if(mode==='disk-error')throw Error('synthetic disk full');if(mode==='slow')await new Promise(r=>setTimeout(r,20));await stream.write(b);},
          close:()=>stream.close(),async abort(reason){window.abortCalls++;await stream.abort(reason);}
        };
      }};
    };
  },mode);
}
async function fileText(page) {
  return page.evaluate(async()=>{const root=await navigator.storage.getDirectory();return (await (await root.getFileHandle('export-test.zip')).getFile()).text();});
}

test('whole extension: settings, diagnostics, collector, deduplication, verification, logs, popup and export tab',async({vault})=>{
  const {popup,context,id}=vault;
  const errors=[];popup.on('pageerror',e=>errors.push(e.message));
  await popup.locator('[data-view=settings]').click();
  await popup.locator('#themeLight').check();
  await expect(popup.locator('html')).toHaveAttribute('data-theme','light');
  await popup.locator('#startDate').fill('2026-12-05');await popup.locator('#startDate').dispatchEvent('change');
  await expect(popup.locator('#settingsMessage')).toHaveText('Настройки сохранены');
  await popup.reload();await expect(popup.locator('html')).toHaveAttribute('data-theme','light');
  await popup.locator('[data-view=settings]').click();await expect(popup.locator('#startDate')).toHaveValue('2026-12-05');
  await popup.locator('[data-view=journal]').click();await popup.locator('#diagnose').click();
  await expect(popup.locator('#diagnosticResult')).toContainText('Откройте chatgpt.com');
  const requests=[];
  await context.route('https://chatgpt.com/**',async route=>{
    const url=new URL(route.request().url());requests.push(url.pathname);
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local ChatGPT fixture</title><nav><a href="/g/g-p-test/project">Project</a></nav>'});
    if(url.pathname==='/api/auth/session')return route.fulfill({json:{accessToken:'fixture-token'}});
    if(url.pathname.includes('/gizmos/'))return route.fulfill({json:{items:[{id:'A',title:'Same'}]}});
    if(url.pathname==='/backend-api/conversations')return route.fulfill({json:{items:[{id:'A'},{id:'B'}],total:2}});
    if(url.pathname.startsWith('/backend-api/conversation/'))return route.fulfill({json:{title:'Same',mapping:{m:{parent:null,message:{author:{role:'user'},content:{parts:['Fixture 😀']}}}},current_node:'m'}});
    throw Error('Unexpected test request '+url.pathname);
  });
  const chat=await context.newPage();await chat.goto('https://chatgpt.com/');
  await popup.locator('#diagnose').click();await expect(popup.locator('#diagnosticCode')).toHaveText('COLLECTOR_READY');
  const state=()=>popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_GET_STATUS'}));
  for(let run=0;run<2;run++){
    const result=await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_BACKUP_NOW'}));expect(result.ok).toBe(true);
    await expect.poll(async()=>(await state()).state.status,{timeout:20000}).toBe('complete');
  }
  const status=await state();expect(status.snapshotCount).toBe(2);expect(status.snapshot.unchanged).toBe(2);expect(status.snapshot.entries).toHaveLength(2);
  expect(await popup.evaluate(async()=>{const {readAll,STORE}=await import('./db.js');return (await readAll(STORE.revisions)).length;})).toBe(2);
  await popup.locator('#verifyLocal').click();await expect(popup.locator('#verificationResult')).toContainText('Локальная целостность подтверждена');
  const report=await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_GET_REPORT'}));expect(report.report).toContain('Version: 0.2.2');expect(report.report).not.toContain('fixture-token');
  await popup.locator('[data-view=home]').click();await popup.reload();await expect(popup.locator('#count')).toHaveText('2');
  const tabs=context.waitForEvent('page');await popup.locator('#download').click();const exportTab=await tabs;
  await expect(exportTab.locator('#save')).toBeEnabled();expect(exportTab.url()).toBe(`chrome-extension://${id}/export.html`);
  const before=requests.length;await picker(exportTab);await exportTab.locator('#save').click();
  await expect(exportTab.locator('#status')).toContainText('ZIP сохранён');expect(requests.length).toBe(before);
  expect(await exportTab.evaluate(()=>window.activated)).toBe(true);
  expect(errors).toEqual([]);
  await mkdir('test-results',{recursive:true});await popup.screenshot({path:'test-results/popup.png'});await exportTab.screenshot({path:'test-results/export.png'});
});

test('old partial snapshots: real stream, duplicate titles, activation, disk failure, cancellation and retry',async({vault})=>{
  await seed(vault.popup,200000);const page=await exportPage(vault);await expect(page.locator('#save')).toBeEnabled();
  for(const mode of ['picker-cancel','disk-error','slow','success']) {
    await picker(page,mode);await page.locator('#save').click();
    if(mode==='slow'){await page.locator('#cancel').click();}
    if(mode==='success'){
      await expect(page.locator('#status')).toContainText('ZIP сохранён');
      expect(await page.evaluate(()=>window.activated)).toBe(true);
      const archive=await page.evaluate(async()=>{
        const root=await navigator.storage.getDirectory();const f=await (await root.getFileHandle('export-test.zip')).getFile();return Array.from(new Uint8Array(await f.arrayBuffer()));
      });
      await mkdir('test-results',{recursive:true});await writeFile('test-results/browser-export.zip',Buffer.from(archive));
    }else{
      await expect(page.locator('#status')).toContainText(mode==='disk-error'?'synthetic disk full':'отменён');
      expect(await fileText(page)).toBe('previous file');
      if(mode==='disk-error')expect(await page.evaluate(()=>window.abortCalls)).toBe(1);
    }
    await expect(page.locator('#save')).toBeEnabled();
    expect(await page.evaluate(async()=>{const {readOne,STORE}=await import('./db.js');return (await readOne(STORE.snapshots,'legacy')).entries.length;})).toBe(2);
  }
  expect(await page.evaluate(async()=>(await indexedDB.databases()).some(x=>x.name==='chatvault-zip64-temporary'))).toBe(false);
});

test('concurrent tabs, missing revisions and unsupported save API keep vault data',async({vault})=>{
  await seed(vault.popup);const page=await exportPage(vault);await expect(page.locator('#save')).toBeEnabled();await picker(page);
  await vault.popup.evaluate(()=>{window.releaseExportLock=undefined;void navigator.locks.request('chatvault-export',()=>new Promise(resolve=>window.releaseExportLock=resolve));});
  await expect.poll(()=>vault.popup.evaluate(async()=>(await navigator.locks.query()).held.length)).toBe(1);
  await page.locator('#save').click();await expect(page.locator('#status')).toContainText('другой вкладке');
  await vault.popup.evaluate(()=>window.releaseExportLock());
  await vault.popup.evaluate(async()=>{const {openVault,STORE}=await import('./db.js');const db=await openVault();await new Promise((resolve,reject)=>{const t=db.transaction(STORE.revisions,'readwrite');t.objectStore(STORE.revisions).delete('A:h');t.oncomplete=resolve;t.onabort=reject;});db.close();});
  await page.locator('#save').click();await expect(page.locator('#status')).toContainText('ревизия');expect(await fileText(page)).toBe('previous file');
  const noAPI=await vault.context.newPage();await noAPI.addInitScript(()=>{window.showSaveFilePicker=undefined;});await noAPI.goto(`chrome-extension://${vault.id}/export.html?snapshot=legacy`);
  await expect(noAPI.locator('#status')).toContainText('не предоставляет');await expect(noAPI.locator('#save')).toBeDisabled();
});

test('HTTP 429 keeps a partial snapshot, blocks retries and opens only an export tab automatically',async({vault})=>{
  const {popup,context}=vault;
  await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_SAVE_SETTINGS',settings:{enabled:false,autoDownload:true,theme:'dark'}}));
  const requests=[];
  await context.route('https://chatgpt.com/**',async route=>{
    const path=new URL(route.request().url()).pathname;requests.push(path);
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>429 fixture</title>'});
    if(path==='/api/auth/session')return route.fulfill({json:{accessToken:'fixture-token'}});
    if(path==='/backend-api/conversations')return route.fulfill({json:{items:[{id:'A'},{id:'B'}],total:2}});
    if(path==='/backend-api/conversation/A')return route.fulfill({json:{title:'Saved before 429',mapping:{}}});
    if(path==='/backend-api/conversation/B')return route.fulfill({status:429,headers:{'Retry-After':'60'},json:{}});
    throw Error('Unexpected fixture request '+path);
  });
  const chat=await context.newPage();await chat.goto('https://chatgpt.com/');
  const opened=context.waitForEvent('page');
  expect((await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_BACKUP_NOW'}))).ok).toBe(true);
  await expect.poll(async()=>(await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_GET_STATUS'}))).state.status,{timeout:20000}).toBe('partial');
  const exported=await opened;await expect(exported.locator('#save')).toBeEnabled();
  await expect(exported.locator('#status')).toContainText('Выберите файл');
  const state=await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_GET_STATUS'}));expect(state.snapshot.entries).toHaveLength(1);
  const before=requests.length;
  const blocked=await popup.evaluate(()=>chrome.runtime.sendMessage({type:'CV_BACKUP_NOW'}));expect(blocked.code).toBe('RATE_LIMITED');expect(requests.length).toBe(before);
  await popup.reload();await expect(popup.locator('#backup')).toBeDisabled();await expect(popup.locator('#cooldownNote')).toBeVisible();
  await expect(popup.locator('#download')).toBeEnabled();expect(requests.filter(x=>x.endsWith('/B'))).toHaveLength(1);
});
