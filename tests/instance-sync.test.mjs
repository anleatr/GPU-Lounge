import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {scheduleInstanceSync} from '../src/instance-sync.mjs';
import {gate} from './helpers.mjs';

const minute = 60_000;
function scheduler(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:Date.parse('2026-12-19T12:00:00+08:00')});
  const state={key:'A',busy:false,reads:0,last:Date.now()};
  state.stop=scheduleInstanceSync({
    session:()=>state.key, busy:()=>state.busy, latest:()=>state.last,
    sync:async()=>{
      state.reads++;
      if(state.hold) await state.hold.promise;
      if(state.fail) throw Error('offline');
      state.last=Date.now();
    },
  });
  state.tick=async ms=>{t.mock.timers.tick(ms);await setImmediate();};
  t.after(state.stop);
  return state;
}
test('按最近一次成功同步计十分钟，手动同步重新计时，唤醒仅补一次',async t=>{
  const f=scheduler(t);
  await f.tick(10*minute-1);
  assert.equal(f.reads,0);
  await f.tick(1);
  assert.equal(f.reads,1);
  await f.tick(minute);
  f.last=Date.now();
  await f.tick(9*minute);
  assert.equal(f.reads,1);
  await f.tick(minute);
  assert.equal(f.reads,2);
  await f.tick(24*60*minute);
  assert.equal(f.reads,3);
  await f.tick(minute);
  assert.equal(f.reads,3);
});
test('未登录和浏览器繁忙时让行，慢请求互斥，服务退出后不再调度',async t=>{
  const f=scheduler(t);
  f.key=null;
  await f.tick(11*minute);
  f.key='B'; f.busy=true; f.last=null;
  await f.tick(minute);
  assert.equal(f.reads,0);
  f.busy=false;
  f.hold=gate();
  await f.tick(15000);
  await f.tick(20*minute);
  assert.equal(f.reads,1);
  f.stop();
  f.hold.resolve();
  await setImmediate();
  await f.tick(20*minute);
  assert.equal(f.reads,1);
});
test('同步失败保留快照并延后重试，切换账户无需等原账户重试',async t=>{
  const f=scheduler(t), before=f.last;
  f.fail=true;
  await f.tick(10*minute);
  assert.equal(f.last,before);
  await f.tick(59000);
  assert.equal(f.reads,1);
  await f.tick(1000);
  assert.equal(f.reads,2);
  f.fail=false;
  f.last=null; f.key='B';
  await f.tick(15000);
  assert.equal(f.reads,3);
  assert.equal(f.last,Date.now());
});
