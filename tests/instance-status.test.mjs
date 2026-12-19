import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInstanceRow,readInstanceRows } from '../src/adapters/dom.mjs';
import { publicInstance } from '../src/instances.mjs';

const base='abcde123-11223344 北京B区 RTX 4090 × 1卡 ';
test('无卡状态的独立标签、换行、半角括号及操作菜单',()=>{
  for (const status of ['无卡模式','无卡开机','无卡模式开机','运行中 (无卡)','无卡模式\n运行中','无卡运行中','已开机 · 无卡模式']) {
    const source=parseInstanceRow(base+status+' 更多','',status);
    assert.equal(source.runningWithoutGpu,true,status);
    assert.equal(source.running,false);
    const model=publicInstance(source);
    assert.equal(model.status,'运行中（无卡模式）');
    assert.equal(model.sshAvailable,true);
    assert.equal(model.cloneable,false);
  }
  for(const status of ['已关机','关机中','无卡开机中','无卡模式开机失败','无卡模式启动中','无卡模式切换中','状态待确认']) {
    const source=parseInstanceRow(base+status+' 更多 无卡模式开机','',status);
    assert.equal(publicInstance(source).sshAvailable,false,status);
    assert.equal(source.runningWithoutGpu,false,status);
  }
  for(const status of ['无卡开机','无卡模式开机','运行中（无卡开机）'])
    assert.equal(parseInstanceRow(base+status).runningWithoutGpu,true,status);
  assert.equal(parseInstanceRow(base+'更多 无卡模式开机').runningWithoutGpu,false);
  assert.equal(parseInstanceRow(base+'无卡模式\n更多').runningWithoutGpu,true);
  assert.equal(parseInstanceRow(base+'已关机 无卡模式开机').runningWithoutGpu,false);
  assert.equal(parseInstanceRow(base+'运行中 无卡模式开机','', '运行中').running,true);
});
test('分离表头和原生表格都只读取实际状态列，识别无卡图标并忽略同名按钮',()=>{
  const head={rows:[{cells:[{textContent:'实例名称',cellIndex:0},{textContent:'实例 状态',cellIndex:1}]}]};
  const icon={title:'无卡模式',getAttribute:()=>null,closest:()=>null,getClientRects:()=>[{}]};
  const state={...icon,title:'',innerText:'运行中',querySelectorAll:()=>[icon]};
  const row={innerText:base+'运行中 更多',cells:[{},state],closest:()=>({closest:()=>({querySelector:()=>head})})};
  const [snapshot]=readInstanceRows([row],false);
  assert.equal(parseInstanceRow(snapshot.text,'',snapshot.statusText).runningWithoutGpu,true);
  row.closest=()=>({tHead:head});
  icon.closest=()=>({});
  assert.equal(readInstanceRows(row,false)[0].statusText,'运行中');
});
