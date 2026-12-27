// Runs in the disposable console tab. The dropdown is mounted outside the table.
// Keep the exact row, trigger and checked item across renders, including the final click.
export function instanceMenuAction({action,kind,instanceId,owner}) {
  const cardless=kind==='cardless';
  const label=cardless?'无卡模式开机':'跨实例拷贝数据';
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
  if(all(document,'[role=dialog],.el-dialog,.el-message-box,[role=alertdialog]').length) return stop('控制台有其他弹窗，请先处理');
  const rows=all(document,'table tbody tr').filter(r=>ids(r).includes(instanceId));
  if(rows.length!==1 || ids(rows[0]).length!==1) return stop('实例行已变化或 ID 不唯一');
  const row=rows[0];
  if(cardless && (!/已关机/.test(text(row)) || /运行中|已开机|开机中|关机中|释放中|启动中|创建中|克隆中|失败/.test(text(row))))
    return stop('请先核对目标实例确实已关机');
  const more=all(row,'button,[role=button],.el-button').filter(b=>/^(更多|更多操作)$/.test(text(b)));
  if(more.length!==1 || disabled(more[0])) return stop('无法确认实例唯一可用的「更多」按钮');
  const button=more[0];
  const wrapper=button.closest('.el-dropdown');
  const menuId=button.getAttribute('aria-controls') || button.getAttribute('aria-describedby') || wrapper?.getAttribute('aria-describedby');
  if(action==='bind') {
    window.__loungeInstanceMenu={row,button,instanceId,owner,kind,menuId};
    return {ok:true};
  }
  const bound=window.__loungeInstanceMenu;
  if(bound?.row!==row || bound.button!==button || bound.instanceId!==instanceId || bound.owner!==owner ||
    bound.kind!==kind || (bound.menuId && bound.menuId!==menuId) || bound.clicked)
    return stop('实例行或菜单已变化，请重新预检');
  if(menuId && button.hasAttribute('aria-controls')) {
    const triggers=document.querySelectorAll('[aria-controls="'+CSS.escape(menuId)+'"]');
    if(triggers.length!==1) return stop('多个按钮指向同一实例菜单，已停止');
  }
  const menus=menuId ? [...document.querySelectorAll('#'+CSS.escape(menuId))] : all(wrapper || row,'.el-dropdown-menu,[role=menu]');
  if(menus.length>1) return stop('无法唯一确认实例菜单');
  const menu=menus[0];
  if(!visible(menu)) return {closed:true,wait:'实例「更多」菜单未展开'};
  const choices=all(menu,'li,[role=menuitem],.el-dropdown-menu__item').filter(el=>text(el)===label);
  if(!choices.length) return {wait:'实例菜单已展开，但未找到「'+label+'」'};
  if(choices.length!==1 || disabled(choices[0])) return stop('「'+label+'」不可用或不唯一');
  if(action==='check') {
    bound.menuId=menuId;
    bound.menu=menu;
    bound.item=choices[0];
    return {ok:true};
  }
  if(bound.menu!==menu || bound.item!==choices[0]) return stop('菜单项已变化，请重新预检');
  if(action==='start' && cardless) {
    // Keep the verified row and trigger through the confirmation, which may omit the ID.
    bound.alerts=all(document,'.el-message,.el-notification,[role=alert]').map(text);
    bound.clickedAt=performance.now();
  } else if(action!=='openCopy' || kind!=='transfer') return stop('无效的实例操作');
  bound.clicked=true;
  choices[0].click();
  return {ok:true};
}

export async function prepareInstanceMenu(tab,row,params,block) {
  const step=action=>tab.evaluate(instanceMenuAction,{...params,action});
  const bound=await step('bind');
  if(!bound.ok) block(bound.reason);
  // Element Plus opens on pointer entry after a delay. A DOM click alone never moves the pointer.
  const more=row.getByRole('button',{name:/^更多(?:操作)?$/});
  await more.hover({timeout:3000}).catch(()=>block('无法悬停到实例的「更多」按钮，请重新预检'));
  for(let attempt=0;attempt<30;attempt++) {
    const result=await step('check');
    if(result.ok) return;
    if(!result.wait || attempt===29) block(result.reason || result.wait);
    // Use a real pointer click once for click-triggered menus. Never toggle an open dropdown.
    if(attempt===5 && result.closed)
      await more.click({timeout:3000}).catch(()=>block('无法展开实例的「更多」菜单，请重新预检'));
    await tab.waitForTimeout(150);
  }
}
