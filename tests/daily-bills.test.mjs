import assert from 'node:assert/strict';
import test from 'node:test';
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
