import { REGIONS } from '../config.mjs';
import { gpuKey } from '../matching.mjs';
const number = value => value == null ? null : Number(value);
// 保留完整型号及显存/接口后缀，不把 A100 80GB、4090D 等降级为基础型号。
const knownGpuLine = /^(?:(?:NVIDIA|Tesla|GeForce|Quadro)\s+)*(?:(?:RTX|GTX)\s*(?:PRO\s*)?[A-Z]?\d{3,5}|TITAN(?:\s+[XVZ])?|vGPU(?:\s*[-_]?\s*\d+)?|[ABHVLTP]\d{1,4})[A-Z0-9 .+()（）/_-]*$/i;
const knownGpuSuffix = new RegExp('(?:^|\\s)(' + knownGpuLine.source.slice(1, -1) + ')$', 'i');
const sameModel = (actual, expected) => (Array.isArray(expected) ? expected : [expected])
  .some(model => typeof model === 'string' && !!model && gpuKey(actual) === gpuKey(model));
function uniqueModel(models) {
  const unique = new Map(models.map(model => [gpuKey(model), model]));
  return unique.size === 1 ? [...unique.values()][0] : '';
}
export function parseGpuStockLabel(text) {
  // 只剥离末尾完整库存 (空闲/总数)，型号本身的 (48GB) 等括号必须保留。
  const match = String(text || '').trim().match(/^(.+?)\s*[(（]\s*(\d+)\s*\/\s*(\d+)\s*[)）]\s*$/);
  return match ? { gpuModel: match[1].trim(), available: Number(match[2]), total: Number(match[3]) } : null;
}
export function parseHostRow(raw, region, expectedModel = '') {
  const cells = raw.cells || [], text = cells.join('\n');
  const lines = cells.filter(cell => !/(?:^|\n)\s*CPU[：:]/i.test(cell))
    .flatMap(cell => cell.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
  // 自定义型号也必须在页面上有整行精确证据；绝不回填用户要求的型号。
  const gpuModel = uniqueModel(lines.filter(line => knownGpuLine.test(line) || sameModel(line, expectedModel)));
  const available = text.match(/(?:^|\n)\s*(\d+)\s*\/\s*(\d+)\s*(?:\n|$)/);
  // 可扩容容量：支持“1,024GB”“1.5TB”等写法；读不出时为 null（只在需要扩容时才因此排除主机）。
  const disk = text.match(/可扩容[：:]\s*(\d[\d,]*(?:\.\d+)?)\s*(GB|TB)/i);
  const driver = text.match(/驱动[：:]\s*([^\s]+)/);
  const cuda = text.match(/CUDA[：:]\s*(\d+(?:\.\d+)?)/i);
  const priceCell = cells.find(c => /[￥¥]\s*\d+(?:\.\d+)?\s*\/?\s*时/.test(c));
  const price = priceCell?.match(/[￥¥]\s*(\d+(?:\.\d+)?)/);
  // 主机号：优先取整格就是“…机”的单元格；地区与主机号写在同一格时取格内的“…机”。
  const numberCell = cells.find(c => /^\S+机$/.test(c.trim()))?.trim() || cells.map(c => c.match(/(?:^|\s)([\dA-Z]+机)(?=\s|$)/)?.[1]).find(Boolean) || '';
  return { id: raw.id, number: numberCell, region,
    gpuModel, available: available ? Number(available[1]) : null,
    total: available ? Number(available[2]) : null, expandableGB: disk ? Number(disk[1].replace(/,/g, '')) * (/^TB$/i.test(disk[2]) ? 1024 : 1) : null,
    driver: driver?.[1] || '', maxCuda: cuda?.[1] || '', price: price ? number(price[1]) : null,
    disabled: raw.disabled === true };
}
// Runs in the console page. Capture each name and its ID together before the table can redraw.
export function readInstanceRows(rows, includeNames) {
  return (Array.isArray(rows) ? rows : [rows]).map(row => {
    const snapshot = { text: row.innerText };
    // Element UI 可把表头和表体拆成两张表。状态只从同一行的状态单元格取，排除操作菜单。
    const table = row.closest?.('table');
    const head = table?.tHead || table?.closest('.el-table')?.querySelector('.el-table__header-wrapper thead');
    const columns = [...(head?.rows[head.rows.length-1]?.cells || [])].filter(th =>
      /^(?:实例|运行|实例运行)?状态$/.test(th.textContent.replace(/\s/g,'')));
    const cell = columns.length === 1 && row.cells?.[columns[0].cellIndex];
    if (cell) {
      const labels = [cell, ...cell.querySelectorAll('[title],[aria-label]')].filter(n =>
        !n.closest('button,a,[role="button"],[role="menuitem"]') && n.getClientRects().length)
        .flatMap(n => [n.title, n.getAttribute('aria-label')]).filter(label => /^无卡(?:模式)?(?:运行中?|开机)?$/.test(label));
      snapshot.statusText = [cell.innerText, ...labels].join('\n').trim();
    } else if (row.cells) {
      // 无表头时只采用独立状态单元格，跳过包含开机按钮的操作列。
      const states = [...row.cells].filter(td => !td.querySelector('button,a,[role=button],[role=menuitem]') &&
        /^(?:无卡(?:模式)?(?:开机|运行中?)?|已关机|运行中|已开机)$/.test(td.innerText.replace(/\s/g,'')));
      if (states.length === 1) snapshot.statusText = states[0].innerText.trim();
    }
    if (!includeNames) return snapshot;
    // AutoDL renders the clickable UUID, then the saved name and its pencil in a sibling div.
    // An unnamed instance has an add-name button here. An in-progress edit has an input instead.
    const ids = [...row.querySelectorAll('td div[style]')].filter(node =>
      node.style.cursor === 'pointer' && /^[a-z0-9]{8,24}-[a-z0-9]{6,24}$/i.test(node.innerText.trim()));
    if (ids.length !== 1) return snapshot;
    const group = ids[0].nextElementSibling;
    if (group?.tagName !== 'DIV' || group.children.length !== 2) return snapshot;
    const [label, pencil] = group.children;
    if (label.childElementCount || !label.innerText.trim() || pencil.tagName !== 'SPAN' || pencil.innerText.trim()) return snapshot;
    return { ...snapshot, nameId: ids[0].innerText.trim(), name: label.innerText.trim() };
  });
}

export function parseInstanceRow(text, expectedModel = '', statusText) {
  // ids：行中所有形如实例 ID 的片段。实例名称或备注也可能长这样，对账时用全部片段判断是否为新实例，不只看第一个。
  const ids = [...new Set([...text.matchAll(/\b[a-z0-9]{8,24}-[a-z0-9]{6,24}\b/gi)].map(m => m[0]))];
  const id = ids[0];
  if (!id) return null;
  const gpuEvidence = new Map();
  for (const line of text.split(/\r?\n|\t/)) {
    for (const count of line.matchAll(/[×xX*]\s*(\d+)(?![\d.])/g)) {
      const prefix = line.slice(0, count.index).trim();
      // 未知系列只接受独立型号行。已知系列可兼容表格 innerText 的同行字段。
      const model = sameModel(prefix, expectedModel) ? prefix : prefix.match(knownGpuSuffix)?.[1]?.trim();
      if (model) gpuEvidence.set(gpuKey(model) + ':' + count[1], { model, count: Number(count[1]) });
    }
  }
  const gpu = gpuEvidence.size === 1 ? [...gpuEvidence.values()][0] : null;
  const status = (statusText ?? text).replace(/[\s\u200b]+/g,'');
  const stopped = /已关机/.test(status);
  const changing = /待确认|切换中|开机中|关机中|启动中|重启中|创建中|克隆中|开机失败|创建失败|克隆失败/.test(status);
  const on = /运行中|已开机/.test(status);
  // “无卡模式开机”也可以是操作菜单项。只在明确的状态列或有运行证据时识别。
  const noCard = statusText != null
    ? /无卡/.test(status) && !/非无卡|退出无卡|切换.*无卡|无卡.*(?:不可用|异常|失败|已停止)/.test(status)
    : /无卡(?:模式)?(?:运行|已开机)|(?:运行中|已开机)[（(]无卡(?:模式)?开机[）)]|(?:运行中|已开机)[（(·-]*无卡(?!(?:模式)?开机)|无卡(?:模式|开机)?[）)]*(?:运行中|已开机)/.test(status)
      || (on && /无卡模式(?!开机)/.test(status))
      || /(?:^|\s)无卡模式(?:$|\s)/.test(text)
      || (!on && !/更多|操作|切换|非无卡/.test(text) && /(?:^|[\s卡])无卡(?:模式)?(?:开机)?\s*$/.test(text));
  const runningWithoutGpu = !stopped && !changing && noCard;
  const copying = /数据盘\s*(?:复制|拷贝)[中进]/.test(text);
  return { id, ids, region: REGIONS.find(r => text.includes(r)) || '', gpuModel: gpu?.model || '',
    gpuCount: gpu?.count ?? null, hostNumber: text.match(/\b[\dA-Z]+机(?![一-龥])/)?.[0] || text.match(/[\dA-Z]+机(?![一-龥])/)?.[0] || '',
    stopped, running: on && !stopped && !changing && !runningWithoutGpu, runningWithoutGpu,
    copyFailed: /数据盘[\s\S]{0,12}(?:复制|拷贝)[\s\S]{0,8}失败/.test(text),
    // 复制中优先：同一行既有“复制中”又有“复制完成后才能写入”之类的提示时，不算完成。
    copyComplete: !copying && /数据盘\s*(?:复制|拷贝)\s*(?:已)?(?:成功|完成)(?![后前时])/.test(text),
    failed: /(?:创建失败|开机失败|克隆失败)/.test(text),
    progress: copying ? '数据盘复制中' : /克隆中|创建中/.test(text) ? '系统盘克隆/创建中' : '',
    releaseDays: (() => { const m = text.match(/(\d+)\s*天[^\n]{0,24}后(?:释放|删除)/); return m ? Number(m[1]) : null; })(),
  };
}
export function parseQuoteText(text) {
  const hour = text.match(/配置费用\s*[：:]\s*[￥¥]\s*([\d.]+)\s*\/\s*时/);
  const daily = text.match(/日常费用\s*[：:]\s*[￥¥]\s*([\d.]+)\s*\/\s*日/);
  return { hourly: hour ? Number(hour[1]) : null, storageDaily: daily ? Number(daily[1]) : null };
}
