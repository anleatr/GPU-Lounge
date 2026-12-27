import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { DesktopUpdates } from '../updates.mjs';
import { createInterface } from 'node:readline';
import { createApplication } from '../../src/server.mjs';
import { AppError } from '../../src/errors.mjs';
import { emptyDestination, migrateRuntime, runtimeDirectory } from '../data-directory.mjs';
import { taskIndicator, acknowledgeCompletions } from '../task-indicator.mjs';

const [userData, executable] = process.argv.slice(2);
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ type, ...fields }) + '\n');
const method = 'macos-keychain-aes-gcm';

function transform(mode, input) {
  try {
    return execFileSync(executable, [mode], { input, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    throw new AppError('CREDENTIALS_LOCKED', '无法使用登录钥匙串，请解锁钥匙串后重试。');
  }
}
const secretProtector = {
  available: true, method: 'macOS 登录钥匙串',
  protect(plain) {
    return { version: 1, method, data: transform('--seal', plain).toString('base64') };
  },
  unprotect(sealed) {
    if (sealed?.version !== 1 || sealed.method !== method || typeof sealed.data !== 'string' || sealed.data.length > 1000000)
      throw new AppError('CREDENTIALS_LOCKED', '此凭据无法在当前 Mac 解锁，请使用原电脑导出所需数据，并在 Mac 上重新配置凭据。');
    return transform('--unseal', Buffer.from(sealed.data, 'base64')).toString('utf8');
  },
};

let service, runtimeDir, timer, updates, closing = false;
let lastState;
function updateIndicator() {
  const state = taskIndicator(service.store.tasks(), Date.now(), service.transfers.queue());
  if (state !== lastState) { emit('status', { state }); lastState = state; }
}

async function stop(destination) {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  let code = destination ? 75 : 0;
  try {
    await updates?.stop();
    await service?.close(destination ? () => migrateRuntime(runtimeDir, destination, userData) : undefined);
  } catch (error) {
    emit('error', { message: error.message });
    if (!destination) code = 1;
  }
  process.exitCode = code;
  process.stdin.destroy();
}

try {
  runtimeDir = runtimeDirectory(userData);
  service = createApplication({ runtimeDir, desktopSession: true, secretProtector, onStop: () => stop() });
  const open = target => promisify(execFile)('/usr/bin/open', [target]);
  updates = new DesktopUpdates({
    userData, service, emit: state => emit('update', { state }),
    openInstaller: open, openLink: open, busy: () => closing, quit: () => void stop(),
  });
  const commands = createInterface({ input: process.stdin });
  commands.on('close', () => { void stop(); });
  commands.on('line', async line => {
    try {
      const command = JSON.parse(line);
      if (command.type === 'stop') await stop();
      if (command.type === 'completions-read' && !closing) {
        acknowledgeCompletions(service.store, service.transfers.visibleRecords());
        updateIndicator();
      }
      if (command.type === 'update') await updates.command(command.action);
      if (command.type === 'migrate') {
        const target = await emptyDestination(runtimeDir, command.directory);
        if (updates.state.status !== 'opening') await stop(target);
      }
    } catch (error) { emit('error', { message: error.message }); }
  });
  process.on('SIGTERM', () => { void stop(); });
  process.on('SIGINT', () => { void stop(); });
  await new Promise((resolve, reject) => {
    service.server.once('error', reject);
    service.server.listen(0, '127.0.0.1', resolve);
  });
  emit('ready', { port: service.server.address().port, runtimeDir });
  updates.start();
  let notificationCount = service.store.data.notifications.length;
  timer = setInterval(() => {
    updateIndicator();
    const notes = service.store.data.notifications;
    for (const note of notes.slice(notificationCount)) {
      emit('notification', { id: note.id, title: 'GPU 候机室 · ' + note.name, message: note.message });
    }
    notificationCount = notes.length;
  }, 500);
} catch (error) {
  emit('error', { message: error.message });
  await stop();
  process.exitCode = 1;
}
