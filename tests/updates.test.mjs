import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DesktopUpdates, findRelease } from '../desktop/updates.mjs';
import { createApplication } from '../src/server.mjs';

const base = 'https://github.com/anleatr/GPU-Lounge';
const data = Buffer.from('Synthetic installer, never executable');
const hash = createHash('sha256').update(data).digest('hex');
const mac = 'GPU-Lounge-1.0.2-macOS-arm64.dmg';
const win = 'GPU-Lounge-1.0.2-Windows-x64-Setup.exe';
const url = name => base + '/releases/download/v1.0.2/' + name;
const asset = name => ({ name, state: 'uploaded', browser_download_url: url(name), size: data.length, digest: 'sha256:' + hash });
const metadata = () => ({ draft: false, prerelease: false, tag_name: 'v1.0.2', assets: [asset(mac), asset(win)] });
const lookup = (info, installed = '1.0.1', os = 'darwin', arch = 'arm64') =>
  findRelease(async () => Response.json(info), installed, os, arch, new AbortController().signal);

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lounge-update-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(userData, extra = {}) {
  const events = [], opened = [], requested = [];
  const updates = new DesktopUpdates({
    userData, version: '1.0.1', platform: 'darwin', arch: 'arm64',
    emit: state => events.push(state),
    service: { reserveUpdate: () => () => {} },
    openInstaller: async file => opened.push(file),
    openLink: async link => opened.push(link),
    quit: () => opened.push('quit'),
    fetcher: async (link, options) => {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'manual');
      requested.push(link);
      if (link.startsWith('https://api.github.com/')) return Response.json(metadata());
      assert.equal(link, url(mac));
      return new Response(data);
    },
    ...extra,
  });
  return { updates, requested, opened, events };
}

test('Only newer stable releases and exact official assets are eligible', async () => {
  assert.equal(await lookup(metadata(), '1.0.2'), null);
  assert.equal(await lookup(metadata(), '1.0.11'), null);
  assert.equal((await lookup(metadata(), '1.0.1', 'win32', 'x64')).name, win);
  assert.equal((await lookup(metadata())).hash, hash);
  assert.equal((await lookup(metadata(), '1.0.1','darwin','x64')).hash, undefined);
  for (const change of [{tag_name:'v1.0.2-beta'}, {tag_name:'../1.0.3'}, {draft:true}, {prerelease:true}]) {
    await assert.rejects(lookup({ ...metadata(), ...change }));
  }
  for (const change of [{browser_download_url:'https://example.org/file'}, {size:-1}, {state:'new'}, {size:2**32}, {digest:'sha256:no'}]) {
    const info = metadata();
    Object.assign(info.assets[0], change);
    assert.ok(!(await lookup(info)).hash);
  }
  assert.ok(!(await lookup({...metadata(),assets:[asset(mac),asset(mac)]})).hash);
});

test('API throttling uses official redirects and one matching checksum', async () => {
  let sums = hash + '  ' + mac + '\n';
  const fetcher = async link => {
    if (link.startsWith('https://api.github.com/')) return new Response(null, {status:429});
    if (link === base + '/releases/latest') return Response.redirect(base + '/releases/tag/v1.0.2');
    if (link === url(mac)) return new Response(null, {headers:{'Content-Length':String(data.length)}});
    if (link === url('SHA256SUMS.txt')) return new Response(sums);
    throw Error('unexpected request');
  };
  const check = () => findRelease(fetcher,'1.0.1','darwin','arm64',new AbortController().signal);
  assert.equal((await check()).hash, hash);
  sums += sums;
  assert.ok(!(await check()).hash);
});

test('Checks are coalesced, disabled preferences persist and manual checks still work', async t => {
  const dir = await temp(t);
  const { updates, requested, opened } = fixture(dir);
  await Promise.all([updates.command('auto'), updates.command('check')]);
  await updates.command('auto');
  assert.equal(requested.length, 1);
  assert.equal(updates.state.status, 'available');
  await updates.command('install');
  await updates.command('https://example.org/not-an-action');
  assert.deepEqual(opened, []);
  await updates.command('notes');
  assert.deepEqual(opened, [base + '/releases/tag/v1.0.2']);
  await updates.command('disable');
  const next = fixture(dir);
  await next.updates.command('auto');
  assert.equal(next.requested.length, 0);
  await next.updates.command('check');
  assert.equal(next.requested.length, 1);
  await next.updates.command('enable');
  assert.equal(fixture(dir).updates.state.auto, true);
});

test('Verified installers survive restart and open only on a separate explicit action', async t => {
  const dir = await temp(t);
  const { updates, opened, events } = fixture(dir);
  await updates.command('check');
  await updates.command('download');
  assert.equal(updates.state.status, 'ready');
  assert.ok(events.some(e => e.status === 'downloading' && e.progress > 0));
  assert.deepEqual(opened, []);
  assert.deepEqual(await fs.readFile(updates.file), data);
  const second = fixture(dir);
  await second.updates.command('check');
  assert.equal(second.updates.state.status, 'ready');
  await second.updates.command('install');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(second.opened, [updates.file, 'quit']);
  assert.ok(!JSON.stringify(events).includes(dir));
});

test('Damaged files, wrong lengths and redirects outside GitHub cannot install', async t => {
  const userData = await temp(t);
  for (const response of [new Response('X'.repeat(data.length)), new Response('X'),
    new Response('X'.repeat(5000)), Response.redirect('https://example.org/file')]) {
    const { updates, opened } = fixture(userData);
    await updates.command('check');
    const links = [];
    updates.fetcher = async link => { links.push(link); return response; };
    await updates.command('download');
    assert.equal(updates.state.status, 'available');
    assert.ok(updates.state.error);
    assert.deepEqual(links, [url(mac)]);
    await updates.command('install');
    assert.deepEqual(opened, []);
    assert.deepEqual(await fs.readdir(updates.dir), []);
  }
});

test('Installer is rechecked after download and removed if modified', async t => {
  const { updates, opened } = fixture(await temp(t));
  await updates.command('check');
  await updates.command('download');
  await fs.writeFile(updates.file, Buffer.alloc(data.length));
  await updates.command('install');
  assert.deepEqual(opened, []);
  assert.equal(updates.state.error, 'checksum');
  await assert.rejects(fs.stat(updates.file), { code:'ENOENT' });
});

test('Cancellation and shutdown interrupt outstanding transfer without opening any files', async t => {
  for (const cancel of [true,false]) {
    const { updates, opened } = fixture(await temp(t));
    await updates.command('check');
    let started;
    const called = new Promise(resolve => { started = resolve; });
    updates.fetcher = (_link, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
      started();
    });
    const transfer = updates.command('download');
    await called;
    if (cancel) await updates.command('cancel'); else await updates.stop();
    await transfer;
    assert.deepEqual(opened, []);
    assert.deepEqual(await fs.readdir(updates.dir), []);
    if (cancel) assert.equal(updates.state.status, 'available');
  }
});

test('Scheduled, observing, executing and reconciling jobs block install, and open failure unlocks the service', async t => {
  const dir = await temp(t);
  const service = createApplication({ runtimeDir: dir, desktopSession: true, startEngine: false, adapters: {autodl:{}} });
  try {
    const {updates,opened} = fixture(dir, {service});
    await updates.command('check');
    await updates.command('download');
    const task = {config: {provider:'autodl', action:'observe', scheduledStartAt:Date.now()+50000}};
    service.store.tasks().push(task);
    for (const status of ['queued','watching','preparing','submitting','verifying','reconciling']) {
      task.state = status;
      await updates.command('install');
      assert.equal(updates.state.status, 'ready');
      assert.equal(updates.state.error, 'busy');
    }
    assert.deepEqual(opened, []);
    task.state = 'paused';
    service.engine.busy = true;
    assert.equal(service.reserveUpdate(), null);
    service.engine.busy = false;
    updates.openInstaller = async () => { throw Error('unavailable'); };
    await updates.command('install');
    assert.equal(updates.state.error, 'install');
    const release = service.reserveUpdate();
    assert.equal(typeof release, 'function');
    assert.equal(service.reserveUpdate(), null);
    release();
  } finally { service.engine.busy = false; await service.close(); }
});
