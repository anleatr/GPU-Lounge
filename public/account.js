'use strict';
let accountBusy = null, walletBusy = false, instanceSignature = null, sourceLocked = false, manualResource = null, appliedSource = null;
let pricingSnapshot = null, pricingFormSignature = null, pricingError = '', pricingRevision = 0, walletSettingsLoaded = false;
function currentPricingSignature() {
  const c=taskPayload();
  return JSON.stringify([c.provider,c.mode,c.gpuModel,c.gpuCount,c.regions,c.cuda,c.sourceId,c.imagePath,c.copyDataDisk,c.extraDiskGB]);
}
function clearPricing() { pricingSnapshot=null;pricingFormSignature=null;pricingError='';pricingRevision++;renderPricing(); }
function currentQuote() {
  return pricingSnapshot?.quote && pricingFormSignature===currentPricingSignature() && Date.now()-pricingSnapshot.checkedAt<=60000 ? pricingSnapshot.quote : null;
}
function pricingWaitMessage(snapshot) {
  const availability=snapshot?.availability;
  if(availability?.status==='no_stock'||(!snapshot?.available&&snapshot?.listed?.length))
    return '已读到匹配主机的单卡价，但暂无满足所选数量等条件的空闲 GPU。可先启用监测；找到资源后读取完整报价，自动执行任务再按设置检查余额并提交。';
  if(availability?.status==='no_match') {
    const reasons=(availability.reasons||[]).map(item=>item.reason+'（'+item.count+' 台）').join('、');
    return '已读取 '+availability.scannedHosts+' 台主机，暂无符合全部条件的资源'+(reasons?'：'+reasons:'')+'。可先启用监测，程序会保持当前条件。';
  }
  if(availability?.status==='empty')return '当前页面未读到主机，请核对专用浏览器是否已加载完成、地区筛选是否正确。未取得完整报价。';
  return '暂未取得完整配置报价；单卡价格只覆盖已读取的匹配主机。可先启用监测，找到资源后读取完整报价并核对余额。';
}
function renderPricing() {
  const signature=currentPricingSignature();
  if(pricingFormSignature && signature!==pricingFormSignature){pricingSnapshot=null;pricingFormSignature=null;pricingError='';pricingRevision++;}
  const snapshot=pricingSnapshot,quote=currentQuote(),expired=!!snapshot&&Date.now()-snapshot.checkedAt>60000;
  let unit=quote?money(quote.unitHourly):'—';
  if(snapshot&&!expired&&!quote&&snapshot.listed?.length){const prices=snapshot.listed.map(h=>h.price).filter(Number.isFinite);if(prices.length)unit=money(Math.min(...prices))+(Math.max(...prices)>Math.min(...prices)?'～'+money(Math.max(...prices)):'');}
  // 只突出单卡每小时；读到完整配置报价后，下方一行再写配置总价（多卡时注明卡数）与磁盘日费。
  $('#price-unit').textContent=unit;$('#price-hourly').textContent=money(quote?.hourly);$('#price-storage').textContent=money(quote?.storageDaily);
  $('#price-cards').textContent=quote&&quote.gpuCount>1?'（'+quote.gpuCount+' 卡）':'';$('#price-detail').hidden=!quote;
  $('#price-status').textContent=accountBusy==='pricing'?(appState.browser?.workingTaskId?'正在等待本轮监测结束后读取报价…':'正在读取报价…'):pricingError?'读取失败：'+pricingError:expired?'报价已过期，请重新读取。':quote?'已读取 '+quote.region+' 报价。':snapshot?pricingWaitMessage(snapshot):'选择配置后查询报价。';
  $('#price-source').textContent=snapshot?snapshot.source+' · '+time(snapshot.checkedAt,true):'尚未读取';
  $('#price-status').hidden = !pricingError && !expired && (!snapshot || !!quote) && accountBusy !== 'pricing';
  $('#price-unit').title = $('#price-source').textContent;
  const button=$('#refresh-pricing');
  button.disabled=accountPageBusy()||!accountReady();
  button.textContent=accountBusy==='pricing'?'读取中…':$('.gpu-candidate')?'读取第 1 项官方报价':'读取 AutoDL 官方报价';
}
const money = n => Number.isFinite(n) ? '¥' + n.toFixed(3) : '—';
function accountReady() { return appState.browser?.session?.state === 'ready' && appState.browser.session.browserOpen; }
function accountPageBusy() {
  return !!accountBusy || !!browserAction || (appState.browser?.busy && !appState.browser.workingTaskId);
}
function pickedSource() { return appState.autodlInstances?.instances?.find(i => i.id === $('#task-form').elements.sourceId.value); }
function rememberAccountResource() {
  const form=$('#task-form');
  if(!sourceLocked)manualResource={model:form.elements.gpuModel.value,custom:form.elements.customGpuModel.value,count:form.elements.gpuCount.value,regions:$$('input[name=region]:checked').map(n=>n.value)};
}
function updateAccountForm() {
  const form=$('#task-form'),locked=currentMode==='clone';
  if(locked&&!sourceLocked&&!manualResource) rememberAccountResource();
  if(!locked&&sourceLocked&&manualResource) {
    form.elements.customGpuModel.value=manualResource.custom;form.elements.gpuCount.value=manualResource.count;
    // 先恢复地区，再按新地区的型号列表恢复原来的型号选择。
    regions(manualResource.regions);keepGpuModel(manualResource.model,'所选地区当前未列出');updateGpuSelection();manualResource=null;
  }
  if(!locked)appliedSource=null;
  sourceLocked=locked;
  const source=locked?pickedSource():null;
  if(source&&source.cloneable&&!appState.autodlInstances?.error&&accountReady()) {
    // 克隆只能在源实例所在地区，地区锁定。GPU 型号和数量在选中源实例时带入源实例的规格，之后可以改成其他型号或数量。
    // 地区按钮已是源实例所在地区时不重建（每2秒刷新一次，重建会让按钮失去焦点）。
    if(checkedRegions().join('|')!==source.region||$('#regions input')?.type!=='radio')regions([source.region]);
    if(appliedSource!==source.id){keepGpuModel(source.gpuModel,'源实例型号');form.elements.gpuCount.value=String(source.gpuCount);appliedSource=source.id;}
    updateGpuSelection();
  }
  // 克隆只锁地区；源实例本身只被读取，程序不会改动它。
  form.elements.gpuModel.disabled=false;form.elements.gpuCount.disabled=false;
  form.elements.customGpuModel.disabled=form.elements.gpuModel.value!==CUSTOM_GPU_MODEL;
  form.elements.customGpuModel.required=form.elements.gpuModel.value===CUSTOM_GPU_MODEL;
  $$('input[name=region]').forEach(n=>n.disabled=locked);
  form.elements.sourceId.disabled=!locked;form.elements.sourceId.required=locked;
  form.elements.copyDataDisk.closest('label').title = form.elements.copyDataDisk.checked
    ? '目标数据盘扩容至少等于源实例。' : '仅复制系统盘。';
  renderBudget();
}
function renderBudget() {
  renderPricing();
  const f=$('#task-form'),wallet=appState.wallet||{},s=wallet.snapshot,quote=currentQuote();
  const hours=Number(f.elements.expectedHours.value),reserve=Number(f.elements.balanceReserve.value),node=$('#budget-status');
  node.classList.remove('error');
  node.hidden = !f.elements.balanceGuard.checked || (!!wallet.configured && !quote && !wallet.lastError);
  if(!f.elements.balanceGuard.checked){node.textContent='此任务未启用余额保护，按提交时的官方报价执行。';return;}
  if(!Number.isFinite(hours)||hours<=0||!Number.isFinite(reserve)||reserve<0){node.textContent='请填写有效的预计运行时长和保留余额。';return;}
  if(!quote){
    node.textContent=!wallet.configured?'自动执行任务已启用余额保护，请先连接余额 Token，或主动关闭余额保护。暂无完整报价时，连接后仍可先开始监测。':'暂无完整配置报价，暂不能预检所需预算。仍可先启用监测；找到资源后按完整官方报价检查余额，余额不足时不会提交。';
    return;
  }
  const required=Math.ceil((quote.hourly*hours+quote.storageDaily*Math.max(1,Math.ceil(hours/24))+reserve)*1000-1e-8)/1000;
  const available=s?s.balance+(f.elements.includeVouchers.checked?s.vouchers:0):null;
  if(!wallet.configured){node.textContent='按当前报价估算需 '+money(required)+'。请连接开发者 Token，或主动关闭余额保护。';return;}
  if(!s||wallet.stale||wallet.lastError){node.textContent='按当前报价估算需 '+money(required)+'。余额未知、已过期或查询失败，请刷新。';return;}
  node.classList.toggle('error',available<required);
  node.textContent='按当前报价估算需 '+money(required)+'，可用 '+money(available)+'（'+(f.elements.includeVouchers.checked?'含':'不含')+'代金券）：'+(available>=required?'当前估算充足':'余额不足')+'。提交前重查，不预留资金，也不自动关机。';
}
function renderAccount() {
  const sync=appState.autodlInstances||{instances:[],checkedAt:null},rows=sync.instances||[],select=$('#task-form').elements.sourceId;
  const canReadSsh=accountReady()&&!sync.error&&accountBusy!=='instances'&&!browserAction;
  const signature=JSON.stringify([rows,!!sync.checkedAt,sync.error,accountReady(),canReadSsh,appState.browser?.session?.accountName,appState.browser?.session?.readySince]);
  if(signature!==instanceSignature) {
    instanceSignature=signature;const selected=select.value;
    const placeholder=new Option(sync.checkedAt?'请选择已关机的源实例':'请先同步 AutoDL 实例','');placeholder.disabled=true;
    const options=rows.map(i=>{const option=new Option(i.id+' · '+(i.region||'地区未知')+' · '+(i.gpuModel||'型号未知')+' × '+(i.gpuCount??'?')+' · '+i.status,i.id);option.disabled=!i.cloneable||!!sync.error||!accountReady();return option;});
    select.replaceChildren(placeholder,...options);
    // A failed background refresh leaves the last known choice visible but unusable until verified.
    select.value=accountReady() && rows.some(row=>row.id===selected && row.cloneable) ? selected : '';
    select.setCustomValidity(sync.error && select.value ? '实例同步失败，请同步后再创建克隆任务' : '');
    $('#account-instances').innerHTML=rows.length?rows.map(i=>{
      const ssh=i.sshAvailable===true&&canReadSsh
        ? '<div class="instance-ssh"><button type="button" class="button small" data-instance-ssh="'+esc(i.id)+'">获取 SSH 指令</button></div>' : '';
      const gpu=esc(i.gpuModel||'型号待核对')+' × '+esc(i.gpuCount??'?');
      const identity=i.name?'<strong>'+esc(i.name)+'</strong><span>'+gpu+'</span>':'<strong>'+gpu+'</strong>';
      const disabled = !i.cloneable || !!sync.error || !accountReady();
      const statusClass = i.status?.startsWith('运行中') ? 'running' : i.status === '已关机' ? 'stopped' : 'pending';
      return `<article class="instance-row">
        <div class="instance-name">${identity}</div>
        <span class="instance-state ${statusClass}" title="${esc(i.reason)}">${esc(i.region||'地区待核对')} · ${esc(i.status)}</span>
        <code class="instance-id">${esc(i.id)}</code>
        <div class="instance-actions">${ssh}
          <button type="button" class="button small" data-source="${esc(i.id)}" title="${esc(i.reason)}"${disabled?' disabled':''}>用作克隆源</button>
        </div>
      </article>`;
    }).join('') : sync.checkedAt ? '<div class="empty">暂无实例</div>' : '';
  }
  const status = $('#instances-status');
  status.classList.toggle('error', !!sync.error);
  status.textContent = sync.error ? '同步失败：'+sync.error : sync.checkedAt ? String(rows.length) : '';
  $('#sync-instances').title = sync.checkedAt ? '最近同步 '+time(sync.checkedAt,true) : '同步实例';
  $('#sync-instances').disabled=accountPageBusy()||!accountReady();
  $('#sync-instances').textContent=accountBusy==='instances'?'正在同步…':'同步实例';
  const wallet=appState.wallet||{},s=wallet.snapshot;
  $('#wallet-balance').textContent=money(s?.balance);$('#wallet-vouchers').textContent=money(s?.vouchers);
  $('#wallet-status').textContent=wallet.lastError?'余额查询失败：'+wallet.lastError:s?'最近查询 '+time(s.checkedAt,true)+(Date.now()-s.checkedAt>=WALLET_REFRESH_MS?' · 待更新':''):wallet.configured?'余额尚未查询':'余额 Token 未配置';
  $('#refresh-wallet').title = $('#wallet-status').textContent;
  $('#wallet-status').hidden = !wallet.lastError && !(s && Date.now()-s.checkedAt >= WALLET_REFRESH_MS);
  const wf=$('#wallet-form'),storage=appState.credentialStorage;
  if(appState.wallet&&!walletSettingsLoaded){wf.elements.rememberToken.checked=!!wallet.rememberToken;walletSettingsLoaded=true;}
  wf.elements.token.required=!wallet.configured;
  wf.elements.token.placeholder=wallet.configured?'已配置，留空保留；填写可替换':'从 AutoDL 控制台 · 设置获取';
  $('#wallet-toggle').title = wallet.configured ? (wallet.rememberToken ? 'Token 已保存' : 'Token 仅本次有效') : '未配置余额 Token';
  $('#wallet-key-status').textContent=(wallet.configured?(wallet.rememberToken?'已保存':'本次有效'):'未配置');
  if(storage){for(const form of [wf,$('#settings-form')]){const field=form.elements.rememberToken||form.elements.rememberCredentials;field.disabled=!storage.available;if(!storage.available)field.checked=false;}}
  $('#refresh-wallet').disabled=walletBusy||!wallet.configured;$('#clear-wallet').disabled=walletBusy||!wallet.configured;
  $('#check-budget').disabled=walletBusy||!wallet.configured||!currentQuote();
  $('#check-budget').title=!wallet.configured?'请先连接余额 Token':!currentQuote()?'暂无完整报价，可先启用监测；找到资源后自动核对余额':'';
  $('#wallet-form button[type=submit]').disabled=walletBusy;
  updateAccountForm();
}
async function accountCommand(action,work) {
  const usesWallet=action==='wallet'||action==='budget';
  if(usesWallet ? walletBusy : accountBusy)return;
  if(usesWallet)walletBusy=true;else accountBusy=action;
  renderAccount();
  try{await work();}catch(error){toast(error.message,true);}
  finally{
    if(usesWallet)walletBusy=false;else accountBusy=null;
    renderAccount();await refresh();
  }
}
async function syncAccountInstances({ silent = false } = {}) {
  await accountCommand('instances', async () => {
    const result = await api('/api/autodl/instances', {});
    appState.autodlInstances = result;
    renderAccount();
    if (!silent) toast('已同步 ' + result.instances.length + ' 个 AutoDL 实例');
  });
}
$('#sync-instances').addEventListener('click',()=>void syncAccountInstances());
$('#task-form').elements.sourceId.addEventListener('change',updateAccountForm);
$('#task-form').addEventListener('input',renderBudget);
$('#task-form').addEventListener('change',updateAccountForm);
$('#refresh-pricing').addEventListener('click',()=>void accountCommand('pricing',async()=>{
  const payload=taskPayload(),signature=currentPricingSignature(),revision=pricingRevision;pricingError='';
  delete payload.candidates; // 手动报价预览对应第一项候选，实际提交会按命中项重新报价。
  try {
    const result=await api('/api/pricing/preview',payload);
    if(signature!==currentPricingSignature()||revision!==pricingRevision){toast('配置已变化，请按新配置重新读取报价');return;}
    pricingSnapshot=result;pricingFormSignature=signature;renderBudget();
    toast(result.quote?'已读取 AutoDL 当前配置报价':result.availability?.status==='no_stock'||(!result.available&&result.listed?.length)?'当前暂无符合条件的空闲卡，可先启用监测':'未取得完整报价，请查看报价区域的具体原因');
  } catch(error){pricingSnapshot=null;pricingFormSignature=null;pricingError=error.message;throw error;}
}));
$('#wallet-toggle').addEventListener('click', event => {
  const form = $('#wallet-form');
  form.hidden = !form.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!form.hidden));
});
$('#wallet-form').addEventListener('submit',e=>{e.preventDefault();const f=e.target,value=f.elements.token.value,rememberToken=f.elements.rememberToken.checked;f.elements.token.value='';void accountCommand('wallet',async()=>{const result=await api('/api/wallet/token',{token:value,rememberToken});appState.wallet=result.wallet;walletSettingsLoaded=false;toast(rememberToken?'Token 已加密记住，余额已同步':'余额已同步；Token 仅在本次服务中使用');});});
$('#refresh-wallet').addEventListener('click',()=>void accountCommand('wallet',async()=>{const result=await api('/api/wallet/refresh',{});appState.wallet=result.wallet;toast('余额已更新');}));
$('#clear-wallet').addEventListener('click',()=>void accountCommand('wallet',async()=>{const result=await api('/api/wallet/clear-token',{});appState.wallet=result.wallet;walletSettingsLoaded=false;$('#wallet-form').elements.token.value='';toast('余额 Token 已从内存及保存配置中清除');}));
$('#check-budget').addEventListener('click',()=>void accountCommand('budget',async()=>{const payload=taskPayload();delete payload.candidates;const result=await api('/api/wallet/preflight',payload);appState.wallet=result.wallet;toast($('.gpu-candidate')?'第 1 项候选的余额预检通过，提交前还会按命中项重新核对':'当前余额通过按官方报价的预检，提交前还会重新核对');}));
function resetAccountState(){
  walletSettingsLoaded=false;instanceSignature=null;
  appState.autodlInstances={instances:[],checkedAt:null};
  $('#account-instances').replaceChildren();
  $('#wallet-form').reset();clearPricing();
}
$('#account-instances').addEventListener('click',async event=>{
  const button=event.target.closest('[data-instance-ssh]');
  if(!button||button.disabled||!accountReady()||browserAction)return;
  const container=button.closest('.instance-ssh');
  const code=container.querySelector('code');
  if(!code) {
    const instanceId=button.dataset.instanceSsh;
    button.disabled=true;button.textContent='正在读取…';
    try {
      const result=await api('/api/autodl/instance-ssh',{instanceId});
      if(!button.isConnected||!accountReady()||browserAction)return;
      if(result.instanceId!==instanceId||!result.sshCommand)throw Error('未读到此实例的 SSH 指令，请重新同步实例');
      const command=document.createElement('code');
      command.textContent=result.sshCommand;
      container.prepend(command);
      button.textContent='复制 SSH 指令';
    } catch(error) {
      if(button.isConnected)toast(error.message,true);
    } finally {
      button.disabled=false;
      if(!container.querySelector('code'))button.textContent='获取 SSH 指令';
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(code.textContent);
    toast('已复制 SSH 指令');
  } catch {
    if(!code.isConnected)return;
    const range=document.createRange();range.selectNodeContents(code);
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    toast('SSH 指令已选中，请按 Ctrl+C 复制');
  }
});
$('#account-instances').addEventListener('click',e=>{const button=e.target.closest('[data-source]');if(!button||button.disabled)return;const f=$('#task-form');document.querySelector('[data-view=dashboard]').click();document.querySelector('[data-mode=clone]').click();f.elements.sourceId.value=button.dataset.source;updateAccountForm();$('#live-source-fields').scrollIntoView({block:'center',behavior:'smooth'});});
window.addEventListener('appstatechange',renderAccount);
renderAccount();

let instanceAutoFor = null;
window.addEventListener('appstatechange', () => {
  const since = appState.browser?.session?.readySince;
  if (!accountReady() || !since || accountBusy || browserAction || appState.browser?.busy || gpuSyncing || instanceAutoFor === since) return;
  instanceAutoFor = since;
  if (!(appState.autodlInstances?.checkedAt >= since)) void syncAccountInstances({ silent: true });
});


const WALLET_REFRESH_MS = 10 * 60 * 1000;
let walletNextRefreshAt = 0;
window.addEventListener('appstatechange', () => {
  const wallet = appState.wallet;
  if (!wallet?.configured) { walletNextRefreshAt = 0; return; }
  if (wallet.snapshot && !wallet.lastError)
    walletNextRefreshAt = Math.max(walletNextRefreshAt, wallet.snapshot.checkedAt + WALLET_REFRESH_MS);
  if (Date.now() < walletNextRefreshAt || walletBusy || wallet.status === 'refreshing') return;
  walletNextRefreshAt = Date.now() + WALLET_REFRESH_MS;
  void accountCommand('wallet', async () => {
    const result = await api('/api/wallet/refresh', {});
    appState.wallet = result.wallet;
  });
});
