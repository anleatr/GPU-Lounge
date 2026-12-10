// Runs inside a disposable console tab. Only the login cell of the previously verified row may supply a command.
export async function readSshLoginCell(row, expectedText) {
  if (row.innerText !== expectedText) return [];
  const labels = el => [el.innerText, el.getAttribute('title'), el.getAttribute('aria-label')].map(v => v?.trim() || '');
  const sshCopyLabel = /^(?:复制\s*(?:SSH(?:\s*登录)?|登录)\s*(?:指令|命令)|复制\s*SSH|SSH\s*指令复制)$/i;
  const controlSelector = 'button,[role="button"],a,i,svg,[title],[aria-label],[class*="copy" i]';
  const explicit = [...row.querySelectorAll(controlSelector)].filter(node => labels(node).some(label => sshCopyLabel.test(label)));
  const table = row.closest('table');
  const header = table?.tHead || table?.closest('.el-table')?.querySelector('.el-table__header-wrapper thead');
  const headings = [...(header?.rows[header.rows.length - 1]?.cells || [])];
  const loginColumns = headings.filter(th =>
    /^(?:SSH(?:登录|连接|指令|命令)?|(?:SSH)?(?:登录|连接)(?:指令|命令|信息|方式))$/i.test(th.textContent.replace(/\s/g, '')));
  const cell = loginColumns.length === 1 ? row.cells[loginColumns[0].cellIndex] :
    explicit.length === 1 && labels(explicit[0]).some(label => /ssh/i.test(label)) ? explicit[0] : null;
  if (!cell) return [];

  // Only shell-command-shaped values leave the page. The adapter additionally verifies the host, port and username.
  const commands = new Set();
  function collect(value) {
    if (typeof value !== 'string' || value.length > 350) return;
    const text = value.trim();
    if (/^ssh[ \t]+-p[ \t]+\d{1,5}[ \t]+root@[a-z\d.-]+$/i.test(text)) commands.add(text);
  }
  const passwordSelector = 'input[type="password"],[title*="密码"],[aria-label*="密码"],[title*="password" i],[aria-label*="password" i]';
  const hasPassword = el => /密码|password/i.test(el.innerText || '') || el.matches(passwordSelector) || !!el.querySelector(passwordSelector);
  const marker = /^SSH(?:\s*(?:登录)?(?:指令|命令)|\s*[*.·•…＊]+)?\s*[:：]?$/i;
  const markers = [...cell.querySelectorAll('*')].filter(el => !el.children.length && marker.test(el.textContent.trim()));
  const sections = [];
  function findSections(el) {
    if (!hasPassword(el)) { sections.push(el); return; }
    // Only descend through mixed containers. Never inspect a password control's data attributes or value.
    if (el.matches(passwordSelector) || el.matches('input,button,a,[role="button"]')) return;
    if (el !== cell && !markers.some(marker => el.contains(marker)) && !explicit.some(control => el.contains(control))) return;
    for (const child of el.children) {
      if (hasPassword(child) || markers.some(label => child.contains(label)) ||
          /\bssh\s+-p\s/i.test(child.innerText) || explicit.some(control => child.contains(control))) findSections(child);
    }
  }
  findSections(cell);
  for (const section of sections) {
    for (const line of (section.innerText || '').split(/[\r\n\t]/)) collect(line);
    for (const node of [section, ...section.querySelectorAll('[title],[aria-label],[data-clipboard-text]')]) {
      for (const key of ['title','aria-label','data-clipboard-text']) collect(node.getAttribute(key));
    }
  }
  if (commands.size) return [...commands];

  // Some console layouts mask the command and put separate copy controls next to SSH and password.
  // A generic copy icon is eligible only inside an SSH-labelled group.
  const actions = new Set();
  for (const section of sections) for (const node of [section, ...section.querySelectorAll(controlSelector)]) {
    if (!node.matches(controlSelector)) continue;
    const names = labels(node);
    const sshCopy = names.some(label => sshCopyLabel.test(label));
    if (!sshCopy && !(markers.some(marker => section.contains(marker)) &&
        (names.includes('复制') || /copy/i.test(node.getAttribute('class') || '')))) continue;
    const control = node.closest('button,[role="button"],a') || node;
    if (control.closest('a[href]:not([href="#"])') || control.matches('button[type="submit"],form button:not([type]),:disabled') ||
        !control.getClientRects().length || typeof control.click !== 'function') continue;
    actions.add(control);
  }
  if (actions.size !== 1) return [];
  const [control] = actions;

  // Observe only what this control tries to copy. No call reads or updates the system clipboard.
  // The page is closed immediately afterwards, including when the expected control no longer works.
  let copied;
  const done = new Promise(resolve => { copied = resolve; });
  const capture = text => { collect(text); copied(); };
  if (navigator.clipboard) {
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable:true, value:async text => capture(text) });
    Object.defineProperty(navigator.clipboard, 'write', { configurable:true, value:async items => {
      try {
        if (items.length === 1 && items[0].types.includes('text/plain')) {
          const text = await items[0].getType('text/plain');
          if (text.size <= 350) collect(await text.text());
        }
      } finally { copied(); }
    } });
  }
  Object.defineProperty(document, 'execCommand', { configurable:true, value: action => {
    if (String(action).toLowerCase() !== 'copy') return false;
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type === 'text')) {
      capture(field.value.slice(field.selectionStart, field.selectionEnd));
    } else {
      capture(window.getSelection()?.toString());
    }
    return true;
  } });
  control.click();
  await Promise.race([done, new Promise(resolve => setTimeout(resolve, 1500))]);
  return [...commands];
}
