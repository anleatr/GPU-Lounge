import { testSecretProtector } from '../tests/fixtures/secret-protector.mjs';
import { chromium } from 'playwright';
import { createApplication } from '../src/server.mjs';
import { SyntheticAdapter } from '../tests/fixtures/synthetic-adapter.mjs';
import { seedGpuCatalog } from '../tests/fixtures/gpu-catalog.mjs';
import { normalizeConfig } from '../src/config.mjs';
import { configInput } from '../tests/fixtures/config.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodl-queue-ui-'));
let now = Date.now(), balanceCalls = 0;
const adapter = Object.assign(new SyntheticAdapter(), {
  sessionStatus: () => ({ state:'ready', accountName:'Synthetic', browserOpen:true, label:'会话可用', readySince:1 }),
  instances: async () => [],
});
const app = createApplication({
  runtimeDir:dir, startEngine:false, secretProtector:testSecretProtector(), adapters:{autodl:adapter},
  walletOptions:{ clock:()=>now, fetchImpl:async()=>{
    balanceCalls++;
    return new Response(JSON.stringify({code:'Success',data:{assets:100000+balanceCalls*1000,voucher_balance:0}}));
  }},
});
seedGpuCatalog(app.store);
app.wallet.setToken('synthetic-wallet-not-real');
for (let i=0;i<20;i++) {
  const task=app.store.create(normalizeConfig(configInput({name:'队列测试任务 '+i})));
  app.store.patch(task,{state:'cancelled'});
}
let browser;
try {
  browser=await chromium.launch({channel:process.platform==='darwin'?'chrome':'msedge',headless:true});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port;
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  await page.goto(base);
  await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='¥101.000');
  assert.equal(balanceCalls,1);
  await page.locator('[data-view=dashboard]').click();
  await page.locator('[data-view=account]').click();
  await page.waitForTimeout(2200);
  assert.equal(balanceCalls,1,'切页不会提前刷新余额');
  const initial=app.wallet.snapshot.checkedAt;
  now=initial+599999;
  await page.evaluate(value=>{Date.now=()=>value;return refresh();},now);
  await page.waitForTimeout(200);
  assert.equal(balanceCalls,1,'10分钟前不自动请求');
  now=initial+600000;
  await page.evaluate(value=>{Date.now=()=>value;return refresh();},now);
  await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='¥102.000');
  assert.equal(balanceCalls,2,'10分钟时自动请求一次');
  await page.locator('#refresh-wallet').click();
  await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='¥103.000');
  assert.equal(balanceCalls,3,'手动刷新仍可用');
  assert.equal(await page.locator('[data-view=notifications],#notifications').count(),0);
  await page.locator('[data-view=queue]').click();
  if(await page.locator('#tasks').isHidden())await page.locator('#toggle-queue').click();
  const {version}=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  assert.equal(await page.locator('#app-version').textContent(),'v'+version);
  for (const width of [1000, 1440]) {
    await page.setViewportSize({width,height:900});
    const footer=await page.locator('.sidebar-bottom').evaluate(node=>{
      const rect=selector=>node.querySelector(selector).getBoundingClientRect();
      const label=rect('.service-name'),version=rect('#app-version');
      return node.scrollWidth<=node.clientWidth && label.width>0 && label.right<version.left &&
        Math.abs((label.top+label.bottom-version.top-version.bottom)/2)<1;
    });
    assert.ok(footer,'本地服务与版本号应同一行居中且无溢出');
  }
  const cards=page.locator('#tasks .task-card'),history=page.locator('#toggle-history');
  assert.equal(await page.locator('#task-count').textContent(),'20');
  assert.deepEqual(await cards.evaluateAll(nodes=>nodes.map(card=>card.dataset.taskId)),app.store.tasks().slice(0,5).map(task=>task.id));
  assert.match(await history.innerText(),/15/);
  await history.click();
  assert.equal(await cards.count(),20);
  await page.evaluate(()=>refresh());
  assert.equal(await cards.count(),20);
  await history.click();
  assert.equal(await cards.count(),5);
  await history.click();
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  assert.equal(await page.locator('#tasks').evaluate(node=>getComputedStyle(node).overflowY),'visible');
  await page.evaluate(()=>{
    window.savedCard=document.querySelector('[data-task-id]');
    window.savedButton=window.savedCard.querySelector('[data-detail]');
  });
  await page.mouse.move(1100,700);
  await page.mouse.wheel(0,1600);
  await page.waitForTimeout(300);
  const before=await page.evaluate(()=>scrollY);
  assert.ok(before>500);
  const task=app.store.tasks()[0];
  task.attempts++;task.updatedAt++;
  await page.evaluate(()=>refresh());
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(()=>window.savedCard===document.querySelector('[data-task-id]')),true);
  assert.equal(await page.evaluate(()=>window.savedButton===document.querySelector('[data-task-id] [data-detail]')),true);
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-before)<=2,'刷新不打断滚动位置');
  await page.mouse.wheel(0,600);
  await page.waitForTimeout(200);
  assert.ok(await page.evaluate(()=>scrollY)>before,'滚轮可继续向下滚动');
  await page.locator('[data-view=account]').click();
  await page.locator('[data-view=queue]').click();
  assert.equal(await page.evaluate(()=>scrollY),0,'重新进入队列从顶部开始');

  const [toComplete, toDelete, removedElsewhere, focusedTask] = app.store.tasks();
  const scanning = app.store.create(normalizeConfig(configInput({name:'正在检查资源'})));
  const heldScan = Promise.withResolvers();
  adapter.probe = () => heldScan.promise;
  const round = app.engine.tick();
  try {
    await page.evaluate(()=>refresh());
    const card = task => page.locator(`[data-task-id="${task.id}"]`);
    for (const action of ['delete','complete']) {
      assert.ok(await card(scanning).locator(`[data-command="${action}"]`).isDisabled());
    }
    page.once('dialog', dialog => void dialog.accept());
    await card(toComplete).locator('[data-command="complete"]').click();
    await card(toComplete).locator('.badge').filter({hasText:'已完成'}).waitFor();
    page.once('dialog', dialog => void dialog.accept());
    await card(toDelete).locator('[data-command="delete"]').click();
    await card(toDelete).waitFor({state:'detached'});
    assert.equal(toComplete.state, 'completed');
    assert.ok(toDelete.deletedAt);
    assert.equal(app.engine.workingTask, scanning);
    const focusedButton = card(focusedTask).locator('[data-detail]');
    await focusedButton.focus();
    app.store.deleteTask(removedElsewhere);
    await page.evaluate(()=>refresh());
    assert.ok(await focusedButton.evaluate(el => el === document.activeElement),'前方任务被移除时保留其他按钮的键盘焦点');
  } finally {
    heldScan.resolve({hosts:[],summary:'合成资源检查结束'});
    await round;
  }
  // Same state poll as GPU tasks. No platform calls or real transfer are needed.
  const copy={
    transferId:'d85443fc-a644-4410-bc1d-c534b63eb354',requestId:'copy-1',owner:'Synthetic',submittedAt:Date.now()+1000,
    sourceInstanceId:'source01-11111111',targetInstanceId:'target01-22222222',
    source:{name:'实验机'},target:{name:'数据机'},sourcePath:'outputs/<test>&模型',
    status:'copying',progressSource:'dialog',progress:null,copiedSize:'6.75GB',speed:'83.59MB/s',
  };
  app.store.data.transfers=[copy,{...copy,owner:'Other',transferId:'private',sourcePath:'other-account'}];
  app.transfers.follow(copy.transferId,{read:async()=>({...copy}),close:async()=>{}});
  await history.click();
  await page.evaluate(()=>refresh());
  const live=page.locator('#tasks .copy-card');
  assert.equal(await cards.count(),5);
  assert.equal(await live.count(),1);
  assert.equal(await cards.first().getAttribute('data-task-id'),'transfer-'+copy.transferId);
  assert.equal(await live.locator('[data-command],progress,test').count(),0);
  assert.equal(await live.locator('[data-copy]').count(),2);
  assert.equal(await page.locator('#copy-rate').textContent(),'83.59 MB/s');
  assert.match(await live.innerText(),/实验机 → 数据机/);
  assert.match(await live.innerText(),/outputs\/<test>&模型/);
  assert.match(await live.innerText(),/83\.59 MB\/s/);
  assert.equal(await live.locator('.badge').textContent(),'拷贝中');
  const active=Number(await page.locator('#metric-active').textContent());
  const done=Number(await page.locator('#metric-done').textContent());
  const count=Number(await page.locator('#task-count').textContent());
  assert.equal(count,app.store.publicState().tasks.length+1);
  assert.equal(await history.getAttribute('aria-expanded'),'false');
  Object.assign(copy,{copiedSize:'13.77GB',speed:'101.09MB/s'});
  await page.evaluate(()=>refresh());
  assert.match(await live.innerText(),/13\.77 GB/);
  assert.match(await live.innerText(),/101\.09 MB\/s/);
  await live.locator('[data-copy=details]').click();
  await live.locator('input[value=manual]').check();
  const amount=live.locator('input[name=amount]');
  await amount.fill('10');
  assert.ok(await live.locator('button[type=submit]').isDisabled());
  await amount.fill('27.54');
  Object.assign(copy,{speed:'90.00MB/s'});
  await page.evaluate(()=>refresh());
  assert.equal(await amount.inputValue(),'27.54');
  await live.locator('button[type=submit]').click();
  await live.locator('progress[value="50"]').waitFor();
  assert.match(await live.innerText(),/预计剩余/);
  await live.locator('[data-copy=delete]').click();
  await page.locator('#copy-delete-dialog [autofocus]').click();
  await live.locator('[data-copy=delete]').click();
  await page.locator('#copy-delete-confirm').click();
  await live.waitFor({state:'detached'});
  assert.equal(app.transfers.observers.size,1);
  await page.locator('#copy-undo button').click();
  await live.locator('progress[value="50"]').waitFor();
  for(const width of [375,930,1440]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await live.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  }
  app.transfers.apply(app.transfers.get(copy.transferId),{status:'completed'});
  await app.transfers.stopFollowing(copy.transferId);
  await page.evaluate(()=>refresh());
  assert.equal(await live.locator('.badge.copy-unread').textContent(),'已完成');
  assert.equal(Number(await page.locator('#metric-active').textContent()),active-1);
  assert.equal(Number(await page.locator('#metric-done').textContent()),done+1);
  assert.doesNotMatch(await live.innerText(),/MB\/s/);
  assert.equal(await live.locator('[data-command]').count(),0);
  await live.locator('[data-copy=details]').click();
  await live.locator('.badge.copy-unread').waitFor({state:'detached'});
  assert.ok(await live.locator('.copy-info').isVisible());
  assert.equal(await live.locator('form').count(),0);
  assert.deepEqual(errors,[]);
  console.log('余额刷新、队列滚动和焦点、独立任务操作及拷贝进度均通过。');
} finally {
  await browser?.close();
  await app.close();
  const target=path.resolve(dir);
  assert.equal(path.dirname(target),path.resolve(os.tmpdir()));
  assert.ok(path.basename(target).startsWith('autodl-queue-ui-'));
  fs.rmSync(target,{recursive:true,force:true});
}
