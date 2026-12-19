import { fail } from '../errors.mjs';
import { readAccountName } from './autodl-session.mjs';

// Use a separate tab in the existing session. Never change the user's current console page.
export async function withInstancePage(adapter,owner,work) {
  if(!adapter.context) fail('LOGIN_CHECK_REQUIRED','请重新打开专用浏览器并检查登录',{status:409});
  const tab=await adapter.context.newPage();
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
    return await work({tab,view,checkOwner});
  } finally { await tab.close().catch(()=>{}); }
}
