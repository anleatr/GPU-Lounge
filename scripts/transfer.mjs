import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { throw new Error('无法读取 JSON 文件 '+file); }
}
function origin(env) {
  let value=env.GPU_LOUNGE_URL;
  if(!value) {
    let directory=env.AUTODL_RUNTIME_DIR;
    if(!directory) {
      const home=process.platform==='darwin' ? path.join(os.homedir(),'Library','Application Support','GPU-Lounge')
        : process.platform==='win32' ? path.join(env.APPDATA,'AutoDL GPU 候机室') : null;
      const pref=home && path.join(home,'runtime-location.json');
      directory=pref && fs.existsSync(pref) ? readJson(pref).directory : home ? path.join(home,'runtime') : '.runtime';
    }
    value=readJson(path.join(directory,'local-api.json')).origin;
  }
  if(typeof value!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value) || Number(value.split(':').pop())>65535)
    throw new Error('仅支持 http://127.0.0.1 加本机端口');
  return value;
}

// No redirects, credential files or implicit retries. Keep the request ID across process restarts.
export async function runTransferCommand(args,env=process.env) {
  const [command,arg,proof]=args;
  const count={list:1,find:2,preflight:2,submit:2,get:2,refresh:2,verify:3,'resolve-not-submitted':3,
    instances:1,clone:2,task:2,'cardless-check':2,'cardless-start':2,'cardless-receipt':2};
  if(count[command]!==args.length)
    throw new Error('用法：node scripts/transfer.mjs preflight|submit <请求.json> 或 list、find <请求号>、get|refresh|watch <任务ID>、verify|resolve-not-submitted <任务ID> <核验.json>、instances、clone <任务.json>、task <任务ID>、cardless-check|cardless-start <开机.json>、cardless-receipt <请求号>');
  let route='/api/transfers',data;
  if(command==='instances') {route='/api/autodl/instances';data={};}
  if(command==='clone') {
    route='/api/tasks';
    data=readJson(arg);
    if(data?.mode!=='clone' || !data.sourceId) throw new Error('请明确指定 mode 为 clone 及源实例 sourceId');
  }
  if(command==='task') {
    if(!/^[a-f0-9-]{36}$/.test(arg)) throw new Error('克隆任务 ID 格式错误');
    route='/api/tasks/'+arg;
  }
  if(command.startsWith('cardless-')) {
    route='/api/autodl/start-without-gpu';
    if(command==='cardless-receipt') route+='?requestId='+encodeURIComponent(arg);
    else {
      if(command==='cardless-check') route+='/preflight';
      data=readJson(arg);
    }
  }
  if(command==='find') route+='?requestId='+encodeURIComponent(arg);
  if(command==='preflight'||command==='submit') {
    if(command==='preflight') route+='/preflight';
    data=readJson(arg);
  }
  if(['get','refresh','verify','resolve-not-submitted'].includes(command)) {
    if(!/^[0-9a-f-]{36}$/.test(arg)) throw new Error('拷贝任务 ID 格式错误');
    route+='/'+arg;
    if(command!=='get') {
      route+='/'+command;
      data=command==='refresh'?{}:readJson(proof);
    }
  }
  const base=origin(env);
  const home=await fetch(base+'/',{redirect:'error',signal:AbortSignal.timeout(5000)});
  const token=home.ok && (await home.text()).match(/name="local-token" content="([0-9a-f]{64})"/)?.[1];
  if(!token) throw new Error('无法取得 GPU-Lounge 本机访问令牌，请检查服务地址');
  const response=await fetch(base+route,{redirect:'error',signal:AbortSignal.timeout(120000),
    headers:{'X-Local-Token':token,'Content-Type':'application/json'},
    ...(data!==undefined?{method:'POST',body:JSON.stringify(data)}:{})});
  const result=await response.json();
  if(!response.ok) throw new Error((result.error||response.status)+' · '+(result.message||'本地请求失败'));
  return result;
}

// The desktop service monitors the original progress dialog. Reading the
// cached receipt here never submits, opens a console page or clicks a control.
export async function watchTransfer(id,env=process.env,report=console.log,wait=delay) {
  let previous;
  for (;;) {
    const item=await runTransferCommand(['get',id],env);
    const {transferId,status,progress,copiedSize,speed,tracking,reason,checkedAt}=item;
    const {totalSizeBytes,estimatedProgress,etaSeconds}=item;
    const line=JSON.stringify({transferId,status,progress,copiedSize,speed,totalSizeBytes,estimatedProgress,etaSeconds,tracking,reason,checkedAt});
    if(line!==previous) report(line);
    if(!tracking || status!=='copying') return item;
    previous=line;
    await wait(2000);
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const watch=process.argv[2]==='watch' && process.argv.length===4;
    const result=watch ? await watchTransfer(process.argv[3]) : await runTransferCommand(process.argv.slice(2));
    if(!watch) console.log(JSON.stringify(result,null,2));
    if(result.canSubmit===false || result.status==='failed') process.exitCode=2;
  } catch(error) {
    console.error(error.message);
    if(process.argv[2]==='cardless-start') console.error('请先用 cardless-receipt 查询原请求号，并同步实例核实状态。');
    if(process.argv[2]==='submit') console.error('请先用 find 和原请求号查询回执，勿更换请求号重发。');
    process.exitCode=1;
  }
}
