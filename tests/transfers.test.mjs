import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.mjs';
import { DATA_ROOT } from '../src/transfers.mjs';
import { runTransferCommand } from '../scripts/transfer.mjs';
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
    rows:[{id:request.sourceInstanceId,name:'实验机',region:'北京B区',running:true},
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
  assert.equal((await fetch(f.origin+'/transfers.js')).status,404);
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
  assert.equal((await f.call('/api/state')).transfers,undefined);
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
  assert.equal(f.clicks,1);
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
  f.rows[0]={...f.rows[0],running:false,runningWithoutGpu:true};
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
