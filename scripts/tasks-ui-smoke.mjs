import { syntheticImageOptions, selectSyntheticImage } from '../tests/fixtures/images.mjs';
import { configInput } from '../tests/fixtures/config.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../src/server.mjs';
import { normalizeConfig } from '../src/config.mjs';
import { SyntheticAdapter } from '../tests/fixtures/synthetic-adapter.mjs';
import { seedGpuCatalog } from '../tests/fixtures/gpu-catalog.mjs';

async function assertPickerFits(picker,width) {
  const fits=await picker.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    const wheels=[...node.querySelectorAll('[role=listbox]')];
    return rect.left>=0 && rect.right<=window.innerWidth+1 && rect.width<=220 && wheels.length===2 &&
      wheels.every(wheel=>{
        const selected=wheel.querySelector('[aria-selected=true]');
        const row=selected.getBoundingClientRect(), column=wheel.getBoundingClientRect();
        return Math.abs(row.top+row.height/2-column.top-column.height/2)<1 &&
          wheel.clientHeight===5*row.height && wheel.scrollHeight>wheel.clientHeight;
      });
  });
  assert.ok(fits,'时间浮层应适配窗口，当前时间应在五行滚轮中央 '+width);
}

// 只使用临时目录和本地合成会话；引擎停用，不允许云端操作、模型调用或通知。
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'autodl-tasks-ui-isolated-'));
const errors=[],blocked=[],posts=[];let app,browser,forbiddenCalls=0,legacyConflict=false;
const forbidden=async()=>{forbiddenCalls++;throw Error('任务界面测试禁止真实操作');};
try {
  const autodl=Object.assign(new SyntheticAdapter(),{
    imageOptions:syntheticImageOptions,sessionStatus:()=>({state:'ready',browserOpen:true,label:'会话可用',checkedAt:1}),
    login:forbidden,checkLogin:forbidden,instances:forbidden,probe:forbidden,prepare:forbidden,submit:forbidden,reconcile:forbidden,
  });
  app=createApplication({runtimeDir:dir,startEngine:false,adapters:{autodl},aiOptions:{fetchImpl:forbidden},walletOptions:{fetchImpl:forbidden}});
  const old=app.store.create(normalizeConfig(configInput({name:'旧的 4090 任务',cuda:'13.0',imagePath:['PyTorch','2.1.0','3.10(ubuntu22.04)','13.0']})));
  app.store.patch(old,{state:'attention',lastError:'镜像路径第4级“13.0”不唯一或已失效，请重新选择'});
  // 模拟上次“同步 AutoDL 型号”保存在本机的合成目录。
  seedGpuCatalog(app.store);
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
  const candidates=[process.env.AI_TEST_BROWSER,chromium.executablePath(),'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean);
  const executablePath=candidates.find(candidate=>fs.existsSync(candidate));if(!executablePath)throw Error('未找到 Chromium 测试浏览器');
  browser=await chromium.launch({executablePath,headless:true});const context=await browser.newContext({viewport:{width:1440,height:1080},serviceWorkers:'block'});
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin!==base){blocked.push(url.href);return route.abort();}
    if(url.pathname==='/api/tasks'&&legacyConflict)return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'DUPLICATE',message:'已有相同型号的新建任务，或此源实例的迁移任务；请先处理原任务'})});
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/tasks'&&request.method()==='POST')posts.push(request.postDataJSON());});
  await page.goto(base);await page.waitForFunction(()=>document.querySelector('#connection').textContent==='已连接');
  await page.locator('[data-view=dashboard]').click();
  const form=page.locator('#task-form'),field=name=>form.locator('[name='+name+']'),dialog=page.locator('#task-conflict-dialog');
  assert.equal(await page.locator('#advanced-settings').evaluate(node=>node.open),false);
  assert.equal(await page.locator('#submit-task').textContent(),'创建任务');
  const schedule=form.locator('#schedule-enabled'), immediate=form.locator('#schedule-now');
  const date=form.locator('#scheduled-date');
  const hour=form.locator('#scheduled-hour'), minute=form.locator('#scheduled-minute');
  const preview=form.locator('#schedule-preview');
  const pickerToggle=form.locator('#schedule-picker-toggle'), picker=form.locator('#schedule-picker');
  assert.equal(await schedule.isChecked(),false);
  assert.equal(await hour.isDisabled(),true);
  assert.equal(await minute.isDisabled(),true);
  assert.equal(await page.locator('#pricing-card').isVisible(),false);
  await page.locator('#advanced-settings > summary').click();
  await selectSyntheticImage(page);await field('gpuModel').selectOption('RTX 4090');await field('pollSeconds').fill('1');await field('extraDiskGB').fill('50');
  await field('balanceGuard').uncheck();await field('action').selectOption('execute');await field('paidConsent').check();await page.locator('#advanced-settings > summary').click();
  await page.locator('#submit-task').click();await dialog.waitFor({state:'visible'});
  assert.match(await page.locator('#conflict-old').textContent(),/CUDA 13\.0/);assert.match(await page.locator('#conflict-error').textContent(),/13\.0.*失效/);
  assert.match(await page.locator('#conflict-current').textContent(),/CUDA 12\.1/);assert.match(await page.locator('#conflict-current').textContent(),/自动提交并开机/);
  assert.equal(await page.locator('#replace-task').isVisible(),true);assert.equal(old.state,'attention');assert.equal(app.store.tasks().length,1);
  await page.locator('#conflict-close').click();assert.equal(await field('pollSeconds').inputValue(),'1');assert.equal(await field('extraDiskGB').inputValue(),'50');assert.equal(await field('paidConsent').isChecked(),true);
  await page.locator('#submit-task').click();await dialog.waitFor({state:'visible'});await page.locator('#conflict-view').click();await page.locator('#task-dialog').waitFor({state:'visible'});
  assert.match(await page.locator('#detail-content').textContent(),/13\.0.*失效/);await page.locator('#close-dialog').click();
  assert.ok(posts.every(post=>!('scheduledStartAt' in post)));
  const noon=await page.evaluate(()=>new Date().setHours(12,0,0,0));
  await page.clock.setFixedTime(new Date(noon));
  await schedule.check();
  const beforeSchedule=posts.length;
  assert.equal(await page.locator('#submit-task').textContent(),'创建定时任务');
  const dayValue=days=>page.evaluate(n=>{
    const d=new Date();d.setDate(d.getDate()+n);
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  },days);
  assert.equal(await date.inputValue(),await dayValue(0));
  assert.equal(await hour.inputValue()+':'+await minute.inputValue(),'12:30');
  for (const [delay,clock,days] of [['15','12:15',0],['60','13:00',0],['morning','09:00',1]]) {
    await form.locator('[data-delay="'+delay+'"]').click();
    assert.equal(await hour.inputValue()+':'+await minute.inputValue(),clock);
    assert.equal(await date.inputValue(),await dayValue(days));
  }
  await date.fill(await dayValue(4));
  await hour.fill('08');
  await minute.fill('27');
  assert.equal(await date.inputValue(),await dayValue(4));
  assert.equal(await page.evaluate(()=>new Date(startSchedule.timestamp).getHours()),8);
  await date.fill(await dayValue(0));
  assert.match(await preview.textContent(),/已过/);
  await form.locator('[data-delay="30"]').click();
  await hour.fill('');await minute.fill('');
  await page.locator('#submit-task').click();
  assert.equal(await hour.evaluate(input=>input.validity.valueMissing),true);
  await pickerToggle.click();
  await pickerToggle.click();
  assert.equal(await hour.inputValue()+await minute.inputValue(),'');
  assert.equal(posts.length,beforeSchedule);
  assert.equal(await form.locator('input[type=time]:visible').count(),0);
  await hour.fill('7');
  await hour.blur();
  assert.equal(await hour.inputValue(),'07');
  assert.equal(await minute.evaluate(input=>input.validity.valueMissing),true);
  await minute.fill('3');
  await minute.blur();
  assert.equal(await minute.inputValue(),'03');
  assert.match(await preview.textContent(),/明天/);
  await hour.fill('24');
  await page.locator('#submit-task').click();
  assert.equal(await hour.evaluate(input=>input.validity.valid),false);
  await hour.fill('14');
  for (const value of ['60','ab']) {
    await minute.fill(value);
    await page.locator('#submit-task').click();
    assert.equal(await minute.evaluate(input=>input.validity.valid),false);
    assert.equal(posts.length,beforeSchedule);
  }
  await minute.evaluate(input=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain','23:47');
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  });
  assert.equal(await hour.inputValue(),'23');
  assert.equal(await minute.inputValue(),'47');
  assert.match(await preview.textContent(),/今天/);
  await hour.fill('14');
  await minute.fill('30');
  assert.match(await preview.textContent(),/今天.*2 小时 30 分钟/);
  const pastStart=await page.evaluate(()=>new Date().setHours(14,31,0,0));
  await page.clock.setFixedTime(new Date(pastStart));
  await page.locator('#submit-task').click();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('原定启动时间已过'));
  assert.equal(posts.length,beforeSchedule);
  assert.match(await preview.textContent(),/已过/);
  assert.equal(await date.inputValue(),await dayValue(0));
  await page.clock.setFixedTime(new Date(noon));
  await hour.click();
  await page.keyboard.type('0837');
  assert.equal(await hour.inputValue()+':'+await minute.inputValue(),'08:37');
  await minute.press('Enter');
  assert.equal(posts.length,beforeSchedule);
  const hours=picker.locator('#schedule-hours'), minutes=picker.locator('#schedule-minutes');
  const submitTop=()=>page.locator('.task-submit').evaluate(node=>node.offsetTop);
  const beforeOpen=await submitTop();
  await pickerToggle.press('Enter');
  assert.equal(await picker.isVisible(),true);
  assert.equal(await submitTop(),beforeOpen);
  assert.equal(await hours.locator('[aria-selected=true]').textContent(),'08');
  assert.equal(await minutes.locator('[aria-selected=true]').textContent(),'37');
  await hours.press('End');
  assert.match(await preview.textContent(),/今天/);
  await hours.press('ArrowRight');
  assert.equal(await minutes.evaluate(node=>node===document.activeElement),true);
  await minutes.press('ArrowDown');
  assert.equal(await minute.inputValue(),'38');
  await minutes.press('Escape');
  assert.equal(await picker.isHidden(),true);
  assert.equal(await hour.inputValue()+':'+await minute.inputValue(),'08:37');
  assert.match(await preview.textContent(),/明天/);
  await minute.press('Alt+ArrowDown');
  assert.equal(await minutes.evaluate(node=>node===document.activeElement),true);
  for (const width of [320,390,1440]) {
    await page.setViewportSize({width,height:width===1440?1080:780});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    await assertPickerFits(picker,width);
  }
  // Moving either column updates the task immediately, even at a non-five-minute value.
  await hours.evaluate(node=>{node.scrollTop=9*node.firstElementChild.offsetHeight;});
  await minutes.evaluate(node=>{node.scrollTop=14*node.firstElementChild.offsetHeight;});
  await page.waitForFunction(()=>document.querySelector('#scheduled-hour').value==='09' &&
    document.querySelector('#scheduled-minute').value==='14');
  await minutes.locator('[role=option]').nth(15).click();
  await assertPickerFits(picker,1440);
  await minutes.press('Enter');
  assert.equal(await picker.isHidden(),true);
  assert.equal(await hour.inputValue(),'09');
  assert.equal(await minute.inputValue(),'15');
  assert.match(await preview.textContent(),/明天/);
  await pickerToggle.click();
  await immediate.check();
  assert.equal(await page.evaluate(()=>Object.hasOwn(taskCreationPayload(),'scheduledStartAt')),false);
  assert.equal(await page.locator('#submit-task').textContent(),'创建任务');
  await schedule.check();
  assert.equal(await picker.isHidden(),true);
  assert.match(await preview.textContent(),/明天/);
  const expectedStart=await page.evaluate(()=>{const date=new Date();date.setDate(date.getDate()+1);return date.setHours(9,15,0,0);});
  await page.evaluate(()=>{
    appState.server.supportsScheduledStart=false;
    document.querySelector('#task-form').requestSubmit();
    appState.server.supportsScheduledStart=true;
  });
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('不支持定时启动'));
  assert.equal(posts.length,beforeSchedule);
  await page.locator('#submit-task').click();await dialog.waitFor({state:'visible'});
  assert.match(await page.locator('#conflict-current').textContent(),/计划开始.*09:15/);
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:1080});
    assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,'弹窗溢出 '+width);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'页面溢出 '+width);
  }
  await page.setViewportSize({width:1440,height:1080});await page.screenshot({path:path.join(dir, 'task-conflict.png')});
  await page.locator('#replace-task').click();await page.waitForFunction(()=>!document.querySelector('#task-conflict-dialog').open);await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='2');
  const next=app.store.tasks()[0];assert.equal(old.state,'cancelled');assert.equal(old.replacedBy,next.id);assert.equal(next.replacesTaskId,old.id);
  assert.equal(next.config.cuda,'12.1');assert.equal(next.config.pollSeconds,1);assert.equal(next.config.extraDiskGB,50);assert.equal(next.config.action,'execute');assert.equal(next.config.paidConsent,true);assert.equal(next.operation,null);
  assert.equal(posts.at(-1).replaceTaskId,old.id);assert.equal(posts.at(-1).pollSeconds,'1');
  assert.equal(posts.at(-1).scheduledStartAt,expectedStart);
  assert.equal(next.config.scheduledStartAt,expectedStart);
  const scheduledCard=page.locator('[data-task-id="'+next.id+'"]');
  assert.match(await scheduledCard.innerText(),/待定时启动/);
  assert.match(await scheduledCard.innerText(),/计划开始.*09:15/);
  assert.equal(await page.locator('#metric-active').innerText(),'0');
  assert.equal(await schedule.isChecked(),false);
  assert.equal(await hour.inputValue(),'');
  assert.equal(await minute.inputValue(),'');
  assert.equal(await hour.isDisabled(),true);
  assert.equal(await minute.isDisabled(),true);
  await page.clock.setFixedTime(new Date());

  await page.locator('#queue-panel').waitFor();
  await page.locator('[data-view=dashboard]').click();
  // 停止后仍保留的提交必须阻止重建，不能因状态 cancelled 就重复租用。
  app.store.patch(next,{state:'cancelled',operation:{stage:'click_started',at:1},lastError:'提交结果需核对'});
  await page.locator('#submit-task').click();await dialog.waitFor({state:'visible'});
  assert.equal(await page.locator('#replace-task').isHidden(),true);assert.match(await page.locator('#conflict-help').textContent(),/核对.*目标实例/);
  await page.locator('#conflict-close').click();assert.equal(app.store.tasks().length,2);

  // 旧后台缺少替换协议时仅展示原因和正常重启说明，不先取消旧任务。
  legacyConflict=true;await page.evaluate(()=>refresh());await page.locator('#submit-task').click();await dialog.waitFor({state:'visible'});
  assert.match(await page.locator('#conflict-help').textContent(),/旧版任务接口/);assert.match(await page.locator('#conflict-help').textContent(),/npm\.cmd start/);
  assert.equal(await page.locator('#replace-task').isHidden(),true);await page.locator('#conflict-close').click();
  assert.equal(await field('pollSeconds').inputValue(),'1');assert.equal(app.store.tasks().length,2);
  // 已停止的不明提交：详情页可重新核对实例列表；合成列表没有新增实例时清除记录，之后可按当前配置新建。
  legacyConflict=false;app.store.patch(next,{operation:{...next.operation,at:Date.now()-3*60000,baselineIds:[]}});await page.evaluate(()=>refresh());
  await page.locator('[data-view=queue]').click();
  await page.locator(`[data-detail="${next.id}"]`).click();await page.locator('#task-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#attach-form').count(),1);const recheck=page.locator('#detail-content [data-command="recheck"]');assert.equal(await recheck.count(),1);
  page.once('dialog',confirmDialog=>void confirmDialog.accept());await recheck.click();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('已清除此次提交记录'));
  assert.equal(next.operation,null);assert.equal(next.state,'cancelled');assert.ok(next.logs.some(l=>/重新核对/.test(l.message)));
  await page.locator('#close-dialog').click();await page.locator('[data-view=dashboard]').click();await page.locator('#submit-task').click();
  await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='3');assert.equal(app.store.tasks().length,3);assert.equal(app.store.tasks()[0].operation,null);
  assert.equal(await page.locator('#toggle-history').isHidden(),true);
  // 收起整个队列后刷新仍保持收起，重新打开时只显示最近的任务。
  await page.setViewportSize({width:1440,height:1080});
  for(let i=0;i<10;i++){const extra=app.store.create(normalizeConfig(configInput({name:'合成队列任务 '+(i+1)})));app.store.patch(extra,{state:'cancelled',lastScan:{at:Date.now(),count:10,summary:'合成扫描摘要：北京B区（1 页，已到末页），用于验证队列滚动'}});}
  await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='13');
  assert.equal(await page.locator('#queue-panel').isVisible(),true);
  assert.equal(await page.locator('.composer').isVisible(),false);
  assert.equal(await page.locator('#tasks').evaluate(list=>getComputedStyle(list).overflowY),'visible');
  await page.locator('#toggle-queue').click();
  assert.equal(await page.locator('#tasks').isHidden(),true);const folded=(await page.locator('#queue-summary').textContent()).match(/已收起：进行中 (\d+) 个，需要处理 (\d+) 个，其余 (\d+) 个/);
  assert.ok(folded&&Number(folded[1])+Number(folded[2])+Number(folded[3])===13,String(folded));
  await page.reload();await page.locator('[data-view=queue]').click();await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='13');
  assert.equal(await page.locator('#tasks').isHidden(),true);assert.equal(await page.locator('#toggle-queue').textContent(),'展开');
  await page.locator('#toggle-queue').click();assert.equal(await page.locator('#tasks').isVisible(),true);
  assert.equal(await page.locator('#tasks .task-card').count(),5);
  assert.equal(await page.locator('#toggle-history').isVisible(),true);
  assert.match(await page.locator('#toggle-history').innerText(),/8/);
  // 详情日志：往下翻看旧日志时，每2秒的刷新和新增日志都不会把它弹回最上面。
  const logged=app.store.tasks()[0];app.store.patch(logged,{logs:Array.from({length:60},(_,i)=>({at:Date.now()-(60-i)*1000,level:'info',message:'合成日志第 '+(i+1)+' 条：用于验证滚动位置在刷新后保持不变'}))});
  await page.waitForTimeout(2300);await page.locator('[data-detail="'+logged.id+'"]').click();await page.locator('#task-dialog').waitFor({state:'visible'});
  const topKey=()=>page.evaluate(()=>{const list=document.querySelector('#detail-content .log-list'),box=list.getBoundingClientRect();
    return {scrollTop:list.scrollTop,key:[...list.querySelectorAll('.log')].find(el=>el.getBoundingClientRect().bottom>box.top+1)?.dataset.key};});
  await page.evaluate(()=>{document.querySelector('#detail-content .log-list').scrollTop=400;});
  const before=await topKey();assert.ok(before.scrollTop>=300,JSON.stringify(before));
  app.store.log(logged,'info','合成：新增的一条日志');
  await page.waitForFunction(()=>document.querySelector('#detail-content .log-list .log span')?.textContent==='合成：新增的一条日志');
  await page.waitForTimeout(2300);const after=await topKey();
  assert.equal(after.key,before.key,JSON.stringify({before,after}));assert.ok(after.scrollTop>=before.scrollTop,JSON.stringify({before,after}));
  await page.locator('#close-dialog').click();
  assert.equal(app.store.data.notifications.length,0);assert.equal(forbiddenCalls,0);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
  console.log('任务界面通过。已验证定时连续输入、粘贴、滚轮、撤销、窄屏布局和预约日期，并检查任务冲突处理、旧后台兼容、队列及日志滚动。仅使用本地合成任务。');
} finally {
  await browser?.close();await app?.close();const target=path.resolve(dir);
  assert.equal(path.dirname(target),path.resolve(os.tmpdir()));assert.ok(path.basename(target).startsWith('autodl-tasks-ui-isolated-'));fs.rmSync(target,{recursive:true,force:true});
}
