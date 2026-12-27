import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AutoDLBrowserAdapter } from '../src/adapters/autodl.mjs';
import { MacLoginWindow } from '../src/adapters/mac-login.mjs';
import { Engine } from '../src/engine.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gpu-login-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const adapter = new AutoDLBrowserAdapter(dir, {desktopSession:true});
  const launches = [];
  const child = Object.assign(new EventEmitter(), { unref() {} });
  adapter.macLogin = new MacLoginWindow(adapter.profileDir, (file,args,options) => {
    launches.push({file,args,options});
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const engine = new Engine({tasks:()=>[]}, {autodl:adapter}, {flush:async()=>{}});
  return {adapter,engine,dir,child,launches};
}

const list = 'https://www.autodl.com/console/instance/list';
function fakeBackground(adapter, loggedIn, readName = () => '测试账户') {
  const visits = [];
  adapter.browser = async () => {
    assert.equal(adapter.manualLoginActive(), false);
    assert.equal(adapter.interactive, false);
    adapter.page = { isClosed:()=>false, url:()=> 'about:blank' };
    adapter.context = { newPage:async()=>({
      on() {}, waitForLoadState:async()=>{}, bringToFront:async()=>{},
      goto:async url => { visits.push(url); return {status:()=>200}; },
      url:()=>loggedIn ? list : 'https://www.autodl.com/login',
      evaluate:async fn => fn.toString().includes('user-info') ? readName() : { consoleReady:loggedIn },
    }) };
  };
  return visits;
}

test('专用登录只启动系统浏览器，使用独立目录，不打开调试端口', async t => {
  const {adapter,launches,child} = await fixture(t);
  await adapter.ensureProfile();
  await adapter.macLogin.open('/synthetic/Chrome',list);
  assert.deepEqual(launches,[{file:'/synthetic/Chrome', args:[
    '--user-data-dir='+adapter.profileDir,'--no-first-run','--no-default-browser-check',list,
  ], options:{stdio:'ignore'}}]);
  assert.ok(adapter.manualLoginActive());
  await adapter.macLogin.open('/synthetic/Chrome', list);
  assert.equal(launches.length,1);
  child.emit('exit',0);
  assert.equal(adapter.manualLoginActive(),false);
});

for(const ok of [true,false]) test('等待手动登录期间禁止后台和清理，退出后核验'+(ok?'成功':'未登录'),async t=>{
  const {adapter,child,engine} = await fixture(t);
  const visits = fakeBackground(adapter,ok);
  let closed = 0;
  adapter.context = {close:async()=>{closed++;adapter.context=null;}};
  adapter.setSession('ready');
  const open = adapter.macLogin.open.bind(adapter.macLogin);
  adapter.macLogin.open = (_,url)=>open('/synthetic/Chrome',url);
  const result = await adapter.login();
  assert.equal(closed,1);
  assert.equal(result.session.state,'manual_login');
  assert.equal(result.session.browserOpen,false);
  assert.equal(result.session.accountName,null);
  assert.equal((await adapter.login()).session.state,'manual_login');
  assert.equal((await adapter.checkLogin()).session.state,'manual_login');
  await assert.rejects(adapter.logout(),{code:'PROFILE_BUSY'});
  await engine.tick();
  assert.deepEqual(visits,[]);
  child.emit('exit',0);
  assert.notEqual(adapter.sessionStatus().state,'ready');
  await engine.tick();
  assert.deepEqual(visits,[list]);
  assert.equal(adapter.restorePending,false);
  assert.equal(adapter.sessionStatus().state,ok?'ready':'expired');
  assert.equal(adapter.sessionStatus().accountName,ok?'测试账户':null);
});

test('登录时重启应用仍等待原窗口退出，不删除浏览器锁', {skip:process.platform==='win32'},async t=>{
  const {adapter,engine} = await fixture(t);
  await adapter.ensureProfile();
  const lock = path.join(adapter.profileDir,'SingletonLock');
  await fs.symlink('test-host-'+process.pid,lock);
  adapter.restorePending=true;
  const visits = fakeBackground(adapter,true);
  await engine.tick();
  assert.equal(adapter.sessionStatus().state,'manual_login');
  assert.deepEqual(visits,[]);
  await fs.unlink(lock);
  await engine.tick();
  assert.deepEqual(visits,[list]);
});

for (const [code,signal] of [[1,null],[null,'SIGKILL']]) test('专用浏览器异常退出后不接续旧会话，允许重新登录 '+(signal || code),async t=>{
  const {adapter,child,engine} = await fixture(t);
  const open = adapter.macLogin.open.bind(adapter.macLogin);
  adapter.macLogin.open = (_,url)=>open('/synthetic/Chrome',url);
  await adapter.login();
  const visits = fakeBackground(adapter,true);
  child.emit('exit',code,signal);
  await engine.tick();
  assert.deepEqual(visits,[]);
  assert.equal(adapter.sessionStatus().state,'login_interrupted');
  assert.equal(adapter.restorePending,false);
  assert.equal(adapter.context,null);
  await assert.rejects(AutoDLBrowserAdapter.prototype.browser.call(adapter),{code:'LOGIN_CHECK_REQUIRED'});
  assert.equal((await adapter.login()).session.state,'manual_login');
  child.emit('exit',0);
  await engine.tick();
  assert.deepEqual(visits,[list]);
  assert.equal(adapter.sessionStatus().state,'ready');
});

test('实例列表和账户名核实前不公开旧账户，读不到账户名时不能由任务提升为可用',async t=>{
  const {adapter} = await fixture(t);
  adapter.accountName='旧账户';
  adapter.setSession('ready');
  const observed=[];
  let name=null;
  fakeBackground(adapter,true,()=>{observed.push(adapter.sessionStatus());return name;});
  const {session}=await adapter.restoreSession();
  assert.equal(observed[0].state,'checking');
  assert.equal(observed[0].accountName,null);
  assert.equal(observed[0].readySince,undefined);
  assert.equal(session.state,'unknown');
  assert.equal(session.accountName,null);
  assert.equal(session.readySince,undefined);
  adapter.page=adapter.sessionPage;
  adapter.page.isClosed=()=>false;
  await assert.rejects(adapter.checkPage(),{code:'LOGIN_CHECK_REQUIRED'});
  name='新账户';
  const checked=await adapter.checkLogin();
  assert.equal(checked.session.state,'ready');
  assert.equal(checked.session.accountName,name);
  assert.ok(checked.session.readySince);
});

test('专用浏览器启动出错时不暴露路径，不进入登录成功状态',async t=>{
  const {adapter}=await fixture(t);
  adapter.macLogin = new MacLoginWindow(adapter.profileDir,()=>{
    const child = new EventEmitter();
    queueMicrotask(()=>child.emit('error',Error('untrusted-path')));
    return child;
  });
  const open = adapter.macLogin.open.bind(adapter.macLogin);
  adapter.macLogin.open=(_,url)=>open('/synthetic/Chrome',url);
  await assert.rejects(adapter.login(),e=>e.code==='BROWSER'&&!e.message.includes('untrusted-path'));
  assert.equal(adapter.sessionStatus().state,'error');
  assert.equal(adapter.restorePending,false);
});
