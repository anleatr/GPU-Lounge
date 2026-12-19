import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail } from './errors.mjs';
import { SecretStorage } from './credentials.mjs';
import { isValidScheduledStart } from './config.mjs';
import { canReplaceTask, sameTaskResource, manualCompletionPatch } from './task-conflicts.mjs';
import { carryRejections, activeCooldowns } from './host-cooldown.mjs';
// v1.0.2 在确认实例后将 nextCheckAt 写为 null。只修复回执与结果吻合的非运行任务。
function repairFinishedCheckTime(task) {
  if (task?.nextCheckAt !== null || !['completed','attention','cancelled'].includes(task.state)
      || !Number.isFinite(task.updatedAt) || task.operation?.stage !== 'accepted') return false;
  const id = task.operation.receipt?.instanceId;
  if (typeof id !== 'string' || !id.trim() || task.result?.id !== id) return false;
  task.nextCheckAt = task.updatedAt;
  return true;
}

export class Store {
  constructor(dir, { clock = () => Date.now(), secretProtector } = {}) {
    this.secretStorage = new SecretStorage(secretProtector);
    this.clock = clock;
    this.dir = path.resolve(dir); this.file = path.join(this.dir, 'state.json');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let original, repaired = false;
    if (fs.existsSync(this.file)) {
      try {
        original = fs.readFileSync(this.file, 'utf8');
        this.data = JSON.parse(original.replace(/^\uFEFF/, ''));
        if (this.data.version !== 1 || !Array.isArray(this.data.tasks) || !Array.isArray(this.data.notifications)) throw new Error('schema');
        this.data.settings ||= {};
        if (typeof this.data.settings !== 'object' || Array.isArray(this.data.settings)) throw new Error('settings');
        const states = new Set(['queued','watching','preparing','submitting','verifying','paused','cancelled','expired','found','attention','reconciling','completed']);
        for (const t of this.data.tasks) {
          if (repairFinishedCheckTime(t)) repaired = true;
          if (!t || typeof t.id !== 'string' || !t.config || !['demo','autodl'].includes(t.config.provider)
            || !states.has(t.state) || !Array.isArray(t.logs) || !Number.isFinite(t.deadlineAt) || !Number.isFinite(t.nextCheckAt)) throw new Error('task');
          if (t.operation && !['intent','click_started','accepted'].includes(t.operation.stage)) throw new Error('operation');
          if (t.config.scheduledStartAt != null && !isValidScheduledStart(t.config.scheduledStartAt)) throw new Error('scheduledStartAt');
          if (t.scheduledQueueRevision !== undefined) {
            if (t.state === 'paused' && t.scheduledQueueRevision === t.updatedAt && t.nextCheckAt === t.config.scheduledStartAt
              && t.attempts === 0 && !t.operation && !t.deletedAt && !t.manualCompletion) t.state = 'queued';
            delete t.scheduledQueueRevision;
          }
        }
        if (this.data.notifications.some(n => !n || typeof n.key !== 'string' || !n.deliveries || typeof n.deliveries !== 'object')) throw new Error('notification');
      } catch { fail('STATE_CORRUPT', '任务状态文件损坏，已停止启动以防重复创建；请保留 .runtime/state.json 并核对 AutoDL 实例'); }
    } else this.data = { version: 1, tasks: [], notifications: [], settings: {}, createdAt: this.clock() };
    // 将旧版本已记住的明文凭据迁移为系统加密；无权限时停止，绝不明文降级。
    let changed=this.secretStorage.restore(this.data);
    // 保留旧记录和提交回执，只停用旧演练任务；绝不转换成真实任务。
    for (const task of this.data.tasks) if (task.config.provider==='demo' && !task.legacyDisabled) {
      task.legacyDisabled=true; task.legacyState=task.state;
      if (!['completed','cancelled','expired'].includes(task.state)) task.state='cancelled';
      task.updatedAt=this.clock();
      task.logs.push({at:this.clock(),level:'warn',message:'旧版演练任务已停用，记录保留在本机，不再执行或发送通知'});
      task.logs=task.logs.slice(-200); changed=true;
    }
    // 等整份文件通过校验并成功解锁凭据，再备份原始文件。备份不包含内存中解密后的凭据。
    if (repaired) {
      const backup = this.file + '.before-repair-' + randomUUID() + '.bak';
      fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600, flush: true });
    }
    if (changed || repaired) this.save();
  }
  save() {
    const snapshot = this.secretStorage.serialize(this.data);
    // 旧版启动时会立即执行 queued。磁盘上把等待定时启动的任务存成 paused，保留版本标记供新版恢复。
    for (const task of snapshot.tasks) {
      if (task.state === 'queued' && task.config.scheduledStartAt != null) {
        task.state = 'paused';
        task.scheduledQueueRevision = task.updatedAt;
      }
    }
    const serialized = JSON.stringify(snapshot, null, 2);
    const temp = `${this.file}.tmp`;
    const fd = fs.openSync(temp, 'w', 0o600);
    try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, this.file);
  }
  tasks() { return this.data.tasks; }
  get(id) { const task = this.data.tasks.find(t => t.id === id); if (!task) fail('NOT_FOUND', '任务不存在', { status: 404 }); return task; }
  create(config, { balanceCheck = null, replaces = null, completes = null } = {}) {
    if (replaces && (!this.data.tasks.includes(replaces) || !canReplaceTask(replaces) || !sameTaskResource(replaces, config)))
      fail('TASK_CHANGED', '旧任务状态已变化，请重新检查后再重建', { status: 409 });
    if (completes && (replaces || !this.data.tasks.includes(completes) || completes.state === 'completed' || !sameTaskResource(completes,config)))
      fail('TASK_CHANGED','原任务状态已变化，请重新确认',{status:409});
    const oldTask = replaces || completes;
    const now = this.clock(), previous = oldTask ? { ...oldTask } : null;
    const startAt = config.scheduledStartAt ?? now;
    const task = {
      id: randomUUID(), config, state: 'queued', createdAt: now, updatedAt: now,
      deadlineAt: startAt + config.timeoutMinutes * 60000, nextCheckAt: startAt,
      attempts: 0, errors: 0, logs: [{ at: now, level: 'info', message: config.scheduledStartAt == null ? '任务已建立，等待首次检查' : '任务已建立，等待定时启动' }], operation: null, result: null,
      ...(balanceCheck ? { balanceCheck } : {}), ...(replaces ? { replacesTaskId: replaces.id } : {}),
      // 重建任务沿用旧任务未过期的拒绝证据与暂不选择的主机，延迟创建保护不会因重建而失效。
      ...(replaces ? { submitRejections: carryRejections(replaces, now), hostCooldowns: activeCooldowns(replaces.hostCooldowns, now) } : {}),
    };
    if (replaces) Object.assign(replaces, {
      state: 'cancelled', updatedAt: now, replacedBy: task.id,
      logs: [...replaces.logs, { at: now, level: 'info', message: '已按用户选择停止此未提交任务，并用当前配置重建；原配置和日志保留' }].slice(-200),
    });
    if (completes) {
      Object.assign(completes, manualCompletionPatch(completes,now), {continuedBy:task.id});
      task.continuesTaskId = completes.id;
    }
    this.data.tasks.unshift(task);
    // 新旧记录一次落盘；保存失败时恢复内存，不留下已停止旧任务或半个新任务。
    try { this.save(); }
    catch (error) {
      this.data.tasks.shift();
      if (oldTask) { for (const key of Object.keys(oldTask)) if (!(key in previous)) delete oldTask[key]; Object.assign(oldTask, previous); }
      throw error;
    }
    return task;
  }
  completeManually(task) {
    if (task.state === 'completed') return task;
    const previous = {...task};
    Object.assign(task, manualCompletionPatch(task,this.clock()));
    try { this.save(); }
    catch (error) {
      for (const key of Object.keys(task)) if (!(key in previous)) delete task[key];
      Object.assign(task,previous);
      throw error;
    }
    return task;
  }
  deleteTask(task) {
    if (task.deletedAt) return task;
    if (task.operation && task.state !== 'completed')
      fail('TASK_UNRESOLVED','此任务有提交记录，请先核对或点击“已完成”，再删除',{status:409});
    const previous = {...task}, at = this.clock();
    Object.assign(task,{
      deletedAt:at, updatedAt:at, state:task.state==='completed'?'completed':'cancelled',
      logs:[...task.logs,{at,level:'info',message:'用户删除任务，已从队列移除并停止后续检查。'}].slice(-200),
    });
    try { this.save(); }
    catch (error) {
      for (const key of Object.keys(task)) if (!(key in previous)) delete task[key];
      Object.assign(task,previous); throw error;
    }
    return task;
  }
  patch(task, patch) { Object.assign(task, patch, { updatedAt: this.clock() }); this.save(); }
  log(task, level, message, details) {
    task.logs.push({ at: this.clock(), level, message, ...(details ? { details } : {}) });
    task.logs = task.logs.slice(-200); task.updatedAt = this.clock(); this.save();
  }
  enqueueNotification(task, event, message) {
    const key = `${task.id}:${task.notifyEpoch || 0}:${event}`;
    if (this.data.notifications.some(n => n.key === key)) return;
    this.data.notifications.push({ id: randomUUID(), key, taskId: task.id, event, name: task.config.name,
      message, at: this.clock(), deliveries: {}, attempts: 0, nextAttemptAt: this.clock(), read: false });
    this.save();
  }
  publicState() {
    return {
      tasks: this.data.tasks.filter(t=>t.config.provider==='autodl'&&!t.deletedAt).map(t => ({ ...t, logs: t.logs.slice(-80) })),
      notifications: this.data.notifications.filter(n=>!this.data.tasks.some(t=>t.id===n.taskId && t.config.provider!=='autodl')).slice(-100).reverse().map(({ deliveries, ...n }) => ({ ...n, deliveries })),
      settings: { ...this.data.settings,
        webhookUrl: this.data.settings.webhookUrl ? '***' : '',
        webhookToken: this.data.settings.webhookToken ? '***' : '',
        wechatToken: this.data.settings.wechatToken ? '***' : '' },
    };
  }
}
