'use strict';
const $ = (selector, root=document) => root.querySelector(selector);
const $$ = (selector, root=document) => [...root.querySelectorAll(selector)];
const token = $('meta[name="local-token"]').content;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time = (n, full=false) => n ? new Date(n).toLocaleString('zh-CN', full ? {hour12:false} : {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : '—';
const STATES = {queued:'等待首次检查',watching:'监测库存',preparing:'核对配置',submitting:'提交中',verifying:'确认实例创建',reconciling:'等待绑定核对',paused:'已暂停',found:'已找到资源',completed:'已完成',attention:'需要处理',expired:'监测已到期',cancelled:'已停止'};
const scanLabel = c => c.scanScope==='first-page'?`首页优先，约每 ${c.fullScanSeconds}s 完整翻页`:'每轮完整翻页';
const ACTIVE = ['queued','watching','preparing','submitting','verifying'];
const scheduleDate = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const startSchedule = bindStartSchedule(scheduleDate);
let appState = {tasks:[],notifications:[],settings:{}}, currentMode='create', detailId=null, initialSettings=false, seenNotifications=null, toastTimer=null, browserAction=null, modelCatalogSignature=null;
let refreshInFlight = null, refreshRequested = false;
const CUSTOM_GPU_MODEL = '__custom__';
let pendingConflict = null, conflictBusy = false;
async function api(url, data, signal) {
  const response=await fetch(url,{method:data===undefined?'GET':'POST',signal,headers:{'X-Local-Token':token,...(data===undefined?{}:{'Content-Type':'application/json'})},...(data===undefined?{}:{body:JSON.stringify(data)})});
  const result=await response.json();
  if(!response.ok){
    const missingInterface=response.status===404&&result.error==='NOT_FOUND'&&result.message==='接口不存在';
    const message=missingInterface?'本地后台未加载此功能接口，可能仍在运行旧版代码。请先正常停止旧后台，在项目目录运行 npm.cmd start，再刷新页面；仅刷新网页不会更新后台。':result.message||'请求失败';
    const error=new Error(message);error.status=response.status;error.code=result.error;error.conflict=result.conflict;throw error;
  }
  return result;
}
function toast(message,error=false){clearTimeout(toastTimer);const node=$('#toast');node.textContent=message;node.classList.toggle('error',error);node.classList.remove('hidden');toastTimer=setTimeout(()=>node.classList.add('hidden'),6500);}

function bindThemePicker() {
  const root = document.documentElement;
  const options = $('#theme-options');
  const status = $('#theme-status');
  const choices = $$('input[name=theme]', options);
  for (const choice of choices) {
    const preview = $('#theme-sample').content.firstElementChild.cloneNode(true);
    preview.dataset.theme = choice.value;
    choice.before(preview);
  }

  function apply(theme) {
    const choice = choices.find(item => item.value === theme) || choices[0];
    choice.checked = true;
    root.dataset.theme = choice.value;
    const style = getComputedStyle(root);
    $('meta[name="theme-color"]').content = style.getPropertyValue('--bg').trim();
    window.macDesktop?.setAppearance?.(style.colorScheme).catch(() => {});
  }

  apply(root.dataset.theme);
  let saved = root.dataset.theme;
  let saving = false;
  let statusTimer;
  options.addEventListener('change', async event => {
    apply(event.target.value);
    // 快速切换时只排队最后一次选择，避免较早的请求覆盖新主题。
    if (saving) return;
    saving = true;
    clearTimeout(statusTimer);
    status.textContent = '正在保存…';
    try {
      while (saved !== root.dataset.theme) {
        const theme = root.dataset.theme;
        await api('/api/appearance', {theme}, AbortSignal.timeout(10000));
        saved = theme;
      }
      status.textContent = '已保存';
      statusTimer = setTimeout(() => { status.textContent = ''; }, 1800);
    } catch (error) {
      apply(saved);
      status.textContent = '';
      toast('主题保存失败，' + error.message, true);
    } finally {
      saving = false;
      void refresh();
    }
  });

  return theme => {
    if (saving || !theme || theme === saved) return;
    apply(theme);
    saved = root.dataset.theme;
  };
}
const syncTheme = bindThemePicker();

function badge(state){const style=['attention','reconciling'].includes(state)?'warning':['cancelled','completed','paused','expired','found'].includes(state)?'neutral':'';return `<span class="badge ${style}">${esc(STATES[state] || state)}</span>`;}
function regions(names=['北京B区']) {
  const all=appState.regions || ['北京B区','西北B区','重庆A区','内蒙B区','北京A区','佛山区'];
  if(currentMode==='clone')names=names.slice(0,1);
  $('#regions').innerHTML=all.map(r=>`<label><input type="${currentMode==='clone'?'radio':'checkbox'}" name="region" value="${esc(r)}"${names.includes(r)?' checked':''}>${esc(r)}</label>`).join('');
  $('#region-label').textContent = currentMode === 'clone' ? '源实例地区' : '监测地区';
  $('#region-label').title = currentMode === 'clone' ? '仅同地区迁移' : '可多选';
  renderModelCatalog();
}
function selectedGpuModel(){
  const form=$('#task-form');
  return form.elements.gpuModel.value===CUSTOM_GPU_MODEL ? form.elements.customGpuModel.value.trim() : form.elements.gpuModel.value;
}
function updateGpuSelection(){
  const form=$('#task-form'),custom=form.elements.gpuModel.value===CUSTOM_GPU_MODEL;
  $('#custom-gpu-field').classList.toggle('hidden',!custom);
  form.elements.customGpuModel.disabled=!custom;form.elements.customGpuModel.required=custom;
  // 克隆：型号和数量默认取源实例的规格，可以更换；源实例本身只读取。
  const source=currentMode==='clone'?window.pickedSource?.():null;
  $('#gpu-model-title').textContent=currentMode!=='clone'?'GPU 精确型号':source?'目标 GPU 型号（可更换）':'目标 GPU 型号';
  renderGpuCatalogStatus();
}
// 任务的环境 CUDA：新建取所选镜像；克隆取首次检查时从源实例读到的 CUDA。
const taskCuda=t=>t.config.mode==='clone'?(t.source?.sourceCuda?'CUDA '+t.source.sourceCuda+'（源实例）':'CUDA 跟随源实例'):'CUDA '+t.config.cuda;
// 型号目录来自 AutoDL 创建页的“GPU 型号”筛选（按地区同步，括号内为同步时的空闲/总数）；只列所选地区有的型号。
const checkedRegions=()=>$$('input[name=region]:checked').map(n=>n.value);
const gpuIdentity=value=>String(value||'').toUpperCase().replace(/[\s_-]/g,'');
function catalogModels(){
  const catalog=appState.gpuCatalog,picked=checkedRegions(),models=new Map();
  for(const row of catalog?.regions||[]){
    if(!picked.includes(row.region))continue;
    for(const item of row.models){
      const entry=models.get(item.model)||{model:item.model,regions:[]};
      entry.regions.push({region:row.region,available:item.available,total:item.total,disabled:item.disabled});
      models.set(item.model,entry);
    }
  }
  return [...models.values()];
}
function catalogLabel(entry,multi){
  const stock=r=>Number.isInteger(r.available)&&Number.isInteger(r.total)?r.available+'/'+r.total:'';
  const parts=entry.regions.map(r=>(multi?r.region+' ':'')+stock(r)).map(s=>s.trim()).filter(Boolean);
  return entry.model+(parts.length?'（'+parts.join('，')+'）':'')+(entry.regions.every(r=>r.disabled)?'（当前不可选）':'');
}
// 当前选择不在列表中时保留为单独一项（例如换了地区或克隆源的型号），不悄悄换成别的卡；其他临时项删除。
function keepGpuModel(value,note){
  const select=$('#task-form').elements.gpuModel;
  for(const option of [...select.options])if(option.dataset.extra&&option.value!==value)option.remove();
  if(value&&value!==CUSTOM_GPU_MODEL){
    let option=[...select.options].find(o=>o.value===value);
    if(!option){option=new Option(value,'');option.value=value;option.dataset.extra='1';select.insertBefore(option,select.querySelector('option[value="'+CUSTOM_GPU_MODEL+'"]'));}
    if(option.dataset.extra&&note)option.textContent=value+'（'+note+'）';
  }
  select.value=value;
}
function renderAdditionalModels() {
  const primary = $('#task-form').elements.gpuModel;
  for (const select of $$('.candidate-model')) {
    const value = select.value;
    select.replaceChildren(...[...primary.options].filter(option => !option.dataset.extra).map(option => option.cloneNode(true)));
    if (value && ![...select.options].some(option => option.value === value))
      select.add(new Option(value + '（所选地区当前未列出）', value), select.options.length - 1);
    select.value = value;
  }
}
function updateCandidateList() {
  const rows = $$('.gpu-candidate');
  rows.forEach((row, index) => {
    const title = '候选配置 ' + (index + 2), heading = row.querySelector('.candidate-title');
    heading.textContent = title;
    heading.id = 'candidate-title-' + (index + 2);
    row.setAttribute('aria-labelledby', heading.id);
    row.querySelector('.candidate-remove').setAttribute('aria-label', '移除' + title);
  });
  $('#add-gpu-candidate').disabled = rows.length >= 7;
  $('#remove-primary-candidate').classList.toggle('hidden', !rows.length);
}
function renderModelCatalog(){
  const catalog=appState.gpuCatalog,entries=catalogModels(),multi=checkedRegions().length>1;
  const rows=entries.map(entry=>[entry.model,catalogLabel(entry,multi)]);
  const prompt=!catalog?'请先点“同步 AutoDL 型号”':!checkedRegions().length?'请先选择地区':rows.length?'请选择 GPU 型号':'所选地区没有同步到型号';
  const signature=JSON.stringify([prompt,rows]);
  if(signature!==modelCatalogSignature){
    modelCatalogSignature=signature;
    const form=$('#task-form'),select=form.elements.gpuModel,selected=select.value;
    const placeholder=new Option(prompt,'');placeholder.disabled=true;
    select.replaceChildren(placeholder,...rows.map(([value,label])=>new Option(label,value)),new Option('其他型号（精确填写）',CUSTOM_GPU_MODEL));
    keepGpuModel(selected,rows.some(([value])=>value===selected)?'':'所选地区当前未列出');
    updateGpuSelection();
    renderAdditionalModels();
  }
  renderGpuCatalogStatus();
}
let gpuSyncing=false,gpuSyncAuto=false,gpuSyncError='',gpuAutoFor=null;
function renderGpuCatalogStatus(){
  const catalog=appState.gpuCatalog,ready=!!window.accountReady?.(),button=$('#sync-gpus');
  // 后台会等当前一轮监测结束再读取，监测任务运行时也可以同步。
  button.disabled=gpuSyncing||!ready;
  button.textContent=gpuSyncing?'正在同步…':'同步 AutoDL 型号';
  const picked=checkedRegions(),issues=[];
  for(const region of catalog?picked:[]){
    const row=catalog.regions.find(item=>item.region===region);
    if(!row)issues.push(region+'未同步');
    else if(row.error)issues.push(region+'读取失败');
    else if(row.missing)issues.push(region+'页面上没有此地区');
    else if(row.disabled)issues.push(region+'当前不可选');
    else if(!row.models.length)issues.push(region+'没有型号');
  }
  const value=$('#task-form').elements.gpuModel.value,key=gpuIdentity(value),clone=currentMode==='clone';
  // 与监测时选型号的规则一致：忽略大小写、空格、横线和下划线。
  const unlisted=!!value&&value!==CUSTOM_GPU_MODEL&&!catalogModels().some(entry=>gpuIdentity(entry.model)===key);
  const text=gpuSyncing?(gpuSyncAuto?'正在自动同步 GPU 型号…':'正在同步 GPU 型号…')
    :gpuSyncError?'同步失败：'+gpuSyncError
    :catalog?[issues.length?issues.join('、')+'，可重新同步。':'',
      unlisted?(clone?'源实例型号不在该地区的同步列表中，可重新同步核对。':'所选型号不在所选地区的同步列表中，请核对。'):''].filter(Boolean).join(' ')
    :'';
  const hint=$('#gpu-model-hint');
  if(hint.textContent!==text)hint.textContent=text;
  hint.classList.toggle('error',!!gpuSyncError);
}
async function syncGpuCatalog({auto=false}={}){
  if(gpuSyncing)return;gpuSyncing=true;gpuSyncAuto=auto;gpuSyncError='';renderGpuCatalogStatus();
  try{
    const catalog=await api('/api/autodl/gpus',{});appState.gpuCatalog=catalog;
    const failed=catalog.regions.filter(row=>row.error||row.missing||row.disabled).map(row=>row.region);
    if(!auto||failed.length)toast('已同步 '+catalog.regions.filter(row=>row.models.length).length+' 个地区的 AutoDL 型号'+(failed.length?'；'+failed.join('、')+' 未读到，可重新同步':''),failed.length>0);
  }catch(error){gpuSyncError=(auto?'登录后自动刷新没有完成（'+error.message+'），可稍后点“同步 AutoDL 型号”':error.message);if(!auto)toast('同步 AutoDL 型号失败：'+error.message,true);}
  finally{gpuSyncing=false;gpuSyncAuto=false;renderModelCatalog();await refresh();}
}
// 每次登录核验通过后自动刷新一次型号目录（括号内的空闲/总数），不必手动点同步。
window.addEventListener('appstatechange',()=>{
  const since=appState.browser?.session?.readySince,catalog=appState.gpuCatalog;
  if(!window.accountReady?.()||!since||instanceAutoFor!==since||accountBusy||gpuSyncing||gpuAutoFor===since||(catalog&&catalog.checkedAt>=since))return;
  gpuAutoFor=since;void syncGpuCatalog({auto:true});
});
function updateForm(){
  const form=$('#task-form'),execute=form.elements.action.value==='execute';
  $('#consent-label').classList.toggle('hidden',!execute);
  form.elements.paidConsent.required=execute;
  form.elements.sourceId.required=currentMode==='clone';
  form.elements.imagePath.required=currentMode==='create';
  $('#create-fields').classList.toggle('hidden',currentMode!=='create');$('#clone-fields').classList.toggle('hidden',currentMode!=='clone');
  $('#live-source-fields').classList.toggle('hidden',currentMode!=='clone');
  startSchedule.updateButton();
  form.elements.fullScanSeconds.disabled=form.elements.scanScope.value!=='first-page';
  updateGpuSelection();
  window.updateAccountForm?.();
  window.updateImageForm?.();
}
function renderServer(){
  // 磁盘代码已更新而后台仍在运行旧版本时提示；旧版后台的状态里没有 server 字段。
  const node=$('#stale-backend'),server=appState.server,stale=!server||server.codeChanged===true;
  node.hidden=!stale;
  const text=!server?'本地后台仍是旧版本，新功能和1秒检查间隔都没有生效。关闭网页或再次双击“启动监测台.cmd”都不会替换已在运行的后台。请先暂停任务、确认没有“提交中/确认实例创建/等待绑定核对”的任务，再在任务管理器“详细信息”中结束本项目的 node.exe（再次双击启动程序会显示它的 PID），关闭专用浏览器窗口，然后重新双击启动。'
    :'磁盘上的程序已更新，但本地后台仍在运行启动时的代码。关闭网页不会停止后台。请在没有“提交中/确认实例创建”的任务时运行 npm.cmd run stop，或再次双击“启动监测台.cmd”按提示输入 Y 重启。';
  if(stale&&node.textContent!==text)node.textContent=text;
}
function renderBrowser(){
  const session=appState.browser?.session || {state:'not_open',label:'未打开登录',message:'先打开专用浏览器，在 AutoDL 官方页面完成登录。',browserOpen:false};
  const ready=session.state==='ready'&&session.browserOpen, checking=session.state==='checking';
  const manual=session.state==='manual_login';
  const busy=!!browserAction||checking||manual, card=$('#autodl-connection'), badge=$('#browser-session-badge');
  card.dataset.session=session.state;
  $('#account-name').textContent=ready?(session.accountName||''):'';
  $('#account-name').classList.toggle('hidden',!ready||!session.accountName);
  const showStatus=manual||['login_interrupted','error','unknown','network_blocked','human_required'].includes(session.state);
  const warning=(showStatus&&!manual)||['expired','login_required'].includes(session.state);
  badge.textContent=session.label;badge.className='badge'+(ready?'':warning?' warning':' neutral');
  $('#browser-status').textContent=showStatus?session.message:'';
  $('#browser-status').classList.toggle('hidden',!showStatus);
  $('#browser-checked-at').textContent=session.checkedAt?'最近核验：'+time(session.checkedAt,true):'尚未核验';
  badge.title = $('#browser-checked-at').textContent;
  $('#open-browser').disabled=busy;
  $('#login-link').classList.toggle('hidden',ready);
  $('#open-browser').textContent=browserAction==='open'?'正在打开…':manual?'等待登录':ready?'打开专用浏览器':['expired','login_required'].includes(session.state)?'重新登录':session.state==='human_required'?'处理人工验证':session.state==='network_blocked'?'重试打开登录':'打开登录';
  $('#check-browser').disabled=busy||!session.browserOpen;
  $('#check-browser').textContent=browserAction==='check'||checking?'正在检查…':'检查登录';
  $('#logout-browser').disabled=busy||!!appState.browser?.busy;
  $('#logout-browser').textContent=browserAction==='logout'?'正在退出…':'退出登录';
  $('#check-browser').title=manual?session.message:session.browserOpen?'只读检查，不会租用 GPU':'请先打开专用浏览器';
  $('#browser-busy').classList.toggle('hidden',!appState.browser?.busy||!!browserAction||checking);
}
function focusLogin(){
  document.querySelector('[data-view="account"]').click();
  $('#autodl-connection').scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
  (appState.browser?.session?.browserOpen?$('#check-browser'):$('#open-browser')).focus({preventScroll:true});
}
async function browserCommand(action,data={}){
  if(browserAction)return;
  browserAction=action;renderBrowser();
  try{
    const result=await api('/api/browser/'+action,data);
    if(result.session)appState.browser={...appState.browser,session:result.session};
    window.clearPricing?.();
    if(action==='logout'){initialSettings=false;window.resetAccountState?.();$('#logout-dialog').close();}
    toast(result.message,action==='check'&&result.session?.state!=='ready');
  }catch(error){toast(error.message,true);}
  finally{browserAction=null;renderBrowser();await refresh();}
}
function waitingForStart(t) {
  return t.state==='queued' && t.config.scheduledStartAt > appState.now;
}
function taskBadge(t) {
  return waitingForStart(t) ? '<span class="badge neutral">待定时启动</span>' : badge(t.state);
}
const RECENT_TASKS = 5;
let showHistory = false;
const historyToggle = $('#toggle-history');
copyQueue.bind();
historyToggle.addEventListener('click', () => {
  showHistory = !showHistory;
  renderTasks();
});
const COPY_STATES = {
  submitting: ['提交中','active'], submitted: ['已提交','active'], copying: ['拷贝中','active'],
  completed: ['已完成','done','neutral'], verified: ['已核验','done','neutral'],
  not_submitted: ['未受理','inactive','neutral'],
  needs_verification: ['待核实','attention','warning'], failed: ['拷贝失败','attention','error'],
};
// 拷贝只在展示时合并，不进入 GPU 任务引擎或任务操作接口。
function queueSnapshot() {
  const copies=(appState.transferQueue || []).map(copy=>{
    const state=Object.hasOwn(COPY_STATES,copy.status) ? COPY_STATES[copy.status] : COPY_STATES.needs_verification;
    const [label,group,style='']=state;
    return {...copy,isCopy:true,label,group,style};
  });
  const tasks=copies.length ? [...copies,...appState.tasks].sort((a,b)=>b.createdAt-a.createdAt) : appState.tasks;
  const counts={active:0,waiting:0,done:0,attention:0,inactive:0};
  for(const task of tasks) {
    if(task.isCopy) counts[task.group]++;
    else if(waitingForStart(task)) counts.waiting++;
    else if(ACTIVE.includes(task.state)) counts.active++;
    else if(task.state==='completed') counts.done++;
    else if(['attention','reconciling'].includes(task.state)) counts.attention++;
    else counts.inactive++;
  }
  return {tasks,...counts};
}
function renderTasks(){
  const snapshot=queueSnapshot();
  const {tasks}=snapshot;
  copyQueue.update(appState.transferQueue || [],appState.now);
  const older = Math.max(0, tasks.length - RECENT_TASKS);
  if (!older) showHistory = false;
  historyToggle.hidden = !older;
  historyToggle.textContent = showHistory ? '收起历史任务' : '展开更早的 ' + older + ' 个任务';
  historyToggle.setAttribute('aria-expanded', String(showHistory));
  const visible = showHistory ? tasks : tasks.slice(0, RECENT_TASKS);
  $('#metric-active').textContent=snapshot.active;
  $('#metric-done').textContent=snapshot.done;
  $('#metric-attention').textContent=snapshot.attention;
  $('#task-count').textContent=tasks.length;
  const list = $('#tasks');
  if (!tasks.length) {
    if (!list.firstElementChild?.classList.contains('empty')) list.innerHTML = EMPTY_TASK_LIST;
  } else {
    const ids = new Set(visible.map(task => task.id));
    const existing = new Map();
    for (const card of [...list.children]) {
      if (ids.has(card.dataset.taskId)) existing.set(card.dataset.taskId, card);
      else card.remove();
    }
    let cursor = list.firstElementChild;
    for (const task of visible) {
      const card = renderTaskCard(task, existing.get(task.id));
      if (card !== cursor) list.insertBefore(card, cursor);
      cursor = card.nextElementSibling;
    }
  }
  renderQueueToggle(snapshot);
}
const EMPTY_TASK_LIST = '<div class="empty">暂无任务</div>';
const cardMarkup = new WeakMap();
// 自动名称只包含首选 GPU。任务命中其他候选时，列表和详情都显示本次选中的配置。
function taskSummary(t) {
  const c = t.config;
  const mode = c.mode === 'clone' ? '迁移克隆' : '新建实例';
  const automatic = c.name === `${mode} · ${c.gpuModel}`;
  const resource = t.operation?.resource;
  const multiple = !resource && c.candidates?.length > 1;
  const spec = resource ? resourceText(resource) : candidateText(c);
  const title = automatic ? mode + ' · ' + (multiple ? c.candidates.length + ' 项候选' : spec) : c.name;
  const meta = [];
  if (!automatic) meta.push(mode);
  if (!automatic || multiple) meta.push(spec);
  meta.push(c.regions.join(' / '), taskCuda(t));
  if (t.result?.id) meta.push(t.result.id);
  return { title, meta };
}
function taskCardHtml(t) {
  const c=t.config,scheduled=waitingForStart(t);
  const showPlan=scheduled || (t.state==='paused' && !t.attempts && c.scheduledStartAt>appState.now);
  const progress=showPlan?'计划开始 '+scheduleDate.format(c.scheduledStartAt):t.state==='completed'?'':(t.lastError || t.balanceLow?.message || t.lastProgress || t.lastScan?.summary || '等待资源检查');
  const busy = appState.browser?.workingTaskId === t.id
    ? ' disabled title="此任务正在执行本轮操作，结束后可操作"'
    : '';
  const { title, meta } = taskSummary(t);
  const complete = t.state === 'completed';
  const checks = complete ? '' : `<span title="${esc(c.pollSeconds)}s 间隔 · ${esc(scanLabel(c))}">检查 ${esc(t.attempts)} 次</span> · 更新于 ${time(t.updatedAt)}`;
  const canResume = ['paused','attention','found','expired'].includes(t.state) && (!t.operation || t.operation.receipt);
  const id = esc(t.id);
  return `<article class="task-card" data-task-id="${id}" data-active="${ACTIVE.includes(t.state)&&!scheduled}" data-completed="${complete}">
    <div class="queue-icon gpu-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/></svg></div>
    <div class="task-top"><h3>${esc(title)}</h3>${taskBadge(t)}</div>
    <div class="task-meta">${meta.map(text => `<span>${esc(text)}</span>`).join('')}</div>
    <div class="task-progress${t.lastError||t.balanceLow?' error':''}">${esc(progress)}</div>
    <div class="task-bottom">
      <small>${checks}</small>
      <div class="task-buttons">
        ${ACTIVE.includes(t.state)?`<button class="text-button" data-command="pause" data-id="${id}">暂停</button>`:''}
        ${canResume?`<button class="text-button" data-command="resume" data-id="${id}">恢复</button>`:''}
        <button class="text-button" data-detail="${id}">详情与日志 ↗</button>
        ${!complete?`<button class="text-button" data-command="complete" data-id="${id}"${busy}>已完成</button>`:''}
        <button class="text-button danger" data-command="delete" data-id="${id}"${busy}>删除</button>
      </div>
    </div>
  </article>`;
}
// 每次轮询只解析发生变化的卡片，保留其他任务上正在点击的按钮和滚动锚点。
function renderTaskCard(task, card) {
  const html = task.isCopy ? copyQueue.cardHtml(task) : taskCardHtml(task);
  if (task.isCopy && card) copyQueue.syncOptions(card,task);
  if (card && cardMarkup.get(card) === html) return card;
  const template = document.createElement('template');
  template.innerHTML = html;
  const next = template.content.firstElementChild;
  if (card) {
    card.dataset.active = next.dataset.active;
    card.dataset.completed = next.dataset.completed;
    const fields=task.isCopy ? ['.queue-icon','.copy-metrics'] : ['.task-bottom small', '.task-buttons'];
    for (const selector of ['.task-top h3', '.task-top .badge', '.task-meta', '.task-progress', ...fields]) {
      const current = card.querySelector(selector), updated = next.querySelector(selector);
      if (current.innerHTML !== updated.innerHTML) current.innerHTML = updated.innerHTML;
      if (current.className !== updated.className) current.className = updated.className;
    }
  } else {
    card = next;
  }
  cardMarkup.set(card, html);
  return card;
}
let queueCollapsed=(()=>{try{return localStorage.getItem('queueCollapsed')==='1';}catch{return false;}})();
function renderQueueToggle({tasks,waiting,active,attention}=queueSnapshot()){
  const panel=$('#queue-panel'),button=$('#toggle-queue');
  panel.classList.toggle('collapsed',queueCollapsed);
  button.textContent=queueCollapsed?'展开':'收起';button.setAttribute('aria-expanded',String(!queueCollapsed));
  $('#queue-summary').textContent=queueCollapsed?'已收起：进行中 '+active+' 个，'+(waiting?'待定时启动 '+waiting+' 个，':'')+'需要处理 '+attention+' 个，其余 '+(tasks.length-active-waiting-attention)+' 个。':'';
}
$('#toggle-queue').addEventListener('click',()=>{queueCollapsed=!queueCollapsed;try{localStorage.setItem('queueCollapsed',queueCollapsed?'1':'0');}catch{}renderQueueToggle();});
function notifyDesktop(){
  if(seenNotifications){for(const n of appState.notifications){if(!seenNotifications.has(n.id)&&!window.macDesktop&&'Notification'in window&&Notification.permission==='granted'){new Notification('GPU 候机室 · '+n.name,{body:n.message,tag:n.id,icon:'/favicon.svg'});}seenNotifications.add(n.id);}}
  else seenNotifications=new Set(appState.notifications.map(n=>n.id));
}
function renderDetail(){
  const t=appState.tasks.find(t=>t.id===detailId);if(!t)return;const c=t.config;
  if($('#task-dialog').contains(document.activeElement)&&['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName))return;
  $('#detail-title').textContent=taskSummary(t).title;
  const html=`<div id="detail-state">${taskBadge(t)} 检查 ${esc(t.attempts)} 次 · ${c.action==='execute'?'发现后自动提交':'仅监测通知'}</div><div class="detail-grid"><div><small>候选配置</small>${esc(candidateText(c))}<br>${esc(taskCuda(t))}${t.operation?.resource ? '<br>已提交：'+esc(resourceText(t.operation.resource)) : ''}<br>${esc(c.regions.join('、'))}<br>${c.scheduledStartAt?'计划开始 '+scheduleDate.format(c.scheduledStartAt)+'<br>':''}${c.pollSeconds}s 检查间隔 · ${esc(scanLabel(c))}</div><div><small>${c.pricePolicy==='official'?'平台报价':'单价边界'}</small>${c.pricePolicy==='official'?(t.quote?`按平台报价：单卡 ¥${esc(t.quote.host?.price)}/时<br>配置 ¥${esc(t.quote.hourly)}/时，磁盘 ¥${esc(t.quote.storageDaily)}/日`:'按提交时的平台报价，等待完整报价'):`单卡 ≤ ¥${esc(c.maxGpuHourly)}/时<br>配置总价 ≤ ¥${esc(c.maxTotalHourly)}/时，磁盘 ≤ ¥${esc(c.maxStorageDaily)}/日`}</div><div><small>${c.mode==='clone'?'源实例':'基础镜像'}</small>${esc(c.mode==='clone'?c.sourceId:c.imagePath.join(' / ')||'待核对')}${c.mode==='clone'?(t.source?'<br>源实例 '+esc(t.source.gpuModel||'型号未知')+' × '+esc(t.source.gpuCount??'?')+' · '+esc(t.source.sourceCuda?'CUDA '+t.source.sourceCuda:'CUDA 待读取')+'（只读）':'')+'<br>'+(c.copyDataDisk!==false?'含数据盘复制':'仅系统盘，未复制数据盘'):''}</div><div><small>提交状态</small>${t.operation?esc({intent:'操作意图已保存',click_started:'已进入点击，结果需核对',accepted:t.operation.receipt?.instanceId?'已确认目标实例':'已提交，等待确认目标实例'}[t.operation.stage]||t.operation.stage):'尚未提交'}<br>${t.operation?.receipt?.instanceId?esc(t.operation.receipt.instanceId):''}</div></div>${t.balanceCheck?.pendingQuote?'<p class="dialog-note">余额接口已连接，等待完整官方报价后判断是否充足；提交前会重新核对。</p>':t.balanceCheck?`<p class="dialog-note">最近余额预检：可用 ¥${esc(t.balanceCheck.available)} / 所需 ¥${esc(t.balanceCheck.required)}，按${t.balanceCheck.basis==='limits'?'价格上限':'实际报价'}及预计 ${esc(t.balanceCheck.hours)} 小时估算，${t.balanceCheck.includeVouchers?'含':'不含'}代金券。预检于 ${time(t.balanceCheck.checkedAt,true)}。</p>`:''}${t.lastError?`<div class="notice">${esc(t.lastError)}</div>`:''}${(t.hostCooldowns||[]).some(r=>r.until>appState.now)?`<p class="dialog-note">暂不选择的主机（最近被平台拒绝下单，到时自动恢复）：${(t.hostCooldowns||[]).filter(r=>r.until>appState.now).map(r=>esc(r.hostNumber||r.hostId)+' 约 '+Math.max(1,Math.ceil((r.until-appState.now)/60000))+' 分钟后，'+esc(r.reason)).join('；')}</p>`:''}${t.quote?`<p class="dialog-note">最后报价：配置 ¥${t.quote.hourly}/时，磁盘 ¥${t.quote.storageDaily}/日，额外扩容 ${t.quote.extraDiskGB} GB。报价不是总消费封顶；任务完成后云端实例会持续运行。</p>`:''}<div class="detail-actions">${ACTIVE.includes(t.state)?`<button class="button small" data-command="pause" data-id="${t.id}">暂停检查</button>`:''}${['paused','attention','found','expired'].includes(t.state)&&(!t.operation||t.operation.receipt)?`<button class="button small" data-command="resume" data-id="${t.id}">恢复检查</button>`:''}${!['completed','cancelled'].includes(t.state)?`<button class="button small danger" data-command="cancel" data-id="${t.id}">停止本地任务</button>`:''}</div>${t.operation&&['attention','reconciling','paused','cancelled'].includes(t.state)?`<form class="inline-form" id="attach-form"><label>核对 AutoDL 后，填写此次创建的目标实例 ID<input name="instanceId" placeholder="目标完整 ID，不是源实例" required></label><button class="button small" type="submit">校验并绑定</button></form>`:''}${t.operation&&!t.operation.receipt?.instanceId&&['click_started','accepted'].includes(t.operation.stage)&&['attention','reconciling','paused','cancelled'].includes(t.state)?`<div class="notice"><p>没有可绑定的新实例？程序可重新读取当前账号的完整实例列表：全部都是提交前已有的实例时，才确认这次点击没有创建实例并清除提交记录，之后可恢复任务或新建同型号任务。点击后至少等待2分钟再核对。</p><button type="button" class="button small" data-command="recheck" data-id="${t.id}">重新核对实例列表</button></div>`:''}<div class="logs"><h3>运行日志 <span class="count">${t.logs.length}</span></h3><div class="log-list">${[...t.logs].reverse().map(l=>`<div class="log ${esc(l.level)}" data-key="${esc(l.at+':'+l.message.slice(0,40))}"><time>${time(l.at)}</time><span>${esc(l.message)}</span></div>`).join('')}</div></div>`;
  const content=$('#detail-content');if(content.dataset.html===html)return;
  // 记下日志区里看到的第一条，重写后把它放回同一位置；位于最上方时保持在最上方，便于看到新日志。
  const dialog=$('#task-dialog'),oldList=content.querySelector('.log-list'),dialogTop=dialog.scrollTop;
  const typed=$('#attach-form [name=instanceId]')?.value;
  let anchor=null;
  if(oldList&&oldList.scrollTop>4){const box=oldList.getBoundingClientRect();const first=[...oldList.querySelectorAll('.log')].find(el=>el.getBoundingClientRect().bottom>box.top+1);
    if(first)anchor={key:first.dataset.key,offset:first.getBoundingClientRect().top-box.top,top:oldList.scrollTop};}
  content.innerHTML=html;content.dataset.html=html;dialog.scrollTop=dialogTop;
  const list=content.querySelector('.log-list');
  if(list&&anchor){const same=[...list.querySelectorAll('.log')].find(el=>el.dataset.key===anchor.key);
    list.scrollTop=same?list.scrollTop+same.getBoundingClientRect().top-list.getBoundingClientRect().top-anchor.offset:anchor.top;}
  if(typed&&$('#attach-form [name=instanceId]'))$('#attach-form [name=instanceId]').value=typed;
  $('#attach-form')?.addEventListener('submit',async e=>{e.preventDefault();await perform('attach',t.id,{instanceId:e.target.elements.instanceId.value});});
}
// 打开另一个任务的详情时从头显示。
function openDetail(id){detailId=id;$('#detail-content').dataset.html='';$('#detail-content').innerHTML='';renderDetail();$('#task-dialog').showModal();}
function renderConnection(connected) {
  const footer = $('.sidebar-bottom'), status = $('#connection');
  const label = connected ? '已连接' : '已断开';
  if (status.textContent !== label) status.textContent = label;
  footer.classList.toggle('connected', connected);
  footer.classList.toggle('disconnected', !connected);
  footer.title = connected ? '本地服务已连接 · 最后同步 '+time(appState.now) : '本地服务已断开';
}
async function readState(){
  try{const next=await api('/api/state',undefined,AbortSignal.timeout(10000));
    if(refreshRequested)return;
    const previousCatalog=appState.gpuCatalog;appState=next;
    syncTheme(next.theme);
    // 同步刚完成时，同步前发出的轮询结果可能更旧；保留较新的型号目录。
    if(previousCatalog&&!(appState.gpuCatalog?.checkedAt>=previousCatalog.checkedAt))appState.gpuCatalog=previousCatalog;
    renderConnection(true);
    $('#last-updated').hidden=true;
    renderServer();renderModelCatalog();renderBrowser();
    if(!$('#queue').classList.contains('hidden'))renderTasks();
    else copyQueue.resetView();
    notifyDesktop();if(detailId&&$('#task-dialog').open)renderDetail();
    if(!initialSettings){initialSettings=true;const form=$('#settings-form');for(const key of Object.keys(appState.settings)){if(form.elements[key]){if(form.elements[key].type==='checkbox')form.elements[key].checked=appState.settings[key];else form.elements[key].value=appState.settings[key];}}}
    window.dispatchEvent(new Event('appstatechange'));
  } catch (e) {
    if (!refreshRequested) {
      renderConnection(false);
      $('#last-updated').textContent='服务未连接，监测可能已经停止';
      $('#last-updated').hidden=false;
    }
  }
}
function refresh({background=false}={}){
  if(refreshInFlight){
    if(!background)refreshRequested=true;
    return refreshInFlight;
  }
  // 操作成功时若已有较旧的轮询在途，丢弃其响应，随即读取操作后的状态。
  refreshInFlight=(async()=>{
    try{
      do{refreshRequested=false;await readState();}while(refreshRequested);
    }finally{refreshInFlight=null;}
  })();
  return refreshInFlight;
}
async function perform(command,id,data={}){
  if(command==='delete') {
    const task=appState.tasks.find(t=>t.id===id);
    if(!task || !confirm('删除此任务并从队列移除？后续检查会停止，云端实例仍需自行管理。'))return;
    data={confirmed:true,expectedUpdatedAt:task.updatedAt};
  }
  if(command==='complete') {
    const task=appState.tasks.find(t=>t.id===id);
    if(!task || !confirm('将此任务标记为手动完成，并停止后续监测及核验。已有云端实例仍可能计费；此操作会允许同资源新任务，结果不明时可能重复租用。确认完成？'))return;
    data={confirmed:true,expectedUpdatedAt:task.updatedAt};
  }
  if(command==='cancel'&&!confirm('停止后不再检查。云端已创建的实例和磁盘会保留，仍可能计费，需到 AutoDL 管理。继续停止本地任务？'))return;
  if(command==='recheck'){if(!confirm('将只读重新读取 AutoDL 实例列表。没有新增实例时清除此次提交记录；有新增实例时保留记录，请核对后绑定。继续？'))return;data.confirmed=true;}
  try{const result=await api(`/api/tasks/${id}/${command}`,data);
    toast(command==='attach'?'目标实例已绑定':command==='recheck'?(result.result?.cleared?'核对完成：没有新增实例，已清除此次提交记录':'实例列表有提交前没有的实例 '+(result.result?.extra||[]).map(i=>i.id).slice(0,3).join('、')+'，请核对后绑定'):'任务已更新',command==='recheck'&&!result.result?.cleared);
    await refresh();
  } catch(e) {
    toast(e.message,true);
    if (e.code === 'TASK_CHANGED' || e.code === 'BUSY') await refresh();
  }
}
if (window.desktopStorage) {
  const storageButton = $('#data-storage');
  storageButton.classList.remove('hidden');
  storageButton.addEventListener('click', () => window.desktopStorage.changeDirectory());
}
$$('.nav-item').forEach(button => button.addEventListener('click', () => {
  $$('.nav-item').forEach(item => {
    item.classList.toggle('active', item === button);
    if (item === button) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  $$('.view').forEach(view => view.classList.toggle('hidden',view.id !== button.dataset.view));
  $('#view-title').textContent = button.textContent.trim();
  window.scrollTo({top:0, left:0, behavior:'instant'});
}));
$$('[data-mode]').forEach(button=>button.addEventListener('click',()=>{
  if(currentMode==='create'&&button.dataset.mode==='clone')window.rememberAccountResource?.();
  currentMode=button.dataset.mode;$$('[data-mode]').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-selected',b===button);});
  const selected=$$('input[name=region]:checked').map(n=>n.value);regions(selected);updateForm();
}));
$('#task-form').elements.action.addEventListener('change',updateForm);
$('#task-form').elements.scanScope.addEventListener('change',updateForm);
$('#task-form').elements.gpuModel.addEventListener('change',()=>{keepGpuModel($('#task-form').elements.gpuModel.value);updateGpuSelection();});
$('#regions').addEventListener('change',renderModelCatalog);
$('#sync-gpus').addEventListener('click',()=>void syncGpuCatalog());
$('#task-form').elements.gpuCount.addEventListener('change',updateGpuSelection);
$('#task-form').elements.customGpuModel.addEventListener('input',updateGpuSelection);
$('#add-gpu-candidate').addEventListener('click', () => {
  const row = $('#gpu-candidate-template').content.firstElementChild.cloneNode(true);
  $('#gpu-candidate-list').append(row);
  renderAdditionalModels();
  updateCandidateList();
  row.querySelector('.candidate-model').focus();
});
$('#remove-primary-candidate').addEventListener('click', () => {
  const row = $('.gpu-candidate'), form = $('#task-form');
  if (!row) return;
  const value = row.querySelector('.candidate-model').value;
  keepGpuModel(value, '所选地区当前未列出');
  form.elements.customGpuModel.value = row.querySelector('.candidate-custom').value;
  form.elements.gpuCount.value = row.querySelector('.candidate-count').value;
  form.elements.extraDiskGB.value = row.querySelector('.candidate-disk').value;
  row.remove();
  updateCandidateList();
  updateGpuSelection();
  renderBudget();
});
$('#gpu-candidate-list').addEventListener('change', event => {
  if (!event.target.matches('.candidate-model')) return;
  const row = event.target.closest('.gpu-candidate');
  const custom = event.target.value === CUSTOM_GPU_MODEL;
  row.querySelector('.candidate-custom-field').classList.toggle('hidden', !custom);
  const input = row.querySelector('.candidate-custom');
  input.disabled = !custom;
  input.required = custom;
});
$('#gpu-candidate-list').addEventListener('click', event => {
  const remove = event.target.closest('.candidate-remove');
  if (!remove) return;
  remove.closest('.gpu-candidate').remove();
  updateCandidateList();
  renderBudget();
});
const resourceText = resource => resource.gpuModel + ' × ' + resource.gpuCount + (Number(resource.extraDiskGB) ? ' · 扩容 ' + resource.extraDiskGB + ' GB' : '');
const candidateText = config => (config.candidates || [config]).map(resourceText).join(' / ');
function taskPayload(form=$('#task-form')) {
  const data=Object.fromEntries(new FormData(form));
  delete data.startMode;
  data.gpuModel=selectedGpuModel();data.gpuCount=form.elements.gpuCount.value;delete data.customGpuModel;
  const alternatives = $$('.gpu-candidate', form).map(row => {
    const model = row.querySelector('.candidate-model').value;
    return { gpuModel: model === CUSTOM_GPU_MODEL ? row.querySelector('.candidate-custom').value.trim() : model,
      gpuCount: row.querySelector('.candidate-count').value, extraDiskGB: row.querySelector('.candidate-disk').value };
  });
  if (alternatives.length) data.candidates = [{ gpuModel: data.gpuModel, gpuCount: data.gpuCount, extraDiskGB: data.extraDiskGB }, ...alternatives];
  data.provider='autodl';data.pricePolicy='official';
  data.mode=currentMode;data.regions=$$('input[name=region]:checked').map(n=>n.value);delete data.region;
  data.imagePath=form.elements.imagePath.value.split('/').map(s=>s.trim()).filter(Boolean);
  for(const key of ['paidConsent','copyDataDisk','balanceGuard','includeVouchers']) data[key]=form.elements[key].checked;
  return data;
}
function taskCreationPayload() {
  const data=taskPayload();
  if($('#schedule-enabled').checked)data.scheduledStartAt=startSchedule.timestamp;
  return data;
}
async function submitTask(data) {
  if('scheduledStartAt' in data) {
    if(!data.scheduledStartAt)throw Error('请选择定时启动的时间');
    if(data.scheduledStartAt<=Date.now()) {
      startSchedule.renderPreview();
      throw Error('原定启动时间已过，请重新选择。');
    }
    if(appState.server?.supportsScheduledStart!==true)throw Error('当前后台不支持定时启动，请先重启新版 GPU Lounge。');
  }
  return api('/api/tasks',data);
}
function showTaskConflict(error, data) {
  const identity=value=>String(value||'').toUpperCase().replace(/[\s_-]/g,'');
  const previous=appState.tasks.find(t=>t.config.mode===data.mode
    && (data.mode==='clone'?t.config.sourceId===data.sourceId:identity(t.config.gpuModel)===identity(data.gpuModel))
    && (!['cancelled','expired','completed','found'].includes(t.state)||(t.operation&&t.state!=='completed')));
  const conflict=error.conflict||(previous?{id:previous.id,name:previous.config.name,state:previous.state,
    gpuModel:previous.config.gpuModel,cuda:previous.config.cuda,regions:previous.config.regions,
    lastError:previous.lastError,hasOperation:!!previous.operation,replaceable:false}:null);
  if(!conflict){toast(error.message+'。请查看下方任务列表。',true);return;}
  pendingConflict={data:structuredClone(data),signature:JSON.stringify(data),conflict};
  $('#conflict-old').textContent=conflict.name+' · '+(STATES[conflict.state]||conflict.state)+' · '+conflict.gpuModel+' · '+(conflict.cuda?'CUDA '+conflict.cuda:'CUDA 跟随源实例')+' · '+(conflict.regions||[]).join(' / ');
  $('#conflict-error').textContent=conflict.lastError?'旧任务原因：'+conflict.lastError:conflict.hasOperation?'旧任务已有提交记录。':'旧任务尚未提交。';
  $('#conflict-current').textContent=(data.mode==='clone'?'迁移克隆':'新建实例')+' · '+candidateText(data)+' · '+(data.mode==='clone'?'CUDA 跟随源实例':'CUDA '+data.cuda)+' · '+data.regions.join(' / ')+(data.action==='execute'?'；符合条件后按当前授权自动提交并开机。':'；仅监测库存并通知。');
  if(data.scheduledStartAt)$('#conflict-current').textContent+=' 计划开始 '+scheduleDate.format(data.scheduledStartAt)+'。';
  $('#conflict-help').textContent=!error.conflict?'当前后台仍使用旧版任务接口。请正常停止旧后台，在项目目录运行 npm.cmd start，再刷新页面；当前表单会在关闭此弹窗后保留。'
    :conflict.replaceable?'可以保留当前配置并重建。新配置、源实例及余额校验通过后，旧任务才会停止；原配置和日志继续保留。'
    :conflict.hasOperation?'原任务有一次结果不明的提交。请先到 AutoDL 核对：已创建就在原任务中绑定目标实例；确认没有创建，在原任务中点“重新核对实例列表”清除记录后再新建。停止本地任务不会撤销云端租用，也不会清除提交记录。'
    :'旧任务仍在运行或等待处理。请先查看并暂停原任务，再按当前配置重建。';
  $('#continue-task').hidden=!error.conflict||!Number.isFinite(conflict.updatedAt);
  $('#continue-task').disabled=conflictBusy;
  $('#replace-task').hidden=!conflict.replaceable||!error.conflict;
  $('#replace-task').disabled=conflictBusy;
  if(!$('#task-conflict-dialog').open)$('#task-conflict-dialog').showModal();
}
async function taskCreated(replaced=false) {
  startSchedule.reset();
  toast(replaced?'旧任务已停止，新任务已按当前配置建立':'任务已建立，请保持服务与电脑运行');
  document.querySelector('[data-view=queue]').click();
  await refresh();
}
$('#task-form').addEventListener('submit',async e=>{
  e.preventDefault();const button=$('#submit-task'),data=taskCreationPayload();
  if(!data.gpuModel || data.candidates?.some(c=>!c.gpuModel)){toast(data.candidates?'请为每项候选选择 GPU 型号，或填写其他型号':'请选择 GPU 精确型号，或填写其他型号',true);return;}
  if(!data.regions.length){toast('请至少选择一个地区',true);return;}
  if(appState.browser?.session?.state!=='ready'||!appState.browser.session.browserOpen){
    toast('请先登录 AutoDL 并点击“检查登录状态”，确认会话可用后再开始真实监测。',true);focusLogin();return;
  }
  if(currentMode==='create'&&!window.imageSelectionReady?.()){toast('请同步官方镜像，并完成框架、版本、Python 和 CUDA 的四级选择',true);return;}
  button.disabled=true;try{await submitTask(data);await taskCreated();}catch(error){if(error.code==='DUPLICATE')showTaskConflict(error,data);else toast(error.message,true);}finally{button.disabled=false;}
});
document.addEventListener('click',e=>{const detail=e.target.closest('[data-detail]');if(detail){openDetail(detail.dataset.detail);return;}const command=e.target.closest('[data-command]');if(command)void perform(command.dataset.command,command.dataset.id);});
$('#close-dialog').addEventListener('click',()=>{$('#task-dialog').close();detailId=null;});
$('#conflict-close').addEventListener('click',()=>{if(!conflictBusy)$('#task-conflict-dialog').close();});
$('#task-conflict-dialog').addEventListener('cancel',event=>{if(conflictBusy)event.preventDefault();});
$('#task-conflict-dialog').addEventListener('close',()=>{pendingConflict=null;});
$('#conflict-view').addEventListener('click',async()=>{
  if(conflictBusy||!pendingConflict)return;
  const id=pendingConflict.conflict.id;$('#task-conflict-dialog').close();await refresh();
  if(!appState.tasks.some(t=>t.id===id)){toast('原任务状态已变化，请刷新后查看',true);return;}
  openDetail(id);
});
$('#replace-task').addEventListener('click',async()=>{
  if(conflictBusy||!pendingConflict?.conflict.replaceable)return;
  const pending=pendingConflict;
  if(JSON.stringify(taskCreationPayload())!==pending.signature){$('#task-conflict-dialog').close();toast('配置已变化，请按当前配置重新提交',true);return;}
  conflictBusy=true;$('#replace-task').disabled=true;$('#conflict-close').disabled=true;$('#conflict-view').disabled=true;
  try{
    await submitTask({...pending.data,replaceTaskId:pending.conflict.id});
    $('#task-conflict-dialog').close();await taskCreated(true);
  }catch(error){
    if(error.code==='DUPLICATE')showTaskConflict(error,pending.data);
    else {$('#conflict-help').textContent='未能确认重建成功：'+error.message+'。请查看最新任务状态后再操作。';toast(error.message,true);}
    await refresh();
  }finally{conflictBusy=false;$('#replace-task').disabled=false;$('#conflict-close').disabled=false;$('#conflict-view').disabled=false;}
});
$('#open-browser').addEventListener('click',()=>void browserCommand('open'));
$('#check-browser').addEventListener('click',()=>void browserCommand('check'));
$('#logout-browser').addEventListener('click',()=>{$('#logout-clear-credentials').checked=false;$('#logout-dialog').showModal();});
$('#logout-cancel').addEventListener('click',()=>$('#logout-dialog').close());
$('#confirm-logout').addEventListener('click',async()=>{const button=$('#confirm-logout');button.disabled=true;try{await browserCommand('logout',{clearCredentials:$('#logout-clear-credentials').checked});}finally{button.disabled=false;}});
$('#settings-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.target,data=Object.fromEntries(new FormData(form));data.rememberCredentials=form.elements.rememberCredentials.checked;data.webhookEnabled=form.elements.webhookEnabled.checked;data.wechatEnabled=form.elements.wechatEnabled.checked;try{const result=await api('/api/notifications/settings',data);initialSettings=false;toast(result.message);await refresh();}catch(error){toast(error.message,true);}});
$('#desktop-notify').addEventListener('click',async()=>{if(!window.macDesktop && !('Notification' in window)){toast('当前浏览器不支持桌面通知，请配置微信或 Webhook',true);return;}const result=window.macDesktop ? await window.macDesktop.requestNotifications() : await Notification.requestPermission();toast(result==='granted'?'桌面提醒已开启，请保持本页面打开':'未启用桌面通知，站内消息仍会保留');});
function tickClock(){startSchedule.renderPreview(new Date());}
regions();updateForm();renderBrowser();tickClock();void refresh();setInterval(()=>void refresh({background:true}),2000);setInterval(tickClock,30000);

$('#go-account').addEventListener('click',focusLogin);

$('#task-form').addEventListener('invalid', event => {
  if (event.target.closest('#advanced-settings')) $('#advanced-settings').open = true;
}, true);

document.querySelector('[data-view=queue]').addEventListener('click', event => {
  renderTasks();
  // 创建任务后程序也会切到队列，只有用户主动打开才算已读。
  if (event.isTrusted) window.desktopTasks?.opened();
});

$('#continue-task').addEventListener('click',async()=>{
  if(conflictBusy||!pendingConflict)return;
  const pending=pendingConflict;
  if(JSON.stringify(taskCreationPayload())!==pending.signature){$('#task-conflict-dialog').close();toast('配置已变化，请按当前配置重新提交',true);return;}
  if(!confirm('继续会把原任务标记为手动完成，并跳过该任务的重复创建检查。原提交记录保留。新任务可能再次租用 GPU 并产生额外费用，确认继续？'))return;
  conflictBusy=true;
  for(const id of ['continue-task','replace-task','conflict-close','conflict-view'])$('#'+id).disabled=true;
  try {
    await submitTask({...pending.data,completeTaskId:pending.conflict.id,confirmed:true,expectedUpdatedAt:pending.conflict.updatedAt});
    $('#task-conflict-dialog').close();
    await taskCreated();
  } catch(error) {
    if(error.code==='DUPLICATE')showTaskConflict(error,pending.data);
    else {$('#conflict-help').textContent=error.message;toast(error.message,true);}
    await refresh();
  } finally {
    conflictBusy=false;
    for(const id of ['continue-task','replace-task','conflict-close','conflict-view'])$('#'+id).disabled=false;
  }
});
