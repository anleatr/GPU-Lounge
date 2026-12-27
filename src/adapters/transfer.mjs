import { fail } from '../errors.mjs';
import { withInstancePage } from './instance-page.mjs';
import { instanceMenuAction, prepareInstanceMenu } from './instance-menu.mjs';
import { DATA_ROOT } from '../transfers.mjs';
import { bytesFromReading, validSize } from '../transfer-metrics.mjs';

const block = message => fail('TRANSFER_BLOCKED',message,{status:409});

// Executed inside the disposable AutoDL tab. Only the selected row and the data-disk form
// can be operated. Re-read the actual controls synchronously in the same turn as each click.
export function transferPageAction({action,request,owner,root,prior=[]}) {
  const {sourceInstanceId:source,targetInstanceId:target,sourcePath:path}=request;
  const visible = node => !!node?.getClientRects().length && getComputedStyle(node).visibility!=='hidden';
  const all = (el,css) => [...el.querySelectorAll(css)].filter(visible);
  const one = (el,css) => {const list=all(el,css);return list.length===1?list[0]:null;};
  const text = el => (el?.innerText || '').trim();
  const compact = el => text(el).replace(/\s/g,'');
  const disabled = el => !!el.closest('[disabled],[aria-disabled=true],.is-disabled,.disabled');
  const ids = value => [...new Set(value.match(/\b[a-z0-9]{8,24}-[a-z0-9]{6,24}\b/ig) || [])];
  const matches = (value,id) => ids(value).length===1 && ids(value)[0]===id;
  const reason = message => ({reason:message});
  const wait = message => ({wait:message});
  // AutoDL 显示源相对路径的父目录。只有输入前的空表单和顶层条目显示数据盘根目录。
  const targetDirectory=root+path.split('/').slice(0,-1).join('/');
  function targetPathField(dialog,expected) {
    const labels=all(dialog,'.el-form-item > .el-form-item__label').filter(el=>compact(el)==='目标实例数据路径：');
    if(labels.length!==1) return null;
    const field=labels[0].parentElement;
    const content=one(field,':scope > .el-form-item__content');
    if(field.childElementCount!==2 || !content || content.childElementCount || content.isContentEditable ||
      content.textContent.trim()!==expected) return null;
    return field;
  }
  // Read only explicit transfer totals in this task's checked form/dialog.
  // Disk capacity, used space, single counters and CSS bar widths aren't totals.
  function totalReading(container,denominator) {
    const labels=text(container).split('\n').map(line=>line.replace(/\s/g,''));
    labels.push(...all(container,'p,.el-form-item,.el-descriptions__item').map(compact));
    const sizes=new Set(denominator ? [denominator] : []);
    for(const line of labels) {
      const value=line.match(/^(?:源(?:文件|目录|路径)(?:总)?大小|(?:待)?拷贝(?:总量|总大小|数据大小)|总大小|数据总量|传输总量)[：:](\d+(?:\.\d+)?[KMGTPE]?i?B)$/i);
      if(value) sizes.add(value[1]);
    }
    return sizes.size===1 ? {totalSize:[...sizes][0]} : {};
  }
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
  const boxes=all(document,'[role=dialog],.el-dialog,[role=alertdialog],.el-message-box');
  const dialogs=boxes.filter(el=>!boxes.some(other=>other!==el && other.contains(el)));
  const alertNodes=all(document,'.el-message,.el-notification,[role=alert]');
  const alerts=alertNodes.map(text);
  const pending=window.__loungeCopy;
  const review=boxes.length===2 && dialogs.length===1 && dialogs[0]===pending?.dialog &&
    dialogs[0].matches('.copydata-dialog') && boxes[1].matches('.el-dialog[role=dialog]') ? boxes[1] : null;
  if(action==='start') {
    // AutoDL nests its read-only summary inside the original form. Only this exact
    // second step can initiate a data-disk copy. Do not accept generic confirmations.
    if(!review || pending.review!==review || pending.started || pending.owner!==owner ||
      pending.requestId!==request.requestId || pending.source!==source || pending.target!==target ||
      pending.path!==path || pending.root!==root) return reason('拷贝确认页已变化，未点击开始');
    const {dialog,input,selector,tab,sourceField,dst}=pending;
    const originalTabs=all(dialog,'.el-radio-button,.el-tabs__item,[role=tab],[role=radio]').filter(el=>
      el.matches('.is-active,.is-checked,[aria-checked=true],[aria-selected=true]') || el.querySelector('input:checked'));
    if(![input,selector,tab,sourceField,dst].every(el=>visible(el) && dialog.contains(el) && !review.contains(el)) ||
      !matches(text(sourceField),source) || input.value!==path || disabled(input) || input.readOnly ||
      text(one(input.parentElement,'.el-input-group__prepend'))!==root ||
      !matches([text(selector),...all(selector,'input').map(n=>n.value)].join('\n'),target) ||
      originalTabs.length!==1 || originalTabs[0]!==tab || compact(tab)!=='拷贝数据盘' || disabled(tab) ||
      targetPathField(dialog,targetDirectory)!==dst || all(dialog,'.el-form-item__error,.el-alert--error,.el-loading-mask').length)
      return reason('原表单的源、目标、路径或磁盘已变化，未点击开始');
    const title=one(review,'.el-dialog__title');
    const tip=one(review,'.el-alert--warning.copy-tip[role=alert]');
    const warning='请确认以下拷贝信息。拷贝时如果有同名文件将被覆盖，此外拷贝系统盘时会首先清空目标实例的系统盘（其他盘不受影响），防止系统文件冲突无法开机';
    // This fixed, informational notice also mentions the system disk. Only the
    // labelled values below establish which disk and which instances are selected.
    if(compact(title)!=='跨实例拷贝数据' || compact(tip)!==warning ||
      alertNodes.some(el=>el!==tip && !prior.includes(text(el))) ||
      all(review,'input,textarea,select,[role=checkbox],[role=radio],.el-form-item__error').length)
      return reason('确认页出现未核验的警告或选择项，未点击开始');
    const field=(css,label)=>{
      const item=one(review,'.el-form-item.'+css);
      if(!item || compact(one(item,'.el-form-item__label'))!==label+'：') return null;
      return one(item,'.el-form-item__content');
    };
    const from=field('source-instance','源实例'), to=field('target-instance','目标实例');
    if(all(review,'.el-form-item').length!==3 || !matches(text(from),source) || !matches(text(to),target))
      return reason('确认页的源或目标实例 ID 不匹配，未点击开始');
    const data=field('copy-data','拷贝数据');
    const lines=data ? [...data.children].filter(visible).map(text) : [];
    if(lines.length!==3 || lines[0]!=='数据盘' || lines[1]!=='源实例路径：'+root+path ||
      lines[2]!=='目标实例数据路径：'+targetDirectory)
      return reason('确认页的数据盘或完整路径不匹配，未点击开始');
    const expected='跨实例拷贝数据'+warning+'源实例：'+text(from)+'目标实例：'+text(to)+
      '拷贝数据：'+lines.join('')+'取消开始';
    if(compact(review)!==expected.replace(/\s/g,'')) return reason('确认页含额外内容，未点击开始');
    const start=one(review,'.el-dialog__footer button.el-button--primary');
    if(!start || compact(start)!=='开始' || disabled(start) || all(review,controls).length!==2 ||
      all(review,'button').filter(el=>compact(el)==='取消').length!==1)
      return reason('无法唯一确认数据盘的开始按钮，未点击开始');
    pending.started=true;
    return click(start);
  }
  // Progress belongs to the checked submission in this tab. Never read the
  // percentages in the instance table (disk usage, CPU and RAM).
  if(action==='progress' || (action==='outcome' && pending?.started)) {
    const uncertain=reason=>({status:'needs_verification',reason});
    if(!pending?.started || pending.requestId!==request.requestId || pending.owner!==owner ||
      pending.source!==source || pending.target!==target || pending.root!==root || pending.path!==path)
      return uncertain('原拷贝页面已变化，无法继续读取进度');
    const extras=boxes.filter(el=>el!==pending.dialog && el!==pending.review);
    const bars='progress,[role=progressbar],.el-progress';
    const fresh=alertNodes.filter(el=>!pending.review?.contains(el) && !prior.includes(text(el)));
    const active=extras.length===1 ? extras[0] : !extras.length ?
      boxes.find(el=>!boxes.some(x=>x!==el && el.contains(x)) && (all(el,bars+',.progress').length || el===pending.progressDialog)) : null;
    // A completed job may replace the dialog with a brief success message.
    const notice=fresh.filter(el=>!boxes.some(d=>d.contains(el)));
    const outside=notice.map(compact);
    const failed=/(?:拷贝|复制|传输)(?:任务)?(?:已)?失败|拷贝未成功|拷贝出错/;
    const finished=/(?:^|[，。！!：:])(?:数据盘|数据|文件|跨实例)?(?:拷贝|复制|传输)(?:任务)?(?:已|全部)?(?:成功|完成)(?:$|[，。！!])/;
    const unsafe=/是否|请确认|确认覆盖|同名|已存在|冲突|系统盘|重新提交|重新拷贝|验证码|清空|即将|尚未|未完成/;
    if(outside.some(s=>failed.test(s))) return {status:'failed',reason:'平台提示拷贝失败，请核对目标数据盘'};
    if(outside.some(s=>unsafe.test(s) || /失败|异常|错误|不足|不存在/.test(s))) {
      if(action==='progress' || extras.length) return uncertain('平台出现新的拷贝提示，请核对原任务');
    } else if(active) {
      const value=compact(active);
      const title=compact(active.querySelector('.el-dialog__title,.el-message-box__title,[role=heading]'));
      const label=/(?:拷贝|复制|传输)/;
      const running=/(?:拷贝|复制|传输)(?:数据盘|数据|文件|任务)?(?:进度|中)|正在(?:拷贝|复制|传输)|已(?:拷贝|复制|传输)/;
      const nodes=all(active,bars).filter(el=>!el.querySelector(bars));
      const specific=label.test(value) && (running.test(value) || nodes.length || pending.progressDialog===active);
      const lines=text(active).split(/\n/).map(s=>s.trim());
      const texts=[title,...lines.map(s=>s.replace(/\s/g,'')),
        ...all(active,'p,span,.el-message-box__message,.el-dialog__body').filter(el=>!el.children.length).map(compact)];
      const success=texts.some(s=>finished.test(s)) ||
        (pending.progressDialog===active && texts.some(s=>/^已完成[。！!]?$/.test(s)));
      if(unsafe.test(value) || all(active,'input,textarea,select,[role=checkbox],[role=radio]').length ||
         all(active,controls).some(b=>/^(?:开始|继续|重试|确认拷贝|确认覆盖)$/.test(compact(b))) ||
         lines.some(s=>/^源实例路径[：:]/.test(s) && s.slice(6).trim()!==root+path) ||
         lines.some(s=>/^目标实例数据路径[：:]/.test(s) && s.slice(9).trim()!==targetDirectory) ||
         ids(lines.filter(s=>!s.includes(root)).join('\n')).some(id=>id!==source && id!==target) ||
         (pending.progressDialog && pending.progressDialog!==active && !success && !failed.test(value)))
        return uncertain('出现其他提示或拷贝信息不匹配，未操作新弹窗');
      if(failed.test(value)) return {status:'failed',reason:'进度窗口显示拷贝失败，请核对目标数据盘'};
      if(/错误|异常|失败|不成功|未成功|取消中|已取消/.test(value))
        return uncertain('进度窗口提示异常，请核对原拷贝任务');
      // AutoDL's custom bar can go backwards while the byte counter increases.
      // Its width is decorative. The two visible readings are rate and volume.
      const meters=all(active,'.progress .main-progress .text');
      if(title==='跨实例拷贝数据' && meters.length) {
        if(meters.length!==1 || nodes.length) return uncertain('无法唯一确认拷贝进度');
        const meter=meters[0];
        if(!/^(?:极速)?拷贝中[.。…]*$/.test(compact(meter.querySelector('.left'))))
          return wait('拷贝状态未能识别，请核对原任务');
        const reading=compact(meter.querySelector('.right')).match(/^(\d+(?:\.\d+)?[KMGTPE]?i?B\/s)?(?:(\d+(?:\.\d+)?[KMGTPE]?i?B)(?:[\/／](\d+(?:\.\d+)?[KMGTPE]?i?B))?)?$/i);
        pending.progressDialog=active;
        return {status:'copying',progressSource:'dialog',progress:null,speed:reading?.[1] || null,
          copiedSize:reading?.[2] || null,...totalReading(active,reading?.[3])};
      }
      if(specific || success) {
        if(nodes.length>1) return uncertain('同一窗口存在多个进度条，无法唯一匹配本次拷贝');
        const node=nodes[0];
        const candidates=[];
        if(node?.hasAttribute('aria-valuenow') && (!node.hasAttribute('aria-valuemax') || Number(node.getAttribute('aria-valuemax'))===100) &&
          Number(node.getAttribute('aria-valuemin')||0)===0) candidates.push(node.getAttribute('aria-valuenow'));
        if(node?.matches('progress[value]') && node.max>0) candidates.push(String(node.value/node.max*100));
        for(const s of [compact(node),...texts,...all(active,'.el-progress__text,.el-progress-bar__innerText').map(compact)]) {
          const m=s.match(/^(?:(?:数据盘|数据|文件|跨实例)?(?:拷贝|复制|传输)(?:数据|任务)?(?:进度|中)?[：:]?)?(\d{1,3}(?:\.\d+)?)%$/);
          if(m) candidates.push(m[1]);
        }
        const pct=[...new Set(candidates.filter(v=>/^\d+(?:\.\d+)?$/.test(v)).map(Number).filter(v=>v<=100))];
        pending.progressDialog=active;
        // Even 100% can precede a failed finalization. Wait for explicit success.
        return {status:success?'completed':'copying',progress:pct.length===1?pct[0]:null,progressSource:'dialog',...totalReading(active)};
      }
    } else if(!boxes.length && outside.some(s=>finished.test(s))) {
      return {status:'completed',progressSource:'dialog'};
    }
    if(action==='progress') return wait('进度窗口已消失或无法识别，请核对目标数据盘');
    if(extras.length) return wait('已点击开始，后续窗口未能识别，请核对原任务，勿重复提交');
  }
  if(action==='outcome') {
    if(review && !pending.started) {
      pending.review=review;
      return {review:true};
    }
    if((boxes.length>1 && (!review || pending?.review!==review)) ||
      boxes.some(el=>el.matches('.el-message-box,[role=alertdialog]') || (el!==review && el!==pending?.dialog)))
      return {status:'needs_verification',reason:'平台要求额外确认，未点击，请在控制台核实'};
    const fresh=alertNodes.filter(el=>!review?.contains(el)).map(text).filter(s=>!prior.includes(s));
    if(fresh.some(s=>/同名|覆盖|文件已存在|冲突/.test(s))) return {status:'needs_verification',reason:'目标可能已有同名文件，未确认覆盖'};
    if(fresh.some(s=>/源(?:文件|目录|路径).{0,20}不存在|找不到源(?:文件|目录|路径)/.test(s))) return {status:'failed',reason:'平台未找到源文件或目录，请检查路径和大小写'};
    if(fresh.some(s=>/次数不足|次数已用完|额度不足/.test(s))) return {status:'failed',reason:'平台提示剩余拷贝次数不足'};
    if(fresh.some(s=>/提交失败|发起失败|拷贝失败/.test(s))) return {status:'failed',reason:'平台明确提示拷贝失败，请到控制台核对'};
    if(fresh.some(s=>/未成功|不成功|未提交|没有成功|失败|异常|错误|请重试|验证码/.test(s)))
      return {status:'needs_verification',reason:'平台未明确确认提交，请先核实原任务'};
    const success=fresh.find(s=>/(?:拷贝|复制|任务|提交|发起).{0,12}(?:成功|已提交|已创建|已受理|已开始)|已开始(?:拷贝|复制)/.test(s));
    if(success) return {status:'submitted',platformId:success.match(/任务(?:ID|编号|号)\s*[:：]?\s*([A-Za-z0-9_-]{3,80})/i)?.[1] || null};
    return wait(pending?.started?'已点击开始，未收到可确认的拷贝回执，请核对目标数据盘':'未收到可确认的提交回执');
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
  if(!dialogs.length) return wait('未打开跨实例拷贝弹窗');
  if(boxes.length!==1 || !dialogs[0].matches('[role=dialog],.el-dialog')) return reason('控制台有其他弹窗，未操作');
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
      return re.test((compact(label) || compact(item)).replace(/^[*＊]/,'').replace(/[:：]/g,''));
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
  const input=src && one(src,'input:not([type=hidden]),textarea');
  if(!input || !pane.contains(src) || disabled(input) || input.readOnly ||
    text(one(input.parentElement,'.el-input-group__prepend'))!==root)
    return reason('无法确认当前数据盘的源路径输入框');
  const dst=targetPathField(dialog,action==='path' && !input.value ? root : targetDirectory);
  if(!dst || !pane.contains(dst)) return reason('目标数据盘落点不明确，未提交');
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
  const summary={remaining,targetRoot:root,...totalReading(pane)};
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
  if(pending) return reason('已点击过拷贝表单，未重复提交');
  window.__loungeCopy={owner,source,target,path,root,requestId:request.requestId,dialog,input,selector,tab,sourceField,dst};
  return {...summary,...click(buttons[0])};
}

export async function withTransferPage(adapter,owner,work) {
  return withInstancePage(adapter,owner,async({view,tab,checkOwner,retain})=>{
    let prior=[];
    async function step(action,request,afterStart=false) {
      const deadline=Date.now()+5000;
      let receipt;
      do {
        const result=await tab.evaluate(transferPageAction,{action,request,owner,root:DATA_ROOT,prior});
        if(result.totalSize) {
          const bytes=bytesFromReading(result.totalSize);
          if(validSize(bytes)) result.totalSizeBytes=bytes;
          delete result.totalSize;
        }
        // A receipt toast may appear before the progress dialog. Keep its ID
        // while waiting for the dialog, without clicking Start again.
        if(afterStart && result.status==='submitted') receipt=result;
        if(result.wait || (afterStart && result.status==='submitted')) {
          if(Date.now()<deadline) { await tab.waitForTimeout(150);continue; }
          if(receipt) return receipt;
        }
        if(receipt?.platformId && result.progressSource==='dialog') result.platformId=receipt.platformId;
        // A rejected request or a second dialog is a result, not a lost connection.
        if(action==='outcome' || action==='progress') return result.status || result.review ? result :
          {status:'needs_verification',reason:result.reason || result.wait || '未收到可确认的提交回执'};
        if(result.wait || (result.reason && action!=='check')) block(result.reason||result.wait);
        return result;
      } while(true);
    }
    async function open(request) {
      const {info,row}=await view.findInstanceRow(request.sourceInstanceId);
      if(info.ids?.length!==1 || info.id!==request.sourceInstanceId) block('源实例 ID 无法唯一确认');
      await checkOwner();
      if(request.disk!=='data' || request.sourceInstanceId===request.targetInstanceId) block('仅支持不同实例之间的数据盘拷贝');
      const menu={kind:'transfer',instanceId:request.sourceInstanceId,owner};
      await prepareInstanceMenu(tab,row,menu,block);
      const opened=await tab.evaluate(instanceMenuAction,{...menu,action:'openCopy'});
      if(!opened.ok) block(opened.reason || opened.wait);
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
        const next=await step('outcome',request);
        if(!next.review) return next;
        await checkOwner();
        const start=await tab.evaluate(transferPageAction,{action:'start',request,owner,root:DATA_ROOT,prior});
        if(!start.ok) return {status:'needs_verification',reason:start.reason || '未点击开始，请核对拷贝记录'};
        return step('outcome',request,true);
      },
      observe(request) {
        return {read:()=>step('progress',request),close:retain()};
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
