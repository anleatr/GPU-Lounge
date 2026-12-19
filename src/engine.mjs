import { taskResources, submittedResource } from './config.mjs';
import { randomUUID } from 'node:crypto';
import { AppError, messageOf, redact, fail } from './errors.mjs';
import { selectCandidate, verifyQuote, assessInstance, gpuKey } from './matching.mjs';
import { minimumBudget, availableMilli } from './wallet.mjs';
import { coolHost, isCooled, cooldownNote, carryRejections } from './host-cooldown.mjs';
const ACTIVE = new Set(['queued', 'watching', 'preparing', 'submitting', 'verifying']);
const withResource = (task, resource) => Object.assign(Object.create(task), { config: { ...task.config, ...resource } });
const stopped = t => ['paused', 'cancelled'].includes(t.state);
// 点击前余额结果最多可沿用的时长；发现候选时已并行刷新，正常情况下不再额外请求。
const BALANCE_CLICK_MAX_AGE = 15000;
// 人工要求重新核对点击结果前，距点击至少经过的时间。
const RECHECK_MIN_AGE = 2 * 60000;
// 点击结果核对从实际点击时算起（意图落盘到点击之间可能有余额刷新、源实例复核等十几秒）；旧记录没有点击时间时用意图时间。
const clickTime = op => op?.clickedAt || op?.at;
// 已提交任务等待运行/复制完成的 30 分钟从点击算起；用户恢复任务时重新计时。
const verifySince = t => t.verifySince || clickTime(t.operation);
const VERIFY_TIMEOUT = 30 * 60000;
// AutoDL 下单页：租用多卡实例时钱包余额需大于 10 元（单位：千分之一元）。
const MULTI_CARD_MIN_MILLI = 10001;
export class Engine {
  constructor(store, adapters, notifier, { clock = () => Date.now(), random = Math.random, wallet = null } = {}) {
    this.wallet = wallet; this.store = store; this.adapters = adapters; this.notifier = notifier; this.clock = clock; this.random = random;
    this.busy = false; this.waitingBrowserRequests = 0; this.workingTask = null; this.timer = null; this.stopping = false;
    // 适配器对账时排除别的任务已绑定的实例，避免把别的任务新建的实例当成本任务的。
    for (const adapter of Object.values(adapters || {})) if (adapter && typeof adapter === 'object') adapter.claimedIds = t => this.claimedIds(t);
    this.recover();
  }
  claimedIds(t) {
    return new Set(this.store.tasks().filter(o => o.id !== t.id).map(o => o.operation?.receipt?.instanceId).filter(Boolean));
  }
  // 另一个任务（同型号、同卡数、地区有重叠）有尚未绑定实例的提交时，本任务不提交：两边同时等结果时分不清新实例属于谁。
  pendingOverlap(t) {
    return this.store.tasks().find(o => o.id !== t.id && o.config.provider === 'autodl' && !o.manualCompletion && o.operation && !o.operation.receipt?.instanceId
      && gpuKey(submittedResource(o).gpuModel) === gpuKey(t.config.gpuModel) && submittedResource(o).gpuCount === t.config.gpuCount
      && o.config.regions.some(r => t.config.regions.includes(r))) || null;
  }
  // 此前有被拒绝或确认未创建的点击之后，另一台主机出现了与任务相符的新实例：可能多租了一台，提醒一次。
  notePossibleDuplicates(t, ids) {
    const fresh = (Array.isArray(ids) ? ids : []).filter(id => !(t.duplicateSuspectIds || []).includes(id));
    if (!fresh.length) return;
    this.store.patch(t, { duplicateSuspectIds: [...(t.duplicateSuspectIds || []), ...fresh].slice(-10) });
    const message = '此前有一次点击被平台拒绝或确认未创建，之后实例列表又出现了与本任务相符的新实例 ' + fresh.slice(0, 3).join('、')
      + '，可能是平台延迟创建，等于多租了一台。请到 AutoDL 核对，不需要的实例请自行释放（本程序不会释放实例）';
    this.store.log(t, 'warn', message); this.alert(t, 'possible-duplicate', message);
  }
  recover() {
    for (const t of this.store.tasks()) {
      if (t.config.provider!=='autodl' || t.manualCompletion || t.deletedAt) continue;
      // 只落盘了操作意图、还没进入点击：不论任务此时是暂停、已停止还是进行中，都清除这条记录（适配器必须在 mark 之后才点击）。
      // 否则暂停后进程被强行结束，这条意图会永久挡住恢复、重新核对和同型号/同源的新任务。
      if (t.operation?.stage === 'intent') {
        this.store.patch(t, { state: ACTIVE.has(t.state) ? 'paused' : t.state, operation: null });
        this.store.log(t, 'warn', ACTIVE.has(t.state) ? '服务重启：此前尚未进入提交点击，任务已暂停，可恢复重新检查' : '服务重启：清除了尚未进入点击的操作意图（没有点击付费按钮）');
        continue;
      }
      // 旧版只保存了缺型号的错误正文，且会把任务停在 attention。
      if (t.state === 'attention' && !t.operation && t.deadlineAt > this.clock() &&
          /^(?:当前地区的 GPU 型号筛选中没有“|所选地区（.+）的 GPU 型号筛选中都没有“)/.test(t.lastError || '')) {
        this.store.patch(t, { state: 'watching', nextCheckAt: this.clock(), lastError: null, errors: 0, retryStreak: 0 });
        this.store.log(t, 'info', '已恢复因 GPU 型号暂时缺失而停住的检查');
      }
      const known = t.operation?.receipt?.instanceId;
      // 老版本可能已经确认实例，仍在等开机、复制或超时。保留用户主动暂停、取消的状态。
      const copyWait = t.state === 'attention' && t.result?.id === known &&
        t.result?.gpuVerified && !t.result.failed && !t.result.copyFailed;
      if (known && (!t.result || t.result.id === known) && (ACTIVE.has(t.state) || copyWait)) {
        this.finishCreation(t, t.result);
        continue;
      }
      if (!ACTIVE.has(t.state)) continue;
      if (t.operation) {
        const unclear = t.operation.stage === 'click_started';
        const accepted = t.operation.stage === 'accepted' && t.operation.receipt?.acceptedAt;
        this.store.patch(t, { state: accepted || unclear ? 'verifying' : 'reconciling',
          nextCheckAt: unclear ? clickTime(t.operation) + RECHECK_MIN_AGE : this.clock() });
        this.store.log(t, 'warn', accepted
          ? '服务重启：仅确认已受理请求的目标实例，不会重新创建'
          : unclear ? '服务重启：保留点击结果不明的提交记录，将在点击约2分钟后自动核对实例列表，绝不重复创建'
          : '服务重启：保留提交记录，需先核对目标实例，绝不重复创建');
        if (!accepted && !unclear) this.alert(t, 'restart-reconcile', '服务重启，检测到先前的提交记录，请核对或绑定目标实例');
      } else if (t.state !== 'queued' || t.config.scheduledStartAt == null) {
        // 定时任务首次检查前沿用已保存的 nextCheckAt，重启不会提前启动或重算监测时长。
        this.store.patch(t, { state: 'watching', nextCheckAt: this.clock() });
      }
    }
  }
  hasUpdateBlocker() {
    return this.busy || this.stopping || this.waitingBrowserRequests > 0 ||
      this.store.tasks().some(task => !task.deletedAt && (ACTIVE.has(task.state) || task.state === 'reconciling'));
  }
  start() { if (!this.timer) this.timer = setInterval(() => this.tick().catch(e => console.error(redact(messageOf(e)))), 500); }
  async stop() { this.stopping = true; clearInterval(this.timer); this.timer = null;
    while (this.busy) await new Promise(resolve => setTimeout(resolve, 50)); }
  alert(t, event, message) { this.store.enqueueNotification(t, event, message); }
  // 首页优先任务：到期才完整翻页；没有扫描策略的旧任务保持每轮完整翻页。
  scanScope(t, lastFullScanAt = t.lastFullScanAt) {
    if (t.config.scanScope !== 'first-page') return 'full';
    return Number.isFinite(lastFullScanAt) && this.clock() - lastFullScanAt < t.config.fullScanSeconds * 1000 ? 'first-page' : 'full';
  }
  // 正常轮次从上一轮开始时计时：一轮本身超过间隔时下一轮立即开始。出错时从现在起按次数退避。
  schedule(t, { error = false, from = null } = {}) {
    const base = t.config.pollSeconds * 1000;
    const delay = Math.round((error ? Math.min(300000, base * 2 ** Math.min(t.errors, 4)) : base) * (1 + this.random() * 0.12));
    this.store.patch(t, { nextCheckAt: !error && Number.isFinite(from) ? Math.max(this.clock(), from + delay) : this.clock() + delay });
  }
  // 余额预检（不付费）：按页面单卡价估算预计时长的费用下限，余额确定不够时提醒一次并跳过本次准备，继续监测；充值后自动恢复。
  // 没有发现候选时最多每5分钟查一次余额；发现候选时不额外等待，只在此前提示过不足时重新查询，以便充值后立即提交。
  async lowBalance(t, hosts, host, config = t.config) {
    if (config.action !== 'execute' || !config.balanceGuard || typeof this.wallet?.recentBalance !== 'function') return false;
    // 没有连接余额 Token：监测时就提醒一次，不要等找到空闲 GPU 才在付费前停下；连接后自动恢复。
    if (this.wallet.publicState?.().configured === false) {
      if (!t.balanceLow) {
        const message = '余额保护已开启，但没有连接 AutoDL 开发者 Token：找到空闲 GPU 也不会提交。请在“账户余额”中连接 Token，或关闭此任务的余额保护；程序继续监测，连接后自动恢复';
        this.store.log(t, 'warn', message); this.alert(t, 'balance-low', message);
        this.store.patch(t, { balanceLow: { at: this.clock(), message, kind: 'token' } });
      }
      return !!host;
    }
    if (t.balanceLow?.kind === 'token') { this.store.patch(t, { balanceLow: null }); this.store.log(t, 'info', '余额 Token 已连接，恢复自动提交'); }
    const prices = (host ? [host] : hosts.filter(h => gpuKey(h.gpuModel) === gpuKey(config.gpuModel) && config.regions.includes(h.region)))
      .map(h => h.price).filter(price => Number.isFinite(price) && price > 0);
    const price = prices.length ? Math.min(...prices) : null, need = price && minimumBudget(config, price);
    if (!need) return false;
    let snapshot;
    // 余额不足提醒后：找到空闲 GPU 时重新查询（充值后马上能提交）；没有候选时最多每5分钟查一次。
    try { snapshot = host && !t.balanceLow ? this.wallet.snapshot : await this.wallet.recentBalance(host ? 0 : 300000); } catch { return false; }
    if (!snapshot) return false;
    const available = availableMilli(snapshot, config);
    // AutoDL 下单页的规则：租多卡时钱包余额（不含代金券）需大于 10 元，否则弹出“余额不足”（2026-10-30 读取其公开前端代码）。
    const multiCardShort = config.gpuCount > 1 && Math.round((snapshot.balance || 0) * 1000) < MULTI_CARD_MIN_MILLI;
    if (available >= need.requiredMilli && !multiCardShort) {
      if (t.balanceLow) { this.store.patch(t, { balanceLow: null }); this.store.log(t, 'info', '余额已足够，恢复自动提交'); }
      return false;
    }
    const message = multiCardShort && available >= need.requiredMilli
      ? `钱包余额 ¥${(snapshot.balance || 0).toFixed(2)}：AutoDL 规定租用多卡实例时钱包余额需大于 10 元（代金券不计），找到空闲 GPU 也无法提交，请先充值。程序继续监测，充值后自动恢复`
      : `可用余额 ¥${(available / 1000).toFixed(2)}，不足页面单卡价 ¥${price}/时 × ${config.gpuCount} 卡 × ${need.hours} 小时${config.balanceReserve ? ' + 保留余额' : ''} ≈ ¥${need.required.toFixed(2)}；找到空闲 GPU 也无法提交，请先充值。程序继续监测，充值后自动恢复`;
    if (!t.balanceLow) { this.store.log(t, 'warn', message); this.alert(t, 'balance-low', message); }
    this.store.patch(t, { balanceLow: { at: this.clock(), message } });
    return true;
  }
  async tick() {
    if (this.busy || this.waitingBrowserRequests || this.stopping) return;
    this.busy = true;
    try {
      const browser = this.adapters.autodl;
      if (browser?.restorePending) { await browser.restoreSession(); return; }
      const now = this.clock();
      const task = this.store.tasks().filter(t => t.config.provider==='autodl' && ACTIVE.has(t.state) && t.nextCheckAt <= now).sort((a,b) => a.nextCheckAt - b.nextCheckAt)[0];
      if (task) {
        this.workingTask = task;
        await this.step(task);
      }
    } finally { this.workingTask = null; this.busy = false; }
    // 通知不占用 GPU 资源检查的互斥锁。
    if (!this.stopping) void this.notifier.flush().catch(e => console.error(redact(messageOf(e))));
  }
  async step(t) {
    if(t.config.provider!=='autodl' || (t.state === 'queued' && t.config.scheduledStartAt > this.clock())) return;
    const resources = taskResources(t.config);
    const start = t.nextResourceIndex ?? 0;
    for (let offset = 0; offset < resources.length; offset++) {
      const index = (start + offset) % resources.length;
      await this.checkResource(t, resources[index], resources.length > 1 ? index : null);
      if (t.operation || t.state !== 'watching' || this.stopping) break;
      // 暂时性的页面错误保留原有退避，下轮从下一项开始，避免同一项始终挡住其余候选。
      if (t.errors) {
        if (resources.length > 1) this.store.patch(t, { nextResourceIndex: (index + 1) % resources.length });
        break;
      }
    }
  }
  async checkResource(t, resource, index) {
    const view = index === null ? t : withResource(t, resource);
    const config = view.config, adapter = this.adapters[config.provider];
    const resourceLabel = index === null ? '' : '候选 ' + (index + 1) + '（' + resource.gpuModel + ' × ' + resource.gpuCount + '，额外扩容 ' + resource.extraDiskGB + ' GB）：';
    const cooldownHost = host => index === null || !host ? host : { ...host, resourceIndex: index };
    let roundStart = this.clock(), clickedAt = null, phase = 'probe', candidateHost = null;
    try {
      if (t.operation) { phase = 'check'; await this.checkResult(t, adapter); return; }
      if (this.clock() >= t.deadlineAt) {
        this.store.patch(t, { state: 'expired' }); this.alert(t, 'expired', '监测时限已到，尚未提交租用'); return;
      }
      roundStart = this.clock();
      this.store.patch(t, { state: 'watching', attempts: t.attempts + 1 });
      const scope = this.scanScope(t, index === null ? t.lastFullScanAt : (t.resourceFullScans?.[index] ?? null));
      // 最近被平台拒绝下单的主机本轮不选（例如“当前主机存储库存已满”，列表上仍显示有空闲 GPU）。
      const cooled = host => isCooled(t.hostCooldowns, cooldownHost(host), this.clock());
      const observation = await adapter.probe(view, { scope, skip: cooled });
      const detectedAt = this.clock();
      if (t.state === 'paused' || t.state === 'cancelled' || this.stopping) return;
      if (observation.source) {
        // 克隆的环境来自源实例：首次读到或有变化时写一条日志，说明按什么筛选目标主机。
        const before = t.source, now = observation.source;
        if (!before || before.sourceCuda !== now.sourceCuda || before.extraDiskGB !== now.extraDiskGB)
          this.store.log(t, 'info', `已只读读取源实例：${now.gpuModel || '型号未知'} × ${now.gpuCount ?? '?'}，镜像 CUDA ${now.sourceCuda || '未知'}`
            + (config.copyDataDisk !== false ? `，数据盘扩容 ${now.extraDiskGB ?? 0} GB` : '') + `；目标 ${config.gpuModel} × ${config.gpuCount}，按源环境 CUDA 筛选宿主驱动`);
        this.store.patch(t, { source: observation.source });
      }
      const usable = observation.hosts.filter(h => !cooled(h)), skipped = observation.hosts.length - usable.length;
      const host = selectCandidate(usable, config, observation.source); candidateHost = host;
      const note = skipped ? cooldownNote(t.hostCooldowns, this.clock()) : '';
      const summary = resourceLabel + [observation.summary, note].filter(Boolean).join('；');
      this.store.patch(t, { lastScan: { at: this.clock(), count: observation.hosts.length, scope: observation.scope || 'full',
        complete: observation.complete === true, summary, candidate: host || null }, errors: 0, lastError: null,
        ...(observation.complete === true ? index === null ? { lastFullScanAt: roundStart } : { resourceFullScans: { ...t.resourceFullScans, [index]: roundStart } } : {}) });
      const short = await this.lowBalance(t, usable, host, config);
      if (t.state === 'paused' || t.state === 'cancelled' || this.stopping) return;
      if (!host) { this.store.patch(t, { retryStreak: 0 }); this.store.log(t, 'info', summary || '暂无同时满足型号、CUDA、容量及预算的 GPU'); this.schedule(t, { from: roundStart }); return; }
      // 记录命中的候选，之后核验失败时日志能看出失败发生在配置报价阶段。
      this.store.log(t, 'info', `${summary || '找到合格候选'}。候选：${host.region} ${host.number ? host.number + ' ' : ''}${host.gpuModel}，空闲 ${host.available}${host.total ? '/' + host.total : ''}，单卡 ¥${host.price}/时；${short ? (t.balanceLow?.kind === 'token' ? '没有连接余额 Token，未核验和提交' : '余额不足，未核验和提交，请先充值') : '开始核验配置与完整报价'}`);
      if (short) { this.schedule(t, { from: roundStart }); return; }
      const overlap = config.action === 'execute' ? this.pendingOverlap(view) : null;
      if (overlap) {
        this.store.log(t, 'warn', '任务“' + (overlap.config.name || overlap.id) + '”（同型号、同卡数）的提交还在等待核对结果；本任务暂不提交，避免分不清新实例属于哪个任务。请先处理那个任务');
        this.schedule(t, { from: roundStart }); return;
      }
      const guarded = config.action === 'execute' && config.balanceGuard && typeof this.wallet?.refresh === 'function';
      // 余额与表单准备并行刷新，点击前只需确认结果足够新。
      if (guarded) void this.wallet.refresh({ force: true }).catch(() => {});
      this.store.patch(t, { state: 'preparing' });
      const quote = await adapter.prepare(view, host, observation.source);
      if (t.state === 'paused' || t.state === 'cancelled' || this.stopping) return;
      const reasons = verifyQuote(quote, config, observation.source);
      if (reasons.length) throw new AppError('QUOTE', `提交前校验未通过：${reasons.join('、')}`);
      this.store.patch(t, { quote, retryStreak: 0 });
      const prepared = quote.timing ? `配置核验用时 ${(quote.timing.totalMs / 1000).toFixed(1)} 秒（${quote.timing.reused ? '沿用扫描页面' : '重新打开页面'}，实例基线并行读取）` : '配置核验完成';
      if (config.action === 'observe') {
        this.store.patch(t, { state: 'found' }); this.store.log(t, 'info', `${prepared}；发现符合条件的 GPU，已停止在付费提交之前`);
        this.alert(t, 'found', `找到 ${host.region} ${config.gpuModel} × ${config.gpuCount}，配置报价 ¥${quote.hourly}/时，磁盘 ¥${quote.storageDaily}/日；当前为仅监测任务，未租用`); return;
      }
      const checkBalance = async (freshQuote, maxAge) => {
        if (config.provider !== 'autodl' || !config.balanceGuard) return;
        if (!this.wallet) fail('BALANCE_SERVICE', '余额保护服务不可用，未提交');
        const result = await this.wallet.check(config, freshQuote, maxAge ? { maxAge } : {});
        this.store.patch(t, { balanceCheck: result });
      };
      await checkBalance(quote);
      if (stopped(t) || this.stopping) return;
      const op = { id: randomUUID(), stage: 'intent', at: this.clock(), detectedAt, quote,
        baselineIds: quote.baselineIds, sourceId: config.sourceId, ...(index === null ? {} : { resource, resourceIndex: index }) };
      this.store.patch(t, { operation: op, state: 'submitting' });
      this.store.log(t, 'info', `${prepared}；操作意图已落盘，准备一次性提交`);
      phase = 'submit';
      const receipt = await adapter.submit(view, quote, () => {
        if (this.stopping) throw new AppError('ENGINE_STOPPING', '后台正在停止，未点击付费按钮');
        if (t.state === 'paused' || t.state === 'cancelled') throw new AppError('STOPPED', '任务已暂停，未点击付费按钮');
        if (config.provider === 'autodl' && config.balanceGuard) this.wallet.confirm(t.balanceCheck);
        clickedAt = this.clock();
        this.store.patch(t, { operation: { ...t.operation, stage: 'click_started', clickedAt } });
      }, freshQuote => checkBalance(freshQuote, BALANCE_CLICK_MAX_AGE));
      if (t.operation?.stage !== 'click_started') throw new AppError('ADAPTER_MARK', '适配器未确认持久化提交边界，已停止');
      this.store.patch(t, { operation: { ...t.operation, stage: 'accepted', receipt }, state: stopped(t) ? t.state : 'verifying', unclearStreak: 0 });
      if (receipt.allocatedAt) this.recordAllocation(t, receipt.allocatedAt);
      this.notePossibleDuplicates(t, receipt?.lateIds);
      if (stopped(t)) return;
      if (receipt.instanceId) return this.finishCreation(t);
      const progress = '创建请求已受理，等待确认目标实例';
      this.store.patch(t, { lastProgress: progress });
      this.store.log(t, 'info', progress + '，不会再次提交');
      this.schedule(t);
    } catch (error) {
      if (t.operation?.stage === 'intent') this.store.patch(t, { operation: null });
      // 后台正常停止发生在点击之前：不改任务状态、不发通知，重启后照常继续监测。
      if (error.code === 'ENGINE_STOPPING') { this.store.log(t, 'warn', '后台正在停止，本轮未点击付费按钮；重启后继续监测'); return; }
      // 延迟创建保护停下任务时记住这些新实例：用户核对后恢复或重建任务，只放过这些，不清除其余拒绝证据。
      if (error.code === 'SUBMIT_LATE' && Array.isArray(error.lateIds)) this.store.patch(t, { lateInstanceIds: error.lateIds });
      const clickNote = clickedAt ? `（本轮开始到点击 ${((clickedAt - roundStart) / 1000).toFixed(1)} 秒）` : '';
      // 点击后平台明确拒绝，且两次读取实例列表都没有新实例：清除提交记录，保留拒绝证据，供后续检查延迟创建。
      if (t.operation?.stage === 'click_started' && error.notCreated === true) {
        const rejection = { at: this.clock(), message: redact(messageOf(error)).slice(0, 300), operationId: t.operation.id,
          baselineIds: t.operation.baselineIds || [], hostNumber: t.operation.quote?.host?.number || '', resource: t.operation.resource };
        // 没有识别出原因的未创建连续出现时提醒一次（例如页面需要人工确认），但不停止，继续监测。
        const streak = error.unrecognized ? (t.unclearStreak || 0) + 1 : 0;
        // 与主机有关的拒绝（不含账户问题、GPU 架构不符）：这台主机暂时不选，下一轮试其他主机。
        const cool = error.race === true ? coolHost(t.hostCooldowns, cooldownHost(t.operation.quote?.host), messageOf(error), this.clock()) : null;
        this.store.patch(t, { operation: null, unclearStreak: streak, submitRejections: [...(t.submitRejections || []), rejection].slice(-5),
          ...(cool?.record ? { hostCooldowns: cool.list } : {}) });
        this.store.log(t, 'warn', `${error.unrecognized ? '点击后没有识别出结果' : '点击后平台拒绝创建'}${clickNote}，两次核对实例列表均无新实例，已清除本次提交记录`
          + (cool?.record ? `；${cool.record.hostNumber || '该主机'}约 ${Math.round((cool.record.until - cool.record.at) / 60000)} 分钟内不再选择，先试其他主机` : ''));
        if (streak >= 2) this.alert(t, 'unclear-clicks', '连续 ' + streak + ' 次点击“创建并开机”后都没有识别出结果（均已确认未创建），程序仍在继续监测；请看一眼专用浏览器中点击后出现的提示');
      }
      if (t.operation?.stage === 'accepted' && t.operation.receipt?.acceptedAt && error.retryable === true && !stopped(t)) {
        // 已提交任务只重试读取结果，不再次执行付费提交。
        this.store.patch(t, { errors: t.errors + 1, lastError: redact(messageOf(error)) });
        this.store.log(t, 'warn', redact(messageOf(error)));
        if (this.clock() - verifySince(t) >= VERIFY_TIMEOUT) {
          this.store.patch(t, { state: 'attention' });
          this.alert(t, 'verify-timeout', '已提交实例的状态持续无法确认，请检查 AutoDL；任务不会再次创建');
        } else {
          this.store.patch(t, { state: 'verifying' }); this.schedule(t, { error: true });
        }
      } else if (t.operation) {
        const op = t.operation, unclear = op.stage === 'click_started' && !op.receipt?.instanceId;
        const session = ['LOGIN_REQUIRED','HUMAN_REQUIRED','LOGIN_CHECK_REQUIRED','BROWSER_NETWORK_DENIED'].includes(error.code);
        const failures = phase === 'check' ? (op.recheckFailures || 0) + 1 : 0;
        if (unclear && !stopped(t) && !session && failures < 3) {
          // 点击结果不明：保留提交记录，约2分钟后自动读取完整实例列表核对，不再次创建，也不需要手动点“重新核对”。
          const progress = phase === 'check' ? '自动核对实例列表未完成，30 秒后再试；不会再次创建' : '点击结果暂不明确，约 2 分钟后自动核对实例列表；不会再次创建';
          this.store.patch(t, { state: 'verifying', lastError: null, lastProgress: progress, operation: { ...op, recheckFailures: failures, ...(error.noAutoBind ? { noAutoBind: true } : {}) },
            nextCheckAt: phase === 'check' ? this.clock() + 30000 : clickTime(op) + RECHECK_MIN_AGE });
          this.store.log(t, 'warn', `${phase === 'check' ? '自动核对实例列表未完成' : '点击后结果暂不明确' + clickNote}：${redact(messageOf(error))}。${progress}`);
        } else {
          this.store.patch(t, { state: stopped(t) ? t.state : 'reconciling', lastError: redact(messageOf(error)) });
          this.store.log(t, 'error', `提交结果需要核对${clickNote}：${redact(messageOf(error))}`);
          this.alert(t, 'ambiguous', '提交后结果不明确，任务已停止重新创建。请到 AutoDL 核对并绑定目标实例');
        }
      } else if (error.code === 'BALANCE_TOKEN_REQUIRED' && t.state !== 'paused' && t.state !== 'cancelled') {
        // 没有连接余额 Token：不付费提交，但不停止任务；提醒一次，连接 Token 后自动恢复。
        const message = redact(messageOf(error)) + '；程序继续监测，连接后自动恢复';
        if (!t.balanceLow) { this.store.log(t, 'warn', message); this.alert(t, 'balance-low', message); }
        this.store.patch(t, { state: 'watching', lastError: null, balanceLow: { at: this.clock(), message, kind: 'token' } });
        this.schedule(t, { from: roundStart });
      } else if (t.state !== 'paused' && t.state !== 'cancelled' && error.code === 'BALANCE_INSUFFICIENT') {
        // 按完整报价核对余额不足：不点击，继续监测；提醒一次，充值后下次找到空闲 GPU 时自动提交。
        const message = redact(messageOf(error)) + '；程序继续监测，充值后自动恢复';
        if (!t.balanceLow) { this.store.log(t, 'warn', message); this.alert(t, 'balance-low', message); }
        this.store.patch(t, { state: 'watching', lastError: null, balanceLow: { at: this.clock(), message } });
        this.schedule(t, { from: roundStart });
      } else if (!stopped(t) && index !== null && phase === 'probe' && error.code === 'CUDA_ARCH') {
        this.store.patch(t, { state: 'watching', errors: 0, lastError: null });
        this.store.log(t, 'warn', resourceLabel + redact(messageOf(error)));
        this.schedule(t, { from: roundStart });
      } else if (!stopped(t) && error.code === 'MODEL_MISSING' && error.absent === true) {
        this.store.patch(t, { state: 'watching', lastError: null, retryStreak: 0 });
        this.store.log(t, 'warn', '目标 GPU 型号暂时未出现在筛选中，下一轮继续检查原型号');
        this.schedule(t, { from: roundStart });
      } else if (t.state !== 'paused' && t.state !== 'cancelled' && error.race === true) {
        // 候选被他人抢走、库存或价格变化：不是故障，不退避，按本轮开始时间立即进入下一轮。
        // 点击前就发现这台主机满足不了任务（如起租卡数）：这台主机暂时不选，下一轮试其他主机。
        const cool = error.hostProblem && candidateHost ? coolHost(t.hostCooldowns, cooldownHost(candidateHost), messageOf(error), this.clock()) : null;
        this.store.patch(t, { state: 'watching', lastError: null, retryStreak: 0, raceLosses: (t.raceLosses || 0) + 1, ...(cool?.record ? { hostCooldowns: cool.list } : {}) });
        this.store.log(t, 'warn', `${redact(messageOf(error))}（本轮开始后 ${((this.clock() - roundStart) / 1000).toFixed(1)} 秒）`
          + (cool?.record ? `；${cool.record.hostNumber || '该主机'}约 ${Math.round((cool.record.until - cool.record.at) / 60000)} 分钟内不再选择` : ''));
        const recent = (t.submitRejections || []).filter(r => this.clock() - r.at < 10 * 60000);
        if (recent.length >= 5) this.alert(t, 'repeated-rejections', '10分钟内平台已 ' + recent.length + ' 次拒绝创建，程序仍在继续监测；如非资源紧张，请到 AutoDL 检查账户或配置');
        this.schedule(t, { from: roundStart });
      } else if (t.state !== 'paused' && t.state !== 'cancelled') {
        // maxRetries 限定的页面问题：连续失败超过次数后转人工处理，不无限重试。
        const limited = error.retryable === true && Number.isInteger(error.maxRetries);
        const streak = limited ? (t.retryStreak || 0) + 1 : 0;
        const retryable = error.retryable === true && (!limited || streak <= error.maxRetries);
        const message = redact(messageOf(error)) + (limited ? retryable ? `（第 ${streak}/${error.maxRetries} 次自动重试）` : `（已连续 ${streak} 次，停止自动重试，请检查页面后恢复）` : '');
        this.store.patch(t, { state: retryable ? 'watching' : 'attention', errors: t.errors + 1, lastError: message, retryStreak: streak });
        this.store.log(t, 'error', message);
        if (retryable) this.schedule(t, { error: true });
        else this.alert(t, 'attention', `任务需要处理：${message}`);
      }
    }
  }
  recordAllocation(t, at) {
    if (t.operation.allocatedAt) return;
    const { detectedAt, clickedAt } = t.operation;
    this.store.patch(t, { operation: { ...t.operation, allocatedAt: at } });
    if (Number.isFinite(detectedAt) && Number.isFinite(clickedAt)) {
      const seconds = ms => (ms / 1000).toFixed(2);
      this.store.log(t, 'info', '已在 AutoDL 实例列表确认目标 GPU 分配。发现到点击 ' + seconds(clickedAt - detectedAt)
        + ' 秒，点击到确认分配 ' + seconds(at - clickedAt) + ' 秒，合计 ' + seconds(at - detectedAt) + ' 秒');
    }
  }
  // 实例归属已由适配器确认。这里结束的是创建任务，不代表开机或数据复制已完成。
  finishCreation(t, instance) {
    const receipt = t.operation.receipt;
    if (!receipt?.instanceId || (instance && instance.id !== receipt.instanceId))
      throw new AppError('VERIFY', '无法确认目标实例 ID，请核对提交记录');
    const result = instance ?? { id: receipt.instanceId, failed: !!receipt.failed, copyFailed: !!receipt.copyFailed };
    const { state, reason } = assessInstance(result, t.config.mode, t.config.copyDataDisk !== false);
    const completed = state === 'completed';
    this.store.patch(t, { state, result, lastProgress: reason, lastError: completed ? null : reason,
      errors: 0, nextCheckAt: this.clock(), balanceLow: null,
      ...(completed && !receipt.manual ? { completionUnread: true } : {}) });
    this.store.log(t, completed ? 'info' : 'warn', reason + ' · ' + result.id);
    if (completed) {
      const note = t.config.mode === 'clone' && t.config.copyDataDisk !== false
        ? '。数据盘可能仍在复制，请在 AutoDL 确认后再写入' : '';
      this.alert(t, 'completed', reason + '。实例 ID：' + result.id + note + '。费用按平台规则计算');
    } else this.alert(t, 'copy-or-start-failure', reason);
  }
  async checkResult(t, adapter) {
    const status = await adapter.reconcile(t.operation.resource ? withResource(t, submittedResource(t)) : t);
    if (stopped(t)) return;
    this.store.patch(t, { lastError: null, errors: 0 });
    this.notePossibleDuplicates(t, status.lateIds);
    // 点击结果不明的提交经自动核对确认未创建：清除记录，立即继续监测；连续出现时提醒一次，不停止任务。
    if (status.notCreated && t.operation.stage === 'click_started' && !t.operation.receipt?.instanceId) {
      const op = t.operation, streak = (t.unclearStreak || 0) + 1;
      const rejection = { at: this.clock(), message: '点击结果不明，自动核对确认未创建', operationId: op.id, baselineIds: op.baselineIds || [], hostNumber: op.quote?.host?.number || '', resource: op.resource };
      // 这台主机点击后没有结果：暂时不选，先试其他主机。
      const host = op.quote?.host;
      const cool = coolHost(t.hostCooldowns, host && { ...host, resourceIndex: op.resourceIndex }, '点击后没有识别出结果', this.clock());
      this.store.patch(t, { operation: null, unclearStreak: streak, lastProgress: null, nextCheckAt: this.clock(),
        submitRejections: [...(t.submitRejections || []), rejection].slice(-5), state: 'watching', ...(cool.record ? { hostCooldowns: cool.list } : {}) });
      this.store.log(t, 'warn', status.reason + '；已清除提交记录，继续监测'
        + (cool.record ? `；${cool.record.hostNumber || '该主机'}约 ${Math.round((cool.record.until - cool.record.at) / 60000)} 分钟内不再选择，先试其他主机` : ''));
      if (streak >= 2) this.alert(t, 'unclear-clicks', '连续 ' + streak + ' 次点击“创建并开机”后都没有识别出结果（均已确认未创建），程序仍在继续监测；请看一眼专用浏览器中点击后出现的提示');
      return;
    }
    if (status.pending) {
      if (t.lastProgress !== status.reason) {
        this.store.log(t, 'info', status.reason); this.store.patch(t, { lastProgress: status.reason });
      }
      if (this.clock() - verifySince(t) >= VERIFY_TIMEOUT) {
        this.store.patch(t, { state: 'attention' });
        this.alert(t, 'verify-timeout', '提交已受理，但目标实例状态长时间未更新，请检查 AutoDL；任务不会再次创建');
      } else { this.store.patch(t, { state: 'verifying' }); this.schedule(t); }
      return;
    }
    if (status.ambiguous) {
      this.store.patch(t, { state: 'reconciling' }); this.store.log(t, 'warn', status.reason);
      this.alert(t, 'ambiguous', status.reason); return;
    }
    if (status.receipt) this.store.patch(t, { operation: { ...t.operation, receipt: status.receipt, stage: 'accepted' }, unclearStreak: 0 });
    if (status.instance?.gpuVerified && !status.instance.failed) this.recordAllocation(t, this.clock());
    this.finishCreation(t, status.instance);
  }
  control(t, action) {
    if(t.config.provider!=='autodl') fail('PROVIDER_REMOVED','旧版演练任务已停用，无法继续执行',{status:410});
    if (action === 'pause') {
      if (!ACTIVE.has(t.state)) fail('STATE', '当前状态不能暂停');
      this.store.patch(t, { state: 'paused' }); this.store.log(t, 'warn', '已暂停后续检查；已经提交的实例不会被自动关机或删除');
    } else if (action === 'resume') {
      if (!['paused','attention','found','expired','reconciling'].includes(t.state)) fail('STATE', '当前状态不能恢复');
      if (t.operation && !t.operation.receipt) fail('RECONCILE', '请先核对并绑定目标实例，提交记录仍被保留');
      if (t.operation?.receipt?.instanceId && (!t.result || t.result.id === t.operation.receipt.instanceId) && !t.result?.failed && !t.result?.copyFailed) {
        return this.finishCreation(t, t.result);
      }
      // 拒绝证据（30 分钟内的延迟创建保护）不随恢复清除；只把用户已核对过的那几台延迟实例记为已知。
      // 已提交的任务恢复后重新等待 30 分钟，不会刚恢复就再次超时。
      const now = this.clock();
      const waiting = !t.operation && t.attempts === 0 && t.config.scheduledStartAt > now;
      const nextCheckAt = waiting ? t.config.scheduledStartAt : now;
      this.store.patch(t, { state: t.operation ? 'verifying' : waiting ? 'queued' : 'watching', nextCheckAt,
        deadlineAt: nextCheckAt + t.config.timeoutMinutes * 60000, lastError: null, retryStreak: 0, unclearStreak: 0,
        submitRejections: carryRejections(t, this.clock()), lateInstanceIds: null, ...(t.operation ? { verifySince: this.clock() } : {}),
        notifyEpoch: (t.notifyEpoch || 0) + 1 });
      this.store.log(t, 'info', '已恢复任务');
    } else if (action === 'cancel') {
      if (['completed','cancelled'].includes(t.state)) fail('STATE', '任务已经结束');
      this.store.patch(t, { state: 'cancelled' }); this.store.log(t, 'warn', '本地任务已停止；云端实例和磁盘会保留，已发生的费用需到 AutoDL 管理');
    } else fail('ACTION', '不支持的任务操作');
  }
  async attach(t, id) {
    if(t.config.provider!=='autodl') fail('PROVIDER_REMOVED','旧版演练任务已停用，无法绑定实例',{status:410});
    if (this.busy) fail('BUSY', '浏览器正在执行检查，请稍后再绑定', { status: 409 });
    // 已停止但保留提交记录的任务也可以绑定，否则其提交记录会一直阻挡同型号/同源的新任务。
    if (!t.operation || !['reconciling','attention','paused','cancelled'].includes(t.state)) fail('STATE', '当前任务没有需要核对的提交记录');
    const wasCancelled = t.state === 'cancelled';
    this.busy = true; this.workingTask = t;
    try {
      const receipt = await this.adapters[t.config.provider].attach(t.operation.resource ? withResource(t, submittedResource(t)) : t, String(id || '').trim());
      // 绑定期间的取消操作优先，已主动绑定的实例无需再次查询。
      this.store.patch(t, { operation: { ...t.operation, stage: 'accepted', receipt }, state: t.state === 'cancelled' && !wasCancelled ? 'cancelled' : 'verifying', nextCheckAt: this.clock() });
      if (t.state !== 'cancelled') this.finishCreation(t);
    } finally { this.workingTask = null; this.busy = false; }
  }
  // 点击结果不明的提交：用户确认后重新读取完整实例列表。只有没有任何提交前基线之外的实例时才清除提交记录。
  async recheck(t) {
    if(t.config.provider!=='autodl') fail('PROVIDER_REMOVED','旧版演练任务已停用',{status:410});
    if (this.busy) fail('BUSY', '浏览器正在执行检查，请稍后再核对', { status: 409 });
    const op = t.operation;
    if (!op || op.receipt?.instanceId || !['click_started','accepted'].includes(op.stage) || !['reconciling','attention','paused','cancelled'].includes(t.state))
      fail('STATE', '当前任务没有待核对且未绑定实例的提交记录');
    // 给平台留出创建与列表刷新的时间，避免过早读到空结果。
    if (this.clock() - clickTime(op) < RECHECK_MIN_AGE) fail('TOO_EARLY', '点击后不足2分钟，平台可能仍在创建实例，请稍后再核对', { status: 409 });
    this.busy = true; this.workingTask = t;
    try {
      const result = await this.adapters[t.config.provider].recheckSubmission(op.resource ? withResource(t, submittedResource(t)) : t);
      if (t.operation !== op) fail('TASK_CHANGED', '核对期间提交记录已变化，请刷新后查看', { status: 409 });
      if (result.extra.length) {
        this.store.log(t, 'warn', '重新核对：实例列表有 ' + result.extra.length + ' 个提交前没有的实例（' + result.extra.slice(0, 3).map(i => i.id).join('、') + '），请确认后绑定；提交记录保留');
        return { cleared: false, extra: result.extra };
      }
      const resolved = { operationId: op.id, at: op.at, resolvedAt: this.clock(), outcome: 'not-created', hostNumber: op.quote?.host?.number || '', baselineCount: (op.baselineIds || []).length };
      this.store.patch(t, { operation: null, state: t.state === 'cancelled' ? 'cancelled' : 'paused', lastError: null,
        resolvedSubmissions: [...(t.resolvedSubmissions || []), resolved].slice(-10) });
      this.store.log(t, 'warn', '用户要求重新核对：完整实例列表中都是提交前已有的实例，确认该次点击未创建实例，已清除提交记录');
      return { cleared: true, extra: [] };
    } finally { this.workingTask = null; this.busy = false; }
  }
}
