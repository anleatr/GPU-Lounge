import { REGIONS, normalizeGpuModel } from './config.mjs';
import { fail } from './errors.mjs';

export const validInstanceId = value => typeof value==='string' && /^[a-z0-9]{8,24}-[a-z0-9]{6,24}$/i.test(value);
export const validRequestId = value => typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,179}$/.test(value);

export function operationAccount(adapter) {
  const s=adapter.sessionStatus?.();
  if(s?.state==='human_required') fail('HUMAN_REQUIRED','请在专用浏览器完成验证码并检查登录',{status:409});
  if(s?.state!=='ready' || !s.browserOpen || !s.accountName)
    fail('LOGIN_CHECK_REQUIRED','请先在专用浏览器登录并核验 AutoDL 账户',{status:409});
  return s.accountName;
}

export function uniqueInstance(rows,id) {
  const matches=rows.filter(i=>i.id===id || i.ids?.includes(id));
  const row=matches[0];
  return matches.length===1 && row.id===id && (!row.ids || (row.ids.length===1 && row.ids[0]===id)) ? row : null;
}

export function normalizeInstanceSshCommand(value) {
  if (typeof value !== 'string' || value.length > 320 || /[\r\n]/.test(value)) return null;
  const match = /^ssh[ \t]+-p[ \t]+(\d{1,5})[ \t]+root@([a-z\d.-]+)$/i.exec(value.trim());
  if (!match) return null;
  const port = Number(match[1]), host = match[2].toLowerCase();
  const validLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  if (port < 1 || port > 65535 || host.length > 253 || !host.split('.').every(label => validLabel.test(label))
    || !/\.(?:seetacloud|autodl)\.com$/.test(host)) return null;
  return `ssh -p ${port} root@${host}`;
}

export function sourceProblem(source) {
  if (!source) return '源实例已不存在或未出现在当前账号的实例列表中';
  if (!source.stopped || source.running || source.runningWithoutGpu) return '克隆要求源实例已关机；程序不会自动关闭实例';
  if (!REGIONS.includes(source.region)) return '源实例地区未知或尚未支持';
  try { normalizeGpuModel(source.gpuModel); } catch { return '源实例的精确 GPU 型号无法识别'; }
  if (![1,2,3,4,5,6,7,8,10,12].includes(source.gpuCount)) return '源实例 GPU 数量未知或尚未支持';
  if (source.failed) return '源实例处于失败状态，请先在 AutoDL 核对';
  return '';
}
// 克隆的源实例只需存在、已关机、在任务地区；目标 GPU 型号和数量按任务设置，可以与源实例不同。
export function validateCloneSource(config, source) {
  const problem = sourceProblem(source);
  if (problem) fail('SOURCE_UNAVAILABLE', problem, { status: 409 });
  if (source.id !== config.sourceId || source.region !== config.regions[0] || config.regions.length !== 1)
    fail('SOURCE_MISMATCH', '源实例在 ' + source.region + '，任务地区为 ' + config.regions.join('、')
      + '；克隆只能在源实例所在地区进行，请重新同步并选择源实例', { status: 409 });
  return source;
}
export function canReadInstanceSsh(source) {
  return !source.stopped && !source.failed && (source.running === true || source.runningWithoutGpu === true);
}
export function publicInstance(source) {
  const reason = sourceProblem(source);
  return { id: source.id, name: typeof source.name === 'string' ? source.name.trim() : '',
    region: source.region || '', gpuModel: source.gpuModel || '', gpuCount: source.gpuCount ?? null,
    status: source.stopped ? '已关机' : source.failed ? '失败' : source.running ? '运行中' : source.runningWithoutGpu ? '运行中（无卡模式）' : source.progress || '状态待确认',
    sshAvailable: canReadInstanceSsh(source), cloneable: !reason, reason };
}
