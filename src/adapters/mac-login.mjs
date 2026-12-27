import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readlinkSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fail } from '../errors.mjs';

export async function installedMacBrowser() {
  for (const name of ['Google Chrome', 'Microsoft Edge']) {
    for (const apps of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const file = path.join(apps, name + '.app', 'Contents', 'MacOS', name);
      try { await fs.access(file, fs.constants.X_OK); return file; } catch {}
    }
  }
}

// 手动登录与后台互斥使用应用的专用资料目录。仅观察进程退出，不连接登录窗口。
export class MacLoginWindow {
  constructor(profileDir, launch = spawn) {
    this.profileDir = profileDir;
    this.launch = launch;
    this.child = null;
    this.interrupted = false;
  }

  running() {
    if (this.child) return true;
    // 应用重启时，先前的专用窗口可能仍开着。锁由浏览器管理，不主动删除。
    let lock;
    try { lock = readlinkSync(path.join(this.profileDir, 'SingletonLock')); }
    catch (error) { return error.code !== 'ENOENT'; }
    const pid = Number(lock.match(/-([1-9]\d*)$/)?.[1]);
    if (!Number.isSafeInteger(pid) || pid > 2147483647) return true;
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code !== 'ESRCH'; }
  }

  async open(executable, url) {
    if (!executable) fail('BROWSER', '请先在“应用程序”中安装 Google Chrome 或 Microsoft Edge。');
    if (this.running()) return;
    try {
      const child = this.launch(executable, [
        '--user-data-dir=' + this.profileDir, '--no-first-run', '--no-default-browser-check', url,
      ], { stdio: 'ignore' });
      await once(child, 'spawn');
      this.child = child;
      this.interrupted = false;
      child.once('exit', code => {
        this.child = null;
        this.interrupted = code !== 0; // 被信号终止时 code 为 null。
      });
      child.unref();
    } catch {
      fail('BROWSER', '无法打开专用登录窗口，请检查 Chrome 或 Edge 是否可用。');
    }
  }
}
