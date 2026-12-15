(() => {
  const card = document.querySelector('.bill-card');
  const picker = card.querySelector('#bill-year');
  const weeks = card.querySelector('#bill-weeks');
  const calendar = card.querySelector('#bill-calendar');
  const detail = card.querySelector('#bill-detail');
  const sync = card.querySelector('#sync-bills');
  const dayMs = 86400000;
  const currency = new Intl.NumberFormat('zh-CN', {style:'currency', currency:'CNY', maximumFractionDigits:3});
  let rendered = null, owner = null, syncing = false, failure = null;

  function drawYear(year, bills, today) {
    hideDetail();
    const label = date => date.toISOString().slice(0,10);
    const start = Date.UTC(year, 0, 1);
    const end = Date.UTC(year + 1, 0, 1);
    const offset = (new Date(start).getUTCDay() + 6) % 7;
    const fragment = document.createDocumentFragment();
    let total = 0, count = 0, active = null;
    for (let monday = start - offset*dayMs; monday < end; monday += 7*dayMs) {
      const week = document.createElement('div');
      week.className = 'bill-week';
      const month = document.createElement('span');
      month.className = 'bill-month';
      week.append(month);
      for (let index = 0; index < 7; index++) {
        const time = monday + index*dayMs, date = new Date(time), day = label(date);
        if (time < start || time >= end) { week.append(document.createElement('span')); continue; }
        if (date.getUTCDate() === 1) month.textContent = (date.getUTCMonth()+1)+'月';
        if (day > today || day < bills.first || day > bills.last) {
          week.append(document.createElement('span'));
          continue;
        }
        const amount = bills.amounts[day] ?? 0;
        const cell = document.createElement('button');
        cell.type = 'button';
        const level = amount === 0 ? 0 : amount < 10000 ? 1 : amount < 50000 ? 2 : amount < 100000 ? 3 : 4;
        cell.className = 'bill-cell level-'+level;
        cell.setAttribute('aria-label',day + ' · 消费 ' + currency.format(amount/1000));
        cell.tabIndex = -1;
        week.append(cell);
        total += amount;
        if (amount > 0) count++;
        active = cell;
      }
      fragment.append(week);
    }
    weeks.replaceChildren(fragment);
    if (active) active.tabIndex = 0;
    const summary = card.querySelector('#bill-summary');
    summary.textContent = currency.format(total/1000)+' · '+count+' 天';
    summary.title = year+' 年累计消费及消费天数';
    const scroller = weeks.parentElement;
    if (active && scroller.scrollWidth > scroller.clientWidth) {
      scroller.scrollLeft = active.parentElement.offsetLeft - weeks.offsetLeft - scroller.clientWidth/2;
    }
  }
  function render() {
    const session = appState.browser?.session;
    const name = session?.state === 'ready' && session.browserOpen ? session.accountName : null;
    if (owner !== name) { owner = name; rendered = null; failure = null; picker.replaceChildren(); }
    const bills = name && appState.dailyBills?.owner === name ? appState.dailyBills : null;
    const loading = syncing || !!appState.dailyBillsSyncing;
    sync.disabled = loading || !name || accountPageBusy();
    sync.textContent = loading ? '同步中…' : '同步账单';
    picker.hidden = !bills;
    calendar.hidden = !bills;
    card.querySelector('#bill-footer').hidden = !bills;
    const range = bills ? '已同步 '+bills.first+' 至 '+bills.last+' · '+bills.rowCount+' 条账单' : '';
    const schedule = '每天 00:05 自动同步（北京时间）';
    sync.title = bills ? range+'\n上次同步 '+time(bills.checkedAt,true)+'\n'+schedule : schedule;
    if (failure && failure.checkedAt !== bills?.checkedAt) failure = null;
    card.querySelector('#bill-status').textContent = loading ? '' : failure?.message || '';
    if (!bills) {
      rendered = null; weeks.replaceChildren(); hideDetail();
      card.querySelector('#bill-summary').replaceChildren();
      card.querySelector('#bill-summary').removeAttribute('title');
      if (!name) sync.title = '请先检查 AutoDL 登录状态';
      return;
    }
    const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    const firstYear = Number(bills.first.slice(0,4)), lastYear = Number(bills.last.slice(0,4));
    if (+picker.options[0]?.value !== lastYear || +picker.options[picker.length-1]?.value !== firstYear) {
      const old = Number(picker.value), latest = Number(picker.options[0]?.value);
      picker.replaceChildren();
      for (let y = lastYear; y >= firstYear; y--) picker.add(new Option(y+' 年',String(y)));
      if (old !== latest && old >= firstYear && old <= lastYear) picker.value = String(old);
    }
    const key = [owner,bills.checkedAt,picker.value,today].join('/');
    if (key !== rendered) { drawYear(Number(picker.value),bills,today); rendered = key; }
  }
  function hideDetail() {
    detail.hidden = true;
    detail.textContent = '';
  }
  weeks.addEventListener('pointerover', event => {
    const cell = event.target.closest('button.bill-cell');
    if (!cell || event.pointerType === 'touch') return;
    const area = calendar.getBoundingClientRect();
    const point = cell.getBoundingClientRect();
    detail.textContent = cell.getAttribute('aria-label');
    detail.hidden = false;
    const half = detail.offsetWidth / 2;
    const center = point.left + point.width / 2 - area.left;
    detail.style.left = Math.max(half, Math.min(center, area.width - half)) + 'px';
    detail.style.top = point.top - area.top - 8 + 'px';
  });
  weeks.addEventListener('pointerout', hideDetail);
  weeks.addEventListener('pointercancel', hideDetail);
  weeks.parentElement.addEventListener('scroll', hideDetail);
  window.addEventListener('blur', hideDetail);
  window.addEventListener('resize', hideDetail);
  weeks.addEventListener('focusin', event => {
    const previous = weeks.querySelector('button[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    event.target.tabIndex = 0;
  });
  weeks.addEventListener('keydown', event => {
    const step = {ArrowDown:1, ArrowUp:-1, ArrowRight:7, ArrowLeft:-7}[event.key];
    if (!step) return;
    event.preventDefault();
    const cells = [...weeks.querySelectorAll('button')];
    cells[cells.indexOf(event.target) + step]?.focus();
  });
  picker.addEventListener('change', render);
  sync.addEventListener('click', async () => {
    if (sync.disabled) return;
    syncing = true; failure = null; render();
    try {
      await accountCommand('daily-bills', async () => {
        try { appState.dailyBills = await api('/api/autodl/daily-bills', {}); }
        catch (error) { failure = {message:error.message, checkedAt:appState.dailyBills?.checkedAt}; throw error; }
      });
    } finally { syncing = false; render(); }
  });
  window.addEventListener('appstatechange', render);
  render();
})();
