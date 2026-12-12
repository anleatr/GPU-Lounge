import { fail } from '../errors.mjs';
import { readAccountName } from './autodl-session.mjs';

const BILL_PAGE = 'https://www.autodl.com/console/cost/bill';
const billingError = message => fail('DAILY_BILLS', message, { status: 409 });

// Runs in the console tab. Element UI renders the table header and body separately.
export function visibleBillPage({ number, previous }) {
  const visible = node => !!node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const find = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  if (location.origin !== 'https://www.autodl.com' || location.pathname.replace(/\/$/, '') !== '/console/cost/bill') return false;
  const tab = find(document, '[role="tab"]').find(el => el.textContent.trim() === '按日');
  if (tab?.getAttribute('aria-selected') !== 'true') return false;
  const panel = document.getElementById(tab.getAttribute('aria-controls')) || find(document, '[role="tabpanel"]')[0];
  if (!visible(panel) || find(panel, '.el-loading-mask').length) return false;
  const table = find(panel, '.el-table').find(node => find(node, 'th').some(h => h.innerText.trim() === '交易金额'));
  const [pager] = find(document, '.el-pagination');
  if (!table || !pager || find(panel, 'input.el-range-input').some(input => input.value)) return false;
  const headers = find(table, 'thead th').map(th => th.innerText.trim());
  const cols = ['日期', '交易类型', '交易金额'].map(name => headers.indexOf(name));
  const totalText = pager.querySelector('.el-pagination__total')?.textContent || '';
  const count = /共\s*([\d,]+)\s*条/.exec(totalText);
  const current = pager.querySelector('.el-pager .active, .el-pager .is-active, [aria-current="page"]');
  if (!count || cols.includes(-1) || (current ? Number(current.textContent) !== number : number !== 1)) return false;
  const total = Number(count[1].replaceAll(',', ''));
  const rows = find(table, 'tbody tr').map(row => cols.map(i => row.cells[i]?.innerText.trim() || ''));
  if (total === 0 && (!find(table, '.el-table__empty-text').length || rows.length)) return false;
  if (total > 0 && (!rows.length || !current)) return false;
  if (rows.some(cells => cells.some(cell => !cell)) || JSON.stringify(rows) === previous) return false;
  return { total, rows, hasNext: !!pager.querySelector('button.btn-next:not(:disabled):not([aria-disabled="true"])') };
}

export function summarizeBills(rows) {
  const amounts = {}, seen = new Set();
  let first = null, last = null;
  for (const [day, type, raw] of rows) {
    const stamp = Date.parse(day + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== day || !type)
      billingError('账单日期或交易类型无法识别，请重新同步。');
    const key = day + '/' + type;
    if (seen.has(key)) billingError('账单分页出现重复记录，请重新同步。');
    seen.add(key);
    if (!first || day < first) first = day;
    if (!last || day > last) last = day;
    if (type !== '消费') continue;
    const amount = raw.replace(/[¥￥,\s]/g, '').replace(/[−－]/g, '-');
    const match = /^-?(\d+)(?:\.(\d{1,3}))?$/.exec(amount);
    if (!match) billingError('消费行的交易金额格式无法识别。');
    const milli = Number(match[1])*1000 + Number((match[2] || '').padEnd(3, '0'));
    if (!Number.isSafeInteger(milli)) billingError('交易金额超出可处理范围。');
    amounts[day] = milli;
  }
  return { first, last, amounts, rowCount: rows.length };
}

export async function readDailyBills(context, expectedName) {
  if (!context || !expectedName) billingError('请先检查 AutoDL 登录状态和账户名。');
  const page = await context.newPage();
  try {
    await page.goto(BILL_PAGE, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const daily = page.getByRole('tab', {name:'按日', exact:true});
    await daily.waitFor({timeout:12000});
    if (await daily.getAttribute('aria-selected') !== 'true') await daily.click({timeout:5000});
    const checkAccount = async () => {
      if (await readAccountName(page) !== expectedName) billingError('账单账户与已核验账户不一致，请重新检查登录。');
    };
    await checkAccount();
    const rows = [];
    let previous = '', expectedTotal, pageSize;
    for (let number = 1; ; number++) {
      const handle = await page.waitForFunction(visibleBillPage, {number, previous}, {timeout:12000});
      const result = await handle.jsonValue();
      await handle.dispose();
      expectedTotal ??= result.total;
      pageSize ??= result.rows.length;
      if (!expectedTotal) billingError('AutoDL 尚未返回日结记录，请稍后再同步。');
      if (result.total !== expectedTotal || result.rows.length !== Math.min(pageSize, expectedTotal - rows.length))
        billingError('同步期间账单条数发生变化，请重新同步。');
      rows.push(...result.rows);
      if (!result.hasNext) break;
      if (rows.length >= expectedTotal) billingError('账单分页信息不一致，请重新同步。');
      previous = JSON.stringify(result.rows);
      await page.locator('.el-pagination:visible button.btn-next').click({timeout:5000});
    }
    if (rows.length !== expectedTotal) billingError('未读完全部账单，上次同步结果已保留。');
    await checkAccount();
    return summarizeBills(rows);
  } catch (error) {
    if (error.code === 'DAILY_BILLS') throw error;
    billingError('未能读完 AutoDL 按日账单，请检查专用浏览器登录状态后重试。');
  } finally { await page.close().catch(() => {}); }
}
