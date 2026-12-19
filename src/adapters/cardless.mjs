import { fail } from '../errors.mjs';
import { withInstancePage } from './instance-page.mjs';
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
  if(action==='outcome' || action==='afterConfirmation') {
    const opened=window.__loungeCardless;
    if(!opened?.clicked || opened.instanceId!==instanceId) return stop('无卡开机操作已变化，请核实原实例');
    if(dialogs.length) {
      if(opened.confirmed || action!=='outcome' || dialogs.length!==1) return stop('出现额外确认，请手动核实实例状态');
      const dialog=dialogs[0], prompt=text(dialog);
      if(!/无卡(?:模式)?开机|以无卡模式启动/.test(prompt) || /关机|释放|重置|切换|普通开机|正常开机|有卡开机|续费|充值|失败|不足/.test(prompt)
        || ids(dialog).length!==1 || ids(dialog)[0]!==instanceId) return stop('无法确认弹窗的无卡模式和实例 ID，未点击确认');
      const confirm=all(dialog,buttons).filter(el=>/^(确定|确认|确认无卡开机|无卡模式开机)$/.test(text(el)));
      if(confirm.length!==1 || disabled(confirm[0])) return stop('无法唯一确认无卡开机按钮');
      opened.confirmed=true;
      confirm[0].click();
      return {confirmed:true};
    }
    const fresh=alerts.filter(message=>!opened.alerts.includes(message));
    if(fresh.some(s=>/失败|不足|不能|不可|不允许|已存在|已达上限|未成功|错误/.test(s)))
      return stop('控制台未确认无卡开机，请核对实例状态和账户限制');
    if(fresh.some(s=>/无卡(?:模式)?开机(?:请求)?(?:已提交|成功|已受理)/.test(s))) return {status:'submitted'};
    if(/开机中|启动中/.test(text(row))) return {status:'submitted'};
    return {wait:true};
  }
  if(dialogs.length || !/已关机/.test(text(row)) || /运行中|已开机|开机中|关机中|释放中|启动中|创建中|克隆中|失败/.test(text(row)))
    return stop('请先核对目标实例确实已关机');
  const more=all(row,buttons).filter(b=>/^(更多|更多操作)$/.test(text(b)));
  if(more.length!==1 || disabled(more[0])) return stop('目标实例的更多操作不可用');
  const choices=all(document,'li,[role=menuitem],.el-dropdown-menu__item').filter(el=>text(el)==='无卡模式开机');
  if(action==='open') {
    if(choices.length) return stop('已有其他实例菜单展开');
    window.__loungeCardless={row,button:more[0],instanceId,alerts};
    more[0].click();
    return {ok:true};
  }
  const opened=window.__loungeCardless;
  if(opened?.row!==row || opened.button!==more[0] || opened.instanceId!==instanceId) return stop('目标行已重新渲染，未开机');
  if(!choices.length) return {wait:true};
  if(choices.length!==1 || disabled(choices[0])) return stop('无卡开机入口不可用或不唯一');
  const menu=more[0].getAttribute('aria-controls') || more[0].getAttribute('aria-describedby');
  if(menu && !document.getElementById(menu)?.contains(choices[0])) return stop('菜单与目标实例不匹配');
  if(action==='check') return {ok:true};
  if(action!=='start' || opened.clicked) return stop('无效或重复的开机操作');
  opened.clicked=true;
  choices[0].click();
  return {ok:true};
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
        const result=await step('open',instanceId);
        if(!result.ok) block(result.reason);
        for(let i=0;i<30;i++) {
          const check=await step('check',instanceId);
          if(check.ok) return;
          if(!check.wait) block(check.reason);
          await tab.waitForTimeout(150);
        }
        block('未找到「无卡模式开机」，不会点击普通开机');
      },
      async start(instanceId,mark) {
        await checkTarget(instanceId);
        mark();
        const action=await step('start',instanceId);
        if(!action.ok) return {status:'failed',reason:action.reason || '未点击无卡开机'};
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
