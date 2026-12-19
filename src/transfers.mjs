import { randomUUID } from 'node:crypto';
import { AppError, fail } from './errors.mjs';
import { publicInstance, uniqueInstance, validInstanceId, validRequestId, operationAccount as account } from './instances.mjs';

export const DATA_ROOT = '/root/autodl-tmp/';
const pending = new Set(['submitting','submitted','copying','needs_verification']);
const reject = (message,code='TRANSFER_INPUT',status=400) => fail(code,message,{status});

export function relativePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[\p{C}\\*?[\]{}|<>:;$'"\x60%&~]/u.test(value))
    reject('请填写数据盘内单个文件或目录的相对路径，不允许通配符或特殊字符');
  const clean = value.replace(/\/$/, '');
  if (clean.split('/').some(part => !part || part==='.' || part==='..' || part.trim()!==part || Buffer.byteLength(part)>255))
    reject('路径必须相对于 '+DATA_ROOT+'，不能包含空目录段、当前目录或上级目录');
  return clean;
}

export function transferInput(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(key =>
    !['sourceInstanceId','targetInstanceId','sourcePath','disk','requestId'].includes(key)))
    reject('只接受数据盘拷贝参数，不能指定目标子目录或覆盖选项');
  const {sourceInstanceId, targetInstanceId, disk, requestId} = input;
  if (disk !== 'data') reject('仅支持拷贝数据盘');
  if (![sourceInstanceId,targetInstanceId].every(validInstanceId))
    reject('请使用源实例和目标实例的完整 ID');
  if (sourceInstanceId.toLowerCase()===targetInstanceId.toLowerCase()) reject('源实例和目标实例不能相同');
  if (!validRequestId(requestId)) reject('requestId 需要 1 至 180 个字母、数字或 . _ : -');
  return {sourceInstanceId,targetInstanceId,sourcePath:relativePath(input.sourcePath),disk,requestId};
}

const sameParams=(a,b)=>a.sourceInstanceId===b.sourceInstanceId && a.targetInstanceId===b.targetInstanceId &&
  a.sourcePath===b.sourcePath && a.disk===b.disk;
const safeErrors=new Set(['LOGIN_CHECK_REQUIRED','HUMAN_REQUIRED','LOGIN_REQUIRED','BROWSER_NETWORK_DENIED','BUSY','TRANSFER_BLOCKED','TRANSFER_CONFLICT','TRANSFER_SAVE']);
const blocked=message=>reject(message,'TRANSFER_BLOCKED',409);
function safeError(error) {
  return error instanceof AppError && safeErrors.has(error.code) ? error :
    new AppError('TRANSFER_BLOCKED','未能核实 AutoDL 拷贝页面，请检查登录、网络或页面变化',{status:409});
}
function instance(rows,id,label) {
  const row=uniqueInstance(rows,id);
  if(!row) blocked(label+'实例不存在或完整 ID 无法唯一确认，请刷新实例');
  if(!row.region || row.failed || row.copyFailed || row.progress || (!row.stopped && !row.running && !row.runningWithoutGpu)
      || (row.stopped && (row.running || row.runningWithoutGpu)))
    blocked(label+'实例地区或状态不明确，或仍在创建、复制中，请先核对');
  const {name,region,status}=publicInstance(row);
  return {id,name,region,status};
}
function publicRecord(record) {
  const {owner,...item}=record;
  if (item.status==='submitting') return {...item,status:'needs_verification',reason:'提交结果未记录，请先核实原任务，勿重复提交'};
  return item;
}

export class Transfers {
  constructor(store,adapter,browserWork) {
    this.store=store;
    this.adapter=adapter;
    this.browserWork=browserWork;
    this.inflight=new Map();
  }
  records() {
    const records=this.store.data.transfers;
    if(records===undefined) return [];
    if(!Array.isArray(records) || records.some(item=>!item?.transferId || !item.requestId || !item.owner || !item.status))
      reject('拷贝历史记录异常，请核对原任务后再操作','TRANSFER_SAVE',500);
    return records;
  }
  list(requestId) {
    const s=this.adapter.sessionStatus?.();
    const owner=s?.state==='ready' && s.browserOpen && s.accountName;
    // 断线后允许用已知请求号查询本机回执，批量列表和新提交需要核验账户。
    if (!owner && !requestId) account(this.adapter);
    return this.records().filter(r=>(!owner || r.owner===owner) && (!requestId || r.requestId===requestId)).map(publicRecord);
  }
  get(id) {
    const item=this.records().find(t=>t.transferId===id);
    const s=this.adapter.sessionStatus?.();
    if(!item || (s?.state==='ready' && s.accountName && item.owner!==s.accountName)) reject('未找到拷贝任务','NOT_FOUND',404);
    return item;
  }
  detail(id) { return publicRecord(this.get(id)); }
  save(item) {
    const previous=this.store.data.transfers;
    const all=previous || [];
    const index=all.findIndex(t=>t.transferId===item.transferId);
    this.store.data.transfers=index===-1 ? [item,...all] : all.with(index,item);
    try { this.store.save(); }
    catch {
      this.store.data.transfers=previous;
      reject('无法保存拷贝记录，请检查磁盘并按原 requestId 查询','TRANSFER_SAVE',500);
    }
    return publicRecord(item);
  }
  async run(data,submit=false) {
    const request=transferInput(data);
    const owner=account(this.adapter);
    const prior=this.records().find(r=>r.requestId===request.requestId);
    const current=this.inflight.get(request.requestId);
    const known=prior || current?.request;
    if(known) {
      if(known.owner!==owner || !sameParams(known,request)) reject('requestId 已用于其他拷贝参数','TRANSFER_CONFLICT',409);
      if(!submit) return {canSubmit:false,reason:'该请求已经提交，请查询原任务',transferId:prior?.transferId};
      return current ? current.promise : publicRecord(prior);
    }
    const promise=this.browserWork(()=>this.prepare(request,owner,submit));
    if(submit) this.inflight.set(request.requestId,{request:{...request,owner},promise});
    try { return await promise; }
    finally { if(submit) this.inflight.delete(request.requestId); }
  }
  async prepare(request,owner,submit) {
    const preview={...request,sourceFullPath:DATA_ROOT+request.sourcePath,targetRoot:null,remaining:null,
      externalChecks:['目标容量与同名冲突','嵌套目录落点与软链接','文件清单与 SHA-256']};
    let started;
    try {
      if(this.records().some(r=>r.owner===owner && pending.has(r.status) && sameParams(r,request)))
        blocked('同一源、目标和路径已有待核实任务，请先查看历史记录');
      return await this.adapter.withTransferPage(owner,async page=>{
        const rows=await page.instances();
        preview.source=instance(rows,request.sourceInstanceId,'源');
        preview.target=instance(rows,request.targetInstanceId,'目标');
        if(preview.source.region!==preview.target.region) blocked('平台数据盘拷贝仅支持同地区实例');
        const summary=await page.prepare(request);
        preview.remaining=summary.remaining;
        preview.targetRoot=summary.targetRoot;
        if(summary.remaining===0) blocked('当日数据盘拷贝次数已用完');
        if(summary.reason) blocked(summary.reason);
        if(summary.targetRoot!==DATA_ROOT) blocked('平台未明确显示目标数据盘根目录');
        if(account(this.adapter)!==owner) blocked('账户已切换，未提交拷贝');
        if(!submit) return {...preview,canSubmit:true};
        const result=await page.submit(request,()=>{
          if(started || account(this.adapter)!==owner) blocked('提交条件发生变化，已停止');
          const item={...preview,owner,transferId:randomUUID(),status:'submitting',submittedAt:Date.now(),
            progress:null,actualDestination:null,reason:null,platformId:null};
          // 点击前先同步落盘。崩溃或断线都只能核实这次提交，不能再次点击。
          this.save(item);
          started=item;
        });
        if(!started) blocked('未取得提交记录');
        return this.apply(started,result);
      });
    } catch(error) {
      if(started) return this.save({...started,status:'needs_verification',reason:'提交后连接中断或结果不明，请核对原任务，勿重复提交'});
      const safe=safeError(error);
      if(!submit && safe.code==='TRANSFER_BLOCKED') return {...preview,canSubmit:false,reason:safe.message};
      throw safe;
    }
  }
  apply(item,result) {
    const {status,progress,reason,platformId,actualDestination}=result || {};
    if(!['submitted','copying','completed','failed','needs_verification'].includes(status))
      blocked('无法确认平台拷贝结果');
    let destination=item.actualDestination;
    if(status==='completed' && typeof actualDestination==='string' && actualDestination.startsWith(DATA_ROOT)) {
      try { destination=DATA_ROOT+relativePath(actualDestination.slice(DATA_ROOT.length)); }
      catch { /* An ambiguous destination must still be established by external verification. */ }
    }
    return this.save({...item,status,progress:Number.isFinite(progress) && progress>=0 && progress<=100 ? progress : null,
      platformId:platformId || item.platformId,actualDestination:destination,
      reason:reason || null,checkedAt:Date.now()});
  }
  async refresh(id) {
    const item=this.get(id);
    if(!pending.has(item.status)) return publicRecord(item);
    if(account(this.adapter)!==item.owner) blocked('请切换回提交拷贝的账户');
    return this.browserWork(async()=>{
      try {
        const result=await this.adapter.withTransferPage(item.owner,page=>page.query(item));
        if(this.get(id)!==item) return this.detail(id);
        if(!result) return {...publicRecord(item),queryMessage:'控制台未显示可唯一关联的记录，请在目标机按清单核验'};
        if(account(this.adapter)!==item.owner) blocked('账户已切换，未采用查询结果');
        return this.apply(item,result);
      } catch(error) { throw safeError(error); }
    });
  }
  verify(id,input) {
    const item=this.get(id);
    if(account(this.adapter)!==item.owner) blocked('请切换回提交拷贝的账户');
    if(this.inflight.has(item.requestId)) blocked('正在提交，请稍后核验');
    if(!['submitted','copying','needs_verification','submitting','completed','verified'].includes(item.status))
      blocked('该任务不能登记外部核验结果');
    if(input?.requestId!==item.requestId || input.targetInstanceId!==item.targetInstanceId || input.sourcePath!==item.sourcePath ||
       input.verified!==true || typeof input.manifestSha256!=='string' || !/^[a-f0-9]{64}$/.test(input.manifestSha256) ||
       typeof input.actualDestination!=='string' || !input.actualDestination.startsWith(DATA_ROOT))
      reject('外部核验需匹配原任务、目标实例、清单摘要和实际落点');
    const actualDestination=DATA_ROOT+relativePath(input.actualDestination.slice(DATA_ROOT.length));
    if(item.actualDestination && item.actualDestination!==actualDestination)
      reject('核验落点与已记录的位置不一致，请核对目标清单','TRANSFER_CONFLICT',409);
    if(item.status==='verified') {
      if(item.manifestSha256!==input.manifestSha256)
        reject('该任务已有不同的核验结果','TRANSFER_CONFLICT',409);
      return publicRecord(item);
    }
    return this.save({...item,status:'verified',verifiedAt:Date.now(),actualDestination,manifestSha256:input.manifestSha256,reason:null});
  }
}
