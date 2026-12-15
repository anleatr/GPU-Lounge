import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createApplication } from '../src/server.mjs';
import { summarizeBills } from '../src/adapters/daily-bills.mjs';

test('按账单日统计消费，保留毫元精度，充值和退款不计入消费额', () => {
  const result = summarizeBills([
    ['2024-03-02', '退款', '￥2.30'],
    ['2024-03-01', '消费', '￥−1,020.305'],
    ['2024-02-29', '消费', '￥0.00'],
    ['2024-02-29', '充值', '￥99.00']
  ]);
  assert.deepEqual(result, {
    first:'2024-02-29', last:'2024-03-02', rowCount:4,
    amounts:{'2024-03-01':1020305,'2024-02-29':0}
  });
});

test('无法核对的日期、金额或重复日结记录会使整个同步失败', () => {
  for (const rows of [
    [['2025-02-29','消费','￥-1.00']],
    [['2024-02-29','消费','—']],
    [['2024-02-29','消费','￥-1.00'],['2024-02-29','消费','￥-1.00']]
  ]) assert.throws(() => summarizeBills(rows), {code:'DAILY_BILLS'});
});

// 只模拟浏览器账单标签页。无需打开网页或监听 HTTP 端口，完整运行后台定时、账户校验和存储。
const due = Date.parse('2026-12-15T00:05:00+08:00');
async function billingApp(t, now = due - 1000) {
  t.mock.timers.enable({ apis:['Date','setTimeout'], now });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gpu-lounge-bills-'));
  const state = { owner:'test-a', ready:true, reads:0, closed:0 };
  const adapter = {
    sessionStatus: () => ({state:state.ready ? 'ready' : 'login_required', browserOpen:state.ready, accountName:state.owner}),
    context: { async newPage() {
      state.reads++;
      const account = state.owner;
      return {
        goto: async () => { if (state.fail) throw Error('synthetic network error'); },
        getByRole: () => ({waitFor:async()=>{}, getAttribute:async()=>'true'}),
        evaluate: async () => account,
        async waitForFunction() {
          await state.hold;
          return { jsonValue:async()=>({total:1, rows:[['2026-12-14','消费','¥-3.14']],hasNext:false}), dispose:async()=>{} };
        },
        close: async () => { state.closed++; },
      };
    }},
  };
  const start = () => createApplication({runtimeDir:dir, adapters:{autodl:adapter}});
  state.app = start();
  state.restart = async () => { await state.app.close(); state.app = start(); };
  state.tick = async ms => { t.mock.timers.tick(ms); await setImmediate(); };
  t.after(async () => {
    state.app.engine.busy = false;
    await state.app.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return state;
}

test('北京时间 00:05 准时读取，重启不重复同步，跨日唤醒只补一次，退出停止计时', async t => {
  const f = await billingApp(t);
  await f.tick(999);
  assert.equal(f.reads,0);
  await f.tick(1);
  assert.equal(f.reads,1);
  assert.equal(f.closed,1);
  assert.deepEqual(f.app.store.data.dailyBills,{owner:'test-a',checkedAt:due,first:'2026-12-14',last:'2026-12-14',amounts:{'2026-12-14':3140},rowCount:1});
  await f.restart();
  await f.tick(60_000);
  assert.equal(f.reads,1);
  await f.tick(3*86400_000);
  assert.equal(f.reads,2);
  assert.equal(f.app.store.data.dailyBills.checkedAt,Date.now());
  await f.app.close();
  await f.tick(86400_000);
  assert.equal(f.reads,2);
});

test('未登录和浏览器正忙时让出，换账户后独立补同步，已手动刷新则当天不重复', async t => {
  const f = await billingApp(t,due+60_000);
  f.ready=false;
  await f.tick(15_000);
  f.ready=true;
  f.app.engine.busy=true;
  await f.tick(15_000);
  assert.equal(f.reads,0);
  f.app.engine.busy=false;
  f.app.store.data.dailyBills={owner:f.owner,checkedAt:Date.now()};
  await f.tick(15_000);
  assert.equal(f.reads,0);
  f.owner='test-b';
  await f.tick(15_000);
  assert.equal(f.reads,1);
  assert.equal(f.app.store.data.dailyBills.owner,'test-b');
});

test('同步中不重复读取，切换账户后丢弃旧结果，立即允许新账户同步', async t => {
  const f = await billingApp(t);
  const gate=Promise.withResolvers();
  f.hold=gate.promise;
  await f.tick(1000);
  await f.tick(60_000);
  assert.equal(f.reads,1);
  f.owner='test-b';
  gate.resolve();
  await setImmediate();
  assert.equal(f.app.store.data.dailyBills,undefined);
  await f.tick(15_000);
  assert.equal(f.reads,2);
  assert.equal(f.app.store.data.dailyBills.owner,'test-b');
});

test('网络错误保留缓存，15 分钟后重试，成功后当天不再刷新', async t => {
  const f = await billingApp(t);
  const old={owner:f.owner,checkedAt:due-60000};
  f.app.store.data.dailyBills=old;
  f.fail=true;
  await f.tick(1000);
  assert.equal(f.reads,1);
  assert.equal(f.app.store.data.dailyBills,old);
  f.fail=false;
  await f.tick(15*60_000-1);
  assert.equal(f.reads,1);
  await f.tick(1);
  assert.equal(f.reads,2);
  assert.equal(f.app.store.data.dailyBills.checkedAt,Date.now());
  await f.tick(3600_000);
  assert.equal(f.reads,2);
});
