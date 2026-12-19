import { AppError, fail } from './errors.mjs';
import { operationAccount, publicInstance, uniqueInstance, validInstanceId, validRequestId } from './instances.mjs';

const block=message=>fail('CARDLESS_BLOCKED',message,{status:409});
const sessionErrors=new Set(['LOGIN_CHECK_REQUIRED','HUMAN_REQUIRED','LOGIN_REQUIRED','BROWSER_NETWORK_DENIED','CARDLESS_BLOCKED','CARDLESS_SAVE']);
const unknown='无法确认开机结果，请先同步实例核实，勿重复发起开机';

function receipt(record) {
  const {owner,...result}=record;
  if(result.status==='submitting') return {...result,status:'needs_verification',reason:unknown};
  return result;
}

export class CardlessStarts {
  constructor(store,adapter,browserWork) {
    this.store=store;
    this.adapter=adapter;
    this.browserWork=browserWork;
  }
  find(requestId) {
    if(!validRequestId(requestId)) fail('CONFIG','请提供有效的 requestId');
    const records=this.store.data.cardlessStarts;
    if(records===undefined) return null;
    if(!Array.isArray(records) || records.some(r=>!r?.owner || !validRequestId(r.requestId) || !validInstanceId(r.instanceId)))
      fail('CARDLESS_SAVE','无卡开机记录异常，请先核对历史任务',{status:500});
    return records.find(item=>item.requestId===requestId);
  }
  detail(requestId) {
    const owner=operationAccount(this.adapter);
    const item=this.find(requestId);
    if(!item || item.owner!==owner) fail('NOT_FOUND','未找到无卡开机回执',{status:404});
    return receipt(item);
  }
  save(item) {
    const old=this.store.data.cardlessStarts;
    this.store.data.cardlessStarts=[item,...(old || []).filter(row=>row.requestId!==item.requestId)];
    try { this.store.save(); }
    catch {
      this.store.data.cardlessStarts=old;
      fail('CARDLESS_SAVE','无法保存开机回执，请检查磁盘和实例状态',{status:500});
    }
    return receipt(item);
  }
  async run(input,submit=false) {
    const {instanceId,requestId,paidConsent}=input;
    if(!validInstanceId(instanceId) || Object.keys(input).some(k=>!['instanceId','requestId','paidConsent'].includes(k)))
      fail('CONFIG','仅支持用完整 instanceId 指定一个无卡开机实例');
    if(submit && paidConsent!==true) fail('CONSENT','无卡开机会产生费用，请明确设置 paidConsent 为 true');
    const owner=operationAccount(this.adapter);
    const previous=this.find(requestId);
    if(previous) {
      if(previous.owner!==owner || previous.instanceId!==instanceId)
        fail('CARDLESS_CONFLICT','该 requestId 已用于其他开机请求',{status:409});
      return submit ? receipt(previous) : {canSubmit:false,reason:'已处理该请求，请查看原回执',receipt:receipt(previous)};
    }
    return this.browserWork(async()=>{
      let started;
      try {
        return await this.adapter.withCardlessPage(owner,async page=>{
          const rows=await page.instances();
          const row=uniqueInstance(rows,instanceId);
          if(!row) block('实例 ID 不存在或无法唯一确认');
          const instance=publicInstance(row);
          const isReady=row.runningWithoutGpu && !row.running && !row.stopped;
          if(row.failed || row.progress || row.copyFailed || (!isReady && (!row.stopped || row.running || row.runningWithoutGpu)))
            block('无卡开机要求实例已关机且状态明确，不会自动关机或切换普通开机模式');
          if(operationAccount(this.adapter)!==owner) block('账户已切换，请重新核验登录');
          if(isReady) {
            if(!submit) return {canSubmit:false,instance,reason:'该实例已在无卡模式运行'};
            return this.save({owner,requestId,instanceId,status:'already_running',checkedAt:Date.now()});
          }
          if(rows.some(i=>i!==row && i.runningWithoutGpu)) block('当前账户已有其他无卡运行实例，不会自动关机');
          await page.prepare(instanceId);
          if(operationAccount(this.adapter)!==owner) block('账户已切换，请重新核验登录');
          if(!submit) return {canSubmit:true,instance,requestId};
          const result=await page.start(instanceId,()=>{
            if(started || operationAccount(this.adapter)!==owner) block('提交条件发生变化，已停止');
            const item={owner,requestId,instanceId,status:'submitting',submittedAt:Date.now()};
            this.save(item);
            started=item;
          });
          if(!started) block('未生成无卡开机回执');
          if(!['submitted','running_without_gpu','failed','needs_verification'].includes(result?.status))
            block(unknown);
          return this.save({...started,status:result.status,reason:result.reason || null});
        });
      } catch(e) {
        if(started) return this.save({...started,status:'needs_verification',reason:unknown});
        if(e instanceof AppError && sessionErrors.has(e.code)) {
          if(!submit && e.code==='CARDLESS_BLOCKED') return {canSubmit:false,reason:e.message};
          throw e;
        }
        block('无法核对无卡开机页面，请检查登录状态和控制台');
      }
    });
  }
}
