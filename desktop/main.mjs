import { app, BrowserWindow, Menu, Tray, dialog, nativeImage, session, ipcMain, shell } from 'electron';
import path from 'node:path';
import { DesktopUpdates } from './updates.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../src/server.mjs';
import { emptyDestination, migrateRuntime, runtimeDirectory } from './data-directory.mjs';
import { taskIndicator, acknowledgeCompletions, badgeBitmap } from './task-indicator.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const icon = nativeImage.createFromPath(path.join(directory, 'icon.png'));
let service, updates, window, tray, runtimeDir, migrating = false, quitting = false;
function show() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
async function quit() {
  if (quitting || migrating) return;
  quitting = true;
  try { await updates?.stop(); await service?.close(); }
  catch (error) { dialog.showErrorBox('退出失败', error.message); }
  finally { app.quit(); }
}
async function changeDataDirectory() {
  if (migrating || quitting || updates?.state.status === 'opening') return;
  migrating = true;
  let restart = false;
  try {
    const selection = await dialog.showOpenDialog(window, {
      title: '选择新的数据存储目录',
      defaultPath: runtimeDir,
      properties: ['openDirectory'],
    });
    if (selection.canceled) return;
    const destination = await emptyDestination(runtimeDir, selection.filePaths[0]);
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: '迁移数据并重启？',
      detail: '当前目录：' + runtimeDir + '\n目标目录：' + destination +
        '\n\n软件将短暂停止监测，复制任务、设置和登录资料。旧目录会保留。',
      buttons: ['迁移并重启', '取消'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
    restart = true;
    await updates.stop();
    await service.close(() => migrateRuntime(runtimeDir, destination, app.getPath('userData')));
  } catch (error) {
    dialog.showErrorBox('数据迁移失败', error.message);
  } finally {
    migrating = false;
    if (restart) {
      quitting = true;
      app.relaunch();
      app.quit();
    }
  }
}
async function start() {
  runtimeDir = runtimeDirectory(app.getPath('userData'));
  process.env.AUTODL_BROWSER_CHANNEL ||= 'msedge';
  service = createApplication({ runtimeDir, desktopSession: true, onStop: quit });
  await new Promise((resolve, reject) => {
    service.server.once('error', reject);
    service.server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + service.server.address().port;
  window = new BrowserWindow({ title:'AutoDL GPU 候机室', width:1320, height:900, minWidth:800, minHeight:600, icon,
    show:false, webPreferences:{ nodeIntegration:false, contextIsolation:true, sandbox:true, backgroundThrottling:false, preload:path.join(directory, 'preload.cjs') } });
  window.removeMenu();
  const sendUpdate = state => {
    if (!window.isDestroyed()) window.webContents.send('desktop:update-state', state);
  };
  updates = new DesktopUpdates({
    userData: app.getPath('userData'), service, emit: sendUpdate,
    busy: () => migrating || quitting,
    openLink: url => shell.openExternal(url),
    openInstaller: async file => {
      if (await shell.openPath(file)) throw new Error('open-failed');
    },
    quit,
  });
  ipcMain.on('desktop:update', (event, action) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        new URL(event.senderFrame.url).origin !== origin || typeof action !== 'string') return;
    void updates.command(action);
  });
  ipcMain.on('desktop:change-data-directory', event => {
    if (event.senderFrame === window.webContents.mainFrame) void changeDataDirectory();
  });
  window.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(contents === window.webContents && new URL(contents.getURL()).origin === origin && permission === 'notifications'));
  tray = new Tray(icon.resize({width:32,height:32}));
  tray.setToolTip('AutoDL GPU 候机室');
  tray.setContextMenu(Menu.buildFromTemplate([{ label:'打开监测台', click:show },
    { label:'检查更新…', click:() => { show(); sendUpdate({ open: true }); } }, { type:'separator' }, { label:'退出', click:quit }]));
  tray.on('click', show);
  const badges = new Map();
  let lastIndicator = null;
  const updateIndicator = () => {
    const state = taskIndicator(service.store.tasks(), Date.now(), service.transfers.queue());
    if (state === lastIndicator) return;
    lastIndicator = state;
    const green = [34, 197, 94], blue = [59, 130, 246];
    const colors = { searching: green, copying: green, allocated: blue, copied: blue, attention: [250, 204, 21] };
    const labels = { searching: '正在搜索 GPU', copying: '正在拷贝数据', allocated: '已占到 GPU', copied: '拷贝已完成', attention: '需要人工确认' };
    if (state && !badges.has(state))
      badges.set(state, nativeImage.createFromBitmap(badgeBitmap(colors[state]), { width: 16, height: 16 }));
    if (process.platform === 'win32') window.setOverlayIcon(badges.get(state) || null, labels[state] || '');
    tray.setToolTip('AutoDL GPU 候机室' + (state ? ' · ' + labels[state] : ''));
  };
  function onWindowOpened() {
    if (quitting || migrating || !window.isVisible() || !window.isFocused() || window.isMinimized()
        || window.webContents.isLoadingMainFrame() || !window.webContents.getURL().startsWith(origin + '/')) return;
    try { acknowledgeCompletions(service.store, service.transfers.visibleRecords()); }
    catch (error) { console.error('无法保存任务已读状态', error.code); }
    updateIndicator();
  }
  ipcMain.on('desktop:tasks-opened', event => {
    if (event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame) onWindowOpened();
  });
  window.on('focus', onWindowOpened);
  window.on('restore', onWindowOpened);
  window.webContents.on('did-finish-load', onWindowOpened);
  const indicatorTimer = setInterval(updateIndicator, 500);
  window.once('closed', () => clearInterval(indicatorTimer));
  // 重新显示窗口时任务栏按钮会重新创建，下次轮询重新附加状态。
  window.on('show', () => { lastIndicator = undefined; onWindowOpened(); });
  window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
  await window.loadURL(origin);
  updates.start();
  show();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('local.autodl.gpuwatch');
  app.on('second-instance', show);
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); void quit(); } });
  app.whenReady().then(start).catch(async error => {
    const message = error.code === 'LOCK' ? '已有监测台正在使用此资料目录。请先正常退出旧监测台，再打开桌面版。' : error.message;
    fs.mkdirSync(app.getPath('logs'), {recursive:true});
    fs.appendFileSync(path.join(app.getPath('logs'), 'startup.log'), new Date().toISOString() + ' ' + message + '\n');
    dialog.showErrorBox('监测台启动失败', message);
    await quit();
  });
}
