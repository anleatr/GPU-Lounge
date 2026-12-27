import test from 'node:test';
import assert from 'node:assert/strict';
import { taskIndicator, acknowledgeCompletions, badgeBitmap } from '../desktop/task-indicator.mjs';

test('预约到点前不显示正在搜索，也不遮住其他任务的提示', () => {
  const config = { provider: 'autodl', action: 'execute' };
  const booked = { config: { ...config, scheduledStartAt: 5000 }, state: 'queued' };
  const attention = { config, state: 'attention' };
  assert.equal(taskIndicator([booked], 4999), null);
  assert.equal(taskIndicator([booked, attention], 4999), 'attention');
  assert.equal(taskIndicator([booked], 5000), 'searching');
});

test('任务栏优先显示最新占卡任务，已确认占卡时明确失败显示黄色', () => {
  const task = { config: { provider: 'autodl', action: 'execute' } };
  const failed = { ...task, state: 'attention', operation: { allocatedAt: 10 }, result: { copyFailed: true } };
  assert.equal(taskIndicator([failed]), 'attention');
  assert.equal(taskIndicator([{ ...task, state: 'watching' }, failed]), 'searching');
  assert.equal(taskIndicator([{ ...task, state: 'reconciling' }]), 'attention');
  assert.equal(taskIndicator([{ ...task, state: 'completed', manualCompletion: {} }]), null);
  const completed = { ...task, state: 'completed', operation: { allocatedAt: 10 } };
  assert.equal(taskIndicator([completed]), null);
  assert.equal(taskIndicator([...Array(5).fill(completed), { ...task, state: 'watching' }]), 'searching');
  assert.equal(taskIndicator([{ ...task, state: 'verifying', operation: { receipt: { acceptedAt: 10 } } }]), 'searching');
  const bitmap = badgeBitmap([59, 130, 246]);
  assert.deepEqual([...bitmap.subarray(0, 4)], [0, 0, 0, 0]);
  assert.deepEqual([...bitmap.subarray(4 * (7 * 16 + 7), 4 * (7 * 16 + 8))], [246, 130, 59, 255]);
});

test('仅剩历史占卡记录时清除任务栏圆点，旧任务不会遮住当前任务', () => {
  const config = { provider: 'autodl', action: 'execute' };
  const withAllocation = { config, state: 'completed', operation: { allocatedAt: 10 } };
  const legacy = { config, state: 'completed', result: { gpuVerified: true }, manualCompletion: {} };
  assert.equal(taskIndicator([]), null);
  assert.equal(taskIndicator([withAllocation, legacy]), null);
  assert.equal(taskIndicator([withAllocation, { config, state: 'watching' }, legacy]), 'searching');
});

test('多条完成提醒合并，轮询不清除，打开窗口后一次保存并恢复其他任务的灯色', () => {
  const config = {provider:'autodl', action:'execute'};
  const active = {config, state:'watching'};
  const done = {config, state:'completed', completionUnread:true};
  const tasks = [active, done, {...done}];
  let saves = 0;
  const store = {tasks:()=>tasks,save(){saves++;}};
  for (const now of [1, 2, 86400000]) assert.equal(taskIndicator(tasks,now), 'allocated');
  assert.equal(saves,0);
  acknowledgeCompletions(store);
  assert.equal(taskIndicator(tasks),'searching');
  assert.equal(saves,1);
  acknowledgeCompletions(store);
  assert.equal(saves,1);
  active.state='attention';
  assert.equal(taskIndicator(tasks),'attention');
  tasks.push({config,state:'completed',completionUnread:true});
  assert.equal(taskIndicator(tasks),'allocated');
  acknowledgeCompletions(store);
  assert.equal(taskIndicator(tasks),'attention');
  assert.equal(saves,2);
});

test('拷贝追踪亮绿点，完成后与 GPU 提醒一起已读，保存失败时全部回滚', () => {
  const config={provider:'autodl',action:'execute'};
  const task={state:'watching',config};
  const active={status:'copying',tracking:true};
  const done={status:'completed',completionUnread:true};
  const verified={status:'verified',completionUnread:true};
  const copies=[active,done,verified];
  assert.equal(taskIndicator([],0,[active]),'copying');
  assert.equal(taskIndicator([],0,[{...active,tracking:false},{status:'needs_verification'},{status:'failed'}]),null);
  assert.equal(taskIndicator([{state:'attention',config}],0,[active]),'attention');
  assert.equal(taskIndicator([task],0,copies),'copied');
  Object.assign(task,{state:'completed',completionUnread:true});
  const store={tasks:()=>[task],save(){throw Error('disk');}};
  assert.throws(()=>acknowledgeCompletions(store,copies),/disk/);
  assert.ok([task,done,verified].every(t=>t.completionUnread));
  let saves=0;
  store.save=()=>{saves++;};
  acknowledgeCompletions(store,copies);
  acknowledgeCompletions(store,copies);
  assert.equal(saves,1);
  assert.equal(taskIndicator([task],0,copies),'copying');
  assert.equal(taskIndicator([task],0,[done,verified]),null);
});

test('手动完成、已删除、仅通知和历史任务不产生未读蓝点，保存失败时保留蓝点', () => {
  const config={provider:'autodl',action:'execute'};
  const done={config,state:'completed',completionUnread:true};
  const excluded=[{...done,manualCompletion:{}},{...done,deletedAt:1},
    {...done,config:{...config,action:'observe'}},{...done,config:{...config,provider:'demo'}},
    {state:'completed',config,operation:{allocatedAt:1}}];
  assert.equal(taskIndicator(excluded),null);
  const store={tasks:()=>[done,...excluded], save(){throw new Error('save failed');}};
  assert.throws(()=>acknowledgeCompletions(store),/save failed/);
  assert.equal(taskIndicator([done]),'allocated');
});
