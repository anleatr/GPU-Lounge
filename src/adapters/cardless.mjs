import { fail } from '../errors.mjs';
import { withInstancePage } from './instance-page.mjs';
import { instanceMenuAction, prepareInstanceMenu } from './instance-menu.mjs';
import { parseInstanceRow, readInstanceRows } from './dom.mjs';

const block=message=>fail('CARDLESS_BLOCKED',message,{status:409});

// Evaluated in a fresh console tab. Each paid click re-checks account, row and exact action.
export function cardlessAction({action,owner,instanceId}) {
  const visible=el=>!!el?.getClientRects().length && getComputedStyle(el).visibility!=='hidden';
  const all=(root,css)=>[...root.querySelectorAll(css)].filter(visible);
  const text=el=>el.innerText.replace(/\s/g,'');
  const ids=el=>[...new Set(el.innerText.match(/\b[a-z0-9]{8,24}-[a-z0-9]{6,24}\b/ig)||[])];
  const disabled=el=>el.closest('[disabled],[aria-disabled=true],.is-disabled,.disabled');
  const stop=reason=>({reason});
  const name=document.querySelector('.navigator .user-info .icon-mianxingxiala')?.parentElement?.querySelector(':scope > span');
  if(location.origin!=='https://www.autodl.com' || location.pathname.replace(/\/+$/,'')!=='/console/instance/list' ||
    !visible(name) || name.textContent.trim()!==owner) return stop('无法在实例列表核对账户');
  if(all(document,'.geetest_panel,.geetest_window,.nc-container,.yidun_modal').length) return stop('请先完成验证码');
  const rows=all(document,'table tbody tr').filter(r=>ids(r).includes(instanceId));
  if(rows.length!==1 || ids(rows[0]).length!==1) return stop('目标行已变化或 ID 不唯一');
  const row=rows[0];
  const dialogs=all(document,'[role=dialog],.el-dialog,.el-message-box,[role=alertdialog]')
    .filter(d=>!d.parentElement.closest('[role=dialog],.el-dialog,.el-message-box,[role=alertdialog]'));
  const buttons='button,[role=button],.el-button';
  const alerts=all(document,'.el-message,.el-notification,[role=alert]').map(text);
  const opened=window.__loungeInstanceMenu;
  if(!opened?.clicked || opened.kind!=='cardless' || opened.owner!==owner || opened.instanceId!==instanceId)
    return stop('无卡开机操作已变化，请核实原实例');
  if(action!=='outcome' && action!=='afterConfirmation') return stop('无效的无卡开机回执检查');
  const fresh=alerts.filter(message=>!opened.alerts.includes(message));
  if(fresh.some(s=>/失败|不足|不能|不可|不允许|已存在|已达上限|未成功|错误/.test(s)))
    return stop('控制台未确认无卡开机，请核对实例状态和账户限制');
  if(dialogs.length) {
    const dialog=dialogs[0], prompt=text(dialog);
    if(dialogs.length!==1) return stop('存在多个弹窗，未确认无卡开机');
    if(opened.confirmed || action==='afterConfirmation') {
      // Element Plus can leave the original dialog visible during its exit animation.
      if(opened.confirmed===dialog && opened.prompt===prompt) return {wait:true};
      return stop('出现额外确认，请手动核实实例状态');
    }
    const {button,menuId}=opened;
    if(row!==opened.row || !row.contains(button) || !visible(button) || disabled(button) ||
      !/^(更多|更多操作)$/.test(text(button)) || !/已关机/.test(text(row)) ||
      /运行中|已开机|开机中|关机中|释放中|启动中|创建中|克隆中|失败/.test(text(row)))
      return stop('确认前原实例行或关机状态已变化，未点击确认');
    const controls=all(dialog,buttons);
    const confirm=controls.filter(el=>/^(确定|确认|确认无卡开机|无卡模式开机)$/.test(text(el)));
    if(confirm.length!==1 || disabled(confirm[0])) return stop('无法唯一确认无卡开机按钮');
    const dialogIds=ids(dialog);
    if(dialogIds.length) {
      if(dialogIds.length!==1 || dialogIds[0]!==instanceId) return stop('弹窗实例 ID 不匹配，未点击确认');
      if(!/无卡(?:模式)?开机|以无卡模式启动/.test(prompt) ||
        /关机|释放|重置|切换|普通开机|正常开机|有卡开机|续费|充值|失败|不足/.test(prompt))
        return stop('弹窗未能明确确认无卡开机，未点击确认');
    } else {
      // AutoDL's ID-less prompt is accepted only immediately after the exact bound menu
      // action and only for the observed no-GPU configuration, price and button pair.
      if(!menuId || button.getAttribute('aria-controls')!==menuId || opened.menu?.id!==menuId ||
        document.querySelectorAll('[aria-controls="'+CSS.escape(menuId)+'"]').length!==1 ||
        !Number.isFinite(opened.clickedAt) || performance.now()-opened.clickedAt>6000)
        return stop('无法将无卡弹窗关联到刚才的实例菜单，未点击确认');
      const expected='确认无卡模式开机吗?无卡模式配置为:0.5核心CPU,2GB内存,无GPU卡'+
        '配置费用:¥0.10/时,最低消费¥0.01取消确定';
      if(!dialog.matches('.el-message-box') || prompt.normalize('NFKC')!==expected ||
        !confirm[0].matches('button.el-button--primary') || text(confirm[0])!=='确定' ||
        controls.filter(el=>text(el)==='取消').length!==1 ||
        all(dialog,'input,select,textarea,[role=checkbox],[role=radio]').length)
        return stop('无卡开机弹窗的配置、费用或按钮与已核验的样式不符，未点击确认');
    }
    opened.confirmed=dialog;
    opened.prompt=prompt;
    confirm[0].click();
    return {confirmed:true};
  }
  if(fresh.some(s=>/无卡(?:模式)?开机(?:请求)?(?:已提交|成功|已受理)/.test(s))) return {status:'submitted'};
  if(/开机中|启动中/.test(text(row))) return {status:'submitted'};
  return {wait:true};
}

export async function withCardlessPage(adapter,owner,work) {
  return withInstancePage(adapter,owner,async({tab,view,checkOwner})=>{
    let target;
    const step=(action,instanceId)=>tab.evaluate(cardlessAction,{action,owner,instanceId});
    async function checkTarget(instanceId) {
      await checkOwner();
      const [{text,statusText}]=await target.evaluate(readInstanceRows,false);
      const row=parseInstanceRow(text,'',statusText);
      if(!row?.stopped || row.ids.length!==1 || row.id!==instanceId || row.failed || row.progress || row.copyFailed)
        block('目标实例已变化，请同步后重试');
    }
    return work({
      async instances() {
        const rows=await view.instances('',{includeNames:true});
        await checkOwner();
        return rows;
      },
      async prepare(instanceId) {
        target=(await view.findInstanceRow(instanceId)).row;
        await checkTarget(instanceId);
        await prepareInstanceMenu(tab,target,{kind:'cardless',owner,instanceId},block);
      },
      async start(instanceId,mark) {
        await checkTarget(instanceId);
        mark();
        const action=await tab.evaluate(instanceMenuAction,{action:'start',kind:'cardless',owner,instanceId});
        if(!action.ok) return {status:'failed',reason:action.reason || action.wait || '未点击无卡开机'};
        let confirmed=false;
        for(let i=0;i<30;i++) {
          await tab.waitForTimeout(180);
          const result=await step(confirmed?'afterConfirmation':'outcome',instanceId);
          if(result.status) return result;
          if(result.reason) return {status:'needs_verification',reason:result.reason};
          if(result.confirmed) { confirmed=true; continue; }
          const [{text,statusText}]=await target.evaluate(readInstanceRows,false);
          const info=parseInstanceRow(text,'',statusText);
          if(info?.id===instanceId && info.ids.length===1 && info.runningWithoutGpu && !info.failed)
            return {status:'running_without_gpu'};
        }
        return {status:'needs_verification',reason:'没有可确认的开机回执，请同步实例核实'};
      },
    });
  });
}
