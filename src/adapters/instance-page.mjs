import { fail } from '../errors.mjs';
import { readAccountName } from './autodl-session.mjs';

const instanceTabs=new WeakSet();
export const isInstanceTab=tab=>instanceTabs.has(tab);

// Use a separate tab in the existing session. Never change the user's current console page.
export async function withInstancePage(adapter,owner,work) {
  if(!adapter.context) fail('LOGIN_CHECK_REQUIRED','请重新打开专用浏览器并检查登录',{status:409});
  const tab=await adapter.context.newPage();
  instanceTabs.add(tab);
  let retained=false;
  const close=()=>tab.close().catch(()=>{});
  // A transfer may keep its own tab for read-only progress updates after the
  // submission releases the browser lock. The observer then owns cleanup.
  const retain=()=>{ retained=true; return close; };
  try {
    const view=Object.create(adapter,{
      page:{value:tab},browser:{value:async()=>tab},
      setSession:{value:(...args)=>adapter.setSession(...args)},
    });
    async function checkOwner() {
      await view.checkPage();
      if(adapter.sessionStatus().accountName!==owner || await readAccountName(tab)!==owner)
        fail('LOGIN_CHECK_REQUIRED','账户已切换，请重新核验登录',{status:409});
    }
    return await work({tab,view,checkOwner,retain});
  } catch(error) {
    retained=false;
    throw error;
  } finally { if(!retained) await close(); }
}
