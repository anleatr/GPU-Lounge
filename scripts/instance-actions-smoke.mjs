import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { cardlessAction, withCardlessPage } from '../src/adapters/cardless.mjs';
import { DATA_ROOT } from '../src/transfers.mjs';
import { transferPageAction,withTransferPage } from '../src/adapters/transfer.mjs';

const request={sourceInstanceId:'test0001-aaaaaaaa',targetInstanceId:'test0002-bbbbbbbb',
  sourcePath:'outputs/test-001',disk:'data',requestId:'synthetic'};
const owner='Synthetic';
const url='https://www.autodl.com/console/instance/list';

// The fixture has no scripts or assets from the console. Start with the dangerous tab selected.
function setup({sourceInstanceId:source,targetInstanceId:target}) {
  document.body.innerHTML='<div class="navigator"><div class="user-info"><span>Synthetic</span><i class="icon-mianxingxiala"></i></div></div>'+
    '<table><tbody><tr><td>'+source+'</td><td><button id="more" aria-controls="menu">更多操作</button></td></tr>'+
    '<tr><td>'+target+'</td><td><button>更多操作</button></td></tr></tbody></table>'+
    '<ul hidden id="menu"><li>克隆实例</li><li>释放实例</li><li id="copy">跨实例拷贝数据</li></ul>'+
    '<section role="dialog" hidden><h2>跨实例拷贝数据</h2>'+
    '<div role="tab" id="system" class="is-active">拷贝系统盘</div><div role="tab" id="data" aria-controls="panel">拷贝数据盘</div>'+
    '<div id="panel" role="tabpanel" hidden><div class="el-form-item"><label>源实例</label><span id="src">'+source+'</span></div>'+
    '<div class="el-form-item"><label>目标实例</label><select><option value="">选择实例</option><option>'+target+'</option></select></div>'+
    '<div class="el-form-item"><label>源路径</label>/root/autodl-tmp/<input id="path"></div>'+
    '<div class="el-form-item"><label>目标路径</label><span id="dst">/root/autodl-tmp/</span></div>'+
    '<div id="quota">今日剩余次数：3</div></div><button id="accept">确定</button><button>取消</button></section>';
  const q=s=>document.querySelector(s);
  window.clicks=[];
  document.onclick=e=>window.clicks.push(e.target.id || 'unexpected');
  q('#more').onclick=()=>q('#menu').hidden=false;
  q('#copy').onclick=()=>{q('#menu').hidden=true;q('section').hidden=false;};
  q('#data').onclick=()=>{
    q('#system').className='';q('#data').className='is-active';q('#panel').hidden=false;
  };
  q('#accept').onclick=()=>{
    q('section').hidden=true;
    document.body.insertAdjacentHTML('beforeend','<div role="alert">拷贝任务已提交，任务ID: mock-001</div>');
  };
}

export async function exerciseTransferPage(page) {
  const run=(action,extra={})=>page.evaluate(transferPageAction,{action,request,owner,root:DATA_ROOT,...extra});
  let closed=false;
  const adapter={
    context:{newPage:async()=>({
      evaluate:(fn,arg)=>page.evaluate(fn,arg),waitForTimeout:async()=>{},close:async()=>{closed=true;},
    })},
    sessionStatus:()=>({accountName:owner}),checkPage:async()=>{},
    findInstanceRow:async id=>({info:{id,ids:[id]}}),
  };
  await page.evaluate(setup,request);
  await withTransferPage(adapter,owner,async consolePage=>{
    const check=await consolePage.prepare(request);
    assert.equal(check.remaining,3);
    assert.equal(check.targetRoot,DATA_ROOT);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data']);
    let marked=false;
    const receipt=await consolePage.submit(request,()=>{marked=true;});
    assert.ok(marked);
    assert.equal(receipt.status,'submitted');
    assert.equal(receipt.platformId,'mock-001');
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data','accept']);
    assert.ok((await run('outcome',{prior:['拷贝任务已提交，任务ID: mock-001']})).wait);
  });
  assert.ok(closed);
  await page.evaluate(()=>{document.querySelector('[role=alert]').textContent='拷贝任务提交未成功';});
  assert.equal((await run('outcome')).status,'needs_verification');
  await page.evaluate(setup,request);
  assert.match((await run('more',{owner:'Other'})).reason,/账户/);
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div class="geetest_panel">验证</div>'));
  assert.match((await run('more')).reason,/验证码/);
  await page.evaluate(()=>document.querySelector('.geetest_panel').remove());
  for(const act of ['more','menu','tab','choose','path']) assert.ok((await run(act)).ok,act);
  assert.equal((await run('check')).remaining,3);
  for(const [selector,property,value] of [
    ['#src','textContent',request.targetInstanceId],['select','value',''],['#path','value','*'],
    ['#dst','textContent','/root/'],['#system','className','is-active'],
    ['#data','className',''],['#accept','disabled',true],['#quota','textContent','当日剩余可拷贝次数：0 次'],
    ['#quota','textContent','剩余拷贝次数：未知'],['#quota','textContent','确认覆盖目标目录'],
  ]) {
    const old=await page.evaluate(([selector,prop,value])=>{
      const node=document.querySelector(selector),old=node[prop];node[prop]=value;return old;
    },[selector,property,value]);
    const result=await run('submit');
    assert.ok(!result.ok && (result.wait||result.reason),selector+' '+value);
    await page.evaluate(([selector,prop,old])=>{document.querySelector(selector)[prop]=old;},[selector,property,old]);
  }
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data']);
  await page.evaluate(req=>{
    const row=document.createElement('tr');
    row.innerHTML=['mock-001','数据盘',req.sourceInstanceId,req.targetInstanceId,req.sourcePath,'拷贝中','42%']
      .map(x=>'<td>'+x+'</td>').join('');
    document.querySelector('tbody').append(row);
  },request);
  const ticket={request:{...request,platformId:'mock-001'}};
  assert.equal((await run('records')).result,null);
  assert.equal((await run('records',ticket)).result.progress,42);
  await page.evaluate(()=>{
    const cells=document.querySelector('tbody tr:last-child').cells;
    cells[4].textContent='成功';cells[5].textContent='未知';
  });
  assert.equal((await run('records',{request:{...ticket.request,sourcePath:'成功'}})).result,null);
  await page.evaluate(sourcePath=>{
    const cells=document.querySelector('tbody tr:last-child').cells;
    cells[4].textContent=sourcePath;cells[5].textContent='拷贝中';
  },request.sourcePath);
  await page.evaluate(()=>document.querySelector('tr:last-child td:last-child').remove());
  assert.equal((await run('records',ticket)).result.progress,null);
  await page.evaluate(()=>{document.querySelector('tr:last-child td:last-child').textContent='已完成';});
  assert.equal((await run('records',ticket)).result.status,'completed');
  await page.evaluate(()=>{
    document.querySelector('table').createTHead().innerHTML='<tr><th>任务号</th><th>磁盘</th><th>源</th><th>目标</th><th>源路径</th><th>进度</th><th>实际落点</th></tr>';
    document.querySelector('tbody tr:last-child').insertCell().textContent='/root/autodl-tmp/test-001';
  });
  assert.equal((await run('records',ticket)).result.actualDestination,DATA_ROOT+'test-001');
  await page.evaluate(()=>document.querySelector('tbody').append(document.querySelector('tbody tr:last-child').cloneNode(true)));
  assert.equal((await run('records',ticket)).result,null);
  await page.evaluate(setup,request);
  await page.evaluate(id=>{
    document.querySelector('select').outerHTML='<div class="el-select"><input readonly id="choose"></div>'+
      '<ul hidden><li class="el-select-dropdown__item" id="selected">'+id+'</li></ul>';
    const option=document.querySelector('#selected'),input=document.querySelector('#choose');
    input.onclick=()=>{option.parentElement.hidden=false;};
    option.onclick=()=>{input.value=id;option.parentElement.hidden=true;};
  },request.targetInstanceId);
  for(const act of ['more','menu','tab','choose','option','path']) assert.ok((await run(act)).ok,act);
  assert.equal((await run('check')).remaining,3);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data','choose','selected']);
}

function setupCardless(instanceId) {
  document.body.innerHTML='<div class="navigator"><div class="user-info"><span>Synthetic</span><i class="icon-mianxingxiala"></i></div></div>'+
    '<table><tbody><tr><td>'+instanceId+'</td><td id="state">已关机</td><td><button>开机</button><button id="more" aria-controls="menu">更多</button></td></tr></tbody></table>'+
    '<ul id="menu" hidden><li>开机</li><li>克隆实例</li><li>释放实例</li><li id="start">无卡模式开机</li></ul>'+
    '<div class="el-message-box" hidden><span id="prompt">确认对 '+instanceId+' 无卡模式开机？</span><button id="ok">确定</button><button>取消</button></div>';
  const q=s=>document.querySelector(s);
  window.clicks=[];
  document.onclick=e=>window.clicks.push(e.target.id || 'unexpected');
  q('#more').onclick=()=>q('#menu').hidden=false;
  q('#start').onclick=()=>{q('#menu').hidden=true;q('.el-message-box').hidden=false;};
  q('#ok').onclick=()=>{q('.el-message-box').hidden=true;q('#state').textContent='无卡模式';};
}

export async function exerciseCardlessPage(page) {
  const instanceId=request.targetInstanceId;
  const run=action=>page.evaluate(cardlessAction,{action,instanceId,owner});
  const adapter={
    context:{newPage:async()=>({
      evaluate:(fn,arg)=>page.evaluate(fn,arg),waitForTimeout:async()=>{},close:async()=>{},
    })},
    sessionStatus:()=>({accountName:owner}),checkPage:async()=>{},
    findInstanceRow:async()=>({row:{evaluate:()=>page.evaluate(()=>[{
      text:document.querySelector('tr').innerText,statusText:document.querySelector('#state').innerText,
    }])}}),
  };
  await page.evaluate(setupCardless,instanceId);
  await withCardlessPage(adapter,owner,async consolePage=>{
    await consolePage.prepare(instanceId);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more']);
    let marked=0;
    const outcome=await consolePage.start(instanceId,()=>marked++);
    assert.equal(marked,1);
    assert.equal(outcome.status,'running_without_gpu');
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','start','ok']);
  });
  for(const [selector,key,change] of [
    ['#start','textContent','开机'],['#start','className','is-disabled'],['#state','textContent','运行中'],
    ['.user-info span','textContent','Other'],['#more','aria-controls','other-menu'],['td','textContent',request.sourceInstanceId],
  ]) {
    await page.evaluate(setupCardless,instanceId);
    assert.ok((await run('open')).ok);
    await page.evaluate(([selector,key,value])=>{
      const el=document.querySelector(selector);
      if(key.startsWith('aria-')) el.setAttribute(key,value); else el[key]=value;
    },[selector,key,change]);
    assert.ok(!(await run('start')).ok);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more']);
  }
  for(const prompt of ['确认开机？','确认对 '+request.sourceInstanceId+' 无卡模式开机？',
    '确认对 '+instanceId+' 普通开机？','无卡模式开机失败，是否充值？']) {
    await page.evaluate(setupCardless,instanceId);
    assert.ok((await run('open')).ok);
    assert.ok((await run('start')).ok);
    await page.evaluate(value=>{document.querySelector('#prompt').textContent=value;},prompt);
    assert.ok((await run('outcome')).reason);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','start']);
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const executablePath=[process.env.AI_TEST_BROWSER,chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file=>file && fs.existsSync(file));
  const browser=await chromium.launch({executablePath,headless:true});
  try {
    const context=await browser.newContext({offline:true,serviceWorkers:'block'});
    await context.route('**/*',route=>route.request().url()===url
      ?route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}):route.abort());
    const page=await context.newPage();
    await page.goto(url);
    await exerciseTransferPage(page);
    await exerciseCardlessPage(page);
    console.log('合成控制台数据盘拷贝与无卡开机验收通过');
  } finally { await browser.close(); }
}
