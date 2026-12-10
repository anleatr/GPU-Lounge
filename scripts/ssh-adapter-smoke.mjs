import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { chromium } from 'playwright';
import { AutoDLBrowserAdapter } from '../src/adapters/autodl.mjs';

// The console URL is fulfilled in Chromium from this fixture, including for each disposable tab.
const instance = 'fixture1-abcdef12';
const other = 'fixture2-abcdef12';
const target = 'ssh -p 12345 root@connect.example.seetacloud.com';
const decoy = 'ssh -p 23456 root@region-1.autodl.com';
const list = 'https://www.autodl.com/console/instance/list';
const executablePath = [process.env.AI_TEST_BROWSER, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find(candidate => candidate && existsSync(candidate));
const browser = await chromium.launch({executablePath, headless:true});
try {
  const context = await browser.newContext({ serviceWorkers:'block' });
  const main = await context.newPage();
  const adapter = new AutoDLBrowserAdapter(os.tmpdir());
  Object.assign(adapter, {context, page:main});
  adapter.setSession('ready');
  const attempts = [];
  await context.exposeFunction('markAction', label => attempts.push(label));
  let status, header, login, label, alternateRows;
  await context.route('**/*', route => {
    assert.equal(route.request().url(), list);
    return route.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><div>我的实例</div>
      <table><thead><tr><th>实例 ID</th><th>状态</th><th>备注</th><th>${header}</th></tr></thead><tbody>
      <tr><td>${instance}</td><td>${status}</td><td>${label}</td><td>${login}</td></tr>
      ${alternateRows}</tbody></table>`});
  });
  const password = `<div><span>密码</span><button title="复制密码" data-clipboard-text="${decoy}" onclick="markAction('password')">复制</button></div>`;
  const copy = `<div><span>ssh******</span><button title="复制" onclick="markAction('command');navigator.clipboard.writeText('${target}')">复制</button></div>`;
  status = '运行中'; header = 'SSH 登录指令'; label = decoy;
  alternateRows = `<tr><td>${other}</td><td>运行中</td><td></td><td>${decoy}</td></tr>`;
  login = `<span title="${target}">ssh******</span>${password}`;
  assert.equal(await adapter.instanceSshCommand(instance), target);
  login = copy + password;
  assert.equal(await adapter.instanceSshCommand(instance), target);
  assert.deepEqual(attempts,['command']);
  header = '快捷工具';
  login = `<button aria-label="复制 SSH 登录指令" onclick="const t=document.createElement('textarea');t.value='${target}';document.body.append(t);t.select();document.execCommand('copy');t.remove()">复制</button>`;
  assert.equal(await adapter.instanceSshCommand(instance),target);
  header = '登录方式';
  login = `<button type="button" onclick="navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob(['${target}'],{type:'text/plain'})})])">复制 SSH 登录指令</button>`;
  assert.equal(await adapter.instanceSshCommand(instance),target);
  login = `<div>${target}</div><div>${decoy}</div>`;
  await assert.rejects(adapter.instanceSshCommand(instance), {code:'SSH_UNAVAILABLE'});
  login = password;
  await assert.rejects(adapter.instanceSshCommand(instance), {code:'SSH_UNAVAILABLE'});
  login = copy;
  status = '已关机';
  await assert.rejects(adapter.instanceSshCommand(instance), {code:'SSH_UNAVAILABLE'});
  status = '运行中'; label = other;
  await assert.rejects(adapter.instanceSshCommand(instance), {code:'SSH_UNAVAILABLE'});
  assert.deepEqual(attempts,['command']);
  assert.deepEqual(context.pages(),[main]);
  assert.equal(main.url(),'about:blank');
  console.log('SSH 登录指令验证通过：按实例读取、隐藏指令复制、跳过密码及备注、拒绝关机及歧义状态、原监测页保持打开。');
} finally {
  await browser.close();
}
