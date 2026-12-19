import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.mjs';
import { normalizeInstanceSshCommand } from '../src/instances.mjs';
import { SyntheticAdapter } from './fixtures/synthetic-adapter.mjs';
import { gate } from './helpers.mjs';
const TOKEN='synthetic-account-wallet-token';
const source=()=>({id:'syntheticsource-abcdef12',region:'北京B区',gpuModel:'A100 80GB',gpuCount:2,stopped:true,running:false});
const config=(extra={})=>({provider:'autodl',mode:'clone',action:'observe',gpuModel:'A100 80GB',gpuCount:2,regions:['北京B区'],sourceId:source().id,maxGpuHourly:3,maxTotalHourly:6,maxStorageDaily:1,...extra});
async function fixture(t,startEngine=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'autodl-account-isolated-'));let rows=[source()],calls=0,walletCalls=0,balance=100000,ready=true,wait=null;
 const autodl=Object.assign(new SyntheticAdapter(),{sessionStatus:()=>({state:ready?'ready':'expired',browserOpen:ready}),instances:async()=>{calls++;if(wait)await wait.promise;return rows;}});
 const app=createApplication({runtimeDir:dir,startEngine,adapters:{autodl},walletOptions:{fetchImpl:async()=>{walletCalls++;return new Response(JSON.stringify({code:'Success',data:{assets:balance,voucher_balance:50000}}));}}});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 t.after(async()=>{await app.close();const target=path.resolve(dir);if(!target.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(target).startsWith('autodl-account-isolated-'))throw Error('bad cleanup');fs.rmSync(target,{recursive:true,force:true});});
 const request=(url,data,headers={})=>fetch(base+url,{method:data===undefined?'GET':'POST',headers:{'X-Local-Token':app.token,...(data===undefined?{}:{'Content-Type':'application/json'}),...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});
 return {app,dir,base,request,get calls(){return calls;},get walletCalls(){return walletCalls;},set rows(v){rows=v;},set ready(v){ready=v;},set balance(v){balance=v;},set wait(v){wait=v;}};
}
test('实例同步只返回选择所需字段，轮询状态使用缓存而不访问平台',async t=>{
 const f=await fixture(t);let state=await(await f.request('/api/state')).json();assert.deepEqual(state.autodlInstances.instances,[]);assert.equal(f.calls,0);
 f.rows=[{...source(),name:'轨迹预测器训练',sshPassword:'must-not-return',privateUrl:'must-not-return'},{...source(),id:'syntheticrunning-abcdef12',running:true,stopped:false}];
 const result=await(await f.request('/api/autodl/instances',{})).json();assert.equal(result.instances.length,2);assert.equal(result.instances[0].name,'轨迹预测器训练');assert.equal(result.instances[1].name,'');assert.equal(result.instances[0].cloneable,true);assert.equal(result.instances[1].cloneable,false);assert.equal(JSON.stringify(result).includes('must-not-return'),false);
 for(let i=0;i<3;i++)state=await(await f.request('/api/state')).json();assert.equal(f.calls,1);assert.equal(state.autodlInstances.instances.length,2);f.ready=false;state=await(await f.request('/api/state')).json();assert.deepEqual(state.autodlInstances.instances,[]);
});
test('SSH 指令只按实例 ID 单独读取，返回值不会进入实例同步、状态或任务文件',async t=>{
 const f=await fixture(t), id='syntheticrunning-abcdef12', sshCommand='ssh -p 18431 root@connect.westb.seetacloud.com';
 let calls=0, value=sshCommand;
 f.rows=[{...source(),id,stopped:false,running:true,sshCommand,sshPassword:'private-test-value'}];
 f.app.adapters.autodl.instanceSshCommand=async instanceId=>{assert.equal(instanceId,id);calls++;return value;};
 const sync=await f.request('/api/autodl/instances',{});
 const snapshot=await sync.json();
 assert.equal(snapshot.instances[0].sshAvailable,true);
 assert.doesNotMatch(JSON.stringify(snapshot),/18431|private-test-value/);
 assert.equal(calls,0);
 const endpoint='/api/autodl/instance-ssh';
 assert.equal((await f.request(endpoint,{instanceId:'invalid'})).status,400);
 f.ready=false;assert.equal((await f.request(endpoint,{instanceId:id})).status,409);assert.equal(calls,0);
 f.ready=true;const result=await f.request(endpoint,{instanceId:id});
 assert.equal(result.status,200);assert.equal(result.headers.get('cache-control'),'no-store');
 assert.deepEqual(await result.json(),{instanceId:id,sshCommand});
 value=sshCommand+'\nprivate-test-value';
 const bad=await f.request(endpoint,{instanceId:id});assert.equal(bad.status,409);assert.doesNotMatch(await bad.text(),/private-test-value/);
 assert.doesNotMatch(await (await f.request('/api/state')).text(),/18431|private-test-value/);
 assert.doesNotMatch(JSON.stringify(f.app.store.data),/18431|private-test-value/);
});
test('SSH 登录指令只接受 AutoDL 主机和有效端口',()=>{
 assert.equal(normalizeInstanceSshCommand('ssh  -p  00222  root@REGION-1.autodl.com'),'ssh -p 222 root@region-1.autodl.com');
 for(const value of [null,'ssh -p 0 root@connect.seetacloud.com','ssh -p 65536 root@connect.seetacloud.com','ssh -p 22 root@autodl.com.example.org',
   'ssh -p 22 root@x.seetacloud.com; exit','ssh -p 22 root@x..seetacloud.com','ssh -p 22 root@x.seetacloud.com\nsecond line']){
   assert.equal(normalizeInstanceSshCommand(value),null);
 }
});
test('新账号接口沿用本地Token和同源限制，无权限不查询实例或余额',async t=>{
 const f=await fixture(t);for(const url of ['/api/autodl/instances','/api/autodl/instance-ssh','/api/wallet/token','/api/wallet/refresh','/api/wallet/preflight','/api/wallet/clear-token']){
 assert.equal((await f.request(url,{token:TOKEN},{'X-Local-Token':'invalid'})).status,403);assert.equal((await f.request(url,{token:TOKEN},{Origin:'https://untrusted.example.test'})).status,403);}
 assert.equal(f.calls,0);assert.equal(f.walletCalls,0);f.ready=false;assert.equal((await f.request('/api/autodl/instances',{})).status,409);
});
test('实例同步与引擎浏览器操作互斥，等待期间本地状态仍可读取',async t=>{
 const f=await fixture(t),release=gate();f.wait=release;const pending=f.request('/api/autodl/instances',{});
 while(!f.calls)await new Promise(resolve=>setTimeout(resolve,1));assert.equal(f.app.engine.busy,true);assert.equal((await f.request('/api/autodl/instances',{})).status,409);assert.equal((await f.request('/api/state')).status,200);release.resolve();assert.equal((await pending).status,200);assert.equal(f.app.engine.busy,false);
});
test('建立克隆任务重新读取源，拒绝删除、开机、地区不一致或无法识别的源；目标型号和卡数可以与源不同',async t=>{
 const f=await fixture(t);await f.request('/api/autodl/instances',{});
 for(const rows of [[],[{...source(),running:true,stopped:false}],[{...source(),region:'重庆A区'}],[{...source(),gpuModel:''}]]){
 f.rows=rows;const r=await f.request('/api/tasks',config());assert.equal(r.status,409);assert.match((await r.json()).error,/SOURCE_(MISMATCH|UNAVAILABLE)/);assert.equal(f.app.store.tasks().length,0);assert.equal(f.app.engine.busy,false);}
 // 源实例是 A100 40GB × 1，目标选 A100 80GB × 2：克隆到其他型号和卡数；CUDA 不由用户填写，首次检查时从源实例读取。
 f.rows=[{...source(),gpuModel:'A100 40GB',gpuCount:1}];const r=await f.request('/api/tasks',config({copyDataDisk:false,cuda:'13.2'}));assert.equal(r.status,201);
 const {task}=await r.json();assert.equal(task.config.copyDataDisk,false);assert.equal(task.config.gpuModel,'A100 80GB');assert.equal(task.config.gpuCount,2);assert.equal(task.config.cuda,'');assert.equal(f.calls,6);
});
test('余额Token只存在内存，状态和保存文件不回显；清除后预检失效',async t=>{
 const f=await fixture(t);const result=await f.request('/api/wallet/token',{token:TOKEN});assert.equal(result.status,200);assert.equal((await result.json()).wallet.snapshot.balance,100);
 assert.equal((await(await f.request('/api/state')).text()).includes(TOKEN),false);for(const file of fs.readdirSync(f.dir)){const p=path.join(f.dir,file);if(fs.statSync(p).isFile())assert.equal(fs.readFileSync(p,'utf8').includes(TOKEN),false);}
 await f.request('/api/wallet/clear-token',{});assert.equal((await f.request('/api/wallet/refresh',{})).status,409);assert.equal(f.app.wallet.publicState().configured,false);
});
test('真实自动创建和克隆启用余额保护时无Token或余额不足均不入队',async t=>{
 const f=await fixture(t);for(const mode of ['create','clone']){
 const before=f.app.store.tasks().length;const c=config({mode,action:'execute',paidConsent:true,balanceGuard:true,imagePath:['PyTorch','2.1.0','3.10(ubuntu22.04)','12.1']});
 assert.equal((await f.request('/api/tasks',c)).status,409);f.balance=1000;await f.request('/api/wallet/token',{token:TOKEN});let r=await f.request('/api/tasks',c);assert.equal((await r.json()).error,'BALANCE_INSUFFICIENT');assert.equal(f.app.store.tasks().length,before);
 f.balance=100000;r=await f.request('/api/tasks',c);assert.equal(r.status,201);const {task}=await r.json();assert.equal(task.balanceCheck.basis,'limits');await f.request('/api/tasks/'+task.id+'/cancel',{});await f.request('/api/wallet/clear-token',{});
 }
});
test('余额保护关闭或仅监测可以不配置Token，预算预检本身不要求付费授权',async t=>{
 const f=await fixture(t);assert.equal((await f.request('/api/tasks',config())).status,201);await f.request('/api/tasks/'+f.app.store.tasks()[0].id+'/cancel',{});
 assert.equal((await f.request('/api/tasks',config({action:'execute',paidConsent:true,balanceGuard:false}))).status,201);assert.equal(f.walletCalls,0);
 await f.request('/api/wallet/token',{token:TOKEN});const r=await f.request('/api/wallet/preflight',config({action:'execute',paidConsent:false,expectedHours:2,balanceReserve:1}));assert.equal(r.status,200);assert.equal((await r.json()).check.required,14);assert.equal(f.app.store.tasks().length,2);
});

test('后台十分钟刷新实例并推送到状态接口，账户切换时丢弃上一次同步结果',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-19T13:00:00+08:00')});
  const f=await fixture(t,true), adapter=f.app.adapters.autodl;
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
  const snapshot=async()=> (await (await f.request('/api/state')).json()).autodlInstances;
  let owner='A', reads=0, wait;
  adapter.sessionStatus=()=>({state:'ready',browserOpen:true,accountName:owner,readySince:1});
  adapter.backgroundInstances=async()=>{
    reads++;
    if(wait) await wait.promise;
    return [{...source(),stopped:false,runningWithoutGpu:true,sshPassword:'private-test'}];
  };
  await f.request('/api/autodl/instances',{});
  assert.equal((await snapshot()).instances[0].status,'已关机');
  await tick(599999);
  assert.equal(reads,0);
  await tick(1);
  assert.equal(reads,1);
  const state=await snapshot();
  assert.equal(state.instances[0].status,'运行中（无卡模式）');
  assert.doesNotMatch(JSON.stringify(state),/private-test/);
  wait=gate();
  await tick(600000);
  const started=reads;
  owner='B';
  f.app.store.data.dailyBills={owner,checkedAt:Date.now()};
  wait.resolve();
  await tick(0);
  assert.equal(started,2);
  assert.deepEqual((await snapshot()).instances,[]);
  await tick(15000);
  assert.equal(reads,3);
  assert.equal(f.calls,1);
});

test('到自动同步时间时，优先让即将启动的定时任务使用浏览器',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-19T13:00:00+08:00')});
  const f=await fixture(t,true);
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
  const result=await f.request('/api/tasks',config({scheduledStartAt:Date.now()+620000}));
  assert.equal(result.status,201);
  const [task]=f.app.store.tasks();
  assert.equal(f.calls,1);
  await tick(600000);
  assert.equal(f.calls,1);
  assert.equal(task.state,'queued');
  f.app.engine.control(task,'pause');
  await tick(1250);
  assert.equal(f.calls,2);
});
