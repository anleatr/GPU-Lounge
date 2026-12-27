'use strict';
// Copy receipts share the task list, but none of their controls call the GPU
// task engine or submit, refresh or cancel a cloud operation.
const copyQueue = (() => {
  const submitted = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const paths = {
    folder:'M3 7V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18m-13 5h8m-3-3 3 3-3 3',
    check:'M3 7V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm5 7 3 3 5-6',
    trash:'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6',
    speed:'M3 18a10 10 0 1 1 18 0M12 14l5-5',
    time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  };
  const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const reading = value => esc(value).replace(/(\d)([KMGTPE]?i?B)/i,'$1 $2');
  function size(bytes) {
    const units=['B','KB','MB','GB','TB','PB'];
    const i=Math.min(5,Math.max(0,Math.floor(Math.log10(bytes)/3)));
    return (bytes/1000**i).toFixed(i?2:0)+' '+units[i];
  }
  function duration(seconds) {
    const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;
    return h ? h+' 小时'+(m?' '+m+' 分':'') : m ? m+' 分'+(s?' '+s+' 秒':'') : s+' 秒';
  }
  const editable = t => ['submitted','copying'].includes(t.status);
  function cardHtml(t) {
    const active=t.group==='active', done=t.group==='done', tracking=active && t.tracking;
    const badge=done && t.completionUnread ? 'copy-unread' : t.style;
    const label=tracking && t.speedBytesPerSecond===0 ? '等待传输' : t.label;
    const metrics=[];
    if(!done && t.copiedSize) {
      const total=active && t.totalSizeBytes ? ' / '+size(t.totalSizeBytes) : '';
      metrics.push(`<span class="copy-amount">${active?'已拷贝':'上次读数'} <strong>${reading(t.copiedSize)}</strong>${total}</span>`);
    }
    if(tracking && t.speed) metrics.push(`<span class="copy-speed">${icon('speed')}<strong>${reading(t.speed)}</strong></span>`);
    if(tracking && t.etaSeconds>0) metrics.push(`<span>${icon('time')}预计剩余 ${duration(t.etaSeconds)}</span>`);
    else if(tracking && t.totalSizeBytes && t.copiedBytes>=t.totalSizeBytes) metrics.push('<span>等待平台确认</span>');
    const estimated=!Number.isFinite(t.progress);
    const pct=estimated ? t.estimatedProgress : t.progress;
    const progress=active && Number.isFinite(pct) && pct>=0 && pct<=100
      ? `<div class="copy-percent"><progress max="100" value="${pct}" aria-label="${estimated?'预计':''}拷贝进度"></progress><b>${estimated?'约 ':''}${pct}%</b></div>`
      : t.group==='attention' ? esc(t.reason) : '';
    const date=Number.isFinite(t.createdAt)?submitted.format(t.createdAt):'';
    return `<article class="task-card copy-card" data-task-id="${esc(t.id)}" data-active="${active}" data-completed="${done}">
      <div class="queue-icon ${t.style}" aria-hidden="true">${icon(done?'check':'folder')}</div>
      <div class="task-top"><h3>${esc(t.source)} <span class="copy-arrow">→</span> ${esc(t.target)}</h3><span class="badge ${badge}">${label}</span></div>
      <div class="task-meta"><span>跨实例拷贝</span><span>${esc(t.sourcePath)}</span></div>
      <div class="copy-actions">
        <time>${esc(date)}</time>
        <button type="button" class="text-button" data-copy="details" aria-expanded="false">详情</button>
        <button type="button" class="text-button copy-delete" data-copy="delete" ${t.status==='submitting'?'disabled':''}>${icon('trash')}删除</button>
      </div>
      <div class="task-progress ${t.style}">${progress}</div>
      <div class="copy-metrics">${metrics.join('')}</div>
      <div class="copy-info" hidden></div>
    </article>`;
  }

  function details(t) {
    const modes=[['auto','自动获取'],['manual','手动指定'],['unknown','不提供']];
    const choices=modes.map(([key,label])=>`<label><input type="radio" name="mode" value="${key}" ${key===t.totalSizeMode?'checked':''}>${label}</label>`).join('');
    return `<dl><dt>源路径</dt><dd>/root/autodl-tmp/${esc(t.sourcePath)}</dd>
      <dt>目标根目录</dt><dd>/root/autodl-tmp/</dd><dt>提交时间</dt><dd>${esc(time(t.createdAt,true))}</dd>
      ${t.totalSizeBytes && !editable(t)?`<dt>数据总量</dt><dd>${size(t.totalSizeBytes)}</dd>`:''}
      ${t.copiedSize && !editable(t)?`<dt>最后读数</dt><dd>${reading(t.copiedSize)}</dd>`:''}</dl>
      ${editable(t)?`<form class="copy-size">
        <fieldset><legend>数据总量 <small>可选</small></legend><div class="copy-modes">${choices}</div></fieldset>
        <div class="copy-input"><input name="amount" type="text" maxlength="24" inputmode="decimal" aria-label="传输总量" placeholder="输入总量" value="${t.totalSizeBytes?t.totalSizeBytes/1e9:''}">
          <select name="unit" aria-label="容量单位"><option value="1000000000">GB</option><option value="1073741824">GiB</option><option value="1">字节</option></select></div>
        <div class="copy-footer"><span role="status"></span><button type="button" class="button small" data-copy="details">取消</button><button class="button small primary" type="submit">应用</button></div>
      </form>`:''}`;
  }
  function preview(form,t) {
    const mode=form.elements.mode.value, amount=form.elements.amount, unit=Number(form.elements.unit.value);
    const verdict=$('[role=status]',form);
    $('.copy-input',form).hidden=mode!=='manual';
    let hint='',error=false,bytes;
    if(mode==='auto') hint=t.autoTotalSizeBytes?'平台总量 '+size(t.autoTotalSizeBytes):'平台暂未提供总量';
    if(mode==='manual') {
      const value=amount.value.trim();
      bytes=Math.round(Number(value)*unit);
      error=!/^\d+(?:\.\d+)?$/.test(value) || !Number.isSafeInteger(bytes) || bytes<1 ||
        (unit===1 && !Number.isSafeInteger(Number(value))) || bytes<(t.copiedBytes||0);
      if(error) hint=value?'总量须为正数且不小于已拷贝量，字节须为整数':'请输入总量';
      else if(t.copiedBytes!=null) hint='预计进度 '+Math.min(99.9,Math.floor(t.copiedBytes*1000/bytes)/10)+'%';
    }
    if(verdict.textContent!==hint) verdict.textContent=hint;
    verdict.classList.toggle('error',!!error && !!amount.value);
    $('button[type=submit]',form).disabled=error || form.dataset.saving==='true';
    return error ? null : mode==='manual' ? {mode,totalSizeBytes:bytes} : {mode};
  }
  function syncOptions(card,t) {
    const remove=$('[data-copy=delete]',card);
    if(remove.disabled!==(t.status==='submitting')) remove.disabled=t.status==='submitting';
    const info=$('.copy-info',card);
    if(info.hidden) return;
    if(!editable(t) && info.hasChildNodes() && info.dataset.status===t.status) return;
    info.dataset.status=t.status;
    // Preserve a partially typed size while the two-second samples change.
    let form=$('form',info);
    if(!form || !editable(t)) {
      info.innerHTML=details(t);
      form=$('form',info);
    }
    if(form) preview(form,t);
  }
  function toggle(card,t,show) {
    const button=$('.copy-actions [data-copy=details]',card),info=$('.copy-info',card);
    info.hidden=!show;
    button.setAttribute('aria-expanded',String(show));
    button.textContent=show?'收起':'详情';
    info.replaceChildren();
    if(show) syncOptions(card,t);
  }

  const rowFor=card=>appState.transferQueue?.find(t=>t.id===card?.dataset.taskId);
  const edit=(id,action,body={})=>api('/api/transfers/'+encodeURIComponent(id.slice('transfer-'.length))+'/'+action,body);
  let deleting=null,undo=null,undoTimer;
  function clearUndo() {
    clearTimeout(undoTimer);undo=null;$('#copy-undo').hidden=true;
  }
  function resetView() {
    const dialog=$('#copy-delete-dialog');
    if(dialog.open) dialog.close();
    deleting=null;clearUndo();samples=[];
  }
  function bind() {
    const dialog=$('#copy-delete-dialog'),del=$('#copy-delete-confirm'),restore=$('#copy-undo button');
    $('#tasks').addEventListener('click',async event=>{
      const b=event.target.closest('[data-copy]');
      if(!b) return;
      const card=b.closest('.copy-card'),t=rowFor(card);
      if(!t) return;
      if(b.dataset.copy==='delete') {
        deleting=t.id;
        $('#copy-delete-name').textContent=t.source+' → '+t.target+' · '+t.sourcePath;
        dialog.showModal();
        return;
      }
      const show=$('.copy-info',card).hidden;
      toggle(card,t,show);
      if(show && t.completionUnread) {
        try{await edit(t.id,'read');await refresh()}catch(e){toast(e.message,true)}
      }
    });
    $('#tasks').addEventListener('input',event=>{
      const form=event.target.closest('.copy-size');
      if(form) preview(form,rowFor(form.closest('.copy-card')));
    });
    $('#tasks').addEventListener('submit',async event=>{
      const form=event.target;
      if(!form.matches('.copy-size')) return;
      event.preventDefault();
      const card=form.closest('.copy-card'),t=rowFor(card);
      if(!t || form.dataset.saving==='true') return;
      const data=preview(form,t);
      if(!data) return;
      form.dataset.saving='true';
      $('button[type=submit]',form).disabled=true;
      try {
        await edit(t.id,'size',data);
        if(form.isConnected)toggle(card,t,false);
        await refresh();
      } catch(e) {
        toast(e.message,true);form.dataset.saving='false';
        if(form.isConnected)preview(form,t);
      }
    });
    dialog.addEventListener('click',event=>{if(event.target.closest('button') && event.target!==del)dialog.close()});
    del.addEventListener('click',async()=>{
      const id=deleting;
      if(!id || del.disabled)return;
      del.disabled=true;
      try {
        const {deletedAt}=await edit(id,'delete',{confirmed:true});
        dialog.close();clearUndo();undo={id,deletedAt};
        $('#copy-undo').hidden=false;
        undoTimer=setTimeout(clearUndo,10000);
        await refresh();
      } catch(e) {dialog.close();toast(e.message,true)}
      finally{del.disabled=false}
    });
    restore.addEventListener('click',async()=>{
      if(!undo)return;
      const {id,deletedAt}=undo;
      clearUndo();
      try {await edit(id,'restore',{deletedAt});await refresh()}
      catch(e){toast(e.message,true)}
    });
    $('#copy-read').addEventListener('click',async()=>{
      const rows=appState.transferQueue.filter(t=>t.completionUnread);
      try {await Promise.all(rows.map(t=>edit(t.id,'read')))}
      catch(e){toast(e.message,true)}
      finally{await refresh()}
    });
  }

  let samples=[],lastIds=[];
  function update(rows,now) {
    if(deleting && !rows.some(t=>t.id===deleting)) {
      $('#copy-delete-dialog').close();deleting=null;
    }
    $('#copy-read').hidden=!rows.some(t=>t.completionUnread);
    const live=rows.filter(t=>t.tracking && Number.isFinite(t.speedBytesPerSecond));
    const block=$('#copy-throughput');
    block.hidden=!live.length;
    if(!live.length){samples=[];return}
    if(!live.some(t=>lastIds.includes(t.id)) || (samples.length && now-samples.at(-1).at>10000))samples=[];
    lastIds=live.map(t=>t.id);
    const rate=live.reduce((sum,t)=>sum+t.speedBytesPerSecond,0);
    $('#copy-rate').textContent=rate?(size(rate)+'/s'):'0 MB/s';
    // Use only observed samples, including copies folded into history.
    if(!samples.length || now-samples.at(-1).at>=1500)samples.push({at:now,rate});
    else samples.at(-1).rate=rate;
    samples=samples.filter(s=>now-s.at<60000).slice(-32);
    const graph=$('svg',block);
    graph.style.visibility=samples.length<2?'hidden':'visible';
    if(samples.length<2)return;
    const max=Math.max(1,...samples.map(s=>s.rate));
    const path=samples.map((s,i)=>(i?'L':'M')+(144*i/(samples.length-1)).toFixed(1)+' '+(39-35*s.rate/max).toFixed(1)).join(' ');
    $('#rate-line').setAttribute('d',path);
    $('#rate-area').setAttribute('d',path+'L144 42H0Z');
  }
  return {bind,update,resetView,cardHtml,syncOptions};
})();
