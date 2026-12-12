// Shared by the macOS companion service and the Windows main process.
// The renderer can send commands but cannot supply paths or URLs.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'https://github.com/anleatr/GPU-Lounge';
const latest = 'https://api.github.com/repos/anleatr/GPU-Lounge/releases/latest';
const current = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
const interval = 12 * 60 * 60 * 1000;
const maxBytes = 1024 ** 3;
const allowedHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const releaseFiles = /^GPU-Lounge-\d+\.\d+\.\d+-(?:macOS-arm64\.dmg|Windows-x64-Setup\.exe)(?:\.part)?$/;

function versionParts(tag) {
  const match = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(tag);
  if (!match) throw new Error('invalid-version');
  return match.slice(1).map(Number);
}

function makeRelease(tag, installed, platform, arch) {
  const next = versionParts(tag), local = versionParts(installed);
  const diff = next.findIndex((part, i) => part !== local[i]);
  if (diff < 0 || next[diff] < local[diff]) return null;
  const version = next.join('.');
  const suffix = { 'darwin-arm64': 'macOS-arm64.dmg', 'win32-x64': 'Windows-x64-Setup.exe' }[platform + '-' + arch];
  const name = suffix && 'GPU-Lounge-' + version + '-' + suffix;
  const base = repository + '/releases/download/' + tag + '/';
  return { version, name, notes: repository + '/releases/tag/' + tag, base, url: name && base + name };
}

async function smallText(response, limit) {
  if (!response.ok) throw new Error('network');
  let length = 0;
  const data = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > limit) throw new Error('oversize');
    data.push(chunk);
  }
  return Buffer.concat(data).toString('utf8');
}

function request(fetcher, url, signal, method = 'GET') {
  return fetcher(url, {
    method, signal, credentials: 'omit', redirect: 'manual', cache: 'no-store',
    headers: { 'User-Agent': 'GPU-Lounge-Updates/' + current, 'Accept-Encoding': 'identity' },
  });
}

// GitHub serves assets via short-lived HTTPS redirects. Do not follow arbitrary origins.
async function assetRequest(fetcher, url, signal, method) {
  for (let redirects = 0; redirects < 5; redirects++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
        !allowedHosts.has(target.hostname)) throw new Error('redirect');
    const response = await request(fetcher, url, signal, method);
    if (response.status === 200) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (![301,302,303,307,308].includes(response.status) || !location) throw new Error('network');
    url = new URL(location, url).href;
  }
  throw new Error('redirect');
}

function validSize(size, limit = maxBytes) {
  return Number.isSafeInteger(size) && size > 0 && size <= limit;
}

async function checksum(fetcher, release, signal) {
  const response = await assetRequest(fetcher, release.base + 'SHA256SUMS.txt', signal);
  const lines = (await smallText(response, 128 * 1024)).split(/\r?\n/);
  const matches = lines.map(line => /^([a-f0-9]{64}) [ *](.+)$/.exec(line)).filter(m => m && m[2] === release.name);
  return matches.length === 1 ? matches[0][1] : null;
}

export async function findRelease(fetcher, installed, platform, arch, signal) {
  const response = await request(fetcher, latest, signal);
  if ([403, 429].includes(response.status)) {
    await response.body?.cancel();
    const head = await request(fetcher, repository + '/releases/latest', signal, 'HEAD');
    const prefix = repository + '/releases/tag/';
    const redirect = new URL(head.headers.get('location') || '', repository).href;
    if (![301,302,303,307,308].includes(head.status) || !redirect.startsWith(prefix)) throw new Error('rate-limit');
    const release = makeRelease(redirect.slice(prefix.length), installed, platform, arch);
    if (!release?.name) return release;
    try {
      const asset = await assetRequest(fetcher, release.url, signal, 'HEAD');
      release.size = Number(asset.headers.get('content-length'));
      if (validSize(release.size)) release.hash = await checksum(fetcher, release, signal);
    } catch { signal.throwIfAborted(); } // Still offer the official release page.
    return release;
  }

  const info = JSON.parse(await smallText(response, 512 * 1024));
  if (info.draft !== false || info.prerelease !== false || !Array.isArray(info.assets)) throw new Error('invalid-release');
  const release = makeRelease(info.tag_name, installed, platform, arch);
  if (!release?.name) return release;
  function asset(name, limit) {
    const list = info.assets.filter(item => item.name === name);
    const file = list[0];
    if (list.length === 1 && file.state === 'uploaded' && file.browser_download_url === release.base + name &&
        validSize(file.size, limit)) return file;
  }
  const installer = asset(release.name, maxBytes);
  if (installer) {
    release.size = installer.size;
    release.hash = /^sha256:([0-9a-f]{64})$/.exec(installer.digest)?.[1];
    if (!installer.digest && asset('SHA256SUMS.txt', 128 * 1024)) {
      try { release.hash = await checksum(fetcher, release, signal); }
      catch { signal.throwIfAborted(); }
    }
  }
  return release;
}

async function verified(file, release, signal) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size !== release.size) return false;
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(file, { signal })) hash.update(bytes);
    return hash.digest('hex') === release.hash;
  } catch { return false; }
}

// Keep OS download warnings when handing files written by Node to the native installer.
async function markDownload(file, url) {
  if (process.platform === 'win32') {
    await writeFile(file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + url + '\r\n');
  } else if (process.platform === 'darwin') {
    const stamp = Math.floor(Date.now()/1000).toString(16);
    await promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;' + stamp + ';GPU Lounge;' + randomUUID(), file]);
  }
}

export class DesktopUpdates {
  constructor({ userData, service, emit, openLink, openInstaller, quit, busy = () => false,
                platform = process.platform, arch = process.arch, fetcher = fetch, version = current, mark = markDownload }) {
    Object.assign(this, { service, emit, openLink, openInstaller, quit, busy, platform, arch, fetcher, mark });
    this.dir = path.join(userData, 'updates');
    this.pref = path.join(this.dir, 'auto-check');
    let auto = true;
    try { auto = readFileSync(this.pref, 'utf8') !== 'off'; } catch { /* first launch */ }
    this.state = { status: 'idle', current: version, platform, auto, version: null, downloadable: false, progress: 0, error: '' };
  }
  start() {
    this.first = setTimeout(() => {
      void this.command('auto');
      this.timer = setInterval(() => void this.command('auto'), interval);
      this.timer.unref();
    }, 15000);
    this.first.unref();
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.first);
    clearInterval(this.timer);
    this.active?.abort();
    await this.pending;
  }
  notify(changes = {}) {
    Object.assign(this.state, changes);
    if (!this.stopped) this.emit({ ...this.state });
  }
  async command(action) {
    if (this.stopped) return;
    if (action === 'status') return this.notify();
    if (action === 'cancel') {
      if (this.state.status === 'downloading') this.active?.abort();
      return;
    }
    if (action === 'enable' || action === 'disable') {
      if (this.saving) return;
      this.saving = true;
      try {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        await writeFile(this.pref + '.tmp', action === 'enable' ? 'on' : 'off', { mode: 0o600 });
        await rename(this.pref + '.tmp', this.pref);
        this.notify({ auto: action === 'enable', error: '' });
      } catch { this.notify({ error: 'preference' }); }
      finally { this.saving = false; }
      return;
    }
    if (action === 'notes' && this.release) {
      try { await this.openLink(this.release.notes); }
      catch { this.notify({ error: 'link' }); }
      return;
    }
    if (this.active || this.state.status === 'opening') return this.pending;
    let run;
    if (action === 'check' || action === 'auto') {
      if (action === 'auto' && (!this.state.auto || Date.now() - (this.checkedAt ?? 0) < interval)) return;
      run = this.check;
    } else if (action === 'download' && this.state.status === 'available' && this.release?.hash) {
      run = this.download;
    } else if (action === 'install' && this.state.status === 'ready') {
      run = this.install;
    } else return;
    this.active = new AbortController();
    const signal = this.active.signal;
    this.pending = run.call(this, signal).catch(error => {
      if (run === this.check) {
        this.notify({ status: this.release ? this.priorStatus : 'failed', error: 'network' });
      } else if (run === this.download || error.message === 'checksum') {
        this.notify({ status: 'available', progress: 0, error: signal.aborted ? '' : error.message === 'checksum' ? 'checksum' : 'download' });
      } else {
        this.notify({ status: 'ready', error: 'install' });
      }
    }).finally(() => { this.active = null; this.pending = null; });
    return this.pending;
  }
  async check(signal) {
    this.checkedAt = Date.now();
    this.priorStatus = this.state.status;
    this.notify({ status: 'checking', error: '' });
    const release = await findRelease(this.fetcher, this.state.current, this.platform, this.arch,
      AbortSignal.any([signal, AbortSignal.timeout(20000)]));
    const file = release?.hash ? path.join(this.dir, release.name) : null;
    const ready = file && await verified(file, release, signal);
    signal.throwIfAborted();
    // The private cache never contains user-selected files. Remove obsolete installers only.
    for (const name of await readdir(this.dir).catch(() => [])) {
      if (releaseFiles.test(name) && (!ready || name !== release.name)) {
        await rm(path.join(this.dir, name), { force: true }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    this.release = release;
    this.file = file;
    this.notify({ status: ready ? 'ready' : release ? 'available' : 'current',
      version: release?.version || null, downloadable: !!file, progress: ready ? 100 : 0 });
  }
  async download(signal) {
    this.notify({ status: 'downloading', progress: 0, error: '' });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]);
    const partial = this.file + '.part';
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      const { size, hash, url } = this.release;
      const response = await assetRequest(this.fetcher, url, deadline);
      let bytes = 0;
      const digest = createHash('sha256');
      const report = value => { if (this.state.progress !== value) this.notify({ progress: value }); };
      async function* measure(source) {
        for await (const chunk of source) {
          bytes += chunk.byteLength;
          if (bytes > size) throw new Error('checksum');
          digest.update(chunk);
          report(Math.min(99, Math.floor(bytes * 100 / size)));
          yield chunk;
        }
      }
      // Await creation before consuming the first chunk: an immediate rejection must not
      // leave a late-created partial file after cleanup.
      const output = await open(partial, 'wx', 0o600);
      try { await pipeline(response.body, measure, output.createWriteStream(), { signal: deadline }); }
      finally { await output.close(); }
      if (bytes !== size || digest.digest('hex') !== hash) throw new Error('checksum');
      await this.mark(partial, url);
      deadline.throwIfAborted();
      await rename(partial, this.file);
      if (deadline.aborted) {
        await rm(this.file, { force: true });
        deadline.throwIfAborted();
      }
      this.notify({ status: 'ready', progress: 100 });
    } finally {
      await rm(partial, { force: true }).catch(() => {});
    }
  }
  async install(signal) {
    this.notify({ status: 'opening', error: '' });
    const valid = await verified(this.file, this.release, signal);
    signal.throwIfAborted();
    if (!valid) {
      await rm(this.file, { force: true }).catch(() => {});
      throw new Error('checksum');
    }
    // Recheck activity after hashing, then exclude new task submissions until exit.
    const releaseLock = !this.busy() && this.service.reserveUpdate();
    if (!releaseLock) return this.notify({ status: 'ready', error: 'busy' });
    try { await this.openInstaller(this.file); }
    catch (error) { releaseLock(); throw error; }
    // Quit outside the current operation: shutdown waits for pending transfers.
    setImmediate(this.quit);
  }
}
