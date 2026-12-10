'use strict';

function bindStartSchedule(dateFormat) {
  const enabled = $('#schedule-enabled');
  const fields = $('#schedule-fields');
  const preview = $('#schedule-preview');
  const toggle = $('#schedule-picker-toggle');
  const picker = $('#schedule-picker');
  const hour = $('#scheduled-hour');
  const minute = $('#scheduled-minute');
  const parts = [
    {key: 'hour', input: hour, grid: $('#schedule-hours'), tab: $('#schedule-hour-tab'), max: 23, step: 1, error: '小时请输入 0 到 23。'},
    {key: 'minute', input: minute, grid: $('#schedule-minutes'), tab: $('#schedule-minute-tab'), max: 59, step: 5, error: '分钟请输入 0 到 59。'},
  ];
  let startAt = null;

  function renderPreview(now = new Date()) {
    if (startAt === null) return;
    const start = new Date(startAt);
    const day = start.toDateString() === now.toDateString() ? '今天' : '明天';
    const message = start <= now ? '原定启动时间 ' + dateFormat.format(start) + ' 已过，请重新选择。'
      : day + '（' + dateFormat.format(start) + '）启动一次。届时请保持电脑和监测台运行。';
    if (preview.textContent !== message) preview.textContent = message;
  }

  function update() {
    fields.hidden = fields.disabled = !enabled.checked;
    startAt = null;
    let firstError = '';
    for (const part of parts) {
      const value = part.input.value;
      const valid = /^\d{1,2}$/.test(value) && Number(value) <= part.max;
      const error = enabled.checked && value && !valid ? part.error : '';
      part.input.setCustomValidity(error);
      part.input.setAttribute('aria-invalid', String(Boolean(error)));
      if (error && !firstError) firstError = error;
      for (const button of part.grid.children) {
        button.setAttribute('aria-pressed', String(valid && Number(button.value) === Number(value)));
      }
    }
    preview.classList.toggle('error', Boolean(firstError));
    if (!enabled.checked || firstError || !hour.value || !minute.value) {
      preview.textContent = enabled.checked ? firstError || '可直接输入时分，也可点选常用时间。' : '';
      return;
    }
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(hour.value), Number(minute.value));
    if (start <= now) start.setDate(start.getDate() + 1);
    startAt = start.getTime();
    renderPreview(now);
  }

  function showUnit(active) {
    for (const part of parts) {
      part.grid.hidden = part !== active;
      part.tab.setAttribute('aria-pressed', String(part === active));
    }
    const button = active.grid.querySelector('[aria-pressed=true]') || active.grid.firstElementChild;
    for (const choice of active.grid.children) choice.tabIndex = choice === button ? 0 : -1;
    button.focus({preventScroll: true});
  }

  function closePicker(returnFocus = false) {
    picker.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (returnFocus) toggle.focus({preventScroll: true});
  }

  for (const part of parts) {
    const {input, grid} = part;
    for (let value = 0; value <= part.max; value += part.step) {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = String(value).padStart(2, '0');
      button.textContent = button.value;
      button.dataset[part.key] = button.value;
      grid.append(button);
    }
    part.tab.addEventListener('click', () => showUnit(part));
    grid.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      input.value = button.value;
      update();
      if (input === hour) showUnit(parts[1]);
      else closePicker(true);
    });
    grid.addEventListener('keydown', event => {
      const buttons = [...grid.children];
      const index = buttons.indexOf(event.target);
      const next = {ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - 6, ArrowDown: index + 6, Home: 0, End: buttons.length - 1}[event.key];
      if (next === undefined || index === -1) return;
      event.preventDefault();
      const target = buttons[Math.max(0, Math.min(next, buttons.length - 1))];
      buttons[index].tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
    });
    input.addEventListener('input', event => {
      update();
      if (input === hour && input.validity.valid && input.value.length === 2 && event.inputType === 'insertText' && event.data?.length === 1) {
        minute.focus();
        minute.select();
      }
    });
    input.addEventListener('blur', () => {
      // Padding changes the display only. Keep the selected date if the form is left open past its start time.
      if (/^\d$/.test(input.value)) input.value = input.value.padStart(2, '0');
    });
    input.addEventListener('paste', event => {
      const value = event.clipboardData.getData('text').trim();
      const clock = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/.exec(value);
      if (!clock && value.length <= 2) return;
      event.preventDefault();
      if (clock) {
        hour.value = clock[1].padStart(2, '0');
        minute.value = clock[2].padStart(2, '0');
      } else {
        // Keep invalid pasted text visible so it cannot silently turn into a different time.
        input.value = value;
      }
      update();
    });
  }
  toggle.addEventListener('click', () => {
    if (!picker.hidden) return closePicker();
    picker.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    showUnit(parts[0]);
  });
  fields.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !picker.hidden) {
      event.preventDefault();
      closePicker(true);
    }
  });
  enabled.addEventListener('change', () => {
    closePicker();
    update();
  });
  function reset() {
    enabled.checked = false;
    hour.value = minute.value = '';
    closePicker();
    update();
  }
  reset();
  return {get timestamp() { return startAt; }, reset, update, renderPreview};
}
