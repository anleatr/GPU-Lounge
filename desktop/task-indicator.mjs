const SEARCHING = new Set(['queued', 'watching', 'preparing', 'submitting', 'verifying']);

function unreadCompletion(task) {
  return task.completionUnread === true && task.state === 'completed' && !task.deletedAt && !task.manualCompletion
    && task.config.provider === 'autodl' && task.config.action === 'execute';
}

const unreadCopy = row => row.completionUnread === true && ['completed','verified'].includes(row.status);

// 仅由桌面窗口打开事件调用。读取状态、后台轮询及通知投递均不消耗完成提醒。
export function acknowledgeCompletions(store, copies = []) {
  const unread = [...store.tasks().filter(unreadCompletion), ...copies.filter(unreadCopy)];
  if (!unread.length) return;
  for (const task of unread) delete task.completionUnread;
  try { store.save(); }
  catch (error) {
    for (const task of unread) task.completionUnread = true;
    throw error;
  }
}

export function taskIndicator(tasks, now = Date.now(), copies = []) {
  // 未读的成功提醒持续显示，打开窗口后恢复其他任务的实时状态。
  if (copies.some(unreadCopy)) return 'copied';
  if (tasks.some(unreadCompletion)) return 'allocated';
  for (const task of tasks) {
    if (task.deletedAt || task.config.action !== 'execute' || task.config.provider !== 'autodl') continue;
    if (task.state === 'queued' && task.config.scheduledStartAt > now) continue;
    const needsAttention = task.state === 'attention' || task.state === 'reconciling';
    if (!needsAttention && !SEARCHING.has(task.state)) continue;
    if (needsAttention) return 'attention';
    if (task.operation?.allocatedAt || (task.result?.gpuVerified && !task.result.failed)) return 'allocated';
    return 'searching';
  }
  return copies.some(row => row.tracking && row.status === 'copying') ? 'copying' : null;
}

export function badgeBitmap([red, green, blue]) {
  const size = 16;
  const bitmap = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - 7.5, y - 7.5);
      if (distance > 7) continue;
      bitmap.set(distance <= 5.5 ? [blue, green, red, 255] : [255, 255, 255, 255], (y * size + x) * 4);
    }
  }
  return bitmap;
}
