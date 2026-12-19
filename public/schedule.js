'use strict';

function bindStartSchedule(dateFormat) {
  const immediate = $('#schedule-now'), enabled = $('#schedule-enabled');
  const fields = $('#schedule-fields'), preview = $('#schedule-preview');
  const toggle = $('#schedule-picker-toggle'), picker = $('#schedule-picker');
  const date = $('#scheduled-date'), hour = $('#scheduled-hour'), minute = $('#scheduled-minute');
  const presets = [...fields.querySelectorAll('[data-delay]')];
  const parts = [
    { input:hour, wheel:$('#schedule-hours'), max:23, error:'小时请输入 0 到 23' },
    { input:minute, wheel:$('#schedule-minutes'), max:59, error:'分钟请输入 0 到 59' },
  ];
  const pad = n => String(n).padStart(2,'0');
  const localDay = d => [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  const tomorrow = now => new Date(now.getFullYear(),now.getMonth(),now.getDate()+1,9);
  let startAt = null, explicitDay = false, preset = null;

  function updateButton() {
    $('#submit-task').textContent = enabled.checked ? '创建定时任务' : '创建任务';
  }

  function renderPreview(now = new Date()) {
    if (!enabled.checked) return;
    date.min = localDay(now);
    if (startAt === null) return;
    const start = new Date(startAt);
    const day = localDay(start) === localDay(now) ? '今天' : localDay(start) === localDay(tomorrow(now))
      ? '明天' : start.toLocaleDateString('zh-CN',{weekday:'short'});
    const remaining = startAt - now.getTime();
    const minutes = Math.floor(remaining/60000);
    const count = minutes < 60 ? minutes+' 分钟'
      : minutes < 1440 ? Math.floor(minutes/60)+' 小时'+(minutes%60 ? ' '+minutes%60+' 分钟' : '')
      : Math.floor(minutes/1440)+' 天'+(minutes%1440 >= 60 ? ' '+Math.floor(minutes%1440/60)+' 小时' : '');
    const message = remaining <= 0 ? '时间已过，请重新选择' : day+' · '+(minutes < 1 ? '即将启动' : count+'后启动');
    preview.classList.toggle('error',remaining <= 0);
    if (preview.textContent !== message) preview.textContent = message;
    preview.title = '本机时间 '+dateFormat.format(start);
    for (const button of presets) {
      const active = button === preset?.button && remaining > 0 && (button.dataset.delay === 'morning'
        ? day === '明天' : minutes === Number(button.dataset.delay));
      button.setAttribute('aria-pressed',String(active));
    }
  }

  // Editing just the clock chooses its next occurrence. An explicit calendar date stays pinned.
  // Once chosen, a time never rolls over because of a timer, a mode change or submission.
  function update({ clockEdited = false, now = new Date() } = {}) {
    startAt = null;
    date.min = localDay(now);
    let error = '';
    for (const part of parts) {
      const value = part.input.value;
      const valid = /^\d{1,2}$/.test(value) && Number(value) <= part.max;
      const message = enabled.checked && value && !valid ? part.error : '';
      part.input.setCustomValidity(message);
      part.input.setAttribute('aria-invalid',String(!!message));
      if (!error) error = message;
    }
    date.setCustomValidity('');
    if (!preset) for (const button of presets) button.setAttribute('aria-pressed','false');
    if (enabled.checked && !error && hour.value && minute.value && date.value) {
      const h = Number(hour.value), m = Number(minute.value);
      if (clockEdited && !explicitDay) {
        const candidate = new Date(now.getFullYear(),now.getMonth(),now.getDate(),h,m);
        date.value = localDay(candidate <= now ? tomorrow(now) : now);
      }
      const [year,month,day] = date.value.split('-').map(Number);
      // Keep the actual instant when a relative shortcut crosses a repeated hour at DST end.
      const start = preset?.start ?? new Date(year,month-1,day,h,m);
      if (localDay(start) !== date.value || start.getHours() !== h || start.getMinutes() !== m) {
        error = '本机时区没有这个时刻，请重新选择';
        date.setCustomValidity(error);
      } else startAt = start.getTime();
    }
    preview.textContent = error;
    preview.title = '';
    preview.classList.toggle('error',!!error);
    renderPreview(now);
  }

  function choosePreset(button) {
    const now = new Date();
    explicitDay = button.dataset.delay === 'morning';
    const start = explicitDay ? tomorrow(now)
      : new Date((Math.ceil(now.getTime()/60000) + Number(button.dataset.delay))*60000);
    preset = {button,start};
    date.value = localDay(start);
    hour.value = pad(start.getHours());
    minute.value = pad(start.getMinutes());
    closePicker();
    update({now});
  }

  function editClock() {
    preset = null;
    update({clockEdited:true});
  }
  let beforePick = null;
  function closePicker(returnFocus = false) {
    picker.hidden = true;
    beforePick = null;
    toggle.setAttribute('aria-expanded','false');
    if (returnFocus) toggle.focus({preventScroll:true});
  }
  function placePicker() {
    if (picker.hidden) return;
    const box = picker.parentElement.getBoundingClientRect();
    const width = picker.offsetWidth, height = picker.offsetHeight;
    const center = box.left + (box.width - width)/2;
    const left = Math.max(12, Math.min(center,document.documentElement.clientWidth - width - 12));
    picker.style.left = Math.round(left - box.left)+'px';
    const below = window.innerHeight - box.bottom;
    picker.classList.toggle('above',below < height + 16 && box.top > below);
  }
  function pick(part, index, source = 'select') {
    const { input, wheel, max } = part;
    const value = Math.min(max,Math.max(0,index));
    const row = wheel.children[value];
    const selected = wheel.querySelector('[aria-selected=true]');
    if (source !== 'scroll') wheel.scrollTop = value * row.offsetHeight;
    else if (row === selected) return;
    if (row !== selected) {
      selected?.setAttribute('aria-selected','false');
      row.setAttribute('aria-selected','true');
      wheel.setAttribute('aria-activedescendant',row.id);
    }
    // Opening a wheel must not turn a missing or invalid entry into midnight.
    if (source !== 'open' && input.value !== row.textContent) {
      input.value = row.textContent;
      editClock();
    }
  }
  function openPicker(focusPart = parts[0]) {
    beforePick = { day:date.value, hour:hour.value, minute:minute.value, preset };
    picker.hidden = false;
    toggle.setAttribute('aria-expanded','true');
    placePicker();
    for (const part of parts) {
      const value = part.input.validity.valid ? Number(part.input.value) : 0;
      pick(part,value,'open');
    }
    focusPart.wheel.focus({preventScroll:true});
  }
  for (const part of parts) {
    const {input, wheel, max} = part;
    for (let value = 0; value <= max; value++) {
      const row = document.createElement('div');
      row.id = wheel.id+'-'+value;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected','false');
      row.textContent = pad(value);
      wheel.append(row);
    }
    // Scroll snapping handles mouse, trackpad and touch. Do not move the scroll
    // position during a gesture, including the momentum after a trackpad swipe.
    wheel.addEventListener('scroll',()=>{
      const height = wheel.firstElementChild.offsetHeight;
      if (!picker.hidden && height) pick(part,Math.round(wheel.scrollTop/height),'scroll');
    });
    wheel.addEventListener('click',event=>{
      const row = event.target.closest('[role=option]');
      if (row) pick(part,Number(row.textContent));
    });
    wheel.addEventListener('keydown',event=>{
      const key = event.key, current = input.validity.valid ? Number(input.value) : 0;
      const next = {ArrowUp:current-1,ArrowDown:current+1,PageUp:current-5,PageDown:current+5,Home:0,End:max}[key];
      if (next !== undefined) pick(part,next);
      else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        parts[key === 'ArrowLeft' ? 0 : 1].wheel.focus({preventScroll:true});
      } else if (key === 'Enter' || key === ' ') closePicker(true);
      else return;
      event.preventDefault();
    });
    input.addEventListener('focus',()=>input.select());
    input.addEventListener('click',()=>input.select());
    input.addEventListener('keydown',event=>{
      if (event.altKey && event.key === 'ArrowDown') {
        event.preventDefault();
        openPicker(part);
        return;
      }
      if (event.key === 'Enter' || event.key === ':' || event.key === '：') {
        event.preventDefault();
        if (input === hour) minute.focus();
        else if (event.key === 'Enter') input.blur();
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const current = Number(input.value) || 0;
      const limit = part.max + 1;
      input.value = pad((current + limit + (event.key === 'ArrowUp' ? 1 : -1)) % limit);
      input.select();
      editClock();
    });
    input.addEventListener('input',event=>{
      editClock();
      if (input === hour && input.validity.valid && input.value.length === 2 && event.inputType === 'insertText' && event.data?.length === 1) {
        minute.focus();
        minute.select();
      }
    });
    input.addEventListener('blur',()=>{
      if (/^\d$/.test(input.value)) input.value = pad(input.value);
    });
    input.addEventListener('paste',event=>{
      const value = event.clipboardData.getData('text').trim();
      const clock = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/.exec(value) || /^(\d\d)(\d\d)$/.exec(value);
      if (!clock && value.length <= 2) return;
      event.preventDefault();
      if (clock) {
        hour.value = pad(clock[1]);
        minute.value = pad(clock[2]);
      } else input.value = value;
      editClock();
    });
  }
  for (const button of presets) button.addEventListener('click',()=>choosePreset(button));
  date.addEventListener('input',()=>{
    explicitDay = true;
    preset = null;
    closePicker();
    update();
  });
  toggle.addEventListener('click',()=>picker.hidden ? openPicker() : closePicker());
  document.addEventListener('keydown',event=>{
    if (event.key !== 'Escape' || !beforePick) return;
    event.preventDefault();
    date.value = beforePick.day;
    hour.value = beforePick.hour;
    minute.value = beforePick.minute;
    preset = beforePick.preset;
    closePicker(true);
    update();
  });
  function dismiss(event) {
    if (!picker.hidden && !picker.contains(event.target) && !toggle.contains(event.target)) closePicker();
  }
  document.addEventListener('pointerdown',dismiss);
  document.addEventListener('focusin',dismiss);
  window.addEventListener('resize',placePicker);
  function switchMode() {
    fields.hidden = fields.disabled = !enabled.checked;
    updateButton();
    closePicker();
    if (enabled.checked && !date.value && !hour.value && !minute.value) {
      choosePreset(fields.querySelector('[data-delay="30"]'));
    } else update();
  }
  immediate.addEventListener('change',switchMode);
  enabled.addEventListener('change',switchMode);
  function reset() {
    immediate.checked = true;
    preset = null;
    explicitDay = false;
    date.value = hour.value = minute.value = '';
    switchMode();
  }
  reset();
  return { get timestamp() { return startAt; }, reset, updateButton, renderPreview };
}
