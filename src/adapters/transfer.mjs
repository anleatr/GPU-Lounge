import { fail } from '../errors.mjs';
import { withInstancePage } from './instance-page.mjs';
import { DATA_ROOT } from '../transfers.mjs';

const block = message => fail('TRANSFER_BLOCKED',message,{status:409});

// Executed inside the disposable AutoDL tab. Only the selected row and the data-disk form
// can be operated. Re-read the actual controls synchronously in the same turn as each click.
export function transferPageAction({action,request,owner,root,prior=[]}) {
  const {sourceInstanceId:source,targetInstanceId:target,sourcePath:path}=request;
  const visible = node => !!node?.getClientRects().length && getComputedStyle(node).visibility!=='hidden';
  const all = (el,css) => [...el.querySelectorAll(css)].filter(visible);
  const text = el => (el?.innerText || '').trim();
  const compact = el => text(el).replace(/\s/g,'');
  const disabled = el => !!el.closest('[disabled],[aria-disabled=true],.is-disabled,.disabled');
  const ids = value => [...new Set(value.match(/\b[a-z0-9]{8,24}-[a-z0-9]{6,24}\b/ig) || [])];
  const matches = (value,id) => ids(value).length===1 && ids(value)[0]===id;
  const reason = message => ({reason:message});
  const wait = message => ({wait:message});
  const controls = 'button,[role="button"],.el-button';
  const click = el => {
    if(disabled(el)) return reason('平台当前不允许此操作，请核对实例状态或额度');
    el.click();
    return {ok:true};
  };
  if(request.disk!=='data' || target===source) return reason('仅支持不同实例之间的数据盘拷贝');
  if(location.origin!=='https://www.autodl.com' || location.pathname.replace(/\/+$/,'')!=='/console/instance/list')
    return reason('已离开 AutoDL 实例列表，请重新检查登录');
  const arrow = document.querySelector('.navigator .user-info .icon-mianxingxiala');
  const account = arrow?.parentElement?.querySelector(':scope > span');
  if(!visible(account) || account.textContent.trim()!==owner) return reason('无法确认当前 AutoDL 账户，已停止');
  if(all(document,'.geetest_panel,.geetest_window,.nc-container,.yidun_modal').length)
    return reason('请先在专用浏览器完成验证码并核验登录');
  const dialogs=all(document,'[role="dialog"],.el-dialog').filter(el=>!el.parentElement?.closest('[role="dialog"],.el-dialog'));
  const alerts=all(document,'.el-message,.el-notification,[role="alert"]').map(text);
  if(action==='outcome') {
    const fresh=alerts.filter(s=>!prior.includes(s));
    if(dialogs.length>1 || all(document,'.el-message-box').length)
      return {status:'needs_verification',reason:'平台要求额外确认，未点击，请在控制台核实'};
    if(fresh.some(s=>/同名|覆盖|文件已存在|冲突/.test(s))) return {status:'needs_verification',reason:'目标可能已有同名文件，未确认覆盖'};
    if(fresh.some(s=>/次数不足|次数已用完|额度不足|提交失败|发起失败|拷贝失败/.test(s))) return {status:'failed',reason:'平台提示拷贝失败或剩余次数不足，请到控制台核对'};
    if(fresh.some(s=>/未成功|不成功|未提交|没有成功|失败|异常|错误|请重试|验证码/.test(s)))
      return {status:'needs_verification',reason:'平台未明确确认提交，请先核实原任务'};
    const success=fresh.find(s=>/(?:拷贝|复制|任务|提交|发起).{0,12}(?:成功|已提交|已创建|已受理|已开始)|已开始(?:拷贝|复制)/.test(s));
    if(success) return {status:'submitted',platformId:success.match(/任务(?:ID|编号|号)\s*[:：]?\s*([A-Za-z0-9_-]{3,80})/i)?.[1] || null};
    return wait('未收到可确认的提交回执');
  }
  if(action==='records') {
    // No fuzzy joins by filename or by the target's generic "running" state.
    const records=[];
    for(const row of all(document,'table tbody tr')) {
      const fields=[...row.cells].map(text);
      const sourceIndex=fields.findIndex(x=>matches(x,source));
      const targetIndex=fields.findIndex(x=>matches(x,target));
      if(!request.platformId || !fields.includes(request.platformId) || !fields.some(x=>/数据盘/.test(x))
        || sourceIndex<0 || targetIndex<=sourceIndex || fields.some(x=>/系统盘/.test(x))
        || !fields.some(x=>x===path || x===root+path)) continue;
      const headers=[...(row.closest('table')?.tHead?.rows[0]?.cells || [])];
      const activity=fields.filter((value,i)=>{
        if(value===path || value===root+path || value===request.platformId || i===sourceIndex || i===targetIndex) return false;
        return !headers.length || /状态|进度|结果/.test(compact(headers[i]));
      });
      const done=activity.some(x=>/^(?:拷贝成功|复制成功|拷贝完成|复制完成|已完成|成功)$/.test(x));
      const failed=activity.some(x=>/^(?:拷贝失败|复制失败|失败)$/.test(x));
      const copying=activity.some(x=>/^(?:拷贝中|复制中|传输中|进行中)$/.test(x));
      if(Number(done)+Number(failed)+Number(copying)!==1) continue;
      const pct=activity.find(x=>/^\d{1,3}(?:\.\d+)?\s*%$/.test(x));
      // Only trust an explicitly labelled destination on the unique platform record.
      const destinations=headers.flatMap((el,i)=>/^(?:实际落点|(?:实际)?目标(?:数据盘)?(?:路径|目录))$/.test(compact(el))?[fields[i]]:[]);
      const actualDestination=done && destinations.length===1 && destinations[0]?.startsWith(root) && destinations[0]!==root
        ? destinations[0] : null;
      records.push({status:done?'completed':failed?'failed':'copying',progress:pct?parseFloat(pct):null,actualDestination,
        reason:failed?'平台记录显示拷贝失败，请检查目标数据盘':null});
    }
    return {result:records.length===1?records[0]:null};
  }
  if(action==='more'||action==='menu') {
    const rows=all(document,'table tbody tr').filter(r=>ids(text(r)).includes(source));
    if(rows.length!==1 || !matches(text(rows[0]),source)) return reason('源实例行已变化，请重新同步');
    if(dialogs.length) return reason('控制台有其他弹窗，请先处理');
    const buttons=all(rows[0],controls).filter(b=>/^(更多操作|更多)$/.test(compact(b)));
    if(buttons.length!==1) return reason('未找到源实例唯一的「更多操作」');
    if(action==='more') return click(buttons[0]);
    const choices=all(document,'li,[role="menuitem"],.el-dropdown-menu__item').filter(b=>compact(b)==='跨实例拷贝数据');
    if(!choices.length) return wait('未找到「跨实例拷贝数据」');
    if(choices.length!==1) return reason('拷贝菜单不唯一，未操作');
    const menu=buttons[0].getAttribute('aria-controls') || buttons[0].getAttribute('aria-describedby');
    if(menu && document.getElementById(menu) && !document.getElementById(menu).contains(choices[0]))
      return reason('无法确认菜单属于当前源实例');
    return click(choices[0]);
  }
  if(!dialogs.length) return wait('未打开跨实例拷贝弹窗');
  const dialog=dialogs[0];
  if(dialogs.length!==1 || !/跨实例拷贝(?:数据)?/.test(compact(dialog))) return reason('无法唯一确认跨实例拷贝弹窗');
  const tabs=all(dialog,'[role=tab],.el-tabs__item,.el-radio-button,.el-radio,label[role=radio]');
  const dataTabs=tabs.filter(b=>compact(b)==='拷贝数据盘');
  if(dataTabs.length!==1) return wait('无法唯一确认「拷贝数据盘」标签');
  const active=b=>b.matches('.is-active,.is-checked,[aria-selected=true],[aria-checked=true]') || !!b.querySelector('input:checked');
  const tab=dataTabs[0];
  if(action==='tab') return active(tab)?{ok:true}:click(tab);
  if(disabled(tab)) return reason('平台禁用了数据盘拷贝');
  if(!active(tab) || tabs.some(b=>active(b) && /系统盘/.test(compact(b)))) return wait('未确认数据盘标签处于选中状态');
  const panels=all(dialog,'[role=tabpanel],.el-tab-pane');
  if(panels.length>1) return reason('检测到多个可见面板，已停止');
  const pane=panels[0] || dialog;
  if(tab.getAttribute('aria-controls') && pane!==dialog && pane.id!==tab.getAttribute('aria-controls'))
    return reason('数据盘标签与面板不匹配');
  if(all(dialog,'.el-loading-mask').length) return wait('拷贝表单仍在加载');
  const items=all(dialog,'.el-form-item,.form-item,[data-field],tr,.el-descriptions__item');
  const field=re=>{
    const matches=items.filter(item=>{
      const label=item.querySelector('.el-form-item__label,label,th,.label,.el-descriptions__label');
      return re.test((compact(label) || compact(item)).replace(/[:：]/g,''));
    });
    return matches.length===1?matches[0]:null;
  };
  const fieldValue=el=>el?[text(el),...all(el,'input,textarea').map(n=>n.value)].join('\n'):'';
  const sourceField=field(/^源实例(?!数据|路径|目录)/);
  const targetField=field(/^目标实例(?!数据|路径|目录)/);
  const sourceValue=fieldValue(sourceField) || text(dialog).match(/源实例(?:\s*ID)?\s*[:：]\s*([^\n]+)/i)?.[1] || '';
  if(!matches(sourceValue,source)) return reason('弹窗源实例 ID 与所选实例不一致或无法确认');
  if(!targetField) return reason('无法识别目标实例选择框');
  const selectors=all(targetField,'.el-select,select,[role=combobox]').filter(el=>!el.parentElement.closest('.el-select'));
  if(selectors.length!==1) return reason('目标实例选择框不唯一');
  const selector=selectors[0];
  const native=selector.tagName==='SELECT';
  const targetValue=native?[selector.value,selector.selectedOptions[0]?.textContent].join(' '):fieldValue(selector);
  if(action==='choose') {
    if(matches(targetValue,target)) return {ok:true,selected:true};
    if(!native) return click(selector.querySelector('input') || selector);
    const options=[...selector.options].filter(opt=>matches(opt.value+' '+opt.textContent,target));
    if(options.length!==1 || disabled(options[0]) || disabled(selector)) return reason('目标实例不可选或 ID 不唯一');
    selector.value=options[0].value;
    selector.dispatchEvent(new Event('change',{bubbles:true}));
    return {ok:true,selected:true};
  }
  if(action==='option') {
    const options=all(document,'.el-select-dropdown__item,[role=option]').filter(el=>matches(text(el),target));
    if(!options.length) return wait('目标实例未出现在可选列表，请检查地区和实例状态');
    return options.length===1?click(options[0]):reason('目标实例选项不唯一');
  }
  if(!matches(targetValue,target)) return wait('目标实例完整 ID 无法核对');
  const src=field(/^源(?:实例)?(?:数据盘?|文件)?(?:路径|目录)/);
  const dst=field(/^目标(?:实例)?(?:数据盘?|文件)?(?:路径|目录)/);
  const inputs=src && all(src,'input:not([type=hidden]),textarea');
  if(!src || inputs.length!==1 || !pane.contains(src) || disabled(inputs[0]) || inputs[0].readOnly)
    return reason('无法确认当前数据盘的源路径输入框');
  const input=inputs[0];
  const allowRoot=value=>value.replace(/\/+$/,'')===root.slice(0,-1);
  const roots=fieldValue(dst).match(/\/root\/[^\s，。；）)]+/g)||[];
  if(!dst || !pane.contains(dst) || !roots.length || !roots.every(allowRoot)
    || all(dst,'input,textarea').some(el=>!disabled(el) && !el.readOnly)) return reason('目标数据盘落点不明确，未提交');
  if(action==='path') {
    const desc=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value');
    desc.set.call(input,path);
    for(const event of ['input','change','blur']) input.dispatchEvent(new Event(event,{bubbles:true}));
    return {ok:true};
  }
  if(input.value!==path) return reason('源路径在提交前已变化');
  const report=compact(dialog);
  const quota=report.match(/剩余(?:可用|可拷贝|拷贝)?(?:次数|额度)?[:：为还有]*(\d+)(?=次|[\/／]|$|[^\d.])/);
  const remaining=quota?Number(quota[1]):null;
  const summary={remaining,targetRoot:root};
  if(all(document,'.el-message-box').length || alerts.some(s=>/同名|覆盖|冲突|无法拷贝|次数不足/.test(s)))
    return {...summary,reason:'控制台提示风险或需要额外确认，未提交'};
  if(remaining===0) return {...summary,reason:'当日拷贝次数已用完'};
  if(!quota && /剩余.{0,8}(次数|次|额度)/.test(report)) return {...summary,reason:'剩余拷贝次数无法确认'};
  if(/同名冲突|目标(?:路径|文件|目录)已存在|确认覆盖|将覆盖|是否覆盖|无法拷贝|不能拷贝|不支持拷贝/.test(report)
    || all(dialog,'.el-form-item__error,.el-alert--error').length)
    return {...summary,reason:'平台提示路径冲突、覆盖风险或实例不可用，请在控制台核实'};
  const buttons=all(dialog,controls).filter(el=>/^(?:确定|确认|开始拷贝|确认拷贝|立即拷贝|提交|拷贝)$/.test(compact(el)));
  if(buttons.length!==1 || disabled(buttons[0])) return {...summary,reason:'未找到唯一可用的数据盘拷贝确认按钮'};
  if(action==='check') return {...summary,prior:alerts};
  if(action!=='submit') return reason('未知拷贝操作');
  return {...summary,...click(buttons[0])};
}

export async function withTransferPage(adapter,owner,work) {
  return withInstancePage(adapter,owner,async({view,tab,checkOwner})=>{
    let prior=[];
    async function step(action,request) {
      const deadline=Date.now()+5000;
      do {
        const result=await tab.evaluate(transferPageAction,{action,request,owner,root:DATA_ROOT,prior});
        if(result.wait && Date.now()<deadline) { await tab.waitForTimeout(150);continue; }
        if(action==='outcome' && (result.wait || !result.status)) return {status:'needs_verification',reason:result.reason||result.wait};
        if(result.wait || (result.reason && action!=='check')) block(result.reason||result.wait);
        return result;
      } while(true);
    }
    async function open(request) {
      const {info}=await view.findInstanceRow(request.sourceInstanceId);
      if(info.ids?.length!==1 || info.id!==request.sourceInstanceId) block('源实例 ID 无法唯一确认');
      await checkOwner();
      await step('more',request);
      await step('menu',request);
      await step('tab',request);
    }
    return await work({
      async instances() {
        const rows=await view.instances('',{includeNames:true});
        await checkOwner();
        return rows;
      },
      async prepare(request) {
        await open(request);
        const chosen=await step('choose',request);
        if(!chosen.selected) await step('option',request);
        await step('path',request);
        await tab.waitForTimeout(350);
        await checkOwner();
        return step('check',request);
      },
      async submit(request,mark) {
        await checkOwner();
        const snapshot=await step('check',request);
        if(snapshot.reason) block(snapshot.reason);
        prior=snapshot.prior;
        mark();
        // The final guard and click run once, in one evaluation. An exception here is ambiguous.
        const click=await tab.evaluate(transferPageAction,{action:'submit',request,owner,root:DATA_ROOT});
        if(!click.ok) return {status:'failed',reason:click.reason || click.wait || '表单已变化，未点击提交'};
        return step('outcome',request);
      },
      async query(item) {
        if(!item.platformId) return null;
        await open(item);
        await checkOwner();
        return (await step('records',item)).result;
      },
    });
  });
}
