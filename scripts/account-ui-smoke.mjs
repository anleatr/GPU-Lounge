import { syntheticImageOptions, selectSyntheticImage } from '../tests/fixtures/images.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../src/server.mjs';
import { SyntheticAdapter } from '../tests/fixtures/synthetic-adapter.mjs';
import { testSecretProtector } from '../tests/fixtures/secret-protector.mjs';
import { seedGpuCatalog } from '../tests/fixtures/gpu-catalog.mjs';
import { AutoDLBrowserAdapter } from '../src/adapters/autodl.mjs';
import { normalizeConfig } from '../src/config.mjs';
import { cloneDialogHtml } from '../tests/fixtures/clone-dialog.mjs';
import { gate } from '../tests/helpers.mjs';
// 临时运行目录，使用合成扫描、会话和余额；禁止非本地请求。
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'autodl-account-ui-isolated-'));
const TOKEN='synthetic-ui-wallet-token-not-real';
const sshCommand='ssh -p 12345 root@connect.test.seetacloud.com';
const sshReads=[];
const source={id:'syntheticsource-abcdef12',region:'北京B区',gpuModel:'A100 80GB',gpuCount:2,stopped:true,running:false};
const errors=[],blocked=[],posts=[];let app,browser,calls=0,walletCalls=0,assets=3500,rows=[{...source,name:'轨迹预测器训练 <模型 A>'},{...source,id:'syntheticrunning-abcdef12',running:true,stopped:false},{...source,id:'syntheticunknown-abcdef12',gpuModel:''}],forbiddenCalls=0;
const forbidden=async()=>{forbiddenCalls++;throw Error('账户测试不允许真实登录、提交、通知或模型请求');};
async function checkMonitorDuringScan(page,app,adapter,task) {
 const entered=gate(),release=gate(),probe=adapter.probe.bind(adapter);
 adapter.probe=async item=>{
   if(item.id!==task.id)return probe(item);
   entered.resolve();await release.promise;
   return {hosts:[]};
 };
 const tick=app.engine.tick();
 try {
   await Promise.race([entered.promise,tick.then(()=>{throw Error('合成任务未进入扫描');})]);
   await page.evaluate(()=>refresh());
   assert.equal(await page.evaluate(()=>appState.browser.workingTaskId),task.id);
   await page.locator('#refresh-pricing').click({timeout:3000});
   assert.match(await page.locator('#price-status').textContent(),/等待本轮监测/);
   await page.locator('#add-gpu-candidate').click();
   assert.equal(await page.locator('.gpu-candidate').count(),1);
   await page.locator('.gpu-candidate .candidate-remove').click();
   assert.equal(await page.locator('.gpu-candidate').count(),0);
 }finally{
   release.resolve();await tick;adapter.probe=probe;
 }
 await page.waitForFunction(()=>!document.querySelector('#refresh-pricing').disabled&&document.querySelector('#price-status').textContent.includes('已读取'));
 assert.equal(await page.locator('#price-hourly').textContent(),'¥3.960');
}
try {
 const autodl=Object.assign(new SyntheticAdapter(),{imageOptions:syntheticImageOptions,sessionStatus:()=>({state:'ready',browserOpen:true,label:'会话可用',message:'仅合成会话',checkedAt:1}),instances:async()=>{calls++;return rows;},login:forbidden,checkLogin:forbidden,logout:async()=>({message:'已退出合成会话'}),submit:forbidden,reconcile:forbidden});
 autodl.instanceSshCommand=async id=>{sshReads.push(id);return sshCommand;};
 app=createApplication({runtimeDir:dir,startEngine:false,secretProtector:testSecretProtector(),adapters:{autodl},aiOptions:{fetchImpl:forbidden},walletOptions:{fetchImpl:async()=>{walletCalls++;return new Response(JSON.stringify({code:'Success',data:{assets,voucher_balance:50000}}));}}});
 // 模拟上次“同步 AutoDL 型号”保存在本机的合成目录。
 seedGpuCatalog(app.store);
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 const candidates=[process.env.AI_TEST_BROWSER,chromium.executablePath(),'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean);
 const executablePath=candidates.find(p=>fs.existsSync(p));if(!executablePath)throw Error('未找到可用的Chromium浏览器');
 browser=await chromium.launch({executablePath,headless:true});const context=await browser.newContext({viewport:{width:1440,height:1080},serviceWorkers:'block'});
 let cloneOptions={}, pricingInterfaceMissing=false;const danger=[];
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());if(url.origin!==base){blocked.push(url.href);return route.abort();}
  if(url.pathname==='/api/pricing/preview'&&pricingInterfaceMissing)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'NOT_FOUND',message:'接口不存在'})});
  if(url.pathname==='/fixture/clone-dialog')return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:cloneDialogHtml(source,cloneOptions)});
  if(url.pathname==='/fixture/danger'){danger.push(url.searchParams.get('act'));return route.fulfill({status:204,body:''});}
  if(url.pathname==='/cloneInstance'||url.pathname==='/fixture/prepared')return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><p>Local synthetic form</p>'});
  return route.continue();
 });
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(new URL(r.url()).pathname==='/api/tasks'&&r.method()==='POST')posts.push(r.postDataJSON());});
 await page.goto(base);await page.waitForFunction(()=>document.querySelector('#connection').textContent==='已连接');
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);
 // 操作后刷新与在途轮询交错时，页面只发布新状态，并合并同时到达的刷新。
 const applied=await page.evaluate(async()=>{
   await refresh();
   const originalFetch=window.fetch,states=[];
   let reads=0;
   const record=()=>states.push(appState.now);
   window.addEventListener('appstatechange',record);
   window.fetch=async(url,options)=>{
     const response=await originalFetch(url,options);
     if(url!=='/api/state')return response;
     const state=await response.json();state.now=++reads;
     return Response.json(state);
   };
   try{
     await Promise.all([refresh({background:true}),refresh(),refresh()]);
     return {states,reads,hiddenQueueChildren:document.querySelector('#tasks').childElementCount};
   }finally{
     window.fetch=originalFetch;window.removeEventListener('appstatechange',record);await refresh();
   }
 });
 assert.deepEqual(applied,{states:[2],reads:2,hiddenQueueChildren:0});
 const form=page.locator('#task-form'),field=name=>form.locator('[name='+name+']');
 assert.equal(await field('copyDataDisk').isChecked(),true);assert.equal(calls,0);assert.equal(walletCalls,0);
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('gpuModel').selectOption('L20');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('gpuCount').selectOption('1');await form.locator('[name=region][value="重庆A区"]').check();
 await page.locator('[data-view=account]').click();await page.locator('#sync-instances').click();await page.waitForFunction(()=>document.querySelectorAll('#account-instances .instance-row').length===3);
 assert.equal(calls,1);assert.equal(await page.locator('[data-source="syntheticrunning-abcdef12"]').isDisabled(),true);assert.equal(await page.locator('[data-source="syntheticunknown-abcdef12"]').isDisabled(),true);
 const namedRow=page.locator('.instance-row').filter({has:page.locator('[data-source="'+source.id+'"]')});
 assert.equal(await namedRow.locator('strong').textContent(),'轨迹预测器训练 <模型 A>');
 assert.ok((await namedRow.textContent()).includes(source.id));
 assert.ok((await namedRow.textContent()).includes(source.gpuModel));
 const sshRow=page.locator('.instance-row').filter({has:page.locator('[data-source="syntheticrunning-abcdef12"]')});
 const copySsh=sshRow.getByRole('button',{name:'复制 SSH 指令'});
 await sshRow.getByRole('button',{name:'获取 SSH 指令'}).waitFor();
 assert.equal(await page.locator('[data-instance-ssh]').count(),1);
 assert.deepEqual(sshReads,[]);
 await sshRow.getByRole('button',{name:'获取 SSH 指令'}).click();await copySsh.waitFor();
 assert.deepEqual(sshReads,['syntheticrunning-abcdef12']);
 assert.equal(await sshRow.locator('.instance-ssh code').textContent(),sshCommand);
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copiedSsh=value;}}}));
 await copySsh.click();
 assert.equal(await page.evaluate(()=>window.copiedSsh),sshCommand);
 await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('clipboard unavailable');};});
 await copySsh.click();
 await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Ctrl+C'));
 assert.equal(await page.evaluate(()=>getSelection().toString()),sshCommand);
 const runningRow=rows[1];
 rows[1]={...runningRow,running:false,stopped:true};
 await page.locator('#sync-instances').click();
 await sshRow.getByText('北京B区 · 已关机').waitFor();
 assert.equal(await sshRow.locator('.instance-id').textContent(),runningRow.id);
 assert.equal(await sshRow.locator('.instance-ssh').count(),0);
 assert.equal((await sshRow.textContent()).includes(sshCommand),false);
 assert.equal(await sshRow.locator('[data-instance-ssh]').count(),0);
 assert.deepEqual(sshReads,['syntheticrunning-abcdef12']);
 rows[1]=runningRow;
 await page.locator('[data-view=dashboard]').click();await page.locator('[data-mode=clone]').click();await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('sourceId').selectOption(source.id);
 // 克隆不填写 CUDA（随源实例环境）；地区锁定，型号和数量默认取源实例、可以更换。
 assert.equal(await field('cuda').inputValue(),'');assert.equal(await field('cuda').evaluate(n=>n.type==='hidden'&&!n.required),true);
 assert.equal(await field('gpuModel').inputValue(),'A100 80GB');assert.equal(await page.locator('#custom-gpu-field').isHidden(),true);assert.equal(await field('gpuModel').isDisabled(),false);assert.equal(await field('customGpuModel').isDisabled(),true);assert.equal(await field('gpuCount').inputValue(),'2');assert.equal(await field('gpuCount').isDisabled(),false);
 assert.deepEqual(await form.locator('[name=region]:checked').evaluateAll(ns=>ns.map(n=>n.value)),['北京B区']);assert.equal(await form.locator('[name=region]').evaluateAll(ns=>ns.every(n=>n.disabled)),true);
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('copyDataDisk').uncheck();assert.match(await field('copyDataDisk').evaluate(node=>node.closest('label').title),/仅复制系统盘/);
 await page.locator('[data-view=dashboard]').click();await page.locator('[data-mode=create]').click();assert.equal(await field('gpuModel').inputValue(),'L20');assert.equal(await field('gpuModel').isEnabled(),true);assert.equal(await field('gpuCount').inputValue(),'1');assert.deepEqual(await form.locator('[name=region]:checked').evaluateAll(ns=>ns.map(n=>n.value)),['北京B区','重庆A区']);
 await page.locator('[data-view=dashboard]').click();await page.locator('[data-mode=clone]').click();assert.equal(await field('gpuModel').inputValue(),'A100 80GB');
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('action').selectOption('execute');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('paidConsent').check();await page.locator('[data-view=dashboard]').click();await page.locator('#submit-task').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('余额保护需要配置'));assert.equal(app.store.tasks().length,0);
 await page.locator('[data-view=settings]').click();
 assert.equal(await page.locator('#view-title').textContent(),'设置');
 assert.equal(await page.locator('#settings #data-storage').count(),1);
 assert.equal(await page.locator('#settings #desktop-notify').isVisible(),true);
 await page.locator('[data-view=account]').click();
 assert.equal(await page.locator('#desktop-notify').isVisible(),false);
 assert.equal(await page.locator('#autodl-title').textContent(),'账户');
 assert.equal(await page.locator('#bill-title').textContent(),'Cost');
 const toggle=page.locator('#wallet-toggle');
 const position=await toggle.boundingBox();
 for(const expanded of [true,false,true]){
   await toggle.click();
   assert.equal(await toggle.getAttribute('aria-expanded'),String(expanded));
   assert.equal(await page.locator('#wallet-form').isVisible(),expanded);
   assert.deepEqual(await toggle.boundingBox(),position);
 }
 await page.locator('#wallet-form [name=rememberToken]').check();
 await page.locator('#wallet-form [name=token]').fill(TOKEN);
 await page.locator('#wallet-form button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='¥3.500');assert.equal(await page.locator('#wallet-form [name=token]').inputValue(),'');assert.equal(await field('includeVouchers').isChecked(),false);assert.equal(await page.locator('#wallet-vouchers').textContent(),'¥50.000');
 // 无库存时区分列表单卡价与完整报价，保留可先监测的入口。
 autodl.availableAfter=2;await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#refresh-pricing').click();
 await page.waitForFunction(()=>document.querySelector('#price-status').textContent.includes('暂无满足所选数量'));
 assert.equal(await page.locator('#price-unit').textContent(),'¥1.980');assert.equal(await page.locator('#price-detail').isHidden(),true);assert.equal(await page.locator('#price-hourly').textContent(),'—');assert.equal(await page.locator('#price-storage').textContent(),'—');
 assert.match(await page.locator('#budget-status').textContent(),/仍可先启用监测/);assert.equal(await page.locator('#check-budget').isDisabled(),true);assert.equal(await page.locator('#submit-task').isEnabled(),true);
 autodl.availableAfter=1;
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('expectedHours').fill('2');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('balanceReserve').fill('1');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#refresh-pricing').click();await page.waitForFunction(()=>document.querySelector('#price-hourly').textContent==='¥3.960');assert.match(await page.locator('#budget-status').textContent(),/余额不足/);
 // 旧后台缺少报价接口：提供可执行的重启说明，清除旧报价，恢复接口后可再次读取。
 pricingInterfaceMissing=true;await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#refresh-pricing').click();
 await page.waitForFunction(()=>document.querySelector('#price-status').textContent.includes('旧版代码'));
 assert.match(await page.locator('#price-status').textContent(),/正常停止旧后台/);assert.match(await page.locator('#price-status').textContent(),/npm\.cmd start/);
 for(const selector of ['#price-unit','#price-hourly','#price-storage'])assert.equal(await page.locator(selector).textContent(),'—');
 assert.equal(app.store.tasks().length,0);assert.equal(forbiddenCalls,0);
 pricingInterfaceMissing=false;await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#refresh-pricing').click();await page.waitForFunction(()=>document.querySelector('#price-hourly').textContent==='¥3.960');assert.equal(await page.locator('#price-detail').isVisible(),true);assert.equal(await page.locator('#price-cards').textContent(),'（2 卡）');
 // 普通的不存在任务仍应显示原错误，不被误判为后台版本问题。
 const missingTask=await page.evaluate(async()=>{try{await api('/api/tasks/missing-task/pause',{});return null;}catch(error){return {message:error.message,status:error.status,code:error.code};}});
 assert.equal(missingTask.status,404);assert.equal(missingTask.message.includes('旧版代码'),false);

 await page.locator('[data-view=dashboard]').click();await page.locator('#submit-task').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('低于本次预检所需'));assert.equal(app.store.tasks().length,0);
 assets=100000;await page.locator('[data-view=account]').click();if(await page.locator('#wallet-form').isHidden())await toggle.click();await page.locator('#refresh-wallet').click();await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='¥100.000');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#check-budget').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('通过按官方报价'));await page.locator('[data-view=dashboard]').click();await page.locator('#submit-task').click();await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='1');
 const task=app.store.tasks()[0];assert.equal(task.config.copyDataDisk,false);assert.equal(task.config.gpuModel,'A100 80GB');assert.equal(task.config.gpuCount,2);assert.deepEqual(task.config.regions,['北京B区']);assert.equal(task.balanceCheck.required,8.92);assert.equal(task.state,'queued');assert.equal(task.operation,null);assert.equal(posts.at(-1).copyDataDisk,false);assert.equal(posts.at(-1).pricePolicy,'official');assert.equal(task.config.maxTotalHourly,null);assert.equal(await page.locator('#wallet-form [name=token]').inputValue(),'');assert.equal(app.wallet.publicState().rememberToken,true);
 await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('extraDiskGB').fill('1');assert.equal(await page.locator('#price-hourly').textContent(),'—');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('extraDiskGB').fill('0');await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await page.locator('#refresh-pricing').click();await page.waitForFunction(()=>document.querySelector('#price-hourly').textContent==='¥3.960');
 await checkMonitorDuringScan(page,app,autodl,task);
 const before=calls;await page.evaluate(()=>new Promise(resolve=>window.addEventListener('appstatechange',resolve,{once:true})));assert.equal(calls,before);
 for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:1080});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false,'page overflow at '+width);}
 await page.setViewportSize({width:1440,height:1080});await page.screenshot({path:path.join(dir, 'account-sync.png'),fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(dir, 'account-sync-mobile.png'),fullPage:true});
 await page.locator('[data-view=account]').click();if(await page.locator('#wallet-form').isHidden())await toggle.click();await page.locator('#clear-wallet').click();await page.waitForFunction(()=>document.querySelector('#wallet-balance').textContent==='—');await page.locator('[data-view=dashboard]').click();await page.locator('[data-mode=create]').click();await page.locator('[data-view=dashboard]').click();await selectSyntheticImage(page);await page.locator('[data-view=dashboard]').click();await page.locator('#advanced-settings').evaluate(node=>node.open=true);await field('balanceGuard').uncheck();await page.locator('[data-view=dashboard]').click();await page.locator('#submit-task').click();await page.waitForFunction(()=>document.querySelector('#task-count').textContent==='2');assert.equal(app.store.tasks()[0].config.balanceGuard,false);assert.equal(app.store.tasks()[0].config.gpuModel,'L20');
 rows=rows.slice(1);await page.locator('[data-view=account]').click();await page.locator('#sync-instances').click();await page.waitForFunction(()=>document.querySelectorAll('#account-instances .instance-row').length===2);await page.locator('[data-view=dashboard]').click();await page.locator('[data-mode=clone]').click();assert.equal(await field('sourceId').inputValue(),'');assert.equal(await field('sourceId').evaluate(n=>n.validity.valueMissing),true);
 assert.equal(JSON.stringify(app.store.publicState()).includes(TOKEN),false);assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8').includes(TOKEN),false);
 // 真实Chromium对本地克隆菜单/复选框/URL的演练；不加载AutoDL。
 const dom=await context.newPage();dom.on('pageerror',e=>errors.push(e.message));const adapter=new AutoDLBrowserAdapter(dir);adapter.page=dom;adapter.context=context;adapter.settle=async()=>{};
 adapter.checkPage=async()=>{};
 const cloneConfig=(extra={})=>normalizeConfig({provider:'autodl',mode:'clone',gpuModel:source.gpuModel,gpuCount:2,sourceId:source.id,maxGpuHourly:3,maxTotalHourly:6,maxStorageDaily:1,...extra});
 let rowReads=0;adapter.findInstanceRow=async()=>{rowReads++;return {row:dom.locator('tr'),info:source};};
 const openWith=async(options,config,id)=>{cloneOptions=options;adapter.cloneCache=null;await dom.goto(base+'/fixture/clone-dialog');return adapter.openClone({id,config});};
 for(const copyDataDisk of [true,false]){
  const config=cloneConfig({copyDataDisk}),result=await openWith({},config,'synthetic-clone-'+copyDataDisk);
  // AutoDL 不勾选数据盘时 copy_data_disk 为空字符串；源环境 CUDA 来自 image_cuda。
  const url=new URL(dom.url());assert.equal(url.searchParams.get('copy_data_disk'),copyDataDisk?'1':'');assert.equal(url.searchParams.get('use_address'),'');
  assert.equal(result.extraDiskGB,100);assert.equal(result.sourceCuda,'12.1');assert.equal(result.id,source.id);
 }
 // 10分钟内再次打开同一任务的克隆页：直接打开已读到的地址，不再展开源实例的菜单。
 const reads=rowReads,cached=await adapter.openClone({id:'synthetic-clone-false',config:cloneConfig({copyDataDisk:false})});
 assert.equal(rowReads,reads);assert.equal(cached.sourceCuda,'12.1');assert.match(dom.url(),/\/cloneInstance\?/);
 // 页面不符时停止且不继续：没有“源实例不受影响”说明、选中“克隆给他人”、继续不可用、克隆入口不可用、要求转移服务地址、缺少源环境 CUDA。
 for(const [options,code] of [[{notice:false},'CLONE_DOM'],[{othersSelected:true},'CLONE_DOM'],[{continueDisabled:true},'CLONE_LIMIT'],[{cloneDisabled:true},'SOURCE_UNAVAILABLE'],[{useAddress:true},'CLONE_URL'],[{imageCuda:''},'CUDA_SOURCE']]){
  await assert.rejects(openWith(options,cloneConfig(),'synthetic-guard-'+code+JSON.stringify(options)),e=>e.code===code,JSON.stringify(options));
  assert.equal(adapter.cloneCache,null,JSON.stringify(options));
 }
 // 克隆到其他型号：源环境 CUDA 12.1 不满足 Blackwell（如 RTX 5090）要求的 12.8，读克隆页时就停止。
 await assert.rejects(openWith({},cloneConfig({gpuModel:'RTX 5090'}),'synthetic-arch'),e=>e.code==='CUDA_ARCH'&&/12\.8/.test(e.message));
 // 只允许点击文字完全相同的“更多”“克隆实例”“继续”；菜单项文字不同（例如被替换成“释放实例”）时不点击。
 await assert.rejects(openWith({menuText:'释放实例'},cloneConfig(),'synthetic-wrong-menu'),e=>e.code==='CLONE_DOM');
 await dom.goto(base+'/fixture/clone-dialog');await assert.rejects(adapter.cloneClick(dom.locator('#start'),'开机'),e=>e.code==='SOURCE_GUARD');
 await assert.rejects(adapter.cloneClick(dom.locator('#start'),'更多'),e=>e.code==='SOURCE_GUARD');
 // 源实例的其他操作（开机、无卡模式、释放、重置、更换镜像等）一次都没有被点击。
 await dom.waitForTimeout(100);assert.deepEqual(danger,[]);
 const noCopy=cloneConfig({copyDataDisk:false});
 await dom.goto(base+'/fixture/prepared');const originalUrl=dom.url(),count=context.pages().length;
 adapter.findInstanceRow=async()=>{assert.notEqual(adapter.page,dom);return{info:source};};await adapter.revalidateSource({config:noCopy});assert.equal(adapter.page,dom);assert.equal(dom.url(),originalUrl);assert.equal(context.pages().length,count);
 adapter.findInstanceRow=async()=>({info:{...source,running:true,stopped:false}});await assert.rejects(adapter.revalidateSource({config:noCopy}),e=>e.code==='SOURCE_UNAVAILABLE');assert.equal(adapter.page,dom);assert.equal(context.pages().length,count);
 await page.locator('[data-view=account]').click();await page.locator('#logout-browser').click();assert.equal(await page.locator('#logout-dialog').isVisible(),true);await page.locator('#logout-cancel').click();assert.equal(await page.locator('#logout-dialog').isVisible(),false);assert.equal(app.store.tasks().some(t=>t.state==='queued'),true);
 await page.locator('[data-view=account]').click();await page.locator('#logout-browser').click();await page.locator('#logout-clear-credentials').check();await page.locator('#confirm-logout').click();await page.waitForFunction(()=>!document.querySelector('#logout-dialog').open);assert.equal(app.store.tasks().filter(t=>t.config.provider==='autodl').every(t=>t.state==='paused'),true);assert.equal(app.wallet.publicState().configured,false);
 assert.equal(forbiddenCalls,0);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
 console.log('账户页面测试通过。已验证扫描期间读取报价和编辑候选、轮询与操作后刷新交错、实例同步、开机实例 SSH 指令读取及复制、余额保护、克隆核验和 5 种宽度布局。');
} finally {
 await browser?.close();await app?.close();const target=path.resolve(dir);if(!target.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(target).startsWith('autodl-account-ui-isolated-'))throw Error('invalid isolated cleanup target');fs.rmSync(target,{recursive:true,force:true});
}
