import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { cardlessAction, withCardlessPage } from '../src/adapters/cardless.mjs';
import { instanceMenuAction } from '../src/adapters/instance-menu.mjs';
import { DATA_ROOT } from '../src/transfers.mjs';
import { transferPageAction,withTransferPage } from '../src/adapters/transfer.mjs';

const request={sourceInstanceId:'test0001-aaaaaaaa',targetInstanceId:'test0002-bbbbbbbb',
  sourcePath:'outputs/test-001',disk:'data',requestId:'synthetic'};
const owner='Synthetic';
const url='https://www.autodl.com/console/instance/list';

function fixtureAdapter(page,onClose=()=>{}) {
  return {
    context:{newPage:async()=>({
      evaluate:(fn,arg)=>page.evaluate(fn,arg),waitForTimeout:ms=>page.waitForTimeout(ms),close:async()=>onClose(),
    })},
    sessionStatus:()=>({accountName:owner}),checkPage:async()=>{},
    findInstanceRow:async id=>({info:{id,ids:[id]},row:page.locator('tbody tr').filter({hasText:id})}),
  };
}

function menuStep(page,kind,action,extra={}) {
  const instanceId=kind==='transfer'?request.sourceInstanceId:request.targetInstanceId;
  return page.evaluate(instanceMenuAction,{action,kind,instanceId,owner,...extra});
}

async function checkClickMenu(page,kind) {
  assert.ok((await menuStep(page,kind,'bind')).ok);
  assert.ok((await menuStep(page,kind,'check')).closed);
  await page.evaluate(()=>document.querySelector('#more').click());
  assert.ok((await menuStep(page,kind,'check')).ok);
  if(kind==='transfer') assert.ok((await menuStep(page,kind,'openCopy')).ok);
}

// AutoDL mounts a delayed dropdown outside the table and links it via aria-controls.
// A click without mouse entry must not reveal this menu.
function setupHover() {
  const button=document.querySelector('#more'), menu=document.querySelector('#menu');
  button.textContent='更多';
  button.className='el-button el-dropdown-selfdefine';
  button.onclick=null;
  const wrapper=document.createElement('div');
  wrapper.className='el-dropdown';
  wrapper.setAttribute('aria-describedby','el-popper-123');
  button.replaceWith(wrapper);
  wrapper.append(button);
  menu.id='dropdown-menu-123';
  menu.className='el-dropdown-menu';
  button.setAttribute('aria-controls',menu.id);
  const group=document.createElement('div');
  for(const li of [...menu.children]) {
    li.className='el-dropdown-menu__item';
    li.setAttribute('aria-disabled','false');
    li.innerHTML='<span>'+li.textContent+'</span>';
    group.append(li);
  }
  menu.append(group);
  const popper=document.createElement('div');
  popper.id='el-popper-123';
  menu.replaceWith(popper);
  popper.append(menu);
  wrapper.onmouseenter=()=>setTimeout(()=>{menu.hidden=false;},80);
  const copy=document.querySelector('#copy');
  if(copy) copy.onclick=()=>{menu.hidden=true;document.querySelector('section').hidden=false;};
  document.body.insertAdjacentHTML('beforeend','<ul id="other-menu"><li>无卡模式开机</li><li>跨实例拷贝数据</li></ul>');
}

// The fixture has no scripts or assets from the console. Start with the dangerous tab selected.
function setup({sourceInstanceId:source,targetInstanceId:target}) {
  delete window.__loungeCopy;
  document.body.innerHTML='<div class="navigator"><div class="user-info"><span>Synthetic</span><i class="icon-mianxingxiala"></i></div></div>'+
    '<table><tbody><tr><td>'+source+'</td><td><button id="more" aria-controls="menu">更多操作</button></td></tr>'+
    '<tr><td>'+target+'</td><td><button>更多操作</button></td></tr></tbody></table>'+
    '<ul hidden id="menu"><li>克隆实例</li><li>释放实例</li><li id="copy">跨实例拷贝数据</li></ul>'+
    '<section role="dialog" hidden><h2>跨实例拷贝数据</h2>'+
    '<div role="tab" id="system" class="is-active">拷贝系统盘</div><div role="tab" id="data" aria-controls="panel">拷贝数据盘</div>'+
    '<div id="panel" role="tabpanel" hidden><div class="el-form-item"><label>源实例</label><span id="src">'+source+'</span></div>'+
    '<div class="el-form-item"><label>目标实例</label><select><option value="">选择实例</option><option>'+target+'</option></select></div>'+
    '<div class="el-form-item is-required"><label class="el-form-item__label">源实例数据路径：</label>'+
      '<div class="el-form-item__content"><div class="el-input el-input-group el-input-group--prepend">'+
        '<div class="el-input-group__prepend">/root/autodl-tmp/</div><input class="el-input__inner" id="path"></div></div></div>'+
    '<div class="el-form-item"><label class="el-form-item__label">目标实例数据路径：</label>'+
      '<div class="el-form-item__content" id="dst">/root/autodl-tmp/</div></div>'+
    '<div id="quota">今日剩余次数：3</div></div><button id="accept">确定</button><button>取消</button></section>';
  const q=s=>document.querySelector(s);
  // AutoDL updates the read-only directory when the source input changes.
  q('#path').oninput=e=>{
    const value=e.target.value;
    q('#dst').textContent='/root/autodl-tmp/'+value.substring(0,value.lastIndexOf('/'));
  };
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

// Element Plus keeps the first form mounted and opens a nested, read-only review.
// Its fixed tip describes both disk types, even for a data-only request.
function setupCopyReview(req) {
  const q=css=>document.querySelector(css);
  const dialog=q('section');
  dialog.className='el-dialog copydata-dialog';
  const labels=dialog.querySelectorAll('.el-form-item label');
  ['源实例：','目标实例：','源实例数据路径：','目标实例数据路径：'].forEach((value,i)=>{labels[i].textContent=value;});
  q('#system').className='';
  q('#panel').hidden=false;
  q('#data').outerHTML='<label id="data" class="el-radio-button is-active" role="radio" aria-checked="true">拷贝数据盘</label>';
  q('#quota').textContent='今日剩余拷贝次数：7';
  if(q('select')) q('select').outerHTML='<div class="el-select"><input readonly id="choose" value="'+req.targetInstanceId+'(目标)"></div>';
  const warning='请确认以下拷贝信息。拷贝时如果有同名文件将被覆盖，此外拷贝系统盘时会首先清空目标实例的系统盘（其他盘不受影响），防止系统文件冲突无法开机';
  const field=(css,label,content)=>'<div class="el-form-item '+css+'"><label class="el-form-item__label">'+label+
    '：</label><div class="el-form-item__content">'+content+'</div></div>';
  const submit=q('#accept').onclick;
  q('#accept').onclick=()=>{
    dialog.insertAdjacentHTML('beforeend','<div class="el-overlay-dialog"><div class="el-dialog" role="dialog" id="review">'+
      '<span class="el-dialog__title">跨实例拷贝数据</span><div class="el-dialog__body">'+
      '<div role="alert" class="el-alert el-alert--warning copy-tip">'+warning+'</div>'+
      field('source-instance','源实例',req.sourceInstanceId+' <span>(源)</span>')+
      field('target-instance','目标实例',req.targetInstanceId+' <span>(目标)</span>')+
      field('copy-data','拷贝数据','<div>数据盘</div><div>源实例路径：/root/autodl-tmp/'+req.sourcePath+
        '</div><div>目标实例数据路径：'+q('#dst').textContent+'</div>')+
      '</div><div class="el-dialog__footer"><button>取消</button><button id="begin" class="el-button el-button--primary">开始</button></div></div></div>');
    q('#begin').onclick=submit;
  };
}

export async function exerciseTransferPage(page) {
  const run=(action,extra={})=>page.evaluate(transferPageAction,{action,request,owner,root:DATA_ROOT,...extra});
  let closed=false;
  const adapter=fixtureAdapter(page,()=>{closed=true;});
  await page.evaluate(setup,request);
  await page.evaluate(()=>{
    document.querySelector('#panel').insertAdjacentHTML('beforeend','<p>数据盘容量：80 GB</p><p>源目录大小：1.25 GiB</p>');
  });
  await withTransferPage(adapter,owner,async consolePage=>{
    const check=await consolePage.prepare(request);
    assert.equal(check.reason,undefined);
    assert.equal(check.totalSizeBytes,1.25*1024**3);
    assert.equal(check.remaining,3);
    assert.equal(check.targetRoot,DATA_ROOT);
    assert.equal(await page.locator('#dst').textContent(),DATA_ROOT+'outputs');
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
  for(const [sourcePath,expected] of [
    ['test-001',DATA_ROOT],
    ['outputs/archive/test-001',DATA_ROOT+'outputs/archive'],
    ['outputs/实验 1/run',DATA_ROOT+'outputs/实验 1'],
  ]) {
    await page.evaluate(setup,request);
    await withTransferPage(adapter,owner,async consolePage=>{
      const check=await consolePage.prepare({...request,sourcePath});
      assert.equal(check.reason,undefined,sourcePath);
      assert.equal(check.targetRoot,DATA_ROOT);
      assert.equal(await page.locator('#dst').textContent(),expected);
      assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data']);
    });
  }
  await page.evaluate(setup,request);
  await page.evaluate(setupCopyReview,request);
  await withTransferPage(adapter,owner,async consolePage=>{
    const preview=await consolePage.prepare(request);
    assert.equal(preview.remaining,7);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy']);
    const result=await consolePage.submit(request,()=>{});
    assert.equal(result.status,'submitted',result.reason);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  });
  // A short-lived receipt can precede the progress window. Retain this
  // page past submit and release it only when its observer is done.
  await page.evaluate(setup,request);
  await page.evaluate(setupCopyReview,request);
  await page.evaluate(()=>{
    document.querySelector('#accept').addEventListener('click',()=>{
      document.querySelector('#begin').addEventListener('click',()=>{
        setTimeout(()=>document.body.insertAdjacentHTML('beforeend',
          '<div role="dialog"><span>拷贝中</span><progress value="0.15"></progress></div>'),280);
      });
    });
  });
  closed=false;
  const observer=await withTransferPage(adapter,owner,async consolePage=>{
    await consolePage.prepare(request);
    const receipt=await consolePage.submit(request,()=>{});
    assert.equal(receipt.status,'copying');
    assert.equal(receipt.progress,15);
    assert.equal(receipt.platformId,'mock-001');
    return consolePage.observe(request);
  });
  assert.equal(closed,false);
  await page.evaluate(()=>{document.querySelector('progress').outerHTML='<span>拷贝完成</span>';});
  assert.equal((await observer.read()).status,'completed');
  await observer.close();
  assert.equal(closed,true);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  async function reviewCopy() {
    await page.evaluate(setup,request);
    await page.evaluate(setupCopyReview,request);
    await checkClickMenu(page,'transfer');
    for(const act of ['tab','choose','path','submit']) assert.ok((await run(act)).ok,act);
    assert.equal((await run('outcome')).review,true);
  }
  await reviewCopy();
  await page.evaluate(()=>{document.querySelector('#begin').onclick=null;});
  assert.ok((await run('start')).ok);
  assert.ok(!(await run('start')).ok);
  assert.ok((await run('outcome')).wait);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  for(const change of [
    ()=>{document.querySelector('.source-instance .el-form-item__content').textContent='wrong001-aaaaaaaa';},
    ()=>{document.querySelector('.target-instance .el-form-item__content').textContent='wrong002-bbbbbbbb';},
    ()=>{document.querySelector('.copy-data .el-form-item__content div').textContent='系统盘';},
    ()=>{document.querySelector('.copy-data .el-form-item__content div:nth-child(2)').textContent='源实例路径：/root/autodl-tmp/*';},
    ()=>{document.querySelector('.copy-data .el-form-item__content div:last-child').textContent='目标实例数据路径：/root/';},
    ()=>{document.querySelector('.copy-data .el-form-item__content div:last-child').textContent='目标实例数据路径：/root/autodl-tmp/';},
    ()=>{document.querySelector('#dst').textContent='/root/autodl-tmp/other';},
    ()=>{document.querySelector('#dst').contentEditable='true';},
    ()=>{document.querySelector('.el-input-group__prepend').textContent='/root/';},
    ()=>{document.querySelector('.copy-tip').textContent='目标文件已存在，是否覆盖？';},
    ()=>{document.querySelector('#review').insertAdjacentHTML('afterbegin','<div>目标存在同名文件</div>');},
    ()=>{document.querySelector('#system').className='is-active';},
    ()=>{document.querySelector('#choose').value='other003-cccccccc';},
    ()=>{document.querySelector('#path').value='*';},
    ()=>{document.querySelector('#begin').disabled=true;},
    ()=>{document.querySelector('#begin').after(document.querySelector('#begin').cloneNode(true));},
    ()=>{document.body.insertAdjacentHTML('beforeend','<div class="el-message-box">请确认覆盖</div>');},
    ()=>{document.querySelector('.user-info span').textContent='Other';},
  ]) {
    await reviewCopy();
    await page.evaluate(change);
    assert.ok((await run('start')).reason,change.toString());
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept']);
  }
  // A separate progress window appears after "开始". It can be the only
  // evidence even when there is no platform task ID or task history table.
  async function showProgress(meter=false) {
    await reviewCopy();
    await page.evaluate(useMeter=>{
      document.querySelector('#begin').onclick=()=>{
        document.querySelector('section').hidden=true;
        if(useMeter) {
          document.body.insertAdjacentHTML('beforeend',
            '<aside>内存 <div role="progressbar" aria-valuenow="19">19%</div></aside>'+
            '<div id="live" class="el-dialog" role="dialog"><span class="el-dialog__title">跨实例拷贝数据</span>'+
            '<div class="el-dialog__body"><div role="alert" class="el-alert el-alert--warning">'+
            '如需终止可点击取消，取消后已拷贝的数据仍然存在</div><div class="progress">'+
            '<div class="main-progress"><div class="text"><span class="left">极速拷贝中...</span>'+
            '<span class="right"><span>95.78MB/s</span><span><span>9.97GB</span></span></span></div>'+
            '<div class="progress-container"><div class="progress-content"><div class="progress-bar" style="width:99%"></div></div></div>'+
            '</div></div></div><div class="el-dialog__footer"><button>取消</button><button disabled>关闭</button></div></div>');
          return;
        }
        document.body.insertAdjacentHTML('beforeend',
          '<aside>数据盘 70.86%</aside><div id="live" class="el-dialog" role="dialog">'+
          '<span class="el-dialog__title">数据盘拷贝进度</span><p>正在拷贝</p>'+
          '<div class="el-progress" role="progressbar" aria-valuenow="0" aria-valuemax="100"></div>'+
          '<button id="hide">关闭</button></div>');
      };
    },meter);
    assert.ok((await run('start')).ok);
  }
  await showProgress(true);
  assert.deepEqual(await run('outcome'),{status:'copying',progressSource:'dialog',progress:null,speed:'95.78MB/s',copiedSize:'9.97GB'});
  await page.evaluate(()=>{
    document.querySelector('.progress-bar').style.width='94%';
    document.querySelector('.main-progress .right').innerHTML='<span>101.09 MB/s</span><span>13.77 GB</span>';
  });
  assert.deepEqual(await run('progress'),{status:'copying',progressSource:'dialog',progress:null,speed:'101.09MB/s',copiedSize:'13.77GB'});
  await page.evaluate(()=>{
    document.querySelector('.main-progress .right').textContent='99.70 MB/s 16.76 GB / 23.70 GB';
    document.querySelector('#live').insertAdjacentHTML('afterend','<p>总大小：888 GB</p>');
  });
  assert.equal((await run('progress')).totalSize,'23.70GB');
  await page.evaluate(()=>document.querySelector('#live').insertAdjacentHTML('beforeend','<p>拷贝总量：80 GB</p>'));
  assert.equal((await run('progress')).totalSize,undefined,'冲突的总量不参与估算');
  await page.evaluate(()=>document.querySelector('.main-progress .right').textContent='99.70 MB/s 16.76 GB');
  assert.equal((await run('progress')).totalSize,'80GB');
  await page.evaluate(()=>{
    document.querySelector('.progress').innerHTML='<div class="success"><span></span><span>拷贝完成</span></div>';
    for(const b of document.querySelectorAll('#live button')) b.disabled=!b.disabled;
  });
  assert.equal((await run('progress')).status,'completed');
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  await showProgress(true);
  await page.evaluate(()=>{document.querySelector('.main-progress .right').textContent='--';});
  assert.deepEqual(await run('outcome'),{status:'copying',progressSource:'dialog',progress:null,speed:null,copiedSize:null});
  await page.evaluate(()=>{document.querySelector('.main-progress .left').textContent='拷贝失败';});
  assert.equal((await run('progress')).status,'failed');
  await showProgress();
  assert.deepEqual(await run('outcome'),{status:'copying',progressSource:'dialog',progress:0});
  await page.evaluate(()=>document.querySelector('#live').insertAdjacentHTML('beforeend','<p>目标实例数据路径：/root/autodl-tmp/outputs</p>'));
  assert.equal((await run('progress')).status,'copying');
  await page.evaluate(()=>document.querySelector('[role=progressbar]').setAttribute('aria-valuenow','32.5'));
  assert.equal((await run('progress')).progress,32.5);
  await page.evaluate(()=>document.querySelector('[role=progressbar]').outerHTML='<span class="el-progress__text">100%</span>');
  assert.deepEqual(await run('progress'),{status:'copying',progressSource:'dialog',progress:100});
  await page.evaluate(()=>{document.querySelector('#live p').textContent='数据盘拷贝完成';});
  assert.equal((await run('progress')).status,'completed');
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  await showProgress();
  await page.evaluate(()=>{document.querySelector('[role=progressbar]').remove();});
  assert.equal((await run('outcome')).progress,null);
  await page.evaluate(()=>{document.querySelector('#live p').textContent='拷贝完成后会自动关闭';});
  assert.equal((await run('progress')).status,'copying');
  await page.evaluate(()=>{document.querySelector('#live p').textContent='拷贝失败';});
  assert.equal((await run('progress')).status,'failed');
  await showProgress();
  await page.evaluate(()=>document.querySelector('#live').remove());
  assert.ok((await run('progress')).wait);
  for(const change of [
    ()=>{document.querySelector('#live p').textContent='是否确认覆盖同名文件？';},
    ()=>{document.querySelector('#live p').textContent='正在拷贝系统盘';},
    ()=>{document.querySelector('#live p').textContent='正在拷贝 other003-cccccccc';},
    ()=>{document.querySelector('#live').insertAdjacentHTML('beforeend','<p>目标实例数据路径：/root/autodl-tmp/other</p>');},
    ()=>{document.querySelector('#live').insertAdjacentHTML('beforeend','<progress value="0.5"></progress>');},
  ]) {
    await showProgress();
    await page.evaluate(change);
    assert.equal((await run('outcome')).status,'needs_verification',change.toString());
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','accept','begin']);
  }
  await showProgress();
  assert.equal((await run('progress',{request:{...request,requestId:'another'}})).status,'needs_verification');
  await page.evaluate(()=>document.querySelector('.user-info span').textContent='Other');
  assert.match((await run('progress')).reason,/账户/);
  for(const [message,status,pattern] of [
    ['发起失败','failed',/失败/],
    ['源目录不存在','failed',/源文件或目录/],
    ['剩余次数不足','failed',/次数不足/],
    ['同名冲突','needs_verification',/同名/],
    ['请补充确认','needs_verification',/额外确认/],
  ]) {
    await page.evaluate(setup,request);
    await page.evaluate(value=>{
      document.querySelector('#accept').onclick=()=>{
        const notice=document.createElement('div');
        notice.className=value==='请补充确认'?'el-message-box':'el-message';
        notice.textContent=value;
        document.body.append(notice);
      };
    },message);
    await withTransferPage(adapter,owner,async consolePage=>{
      await consolePage.prepare(request);
      const outcome=await consolePage.submit(request,()=>{});
      assert.equal(outcome.status,status);
      assert.match(outcome.reason,pattern);
    });
  }
  await page.evaluate(setup,request);
  assert.match((await menuStep(page,'transfer','bind',{owner:'Other'})).reason,/账户/);
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div class="geetest_panel">验证</div>'));
  assert.match((await menuStep(page,'transfer','bind')).reason,/验证码/);
  await page.evaluate(()=>document.querySelector('.geetest_panel').remove());
  await checkClickMenu(page,'transfer');
  for(const act of ['tab','choose','path']) assert.ok((await run(act)).ok,act);
  assert.equal((await run('check')).remaining,3);
  await page.evaluate(()=>{
    const field=document.querySelector('#dst').parentElement;
    field.after(field.cloneNode(true));
  });
  for(const action of ['check','submit']) assert.match((await run(action)).reason,/目标数据盘落点不明确/);
  await page.evaluate(()=>document.querySelector('#dst').parentElement.nextElementSibling.remove());
  for(const [selector,property,value] of [
    ['#src','textContent',request.targetInstanceId],['select','value',''],['#path','value','*'],
    ['#dst','textContent','/root/'],['#dst','textContent',DATA_ROOT],['#dst','textContent',DATA_ROOT+'other'],
    ['#dst','textContent',DATA_ROOT+'outputs/../other'],['#dst','textContent',DATA_ROOT+'outputs/test-001'],
    ['#dst','textContent',DATA_ROOT+'out puts'],['#dst','textContent',DATA_ROOT+'outputs /tmp/other'],
    ['#dst','hidden',true],['#dst','textContent',''],['#dst','contentEditable','true'],
    ['#dst','innerHTML','<input value="/root/autodl-tmp/outputs">'],
    ['.el-input-group__prepend','textContent','/root/'],['#system','className','is-active'],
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
  assert.equal((await run('check')).targetRoot,DATA_ROOT);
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
  await checkClickMenu(page,'transfer');
  for(const act of ['tab','choose','option','path']) assert.ok((await run(act)).ok,act);
  assert.equal((await run('check')).remaining,3);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','copy','data','choose','selected']);

  await page.mouse.move(1,1);
  await page.evaluate(setup,request);
  await page.evaluate(setupHover);
  await page.evaluate(()=>{
    const labels=document.querySelectorAll('.el-form-item label');
    ['源实例：','*目标实例：','源实例数据路径：','目标实例数据路径：'].forEach((value,i)=>{labels[i].textContent=value;});
    document.querySelector('#quota').textContent='今日剩余拷贝次数：3';
    document.querySelector('#system').className='';
    document.querySelector('#panel').hidden=false;
    document.querySelector('#data').outerHTML='<label class="el-radio-button is-active" role="radio" aria-checked="true"><span>拷贝数据盘</span></label>';
    document.querySelector('section').insertAdjacentHTML('afterbegin','<div role="alert">仅支持同地区实例间的数据盘拷贝</div>');
  });
  await withTransferPage(adapter,owner,async consolePage=>{
    const check=await consolePage.prepare(request);
    assert.equal(check.reason,undefined);
    assert.equal(check.remaining,3);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['copy']);
  });
  await page.evaluate(setup,request);
  await menuStep(page,'transfer','bind');
  await page.evaluate(()=>{
    document.querySelector('#menu').hidden=false;
    const item=document.querySelector('#copy');
    item.setAttribute('aria-disabled','true');
  });
  assert.match((await menuStep(page,'transfer','check')).reason,/不可用/);
  await page.evaluate(()=>{
    const item=document.querySelector('#copy');
    item.removeAttribute('aria-disabled');
    item.after(item.cloneNode(true));
  });
  assert.match((await menuStep(page,'transfer','check')).reason,/不唯一/);
  assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
  await page.evaluate(setup,request);
  await menuStep(page,'transfer','bind');
  await page.evaluate(()=>document.querySelector('#more').setAttribute('aria-controls','other-menu'));
  assert.match((await menuStep(page,'transfer','check')).reason,/变化/);
  assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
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
  const menu=q('#menu');
  q('#start').onclick=()=>{menu.hidden=true;q('.el-message-box').hidden=false;};
  q('#ok').onclick=()=>{q('.el-message-box').hidden=true;q('#state').textContent='无卡模式';};
}

// Reproduce the visible message box from the console. AutoDL omits the instance ID here.
function setupCardlessPrompt() {
  document.querySelector('.el-message-box').innerHTML=
    '<div class="el-message-box__title"></div><button aria-label="Close"></button>'+
    '<div class="el-message-box__message"><div>确认无卡模式开机吗？</div>'+
    '<div id="config">无卡模式配置为:0.5核心CPU，2GB内存，无GPU卡</div>'+
    '<div id="price">配置费用:￥0.10/时，最低消费￥0.01</div></div>'+
    '<button>取消</button><button id="ok" class="el-button el-button--primary">确定</button>';
}

export async function exerciseCardlessPage(page) {
  const instanceId=request.targetInstanceId;
  const run=action=>page.evaluate(cardlessAction,{action,instanceId,owner});
  const adapter=fixtureAdapter(page);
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
  await page.mouse.move(1,1);
  await page.evaluate(setupCardless,instanceId);
  await page.evaluate(setupHover);
  await withCardlessPage(adapter,owner,async consolePage=>{
    await consolePage.prepare(instanceId);
    assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
    await page.evaluate(()=>{const item=document.querySelector('#start');item.replaceWith(item.cloneNode(true));});
    assert.match((await menuStep(page,'cardless','start')).reason,/变化/);
    assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
  });
  for(const [selector,key,change] of [
    ['#start','textContent','开机'],['#start','className','is-disabled'],['#state','textContent','运行中'],
    ['.user-info span','textContent','Other'],['#more','aria-controls','other-menu'],['td','textContent',request.sourceInstanceId],
  ]) {
    await page.evaluate(setupCardless,instanceId);
    await checkClickMenu(page,'cardless');
    await page.evaluate(([selector,key,value])=>{
      const el=document.querySelector(selector);
      if(key.startsWith('aria-')) el.setAttribute(key,value); else el[key]=value;
    },[selector,key,change]);
    assert.ok(!(await menuStep(page,'cardless','start')).ok);
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more']);
  }
  // Include the real hover-only trigger and a dialog that outlives the first poll.
  await page.mouse.move(1,1);
  await page.evaluate(setupCardless,instanceId);
  await page.evaluate(setupHover);
  await page.evaluate(setupCardlessPrompt);
  await page.evaluate(()=>{
    document.querySelector('#ok').onclick=()=>setTimeout(()=>{
      document.querySelector('.el-message-box').hidden=true;
      document.querySelector('#state').textContent='无卡模式';
    },300);
  });
  await withCardlessPage(adapter,owner,async consolePage=>{
    await consolePage.prepare(instanceId);
    assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
    const result=await consolePage.start(instanceId,()=>{});
    assert.equal(result.status,'running_without_gpu');
    assert.deepEqual(await page.evaluate(()=>window.clicks),['start','ok']);
  });
  async function openPrompt() {
    await page.evaluate(setupCardless,instanceId);
    await checkClickMenu(page,'cardless');
    assert.ok((await menuStep(page,'cardless','start')).ok);
    await page.evaluate(setupCardlessPrompt);
  }
  await openPrompt();
  assert.ok((await run('outcome')).confirmed);
  assert.ok((await run('afterConfirmation')).wait);
  assert.ok((await run('outcome')).wait);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','start','ok']);
  await page.evaluate(()=>{document.querySelector('#price').textContent='请再次确认';});
  assert.match((await run('afterConfirmation')).reason,/额外确认/);
  assert.deepEqual(await page.evaluate(()=>window.clicks),['more','start','ok']);

  for(const change of [
    ()=>{document.querySelector('#price').textContent='配置费用:￥1.00/时，最低消费￥0.01';},
    ()=>{document.querySelector('#config').textContent='无卡模式配置为:0.5核心CPU，2GB内存，1张GPU卡';},
    ()=>{document.querySelector('.el-message-box__message div').textContent='确认普通开机吗？';},
    ()=>{document.querySelector('#ok').className='';},
    ()=>{document.querySelector('#ok').disabled=true;},
    ()=>{document.querySelector('#more').setAttribute('aria-controls','another-menu');},
    ()=>{document.querySelector('#more').removeAttribute('aria-controls');},
    ()=>{const row=document.querySelector('tr');row.replaceWith(row.cloneNode(true));},
    ()=>{const el=document.querySelector('#more');el.replaceWith(el.cloneNode(true));},
    ()=>{document.querySelector('#state').textContent='开机中';},
    ()=>{document.querySelector('.user-info span').textContent='Other';},
    ()=>{window.__loungeInstanceMenu.clickedAt-=7000;},
    ()=>{document.querySelector('.el-message-box').insertAdjacentHTML('beforeend','<input type="checkbox">');},
    ()=>{document.body.insertAdjacentHTML('beforeend','<div role="dialog">另一确认框</div>');},
  ]) {
    await openPrompt();
    await page.evaluate(change);
    assert.ok((await run('outcome')).reason,change.toString());
    assert.deepEqual(await page.evaluate(()=>window.clicks),['more','start']);
  }
  for(const prompt of ['确认开机？','确认对 '+request.sourceInstanceId+' 无卡模式开机？',
    '确认对 '+instanceId+' 普通开机？','无卡模式开机失败，是否充值？']) {
    await page.evaluate(setupCardless,instanceId);
    await checkClickMenu(page,'cardless');
    assert.ok((await menuStep(page,'cardless','start')).ok);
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
