import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.mjs';
import { DATA_ROOT } from '../src/transfers.mjs';
import { taskIndicator, acknowledgeCompletions } from '../desktop/task-indicator.mjs';
import { runTransferCommand, watchTransfer } from '../scripts/transfer.mjs';
import { testSecretProtector } from './fixtures/secret-protector.mjs';
import { testConfig } from './fixtures/config.mjs';
import { gate } from './helpers.mjs';

const base='/api/transfers', preflight=base+'/preflight';
const request={sourceInstanceId:'test0001-aaaaaaaa',targetInstanceId:'test0002-bbbbbbbb',
  sourcePath:'outputs/test-001',disk:'data',requestId:'test-run-001'};
const proof={requestId:request.requestId,targetInstanceId:request.targetInstanceId,sourcePath:request.sourcePath,
  verified:true,actualDestination:DATA_ROOT+'test-001',manifestSha256:'a'.repeat(64)};
async function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-transfer-'));
  const f={dir,session:{state:'ready',accountName:'Synthetic',browserOpen:true},
    rows:[{id:request.sourceInstanceId,name:'实验机',region:'北京B区',stopped:true},
          {id:request.targetInstanceId,name:'存储机',region:'北京B区',stopped:true}],
    reads:0,clicks:0,summary:{remaining:3,targetRoot:DATA_ROOT}};
  f.page={
    instances:async()=>{f.reads++;return f.rows;},
    prepare:async()=>f.summary,
    submit:async(_,mark)=>{mark();f.clicks++;return {status:'submitted',platformId:'task123'};},
    query:async()=>null,
  };
  f.powerClicks=0;
  f.power={
    instances:async()=>f.rows,
    prepare:async id=>{f.prepared=id;},
    start:async(id,mark)=>{
      assert.equal(id,f.prepared);
      mark();f.powerClicks++;
      return {status:'submitted'};
    },
  };
  const autodl={sessionStatus:()=>f.session,instances:async()=>f.rows,
    withCardlessPage:async(owner,work)=>{
      assert.equal(owner,f.session.accountName);
      return work(f.power);
    },
    withTransferPage:async(owner,work)=>{
      assert.equal(owner,f.session.accountName);
      return work(f.page);
    },
  };
  f.start=async()=>{
    f.app=createApplication({runtimeDir:dir,adapters:{autodl},startEngine:false,secretProtector:testSecretProtector()});
    await new Promise((resolve,reject)=>{f.app.server.once('error',reject);f.app.server.listen(0,'127.0.0.1',resolve);});
    f.origin='http://127.0.0.1:'+f.app.server.address().port;
  };
  t.after(async()=>{await f.app.close();fs.rmSync(dir,{recursive:true,force:true});});
  await f.start();
  f.call=async(route,data,status=200)=>{
    const res=await fetch(f.origin+route,{headers:{'X-Local-Token':f.app.token,'Content-Type':'application/json'},
      ...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)})});
    const body=await res.json();
    assert.equal(res.status,status,JSON.stringify(body));
    return body;
  };
  return f;
}
test('本机授权、地址发现和归档调用示例可连用；预检不提交，原克隆配置不变',async t=>{
  const f=await fixture(t);
  assert.equal((await fetch(f.origin+base)).status,403);
  const location=path.join(f.dir,'local-api.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(location)),{pid:process.pid,origin:f.origin});
  const queueScript=await fetch(f.origin+'/copy-queue.js');
  assert.equal(queueScript.status,200);
  assert.doesNotMatch(await queueScript.text(),/\/api\/transfers['"]|\/preflight|start-without-gpu/);
  for(const asset of ['/','/account.js','/app.js'])
    assert.doesNotMatch(await (await fetch(f.origin+asset)).text(),/data-transfer-source|transfer-dialog|transfer-history|\/api\/transfers|start-without-gpu/);
  const task=f.app.store.create(testConfig({mode:'clone',copyDataDisk:true}));
  const before=structuredClone(task.config);
  const filename=path.join(f.dir,'request.json');
  fs.writeFileSync(filename,JSON.stringify(request));
  const run=(...args)=>runTransferCommand(args,{AUTODL_RUNTIME_DIR:f.dir});
  const check=await run('preflight',filename);
  assert.equal(check.canSubmit,true);
  assert.equal(check.source.id,request.sourceInstanceId);
  assert.equal(check.target.status,'已关机');
  assert.equal(check.remaining,3);
  assert.equal(check.sourceFullPath,DATA_ROOT+request.sourcePath);
  assert.equal(f.clicks,0);
  assert.deepEqual((await run('list')).transfers,[]);
  const item=await run('submit',filename);
  assert.equal(item.status,'submitted');
  assert.equal(item.actualDestination,null);
  assert.equal(item.progress,null);
  assert.equal(f.reads,2);
  assert.equal(f.clicks,1);
  assert.deepEqual(await run('get',item.transferId),item);
  assert.deepEqual((await run('find',request.requestId)).transfers,[item]);
  assert.deepEqual(task.config,before);
  assert.equal(f.app.store.tasks().length,1);
  const state=await f.call('/api/state');
  assert.equal(state.transfers,undefined);
  assert.equal(state.tasks.length,1);
  assert.equal(state.transferQueue.length,1);
  const [copy]=state.transferQueue;
  assert.equal(copy.id,'transfer-'+item.transferId);
  assert.equal(copy.status,'submitted');
  assert.equal(copy.source,'实验机');
  assert.equal(copy.target,'存储机');
  assert.equal(copy.sourcePath,request.sourcePath);
  for(const field of ['owner','platformId','requestId','manifestSha256','externalChecks','sourceFullPath'])
    assert.equal(field in copy,false,field);
  assert.equal(item.owner,undefined);
  await assert.rejects(runTransferCommand(['list'],{GPU_LOUNGE_URL:'https://example.org'}),/127\.0\.0\.1/);
  await f.app.close();
  assert.ok(!fs.existsSync(location));
});
test('同实例、非完整 ID、非法路径、系统盘、覆盖参数均在浏览器操作前拒绝',async t=>{
  const f=await fixture(t);
  for(const bad of [{targetInstanceId:request.sourceInstanceId},{sourceInstanceId:'12345'},{disk:'system'},{disk:null},
    {overwrite:true},{requestId:''},{targetPath:'custom'},...['','/','*','outputs/*','/root/autodl-tmp/x','a/..','./b',
      'a//b','a///','a/../b','a%2Fb','..\\x','a\nb','a/ b','a/ .','a?$','a[bb]','x;z','a\0b'].map(sourcePath=>({sourcePath}))])
    assert.equal((await f.call(base,{...request,...bad},400)).error,'TRANSFER_INPUT');
  assert.equal(f.reads,0);
});
test('跨地区、状态不明、重复行、额度用尽、目标冲突和落点不明阻止预检与提交',async t=>{
  const f=await fixture(t);
  async function blocked(re) {
    const result=await f.call(preflight,request);
    assert.equal(result.canSubmit,false);
    assert.match(result.reason,re);
    assert.equal((await f.call(base,request,409)).error,'TRANSFER_BLOCKED');
  }
  const source=f.rows[0];
  source.stopped=false;source.runningWithoutGpu=true;await blocked(/源实例关机/);
  source.runningWithoutGpu=false;source.running=true;await blocked(/源实例关机/);
  source.running=false;source.stopped=true;
  assert.equal(f.powerClicks,0);
  const target=f.rows[1];
  target.region='西北B区'; await blocked(/同地区/);
  target.region='北京B区';target.stopped=false;await blocked(/状态/);
  target.runningWithoutGpu=true;
  assert.equal((await f.call(preflight,request)).target.status,'运行中（无卡模式）');
  f.rows.push(target); await blocked(/唯一/);f.rows.pop();
  f.summary.remaining=0;await blocked(/用完/);
  f.summary.remaining=2;f.summary.reason='目标路径冲突';await blocked(/冲突/);
  f.summary={remaining:2,targetRoot:'/root/'};await blocked(/根目录/);
  assert.equal(f.clicks,0);
});
test('失效、验证码、页面互斥、切换账户和异常不泄露信息',async t=>{
  const f=await fixture(t);
  f.session.state='expired';assert.equal((await f.call(base,request,409)).error,'LOGIN_CHECK_REQUIRED');
  f.session.state='human_required';assert.equal((await f.call(preflight,request,409)).error,'HUMAN_REQUIRED');
  f.session.state='ready';f.app.engine.busy=true;assert.equal((await f.call(base,request,409)).error,'BUSY');
  f.app.engine.busy=false;
  f.page.prepare=async()=>{throw Error('secret-session-contents');};
  assert.doesNotMatch(JSON.stringify(await f.call(base,request,409)),/secret-session/);
  f.page.prepare=async()=>{f.session.accountName='Other';return f.summary;};
  await f.call(base,request,409);
  assert.equal(f.clicks,0);
});
test('同号并发、持久化重启、参数冲突、跨账户隔离和多请求号防重',async t=>{
  const f=await fixture(t),entered=gate(),release=gate();
  const original=f.page.prepare;
  f.page.prepare=async()=>{entered.resolve();await release.promise;return original();};
  const first=f.call(base,request);
  await entered.promise;
  const second=f.call(base,request);
  const changed={...request,sourcePath:'other'};
  assert.equal((await f.call(base,changed,409)).error,'TRANSFER_CONFLICT');
  release.resolve();
  const item=await first;
  assert.deepEqual(await second,item);
  await f.app.close();await f.start();
  assert.deepEqual(await f.call(base,request),item);
  await f.call(base,changed,409);
  await f.call(base,{...request,requestId:'duplicate'},409);
  assert.equal(f.clicks,1);
  f.session.accountName='Other';
  assert.deepEqual((await f.call(base)).transfers,[]);
  await f.call(base+'/'+item.transferId,undefined,404);
  await f.call(base,request,409);
});
test('提交前持久化、提交后断线及崩溃时只核查原单，不再次点击',async t=>{
  const f=await fixture(t);
  let snapshot;
  f.page.submit=async(_,mark)=>{
    mark();
    f.clicks++;
    snapshot=fs.readFileSync(f.app.store.file,'utf8');
    throw Error('untrusted page contents');
  };
  const item=await f.call(base,request);
  assert.equal(item.status,'needs_verification');
  assert.equal(JSON.parse(snapshot).transfers[0].status,'submitting');
  assert.deepEqual(await f.call(base,request),item);
  f.session.browserOpen=false;f.session.state='closed';
  assert.deepEqual((await f.call(base+'?requestId='+request.requestId)).transfers,[item]);
  await f.call(base,undefined,409);
  await f.app.close();
  fs.writeFileSync(f.app.store.file,snapshot);
  f.session.state='ready';f.session.browserOpen=true;await f.start();
  const restored=await f.call(base,request);
  assert.equal(restored.transferId,item.transferId);
  assert.equal(restored.status,'needs_verification');
  assert.equal((await f.call('/api/state')).transferQueue[0].status,'needs_verification');
  assert.equal(f.clicks,1);
});
test('人工核实未受理必须对应原记录，不触发拷贝，保留原回执和请求号防重',async t=>{
  const f=await fixture(t);
  const submit=f.page.submit;
  f.page.submit=async(_,mark)=>{mark();throw Error('transport closed');};
  const old=await f.call(base,request),route=base+'/'+old.transferId+'/resolve-not-submitted';
  const resolution={...request,confirmedNotSubmitted:true};
  const next={...request,requestId:request.requestId+'-retry'};
  assert.equal(old.status,'needs_verification');
  await f.call(base,next,409);
  for(const patch of [{confirmedNotSubmitted:false},{confirmedNotSubmitted:'true'},{requestId:next.requestId},
    {sourcePath:'other'},{sourceInstanceId:'wrong001-aaaaaaaa'},{targetInstanceId:'wrong002-bbbbbbbb'}])
    await f.call(route,{...resolution,...patch},409);
  await f.call(route,{...resolution,overwrite:true},400);
  f.session.accountName='Other';
  await f.call(route,resolution,404);
  f.session.accountName='Synthetic';
  const filename=path.join(f.dir,'reconcile.json');
  fs.writeFileSync(filename,JSON.stringify(resolution));
  const resolved=await runTransferCommand(['resolve-not-submitted',old.transferId,filename],{AUTODL_RUNTIME_DIR:f.dir});
  assert.equal(resolved.status,'failed');
  assert.equal(resolved.resolution.previousStatus,old.status);
  assert.equal(resolved.resolution.previousReason,old.reason);
  assert.equal(resolved.resolution.status,'not_submitted');
  assert.deepEqual(await f.call(route,resolution),resolved);
  f.page.submit=submit;
  await f.app.close();await f.start();
  assert.deepEqual(await f.call(base,request),resolved);
  assert.equal((await f.call(preflight,next)).canSubmit,true);
  assert.equal(f.clicks,0);
  const retry=await f.call(base,next);
  assert.notEqual(retry.transferId,old.transferId);
  assert.deepEqual(await f.call(base,next),retry);
  await f.call(base+'/'+retry.transferId+'/resolve-not-submitted',{...next,confirmedNotSubmitted:true},409);
  assert.equal(f.clicks,1);
});
test('有平台任务号、进度或实际落点时不接受未受理声明',async t=>{
  const f=await fixture(t);
  const old=await f.call(base,request);
  const row=f.app.store.data.transfers[0];
  for(const evidence of [{platformId:'task123'},{progress:0},{actualDestination:DATA_ROOT+'test'}]){
    Object.assign(row,{status:'needs_verification',platformId:null,progress:null,actualDestination:null},evidence);
    await f.call(base+'/'+old.transferId+'/resolve-not-submitted',{...request,confirmedNotSubmitted:true},409);
    assert.equal(row.status,'needs_verification');
  }
});
test('无证据保留阶段；平台进度和外部清单核验分开，拒绝写错目标、伪路径与改写核验',async t=>{
  const f=await fixture(t);
  const item=await f.call(base,request),route=base+'/'+item.transferId;
  const check=await f.call(route+'/refresh',{});
  assert.equal(check.status,'submitted');assert.match(check.queryMessage,/核验/);
  f.page.query=async()=>({status:'copying',progress:37});
  assert.equal((await f.call(route+'/refresh',{})).progress,37);
  f.page.query=async()=>({status:'completed'});
  const completed=await f.call(route+'/refresh',{});
  assert.equal(completed.status,'completed');assert.equal(completed.actualDestination,null);
  for(const bad of [{requestId:'bad'},{targetInstanceId:'wrong'},{manifestSha256:'bad'},
    {verified:false},{actualDestination:DATA_ROOT+'../xx'},{actualDestination:DATA_ROOT}])
    await f.call(route+'/verify',{...proof,...bad},400);
  const result=await f.call(route+'/verify',proof);
  assert.equal(result.status,'verified');assert.equal(result.actualDestination,proof.actualDestination);
  assert.deepEqual(await f.call(route+'/verify',proof),result);
  await f.call(route+'/verify',{...proof,actualDestination:DATA_ROOT+'other'},409);
  assert.deepEqual(await f.call(route),result);
});
test('写入回执失败不点击，慢查询不覆盖并发清单核验',async t=>{
  const f=await fixture(t),save=f.app.store.save;
  f.app.store.save=()=>{throw Error('disk');};
  const failure=await f.call(base,request,500);
  f.app.store.save=save;
  assert.equal(failure.error,'TRANSFER_SAVE');assert.equal(f.clicks,0);
  const item=await f.call(base,request),route=base+'/'+item.transferId;
  const entered=gate(),release=gate();
  f.page.query=async()=>{entered.resolve();await release.promise;return {status:'copying'};};
  const waiting=f.call(route+'/refresh',{});
  await entered.promise;
  const result=await f.call(route+'/verify',proof);
  release.resolve();
  assert.deepEqual(await waiting,result);
  assert.equal((await f.call(route)).status,'verified');
});
async function liveCopy(t,progress=0,metrics={}) {
  const f=await fixture(t);
  f.samples=0; f.closes=0;
  f.page.submit=async(_,mark)=>{
    mark(); f.clicks++;
    return {status:'copying',progressSource:'dialog',progress,...metrics};
  };
  f.page.observe=()=>({
    read:async()=>{f.samples++;return f.read();},
    close:async()=>{f.closes++;},
  });
  f.page.query=async()=>assert.fail('不应新开页面查询表格');
  f.row=await f.call(base,request);
  f.route=base+'/'+f.row.transferId;
  return f;
}
test('同名实例仍可区分，提交中的卡片不显示误报，预检和提交只各执行一次',async t=>{
  const f=await fixture(t);
  for(const row of f.rows) row.name='同名实例';
  const marked=gate(),release=gate();
  f.page.submit=async(_,mark)=>{
    mark();f.clicks++;marked.resolve();
    await release.promise;
    return {status:'submitted'};
  };
  await f.call(preflight,request);
  assert.deepEqual((await f.call('/api/state')).transferQueue,[]);
  const submitting=f.call(base,request);
  await marked.promise;
  try {
    const [copy]=(await f.call('/api/state')).transferQueue;
    assert.equal(copy.status,'submitting');
    assert.ok(copy.source.includes(request.sourceInstanceId));
    assert.ok(copy.target.includes(request.targetInstanceId));
    assert.equal(f.clicks,1);
    assert.equal(f.reads,2);
  } finally {release.resolve();await submitting;}
});
test('队列随拷贝变化，按登录账户隔离，完成提醒跨重启且核验不重复触发',async t=>{
  const f=await liveCopy(t,null,{copiedSize:'6.75GB',speed:'83.59MB/s'});
  const queue=async()=>(await f.call('/api/state')).transferQueue;
  const light=()=>taskIndicator(f.app.store.tasks(),Date.now(),f.app.transfers.queue());
  const open=()=>acknowledgeCompletions(f.app.store,f.app.transfers.visibleRecords());
  const [copy]=await queue();
  assert.equal(copy.status,'copying');
  assert.equal(copy.copiedSize,'6.75GB');
  assert.equal(copy.speed,'83.59MB/s');
  assert.equal(light(),'copying');
  assert.equal(f.samples,0);
  f.read=async()=>({status:'copying',copiedSize:'19.73GB',speed:'99.86MB/s'});
  await f.call(f.route+'/refresh',{});
  assert.equal((await queue())[0].copiedSize,'19.73GB');
  f.read=async()=>({status:'completed'});
  const done=await f.call(f.route+'/refresh',{});
  assert.equal(done.completionUnread,undefined);
  assert.equal((await queue())[0].speed,null);
  assert.equal((await queue())[0].completionUnread,true);
  assert.equal(light(),'copied');
  await f.app.close();await f.start();
  f.session.accountName='Other';
  assert.deepEqual(await queue(),[]);
  assert.equal(light(),null);
  open();
  f.session.accountName='Synthetic';
  f.session.browserOpen=false;
  assert.deepEqual(await queue(),[]);
  f.session.browserOpen=true;
  assert.equal(light(),'copied');
  open();
  assert.equal((await queue())[0].completionUnread,false);
  assert.equal(light(),null);
  await f.call(f.route+'/verify',proof);
  assert.equal((await queue())[0].status,'verified');
  assert.equal(light(),null);
  await f.app.close();await f.start();
  assert.equal(light(),null);
  assert.deepEqual(f.app.store.tasks(),[]);
  assert.equal(f.clicks,1);
});
test('总量为可选元数据，预检读取平台值，手动值优先且不会改变提交身份',async t=>{
  const f=await fixture(t);
  for(const totalSizeBytes of [0,-1,1.2,null,'123',Number.MAX_SAFE_INTEGER+1])
    await f.call(preflight,{...request,totalSizeBytes},400);
  assert.equal(f.reads,0);
  f.summary.totalSizeBytes=32000000000;
  const auto=await f.call(preflight,request);
  assert.equal(auto.totalSizeBytes,f.summary.totalSizeBytes);
  assert.equal(auto.totalSizeMode,'auto');
  const first=await f.call(base,{...request,totalSizeBytes:24000000000});
  assert.equal(first.totalSizeBytes,24000000000);
  assert.equal(first.totalSizeMode,'manual');
  assert.deepEqual(await f.call(base,request),first);
  assert.equal((await f.call(base+'/'+first.transferId+'/size',{mode:'auto'})).totalSizeBytes,32000000000);
  await f.call(base,{...request,totalSizeBytes:42000000000,requestId:'retry'},409);
  assert.equal(f.clicks,1);
});

test('估算进度独立于平台进度，动态总量、单位、速度归零与切换总量模式',async t=>{
  const f=await liveCopy(t,null,{speed:'99.70MB/s',copiedSize:'16.76GB'});
  const post=(data,status)=>f.call(f.route+'/size',data,status);
  assert.equal(f.row.estimatedProgress,null);
  assert.equal(f.row.etaSeconds,null);
  f.read=async()=>({status:'copying',copiedSize:'16.76GB',speed:'99.70MB/s',totalSizeBytes:23700000000});
  const row=await f.call(f.route+'/refresh',{});
  assert.equal(row.estimatedProgress,70.7);
  assert.equal(row.etaSeconds,70);
  assert.equal(row.progress,null);
  assert.equal(row.copiedBytes,16760000000);
  assert.equal(row.speedBytesPerSecond,99700000);
  assert.equal((await f.call('/api/state')).transferQueue[0].estimatedProgress,70.7);
  for(const totalSizeBytes of [1,1.7,'100000000000',-1,0]) await post({mode:'manual',totalSizeBytes},400);
  await post({mode:'auto',totalSizeBytes:1},400);
  const custom=await post({mode:'manual',totalSizeBytes:33520000000});
  assert.equal(custom.estimatedProgress,50);
  const hidden=await post({mode:'unknown'});
  assert.equal(hidden.estimatedProgress,null);
  assert.equal(hidden.totalSizeBytes,null);
  assert.equal((await post({mode:'auto'})).totalSizeBytes,23700000000);
  f.read=async()=>({status:'copying',copiedSize:'16GiB',speed:'0.00MiB/s'});
  const paused=await f.call(f.route+'/refresh',{});
  assert.equal(paused.etaSeconds,null);
  assert.equal(paused.copiedBytes,16*1024**3);
  f.read=async()=>({status:'copying',copiedSize:'24GiB',speed:'2MiB/s'});
  const exceeded=await f.call(f.route+'/refresh',{});
  assert.equal(exceeded.estimatedProgress,99.9);
  assert.equal(exceeded.status,'copying');
  assert.equal(exceeded.speedBytesPerSecond,2*1024**2);
  assert.equal(exceeded.etaSeconds,null);
  assert.equal(f.clicks,1);
});

test('删除期间进度窗口继续，保留防重、完成事件与按账户撤销，重启后仍生效',async t=>{
  const f=await liveCopy(t,null,{copiedSize:'1GB',speed:'100MB/s'});
  const queue=async()=>(await f.call('/api/state')).transferQueue;
  const remove=(body,status)=>f.call(f.route+'/delete',body,status);
  await remove({},400);
  f.session.accountName='Other';
  await remove({confirmed:true},404);
  f.session.accountName='Synthetic';
  const entered=gate(),resume=gate();
  f.read=async()=>{entered.resolve();await resume.promise;return {status:'completed'}};
  const pending=f.call(f.route+'/refresh',{});
  await entered.promise;
  const deleted=await remove({confirmed:true});
  assert.deepEqual(await queue(),[]);
  assert.equal(f.closes,0);
  assert.equal((await f.call(base,request)).transferId,f.row.transferId);
  await f.call(base,{...request,requestId:'second'},409);
  resume.resolve();
  assert.equal((await pending).status,'completed');
  assert.equal(f.closes,1);
  assert.deepEqual(await queue(),[]);
  assert.equal(f.clicks,1);
  assert.equal(f.app.transfers.visibleRecords().length,0);
  await f.app.close();await f.start();
  assert.deepEqual(await queue(),[]);
  await f.call(f.route+'/restore',{deletedAt:deleted.deletedAt-1},409);
  await f.call(f.route+'/restore',{deletedAt:deleted.deletedAt});
  assert.equal((await queue())[0].completionUnread,true);
  await f.call(f.route+'/read',{});
  assert.equal((await queue())[0].completionUnread,false);
  await f.call(f.route+'/size',{mode:'auto'},409);
});

test('任务队列写入失败时不丢记录，不影响数据盘观察器',async t=>{
  const f=await liveCopy(t,null,{copiedSize:'2GB',speed:'80MB/s'});
  const original=f.app.store.save;
  try {
    f.app.store.save=()=>{throw Error('disk full')};
    await f.call(f.route+'/delete',{confirmed:true},500);
    await f.call(f.route+'/size',{mode:'manual',totalSizeBytes:32000000000},500);
    const [copy]=f.app.transfers.queue();
    assert.equal(copy.tracking,true);
    assert.equal(copy.totalSizeBytes,null);
  } finally {f.app.store.save=original}
});

test('没有平台任务号也能在后台更新进度，查询不抢占浏览器，100% 仍等待明确完成',async t=>{
  const f=await liveCopy(t);
  assert.equal(f.row.platformId,null);
  assert.equal(f.row.tracking,true);
  assert.equal(f.row.progress,0);
  assert.equal(f.app.engine.busy,false);
  const read=gate();
  const save=f.app.store.save.bind(f.app.store);
  f.app.store.save=()=>{save();read.resolve();};
  f.read=async()=>({status:'copying',progress:24.5});
  await Promise.race([read.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('没有轮询')),5500).unref())]);
  assert.equal((await f.call(f.route)).progress,24.5);
  assert.equal((await f.call(base+'?requestId='+request.requestId)).transfers[0].tracking,true);
  f.read=async()=>({status:'copying',progress:100});
  f.app.engine.busy=true;
  const atEnd=await f.call(f.route+'/refresh',{});
  assert.equal(atEnd.status,'copying');
  assert.equal(atEnd.progress,100);
  assert.equal((await f.call(base,request)).tracking,true);
  f.read=async()=>({status:'completed'});
  const done=await f.call(f.route+'/refresh',{});
  f.app.engine.busy=false;
  assert.equal(done.status,'completed');
  assert.equal(done.actualDestination,null);
  assert.equal(f.closes,1);
  assert.equal(f.clicks,1);
  assert.equal(f.reads,1);
  assert.deepEqual(await f.call(f.route+'/refresh',{}),done);
});
test('无百分比时按拷贝量和速度更新 API 和 watch，完成后停止测速并保留最后读数',async t=>{
  const f=await liveCopy(t,null,{speed:'95.78MB/s',copiedSize:'9.97GB'});
  const readings=[
    {status:'copying',speed:'95.78MB/s',copiedSize:'9.97GB'},
    {status:'copying',speed:'101.09MB/s',copiedSize:'9.97GB'},
    {status:'copying',speed:'101.09MB/s',copiedSize:'13.77GB'},
    {status:'completed'},
  ];
  const lines=[];
  const result=await watchTransfer(f.row.transferId,{AUTODL_RUNTIME_DIR:f.dir},s=>lines.push(JSON.parse(s)),async()=>{
    const next=readings.shift();
    assert.ok(next);
    f.read=async()=>next;
    await f.call(f.route+'/refresh',{});
  });
  assert.deepEqual(lines.map(r=>[r.status,r.copiedSize,r.speed,r.progress,r.tracking]),[
    ['copying','9.97GB','95.78MB/s',null,true],
    ['copying','9.97GB','101.09MB/s',null,true],
    ['copying','13.77GB','101.09MB/s',null,true],
    ['completed','13.77GB',null,null,false],
  ]);
  assert.equal(result.platformId,null);
  assert.equal(f.closes,1);
  assert.equal(f.clicks,1);
});
test('命令行 watch 仅查询本机回执，忽略相同的进度，明确失败后停止',async t=>{
  const f=await liveCopy(t,1);
  const log=[];
  let i=0;
  const result=await watchTransfer(f.row.transferId,{AUTODL_RUNTIME_DIR:f.dir},s=>log.push(JSON.parse(s)),async ms=>{
    assert.equal(ms,2000);
    assert.ok(++i<=3);
    if(i===1) return;
    f.read=async()=>i===2?{status:'copying',progress:99}:{status:'failed',reason:'拷贝失败'};
    await f.call(f.route+'/refresh',{});
  });
  assert.deepEqual(log.map(row=>[row.status,row.progress]),[['copying',1],['copying',99],['failed',null]]);
  assert.equal(result.status,'failed');
  assert.equal(f.closes,1);
  assert.equal(f.clicks,1);
});
test('拷贝窗口断开只保留最后已知百分比，阻止重发和登记未受理',async t=>{
  const f=await liveCopy(t,37);
  f.read=async()=>{throw Error('secret browser details');};
  const row=await f.call(f.route+'/refresh',{});
  assert.equal(row.status,'needs_verification');
  assert.equal(row.progress,37);
  assert.doesNotMatch(row.reason,/secret/);
  assert.equal(f.closes,1);
  await f.call(f.route+'/resolve-not-submitted',{...request,confirmedNotSubmitted:true},409);
  await f.call(base,{...request,requestId:'again'},409);
  assert.equal(f.clicks,1);
});
test('关闭服务释放进度标签页，重启后不会伪装成仍在追踪或重复提交',async t=>{
  const f=await liveCopy(t,null,{speed:'99.86MB/s',copiedSize:'19.73GB'});
  await f.app.close();
  assert.equal(f.closes,1);
  await f.start();
  const row=await f.call(f.route);
  assert.equal(row.status,'needs_verification');
  assert.equal(row.tracking,false);
  assert.equal(row.progress,null);
  assert.equal(row.copiedSize,'19.73GB');
  assert.equal(row.speed,null);
  const [copy]=(await f.call('/api/state')).transferQueue;
  assert.equal(copy.status,'needs_verification');
  assert.equal(copy.speed,null);
  assert.equal(copy.copiedSize,'19.73GB');
  assert.equal(copy.completionUnread,false);
  assert.deepEqual(await f.call(base,request),row);
  await f.call(f.route+'/resolve-not-submitted',{...request,confirmedNotSubmitted:true},409);
  assert.equal(f.clicks,1);
});
test('外部核验优先，正在读取的窗口不能改写已核验状态',async t=>{
  const f=await liveCopy(t);
  const entered=gate(),release=gate();
  f.read=async()=>{entered.resolve();await release.promise;return {status:'failed'};};
  const refreshing=f.call(f.route+'/refresh',{});
  await entered.promise;
  const verified=await f.call(f.route+'/verify',proof);
  release.resolve();
  assert.deepEqual(await refreshing,verified);
  assert.equal(f.closes,1);
  assert.equal(verified.status,'verified');
});
test('读取进度期间切换账户，丢弃读到的结果并关闭原进度窗口',async t=>{
  const f=await liveCopy(t,12);
  f.read=async()=>{f.session.accountName='Other';return {status:'completed'};};
  await f.call(f.route+'/refresh',{},409);
  assert.equal(f.closes,1);
  assert.equal((await f.call(base)).transfers.length,0);
  f.session.accountName='Synthetic';
  assert.equal((await f.call(f.route)).status,'needs_verification');
  assert.equal((await f.call(f.route)).progress,12);
});
const startPath='/api/autodl/start-without-gpu';
const boot={instanceId:request.targetInstanceId,requestId:'test-start-001',paidConsent:true};
test('按实例 ID 无卡开机，预检只读，提交后重启可查回执，重试不重复开机',async t=>{
  const f=await fixture(t);
  const run=(...args)=>runTransferCommand(args,{AUTODL_RUNTIME_DIR:f.dir});
  const filename=path.join(f.dir,'boot.json');
  fs.writeFileSync(filename,JSON.stringify(boot));
  assert.equal((await fetch(f.origin+startPath+'?requestId='+boot.requestId)).status,403);
  assert.equal((await run('instances')).instances[1].id,boot.instanceId);
  const preview=await run('cardless-check',filename);
  assert.equal(preview.canSubmit,true);
  assert.equal(preview.instance.id,boot.instanceId);
  assert.equal(f.powerClicks,0);
  const result=await run('cardless-start',filename);
  assert.equal(result.status,'submitted');
  assert.equal(result.instanceId,boot.instanceId);
  assert.equal(result.owner,undefined);
  await f.app.close();await f.start();
  assert.deepEqual(await run('cardless-receipt',boot.requestId),result);
  assert.deepEqual(await run('cardless-start',filename),result);
  assert.equal((await f.call(startPath,{...boot,instanceId:request.sourceInstanceId},409)).error,'CARDLESS_CONFLICT');
  assert.equal(f.powerClicks,1);
  assert.equal(f.clicks,0);
  assert.deepEqual(f.app.store.tasks(),[]);
  f.session.accountName='Other';
  await f.call(startPath+'?requestId='+boot.requestId,undefined,404);
  await f.call(startPath,boot,409);
});
test('未明确授权、别名、运行中、其他无卡实例、状态不明、账户切换均不点开机',async t=>{
  const f=await fixture(t);
  const [,target]=f.rows;
  for(const override of [{paidConsent:'true'},{paidConsent:false},{instanceId:'机器名称'},{instanceId:'12345'},
    {mode:'normal'},{requestId:''},{targetInstanceId:boot.instanceId}])
    await f.call(startPath,{...boot,...override},400);
  f.session.state='expired';
  await f.call(startPath,boot,409);
  f.session.state='ready';
  f.app.engine.busy=true;
  assert.equal((await f.call(startPath,boot,409)).error,'BUSY');
  f.app.engine.busy=false;
  f.rows.push(target);
  await f.call(startPath,boot,409);
  f.rows.pop();
  target.stopped=false;
  for(const props of [{},{running:true},{failed:true},{stopped:true,progress:'数据盘复制中'}]) {
    f.rows[1]={...target,...props};
    assert.equal((await f.call(startPath+'/preflight',boot)).canSubmit,false);
    await f.call(startPath,boot,409);
  }
  f.rows[1]={...target,stopped:true};
  f.rows[0]={...f.rows[0],stopped:false,running:false,runningWithoutGpu:true};
  assert.match((await f.call(startPath,boot,409)).message,/其他无卡/);
  f.rows[0].runningWithoutGpu=false;
  f.power.prepare=async()=>{f.session.accountName='Other';};
  await f.call(startPath,boot,409);
  assert.equal(f.powerClicks,0);
});
test('已无卡运行时不再开机，写盘失败不点击，提交后断线只返回待核实',async t=>{
  const f=await fixture(t);
  f.rows[1].stopped=false;f.rows[1].runningWithoutGpu=true;
  assert.equal((await f.call(startPath,boot)).status,'already_running');
  f.rows[1].stopped=true;f.rows[1].runningWithoutGpu=false;
  const next={...boot,requestId:'test-start-002'};
  const save=f.app.store.save;
  f.app.store.save=()=>{throw Error('disk');};
  await f.call(startPath,next,500);
  f.app.store.save=save;
  assert.equal(f.powerClicks,0);
  f.power.start=async(id,mark)=>{mark();f.powerClicks++;throw Error('private account contents');};
  const result=await f.call(startPath,next);
  assert.equal(result.status,'needs_verification');
  assert.doesNotMatch(result.reason,/private/);
  assert.deepEqual(await f.call(startPath,next),result);
  assert.equal(f.powerClicks,1);
});
test('克隆 API 选源和新 GPU 配置，拒绝将已有实例 ID 当作新实例目标',async t=>{
  const f=await fixture(t);
  const run=(...args)=>runTransferCommand(args,{AUTODL_RUNTIME_DIR:f.dir});
  Object.assign(f.rows[1],{gpuModel:'RTX 4090',gpuCount:1});
  const clone={mode:'clone',sourceId:request.targetInstanceId,gpuModel:'A100 80GB',gpuCount:2,
    regions:['北京B区'],pricePolicy:'official',copyDataDisk:false,action:'observe'};
  const filename=path.join(f.dir,'clone.json');
  fs.writeFileSync(filename,JSON.stringify(clone));
  await f.call('/api/tasks',{...clone,targetInstanceId:request.sourceInstanceId},400);
  await f.call('/api/tasks',{...clone,targetId:request.sourceInstanceId},400);
  const {task}=await run('clone',filename);
  const result=await run('task',task.id);
  assert.equal(result.task.config.sourceId,clone.sourceId);
  assert.equal(result.task.config.gpuModel,'A100 80GB');
  assert.equal(result.task.config.gpuCount,2);
  assert.equal(result.task.config.copyDataDisk,false);
  assert.equal(f.powerClicks+f.clicks,0);
  assert.equal(f.app.store.tasks().length,1);
  await f.call('/api/tasks/unknown',undefined,404);
});
