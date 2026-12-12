(() => {
  const bridge = window.desktopUpdates;
  if (!bridge) return;
  const byId = id => document.getElementById(id);
  const dialog = byId('update-dialog');
  const shortcut = byId('check-updates');
  const notice = byId('update-notice');
  const action = byId('update-action');
  const toggle = byId('update-auto');
  const bar = byId('update-progress');
  const errors = {
    network: '无法检查更新，请稍后重试。',
    preference: '未能保存更新设置。',
    link: '无法打开版本说明。',
    download: '下载未完成，请检查网络和磁盘空间后重试。',
    checksum: '安装包校验失败，请重新下载。',
    busy: '请先暂停监测和预约任务，等待当前操作及提交核对结束后再安装。',
    install: '无法打开安装包，请重试。',
  };
  let state, dismissed, command;
  const noticeKey = () => state?.version + ':' + (state?.status === 'ready' ? 'ready' : 'available');

  function render() {
    if (!state) return;
    const { status, current, version, auto, error, downloadable, progress, platform } = state;
    const hasUpdate = !!version && ['available','downloading','ready'].includes(status);
    for (const node of [shortcut, document.querySelector('[data-view="settings"]')]) {
      node.classList.toggle('has-update', hasUpdate);
    }
    shortcut.hidden = false;
    notice.hidden = dialog.open || !hasUpdate || status === 'downloading' || noticeKey() === dismissed;
    byId('notice-version').textContent = version ? 'GPU Lounge ' + version + (status === 'ready' ? ' 已就绪' : ' 可用') : '';
    byId('installed-version').textContent = '当前版本 ' + current;
    byId('update-notes').hidden = !hasUpdate;
    byId('update-error').textContent = errors[error] || '';
    byId('update-error').hidden = !error;
    toggle.checked = auto;
    toggle.disabled = status === 'opening';
    bar.hidden = status !== 'downloading';
    bar.value = progress;
    const options = {
      idle: ['检查是否有新版本。', '检查更新', 'check'],
      checking: ['正在检查新版本…', '检查中'],
      current: ['已是最新版本。', '重新检查', 'check'],
      failed: ['', '重新检查', 'check'],
      available: downloadable
        ? ['发现新版本 ' + version + '。', '下载更新', 'download']
        : ['版本 ' + version + ' 暂无适合本机的可验证安装包。', '重新检查', 'check'],
      downloading: ['正在下载 ' + version + ' · ' + progress + '%', '取消下载', 'cancel'],
      ready: ['版本 ' + version + ' 已校验。' + (platform === 'darwin'
        ? '打开后将 GPU-Lounge 拖入「应用程序」并确认替换。'
        : '请按安装向导完成更新。'), '退出并打开安装包', 'install'],
      opening: ['正在复核安装包…', '准备中'],
    };
    const [message, label, next] = options[status];
    byId('update-status').textContent = message;
    action.textContent = label;
    action.disabled = !next;
    command = next;
  }

  function show(check) {
    if (!dialog.open) dialog.showModal();
    render();
    if (check && !['checking','downloading','opening','ready'].includes(state?.status)) bridge.send('check');
  }
  shortcut.onclick = () => show(true);
  byId('view-update').onclick = () => show(false);
  byId('dismiss-update').onclick = () => { dismissed = noticeKey(); notice.hidden = true; };
  byId('close-update').onclick = () => dialog.close();
  dialog.onclose = () => { dismissed = noticeKey(); render(); };
  byId('update-notes').onclick = () => bridge.send('notes');
  action.onclick = () => { if (command) bridge.send(command); };
  toggle.onchange = () => bridge.send(toggle.checked ? 'enable' : 'disable');
  bridge.onState(next => {
    if (next.open) return show(true);
    state = next;
    render();
  });
  bridge.send('status');
})();
