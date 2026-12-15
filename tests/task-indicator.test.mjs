import test from 'node:test';
import assert from 'node:assert/strict';
import { taskIndicator, badgeBitmap } from '../desktop/task-indicator.mjs';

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
