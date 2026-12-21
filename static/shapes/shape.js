'use strict';
const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (v,dec=1) => Number.isFinite(v) ? v.toFixed(dec) : '—';
const pct = (v,dec=1) => Number.isFinite(v) ? fmt(v,dec)+'%' : '—';
const signed = v => Number.isFinite(v) ? (v>0?'+':'') + pct(v,2) : '—';
const color = v => v>0?'up':v<0?'down':'';
const finished = r => r.state==='已满十日';
const countIf = (rows,fn) => rows.filter(fn).length;
const share = (k,n) => n ? 100*k/n : null;
const after = r => r.day>'2026-04-30';
const num = n => n.toLocaleString('zh-CN');
const gates = [
  [-1,'基础金叉','base'],[0,'严格结构','shape'],[70,'≥ 70 分','score70'],[75,'≥ 75 分','score75'],
  [80,'高相似 ≥ 80 分','high'],[85,'极高相似 ≥ 85 分','strict'],[90,'≥ 90 分','score90']
];
const combos = new Map([['active',0],['strong',80]]);
const strength = ['rs','atr'];
let level=80;
const factors = {
  rs:['RS20 ≥ 80',r=>r.rs>=80], atr:['ATR14% ≥ 4%',r=>r.atr>=4],
  er:['趋势效率 ≥ 0.5',r=>r.er>=0.5], cmf:['CMF10 ≥ 0.15',r=>r.cmf>=.15],
  upvol:['上涨量占比 ≥ 65%',r=>r.upvol>=65], recentVol:['三日量比 ≥ 1.5',r=>r.recentVol>=1.5],
  high:['突破 55 日前高',r=>r.high55>0], flat:['五日无回撤',r=>r.dd5===0],
  r5:['五日涨幅 ≥ 5%',r=>r.r5>=5], r10:['十日涨幅 ≥ 10%',r=>r.r10>=10]
};
const fields = [
  ['r3','三日涨幅 ≥ %'],['r5','五日涨幅 ≥ %'],['r10','十日涨幅 ≥ %'],
  ['amplitude','十日振幅 ≥ %'],['amplitude','十日振幅 ≤ %',true],
  ['dd5','五日回撤 ≤ %',true],['dd10','十日回撤 ≤ %',true],
  ['speed','MA5 三日升幅 ≥ %'],['volume','十日均量倍数 ≥'],['rs','RS20 ≥'],['atr','ATR14% ≥ %']
];
const comparisons = [[[], '不加条件'],[strength,'相对强度 + 真实波幅'],...Object.keys(factors).map(k=>[[k],factors[k][0]])];
let historyData,watch,templates,backtest=[],recent=[],visible=[],page=0,tab='watch',selected=new Set();
let baseline,earlier,twoYears,fiveYears,years=2,periods=[],changing=false;
let riskDays;
function boardLabel(){
  return ['沪深主板',$('star').checked?'科创板':'',$('gem').checked?'创业板':''].filter(Boolean).join('、');
}
function inUniverse(r){
  const code=r.symbol.slice(2);
  if(r.symbol.startsWith('bj')||code.startsWith('92')||/ST/i.test(r.name.replace(/\s/g,''))||
     r.signalST||riskDays.has(r.symbol+'/'+r.day))return false;
  if(code.startsWith('688'))return $('star').checked;
  if(/^30[012]/.test(code))return $('gem').checked;
  return true;
}
const fieldParam=([key,,max])=>(max?'max_':'min_')+key;
function filterOptions(){
  const options=new URLSearchParams();
  for(const key of ['star','gem'])if(!$(key).checked)options.set(key,'0');
  const combo=activeCombo();
  options.set('preset',combo||currentGate()[2]);
  if(!combo&&selected.size)options.set('factors',Object.keys(factors).filter(key=>selected.has(key)).join(','));
  fields.forEach((field,i)=>{
    if(Number.isFinite(input(i).valueAsNumber))options.set(fieldParam(field),input(i).value);
  });
  return options;
}
function restoreFilters(options){
  for(const key of ['star','gem'])$(key).checked=options.get(key)!=='0';
  const preset=options.get('preset');
  level=combos.get(preset)??gates.find(([, ,key])=>key===preset)?.[0]??80;
  selected=new Set(combos.has(preset)?strength:(options.get('factors')||'').split(',').filter(k=>Object.hasOwn(factors,k)));
  fields.forEach((field,i)=>{
    const value=options.get(fieldParam(field));
    input(i).value=value&&Number.isFinite(Number(value))?value:'';
  });
  $('custom').open=fields.some((_,i)=>input(i).value!=='');
}
function saveOptions(){
  if(location.protocol==='file:')return;
  const url=new URL(location.href);
  url.searchParams.set('years',years);
  for(const key of ['star','gem','factors',...fields.map(fieldParam)])url.searchParams.delete(key);
  for(const [key,value] of filterOptions())url.searchParams.set(key,value);
  history.replaceState(null,'',url);
}

// Store only screening inputs, never prices, backtest results or the viewing period.
const comboStorageKey='stock-screener.14608.combos.v1';
let savedCombos=[],editingCombo=null,preferredCombo='';
function readCombos(){
  const rows=JSON.parse(localStorage.getItem(comboStorageKey)??'[]');
  if(!Array.isArray(rows)||!rows.every(r=>typeof r?.name==='string'&&typeof r.params==='string'&&typeof r.summary==='string'))
    throw new Error('搭配记录格式错误');
  return rows;
}
function markSavedCombo(){
  const params=filterOptions().toString();
  const matches=savedCombos.filter(row=>row.params===params);
  const active=matches.find(row=>row.name===preferredCombo)||matches[0];
  for(const b of $('saved-combos').querySelectorAll('[data-saved]'))
    b.setAttribute('aria-pressed',String(b.dataset.saved===active?.name));
}
function renderSavedCombos(){
  const group=$('saved-combos');
  group.replaceChildren();
  for(const row of savedCombos){
    const pair=document.createElement('span'),use=document.createElement('button'),edit=document.createElement('button');
    use.textContent=row.name;
    use.dataset.saved=row.name;
    use.title=row.name+' · '+row.summary;
    use.onclick=()=>{
      preferredCombo=row.name;
      restoreFilters(new URLSearchParams(row.params));
      applyFilters();
    };
    edit.textContent='⋯';
    edit.title='编辑或删除搭配';
    edit.setAttribute('aria-label','编辑搭配 '+row.name);
    edit.setAttribute('aria-haspopup','dialog');
    edit.onclick=()=>openCombo(row);
    pair.append(use,edit);
    group.append(pair);
  }
  markSavedCombo();
}
function loadCombos(){
  try{
    savedCombos=readCombos();
    renderSavedCombos();
    $('combo-status').textContent='';
  }catch{
    $('combo-status').textContent='无法读取本地搭配，请检查浏览器的网站存储设置。';
  }
}
function currentSummary(){
  return boardLabel()+' · '+$('combination').textContent;
}
function openCombo(row=null){
  editingCombo=row;
  $('combo-title').textContent=row?'编辑搭配':'保存自定义搭配';
  $('combo-name').value=row?.name||'';
  $('combo-preview').textContent=row?.summary||currentSummary();
  $('replace-combo').checked=false;
  $('replace-label').hidden=!row||row.params===filterOptions().toString();
  $('delete-combo').hidden=!row;
  $('combo-error').textContent='';
  $('combo-dialog').showModal();
  $('combo-name').select();
}
function commitCombo(remove=false){
  const name=$('combo-name').value.trim();
  const error=$('combo-error');
  if(!remove&&!name){
    error.textContent='请输入搭配名称。';
    $('combo-name').focus();
    return;
  }
  try{
    const rows=readCombos();
    const index=editingCombo?rows.findIndex(r=>r.name===editingCombo.name):-1;
    if(editingCombo&&(index<0||rows[index].params!==editingCombo.params)){
      error.textContent='这组搭配已在其他标签页更改，请取消后重新打开。';
      return;
    }
    if(remove){
      if(!window.confirm('确定删除搭配“'+editingCombo.name+'”吗？'))return;
      rows.splice(index,1);
    }else{
      const reserved=[...$('presets').children].some(b=>b.textContent===name);
      if(reserved||rows.some((r,i)=>i!==index&&r.name===name)){
        error.textContent='名称已使用，请换一个名称。';
        $('combo-name').select();
        return;
      }
      const next=editingCombo&&!$('replace-combo').checked?{...editingCombo,name}:
        {name,params:filterOptions().toString(),summary:currentSummary()};
      if(index<0)rows.push(next);
      else rows[index]=next;
    }
    localStorage.setItem(comboStorageKey,JSON.stringify(rows));
    savedCombos=rows;
  }catch{
    error.textContent='保存失败，请检查浏览器是否允许此网站存储数据。';
    return;
  }
  preferredCombo=remove?'':name;
  $('combo-dialog').close();
  renderSavedCombos();
  $('combo-status').textContent='';
}
function initCombos(){
  loadCombos();
  $('save-combo').onclick=()=>openCombo();
  $('cancel-combo').onclick=()=>$('combo-dialog').close();
  $('delete-combo').onclick=()=>commitCombo(true);
  $('combo-form').onsubmit=e=>{e.preventDefault();commitCombo();};
  $('replace-combo').onchange=e=>{
    $('combo-preview').textContent=e.target.checked?currentSummary():editingCombo.summary;
  };
  window.addEventListener('storage',e=>{if(e.key===comboStorageKey||e.key===null)loadCombos();});
}
const pageSize=12;
const input = i => $('f'+i);
const same = keys => keys.length === selected.size && keys.every(k=>selected.has(k)) && fields.every((_,i)=>input(i).value==='');
const currentGate = () => gates.find(([score])=>score===level);
const activeCombo = () => same(strength) ? [...combos].find(([,score])=>score===level)?.[0] : null;
const gate = (r,threshold) => threshold<0 || (r.passed && r.score>=threshold);
const pass = (r,keys) => keys.every(k=>factors[k][1](r));
function anniversary(end,offset,extra=0){
  const [y,m,d]=end.split('-').map(Number);
  const last=new Date(Date.UTC(y-offset,m,0)).getUTCDate();
  return new Date(Date.UTC(y-offset,m-1,Math.min(d,last)+extra)).toISOString().slice(0,10);
}
function rebuildHistory(){
  const end=watch.end;
  const key=r=>r.symbol+'/'+r.day;
  const merged=new Map(baseline.records.map(r=>[key(r),r]));
  for(const r of [...watch.archive,...watch.records])merged.set(key(r),r);
  const records=[...merged.values()];
  const windowFor=(n,rows)=>{
    const start=anniversary(end,n,1);
    return {start,end,records:rows.filter(r=>r.day>=start&&r.day<=end)};
  };
  twoYears=windowFor(2,records);
  if(earlier)fiveYears=windowFor(5,records.concat(earlier.records));
  historyData=years===5?fiveYears:twoYears;
}
function buildPeriods(){
  const {start,end}=historyData;
  periods=[{value:'all',start,end,label:'完整'+years+'年',match:()=>true}];
  if(years===5){
    periods.push({value:'early',start,end:anniversary(end,2),label:'较早3年',match:r=>r.day<twoYears.start},
      {value:'recent',start:twoYears.start,end,label:'最近2年',match:r=>r.day>=twoYears.start});
  }
  for(let i=0;i<years;i++){
    const from=anniversary(end,i+1,1),to=anniversary(end,i);
    periods.push({value:'year'+i,start:from,end:to,label:from+' 至 '+to,match:r=>r.day>=from&&r.day<=to});
  }
  if(start<='2026-04-30')periods.push({value:'before',start,end:'2026-04-30',label:'截至 2026-04-30 已满十日',match:r=>finished(r)&&r.end<='2026-04-30'},
    {value:'after',start:'2026-05-01',end,label:'2026-05-01 起的金叉',match:after});
  $('period').replaceChildren(...periods.map(p=>new Option(p.label,p.value)));
}
async function chooseYears(value){
  if(changing)return;
  changing=true;
  const bar=$('years'),status=$('period-status');
  bar.setAttribute('aria-busy','true');
  for(const b of bar.children)b.disabled=true;
  try{
    if(value===5&&!fiveYears){
      status.textContent='正在载入更早三年的样本，当前仍显示近2年…';
      if(!window.shapeEarlier)await new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src='earlier.js?v=1';
        script.onload=resolve;
        script.onerror=reject;
        document.head.append(script);
      });
      const ext=await decode(window.shapeEarlier);
      if(ext.split!==baseline.start||ext.end!==baseline.end||!ext.records.length||
          ext.records.some(r=>r.day<ext.start||r.day>=ext.split))throw new Error('历史区间不一致');
      earlier=ext;
      rebuildHistory();
    }
    years=value;
    historyData=years===5?fiveYears:twoYears;
    status.textContent='';
    buttons('years','years',years);
    buildPeriods();
    update();
    setTab('history');
    saveOptions();
  }catch(error){
    status.textContent='未能加载所选周期，当前显示近'+years+'年。请重新点击周期按钮。';
    console.error(error);
  }finally{
    changing=false;
    bar.removeAttribute('aria-busy');
    for(const b of bar.children)b.disabled=false;
  }
}
function yearTable(rows,period){
  const groups=periods.filter(p=>!['after','before'].includes(p.value));
  const values=groups.map(p=>stats(rows.filter(p.match)));
  $('splits').querySelector('tbody').innerHTML=groups.map((p,i)=>{
    const v=values[i];
    return `<tr tabindex="0" data-index="${i}" class="${period===p?'active':''}"><td>${p.label}</td><td>${v.k} / ${num(v.n)}</td>
      <td><div class="bar"><i style="--rate:${v.rate||0}%"></i><b>${pct(v.rate)}</b></div></td>
      <td>${pct(share(v.end,v.n))}</td><td>${signed(v.median)}</td><td>${pct(share(v.risk,v.n))}</td></tr>`;
  }).join('');
  $('year-note').textContent=years===5?
    `较早3年触及率 ${pct(values[1].rate)}（${values[1].k}/${num(values[1].n)}）　最近2年 ${pct(values[2].rate)}（${values[2].k}/${num(values[2].n)}）`:
    '展开查看每年的触及率与回撤风险';
}
async function decode(encoded) {
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
}
function stats(rows) {
  const d=rows.filter(finished),n=d.length,k=countIf(d,r=>r.hit),z=1.96;
  const sorted=d.map(r=>r.close10).sort((a,b)=>a-b);
  const median=n ? (sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2 : null;
  const p=k/n, mid=(p+z*z/(2*n))/(1+z*z/n),err=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n);
  return {n,k,rate:share(k,n),end:countIf(d,r=>r.close10>=10),risk:countIf(d,r=>r.adverse<=-10),
    mean:n?sorted.reduce((a,b)=>a+b,0)/n:null,median,days:new Set(d.map(r=>r.day)).size,
    ci:n?pct(100*(mid-err))+' – '+pct(100*(mid+err)):'—'};
}
function buttons(id, key, value) {
  for(const el of $(id).querySelectorAll('button')) el.setAttribute('aria-pressed',String(String(value)===el.dataset[key]));
}
function applyFilters(){
  update();
  saveOptions();
}
function activate(keys,score=level) {
  level=score;
  selected=new Set(keys);
  fields.forEach((_,i)=>input(i).value='');
  applyFilters();
}
function update() {
  const keys=Object.keys(factors).filter(key=>selected.has(key));
  const more=fields.map(([key,,max],i)=>[key,max,input(i).valueAsNumber]).filter(a=>Number.isFinite(a[2]));
  const extra=r=>pass(r,keys)&&more.every(([key,max,val])=>max?r[key]<=val:r[key]>=val);
  buttons('gates','level',level);
  const combo=activeCombo();
  buttons('presets','preset',combo||(same([])?'none':''));
  markSavedCombo();
  const description=level>0?'严格结构 · 相似度 ≥ '+level+' 分':currentGate()[1];
  const terms=keys.map(k=>factors[k][0]);
  fields.forEach(([,label],i)=>{
    const value=input(i).valueAsNumber;
    if(Number.isFinite(value))terms.push(label.endsWith('%')?label.slice(0,-1)+value+'%':label+' '+value);
  });
  $('combination').textContent=(terms.length&&!combo?'自定义 · ':'')+[description,...terms].join('  +  ');
  for (const el of $('chips').children) el.setAttribute('aria-pressed',String(selected.has(el.dataset.key)));
  const period=periods.find(p=>p.value===$('period').value);
  const universe=historyData.records.filter(r=>!r.example&&inUniverse(r));
  const base=universe.filter(period.match);
  yearTable(universe.filter(r=>gate(r,level)&&extra(r)),period);
  const group=base.filter(r=>gate(r,level));
  backtest=group.filter(extra);
  recent=watch.records.filter(r=>inUniverse(r)&&gate(r,level)&&extra(r));
  const s=stats(backtest),b=stats(base),other=stats(base.filter(extra)),later=stats(backtest.filter(after));
  const metric=(title,v,sub)=>`<div>${title}<strong>${v}</strong><small>${sub}</small></div>`;
  $('dates').innerHTML=`<b>近${years}年回测　${period.start} — ${period.end}${period.value==='before'?'　·　已满十日':''}</b><span>${boardLabel()}　·　已排除 7 只模板股　·　按信号计</span>`;
  $('metrics').innerHTML=[
    metric('十日内触及净 +10%',pct(s.rate),`${s.k} / ${num(s.n)} 笔 · 第 2 至 10 日`),
    metric('第十日收盘净收益 ≥10%',pct(share(s.end,s.n)),`${s.end} / ${num(s.n)} 笔 · 未提前卖出`),
    metric('第十日净收益中位数',signed(s.median),'平均 '+signed(s.mean)),
    metric('期间曾浮亏 ≥10%',pct(share(s.risk,s.n)),`${s.risk} / ${num(s.n)} 笔 · 含买入日`)
  ].join('');
  const evidence=[
    `同区间基础金叉触及率 <b>${pct(b.rate)}</b>（${b.k}/${num(b.n)}）`,
    (keys.length||more.length) && level>=0 ? `仅加所选附加条件、去掉形态限制为 <b>${pct(other.rate)}</b>（${other.k}/${num(other.n)}）`:'',
    $('period').value==='all'?`2026 年 5 月起本方案为 <b>${pct(later.rate)}</b>（${later.k}/${later.n}）`:''
  ].filter(Boolean).join('，');
  $('summary').innerHTML=`<div>${evidence}。</div><div>共 ${num(backtest.length)} 个信号，${backtest.length-s.n} 个不计入统计，有效信号分布在 ${s.days} 天。触及率 95% 参考区间为 ${s.ci}。${s.n<50?'<b class="warning">样本偏少，请谨慎解读。</b>':''}</div>`;
  const today=countIf(recent,r=>r.day===watch.end);
  $('latest').textContent=`${watch.end.slice(5)} 入选 ${today} 只　·　近 30 个交易日 ${recent.length} 次　↘`;
  renderWatchStatus();
  $('latest').disabled=false;
  const first=stats(group);
  const strong=stats(group.filter(r=>pass(r,['rs','atr'])));
  const vs=stats(base.filter(r=>pass(r,['rs','atr'])));
  $('insight').textContent='在当前形态门槛下，同时要求 RS20 ≥ 80 且 ATR14% ≥ 4%，触及率从 '+pct(first.rate)+' 变为 '+pct(strong.rate)+'（'+strong.k+'/'+strong.n+'），期间曾浮亏至少 10% 的比例从 '+pct(share(first.risk,first.n))+' 变为 '+pct(share(strong.risk,strong.n))+'。只在基础金叉上加这两项，触及率为 '+pct(vs.rate)+'（'+vs.k+'/'+vs.n+'）。比较时请同时看样本量和下行风险。';
  $('compare').querySelector('tbody').innerHTML=comparisons.map(([k,label],i)=>{
    const v=stats(group.filter(r=>pass(r,k))),diff=v.n?v.rate-first.rate:null;
    return `<tr data-index="${i}" tabindex="0" class="${same(k)?'active':''}"><td>${label}</td><td>${v.n} / ${first.n-v.n}</td><td>${v.k} / ${v.n}</td>
      <td><div class="bar"><i style="--rate:${v.rate||0}%"></i><b>${pct(v.rate)}</b></div></td>
      <td class="${color(diff)}">${diff>0?'+':''}${fmt(diff)}</td><td>${pct(share(v.end,v.n))}</td><td>${signed(v.median)}</td><td>${pct(share(v.risk,v.n))}</td></tr>`;
  }).join('');
  rebuildDates();
}
function setTab(value) {
  tab=value;
  buttons('tabs','tab',value);
  $('query').value=$('outcome').value=$('day').value='';
  rebuildDates();
}
function rebuildDates() {
  const live=tab==='watch', rows=live?recent:backtest,days=live?[...watch.days].reverse():[...new Set(rows.map(r=>r.day.slice(0,7)))].sort().reverse();
  const chosen=$('day').value,counts={};
  for(const r of rows){ const key=live?r.day:r.day.slice(0,7); counts[key]=(counts[key]||0)+1; }
  $('day').innerHTML='<option value="">'+(live?'近 30 个交易日':'所有月份')+'</option>'+days.map(d=>`<option value="${d}">${d} · ${counts[d]||0} 笔</option>`).join('');
  if(days.includes(chosen)) $('day').value=chosen;
  $('coverage').textContent=live?`截至 ${watch.end}，最新行情 ${watch.fresh}/${watch.total} 只，${watch.eligible} 只满 550 根日线。跟踪名单保留模板股，独立于回测区间。`:
    '近'+years+'年 · '+$('period').selectedOptions[0].text+' · 行情截至 '+historyData.end+'。未满十日显示截至当日的收盘净收益，暂不计入胜率。';
  filterList();
}
function filterList() {
  const query=$('query').value.replace(/\s/g,'').toLowerCase(),state=$('outcome').value,order=$('order').value;
  visible=(tab==='watch'?recent:backtest).filter(r=>r.day.startsWith($('day').value)&&
    (r.symbol+r.name).replace(/\s/g,'').toLowerCase().includes(query) && (!state || (state==='ok'?finished(r)&&r.hit:state==='miss'?finished(r)&&!r.hit:state==='loss'?finished(r)&&r.close10<0:!finished(r))));
  visible.sort((a,b)=>{
    const delta=order==='day'?0:order==='worst'?(a.close10??Infinity)-(b.close10??Infinity):(b[order]??-Infinity)-(a[order]??-Infinity);
    return delta||b.day.localeCompare(a.day)||(b.score||0)-(a.score||0);
  });
  page=0; drawList();
}
function outcome(r) {
  if(finished(r))return r.hit?'第 '+r.hit+' 日触及':'未触及';
  if(r.state==='观察中')return (r.hit?'已触及 · ':'')+'观察中 · '+r.elapsed+' 日';
  return r.state;
}
function drawList() {
  const pages=Math.max(1,Math.ceil(visible.length/pageSize)),start=page*pageSize;
  $('signals').querySelector('tbody').innerHTML=visible.slice(start,start+pageSize).map((r,i)=>
    `<tr tabindex="0" data-index="${start+i}"><td>${esc(r.name)}<small>${r.symbol.slice(2)}</small></td><td>${r.day}</td><td><b>${fmt(r.score)}</b></td>
    <td>${r.passed?templates[r.nearest].name:'—'}</td><td>${fmt(r.rs)}</td><td>${pct(r.atr,2)}</td>
    <td class="${color(r.r5)}">${signed(r.r5)}</td><td>${pct(r.dd10,2)}</td><td>${r.hit?'<em>'+outcome(r)+'</em>':outcome(r)}</td>
    <td class="${color(r.maximum)}">${signed(r.maximum)}</td><td class="${color(r.close10??r.current)}">${signed(r.close10??r.current)}<small>${finished(r)?'第 10 日':r.end?'截至 '+r.end.slice(5):''}</small></td></tr>`).join('');
  $('empty').hidden=!!visible.length;
  $('empty').textContent='当前条件与日期下没有匹配记录。可调整形态门槛、日期或附加条件。';
  $('count').textContent=`共 ${visible.length} 笔　·　${countIf(visible,finished)} 笔已满十日`;
  $('page').textContent=(page+1)+' / '+pages;
  $('prev').disabled=page===0; $('next').disabled=page+1===pages;
  $('csv').disabled=!visible.length;
}
function download() {
  const lines=[['代码','名称','金叉日','形态分','模板','RS20','ATR14%','ER10','CMF10','上涨量占比%','三日量比','3日涨幅%','5日涨幅%','10日涨幅%','10日振幅%','5日回撤%','10日回撤%','MA40距MA60%','状态','次日开盘','目标价','首次触及日','最高净收益%','第十日净收益%','期间相对买价最低%','观察天数','观察截至','截至收盘净收益%']];
  for(const r of visible) lines.push([r.symbol,r.name,r.day,r.score,r.passed?templates[r.nearest].name:'',r.rs,r.atr,r.er,r.cmf,r.upvol,r.recentVol,r.r3,r.r5,r.r10,r.amplitude,r.dd5,r.dd10,r.gap,outcome(r),r.buy,r.target,r.hitDate,r.maximum,r.close10,r.adverse,r.elapsed,r.end,r.current]);
  const body=lines.map(row=>row.map(v=>'"'+(typeof v==='string'&&/^[=+@\-\t\r]/.test(v)?"'":"")+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff',body],{type:'text/csv;charset=utf-8'}));
  a.download='14608选股策略_'+(tab==='watch'?watch.end:'近'+years+'年_'+$('period').selectedOptions[0].text)+'_'+boardLabel()+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
const groups=new Map();
let quotes,paths,currentList=[],currentIndex=0,reveal=false,requestId=0;
const maDays=[5,14,40,60,120,250,550];
async function barsFor(r) {
  if(r.bars)return r.bars;
  const id=r.chunk??(r.chart%64), key='shapeBars'+id;
  if(!groups.has(id)){
    const script=document.createElement('script');
    const loaded=new Promise((ok,fail)=>{
      script.onload=()=>ok(decode(window[key]));
      script.onerror=()=>fail(new Error('无法加载 K 线'));
    });
    groups.set(id,loaded);
    script.src='bars-'+id+'.js?v='+(id>=100000?watch.end:1);
    document.head.append(script);
    loaded.catch(()=>groups.delete(id));
  }
  return (await groups.get(id))[r.chart];
}
function drawChart(r,all) {
  const bars=all.filter(b=>b[0]<=r.day || (reveal&&(!r.end||b[0]<=r.end)));
  const dates=bars.map(b=>b[0]),colors=['#f1f3f6','#f7cc51','#df82fa','#54d7ed','#ed9851','#91b2ff','#a7e678'];
  const axis={type:'category',data:dates,axisLabel:{color:'#9eb3c7',fontSize:10,formatter:v=>v.slice(5)},axisLine:{lineStyle:{color:'#42546a'}},axisTick:{show:false}};
  const flags=[[r.day,'金叉','#eec450']];
  if(reveal&&r.buyDate)flags.push([r.buyDate,'买入','#80c4ff']);
  if(reveal&&r.hitDate)flags.push([r.hitDate,'触及','#f88582']);
  const marks=[{xAxis:r.day,lineStyle:{color:'#eec450',width:1,type:'dashed',opacity:.72}}];
  if(reveal&&r.target)marks.push({yAxis:r.target,lineStyle:{color:'#f88b85',type:'dashed',opacity:.72,width:1}});
  quotes.setOption({
    animation:false,backgroundColor:'#111b26',color:colors,
    legend:{data:maDays.map(n=>'MA'+n),selected:{MA120:false,MA250:false,MA550:false},top:8,itemWidth:12,itemHeight:6,itemGap:9,textStyle:{color:'#dce5ee',fontSize:11}},
    axisPointer:{link:[{xAxisIndex:'all'}]},
    tooltip:{trigger:'axis',confine:true,axisPointer:{type:'cross'},renderMode:'richText',backgroundColor:'#132032ed',borderColor:'#384860',textStyle:{color:'#fff',fontSize:12},
      formatter:args=>{
        const b=bars[args[0].dataIndex];
        return [b[0]+'　'+flags.filter(f=>f[0]===b[0]).map(f=>f[1]).join(' '),
          '开 '+fmt(b[1],3)+'  收 '+fmt(b[2],3),'高 '+fmt(b[3],3)+'  低 '+fmt(b[4],3),
          '成交量 '+num(Math.round(b[5]))+' 手',...maDays.map((n,i)=>'MA'+n+'    '+fmt(b[6+i],3))].join('\n');
      }},
    grid:[{top:58,left:50,right:16,height:'52%'},{left:50,right:16,top:'71%',height:'15%'}],
    xAxis:[{...axis,axisLabel:{show:false}},{...axis,gridIndex:1}],
    yAxis:[{scale:true,axisLabel:{color:'#b5c3cf',fontSize:10},splitLine:{lineStyle:{color:'#293744'}}},
      {gridIndex:1,splitNumber:2,axisLabel:{color:'#a4b2c3',fontSize:10,formatter:v=>fmt(v/1e4)+'万'},splitLine:{show:false}}],
    dataZoom:[{type:'inside',xAxisIndex:[0,1],minValueSpan:8},{type:'slider',xAxisIndex:[0,1],bottom:4,height:15,showDetail:false,brushSelect:false,borderColor:'#34475b'}],
    series:[{type:'candlestick',name:'日线',data:bars.map(b=>[b[1],b[2],b[4],b[3]]),
      itemStyle:{color:'#f16962',color0:'#25bc90',borderColor:'#f16962',borderColor0:'#25bc90'},
      markLine:{symbol:'none',silent:true,label:{show:false},data:marks},
      markPoint:{symbol:'triangle',symbolSize:9,silent:true,label:{show:false},
        data:flags.slice(1).filter(f=>dates.includes(f[0])).map(([d,name,c])=>{
          const up=name==='买入';
          return {coord:[d,bars[dates.indexOf(d)][up?4:3]],symbolRotate:up?0:180,symbolOffset:[0,up?8:-8],itemStyle:{color:c}};
        })}},
      ...maDays.map((n,j)=>({name:'MA'+n,type:'line',symbol:'none',lineStyle:{color:colors[j],width:1.25},itemStyle:{color:colors[j]},data:bars.map(b=>b[6+j])})),
      {type:'bar',name:'成交量',xAxisIndex:1,yAxisIndex:1,data:bars.map(b=>({value:b[5],itemStyle:{color:b[2]>=b[1]?'#f16962':'#25bc90'}}))}
    ]},true);
}
function comparePath() {
  const r=currentList[currentIndex];
  if(!r?.passed)return;
  const i=Number($('ref').value),ref=templates[i],path=r.bars.filter(b=>b[0]<=r.day).slice(-16);
  const normalized=path.map(b=>Number(((b[2]/path.at(-1)[2]-1)*100).toFixed(2)));
  $('refNote').textContent='与 '+ref.name+' 相似度 '+fmt(r.scores[i])+' 分。金叉日收盘设为 0%，向前对齐 15 个交易日。';
  if(!paths) paths=echarts.init($('paths'));
  paths.resize();
  paths.setOption({animation:false,color:['#007568','#d58f37'],grid:{top:42,bottom:26,left:50,right:24},
    tooltip:{trigger:'axis',confine:true,renderMode:'richText',valueFormatter:v=>v+'%'},
    legend:{top:5},xAxis:{type:'category',data:normalized.map((v,j)=>j===15?'金叉':'前'+(15-j)+'日'),axisLabel:{fontSize:10}},
    yAxis:{type:'value',axisLabel:{formatter:'{value}%'},splitLine:{lineStyle:{color:'#e4eceb'}}},
    series:[{name:'当前 · '+r.name,type:'line',data:normalized,symbolSize:4},
      {name:'模板 · '+ref.name,type:'line',data:ref.features.path.map(v=>Number(v.toFixed(2))),lineStyle:{type:'dashed'},symbolSize:4}]},true);
}
async function show(index,list=currentList) {
  const token=++requestId;
  currentList=list;currentIndex=index;
  const r=list[index],isTemplate=list===templates;
  $('stock').textContent=r.name+'　'+r.symbol.slice(2);
  $('stockInfo').textContent=r.day+' 金叉　·　'+(isTemplate?'形态模板':r.passed?'最接近 '+templates[r.nearest].name+'　'+fmt(r.score)+' 分':'基础金叉 · 未通过严格结构');
  $('back').disabled=!index;$('forward').disabled=index===list.length-1;
  $('reference').hidden=true;
  $('note').textContent='';
  if(!$('detail').open)$('detail').showModal();
  $('detail').scrollTop=0;
  if(!quotes)quotes=echarts.init($('kline'));
  quotes.clear();quotes.resize();
  $('timeline').textContent='正在读取 K 线…';
  $('features').innerHTML='';
  buttons('mode','future',reveal?1:0);
  try{
    const bars=await barsFor(r);
    if(token!==requestId)return;
    r.bars=bars;
    const labels=['金色虚线 · '+r.day+' 金叉'];
    if(reveal){
      if(r.buy)labels.push('蓝色 ▲ '+r.buyDate+' 开盘 '+fmt(r.buy,3));
      if(r.target)labels.push('红色虚线 · 目标 '+fmt(r.target,3));
      labels.push(outcome(r)+(r.hit?' '+r.hitDate:''));
      if(r.current!=null)labels.push(r.end+' '+(finished(r)?'第十日':'')+'收盘净收益 '+signed(r.current));
    }else labels.push('已隐藏后续行情');
    $('timeline').innerHTML=labels.map(label=>'<span>'+esc(label)+'</span>').join('');
    $('features').innerHTML=[['三日涨幅',signed(r.r3)],['五日涨幅',signed(r.r5)],['十日涨幅',signed(r.r10)],['十日振幅',pct(r.amplitude)],
      ['五日回撤',pct(r.dd5)],['十日回撤',pct(r.dd10)],['MA40 距 MA60',signed(r.gap)],['十日均量',fmt(r.volume,2)+' 倍'],
      ['RS20',fmt(r.rs)],['ATR14%',pct(r.atr,2)],['ER10',fmt(r.er,2)],['CMF10',fmt(r.cmf,2)],['上涨量占比',pct(r.upvol)],['三日量比',fmt(r.recentVol,2)]]
      .map(([k,v])=>`<span>${k}<b>${v}</b></span>`).join('');
    drawChart(r,bars);
    if(r.passed){
      $('reference').hidden=false;
      $('ref').value=String(isTemplate?r.scores.map((s,i)=>i===index?-1:s).indexOf(Math.max(...r.scores.filter((s,i)=>i!==index))):r.nearest);
      comparePath();
    }
    $('note').textContent=isTemplate?(reveal?r.note:r.note.split('后续大涨')[0].split('金叉后的')[0]):'图中价格为前复权价。点击图例切换均线，拖动底部滑块缩放。';
  }catch(error){
    if(token===requestId)$('timeline').textContent='暂时无法读取该图，请重试。';
    console.error(error);
  }
}
function cards(){
  $('cards').innerHTML=templates.map((r,i)=>{
    const p=r.features.path,min=Math.min(...p),max=Math.max(...p);
    const points=p.map((v,j)=>[3+j*15,5+42*(max-v)/(max-min||1)].join(',')).join(' ');
    return `<button data-index="${i}"><div class="row"><strong>${r.name}</strong><small>${r.style}</small></div>
      <small>${r.day}　·　MA40 距 MA60 ${signed(r.gap)}</small>
      <svg viewBox="0 0 232 54" preserveAspectRatio="none" aria-hidden="true"><polygon fill="#e8f5f0" points="3,54 ${points} 228,54"/>
      <polyline stroke="#08786c" stroke-linejoin="round" stroke-width="2" fill="none" points="${points}"/></svg>
      <p>${r.note}</p><b>金叉前十日 ${signed(r.r10)}　·　复盘 ↗</b></button>`;
  }).join('');
  $('ref').innerHTML=templates.map((r,i)=>`<option value="${i}">${r.name}　${r.day}</option>`).join('');
}
function onRow(id,callback){
  function pick(event){
    const row=event.target.closest('tr[data-index]');
    if(row)callback(Number(row.dataset.index));
  }
  $(id).onclick=pick;
  $(id).onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();pick(e);}};
}
function renderWatchStatus(note=''){
  const stamp=watch.updatedAt?'　·　'+watch.updatedAt.slice(5,16).replace('T',' ')+' 更新':'';
  const gaps=watch.missing?'　·　'+watch.missing+' 笔观察缺行情':'';
  $('watch-status').textContent='行情 '+watch.end+stamp+'　·　覆盖 '+watch.fresh+'/'+watch.total+gaps+note;
}
async function loadWatch(){
  if(location.protocol==='file:'){
    await new Promise((ok,fail)=>{
      const s=document.createElement('script');
      s.src='watch.js';s.onload=ok;s.onerror=fail;document.head.append(s);
    });
    return decode(window.shapeWatch);
  }
  const response=await fetch('watch.js?rev='+Math.floor(Date.now()/300000),{cache:'no-cache'});
  if(!response.ok)throw new Error('每日跟踪数据请求失败');
  const match=(await response.text()).match(/^\s*window\.shapeWatch="([a-zA-Z0-9+/=]+)";\s*$/);
  if(!match)throw new Error('每日跟踪数据格式异常');
  const next=await decode(match[1]);
  if(!next.end||next.days?.at(-1)!==next.end||!Array.isArray(next.records))throw new Error('跟踪日期缺失');
  return next;
}
let checking=false;
async function checkWatch(){
  if(checking||document.hidden||$('detail').open||changing)return;
  checking=true;
  try{
    const next=await loadWatch();
    if(next.end>watch.end||(next.end===watch.end&&next.updatedAt>(watch.updatedAt||''))){
      const period=$('period').value;
      verifyWatch(next);
      watch=next;
      for(const id of groups.keys())if(id>=100000)groups.delete(id);
      rebuildHistory();
      buildPeriods();
      if(periods.some(p=>p.value===period))$('period').value=period;
      update();
    }else renderWatchStatus();
  }catch{
    renderWatchStatus('　·　更新未通过检查，保留上次结果');
  }finally{checking=false;}
}
function verifyWatch(data){
  if(data.end<baseline.end||!Array.isArray(data.archive)||data.days.at(-1)!==data.end)
    throw new Error('每日数据与回测版本不匹配');
  for(const row of data.records){
    if((row.state==='待开盘'&&row.day!==data.end)||
       (row.state==='观察中'&&(row.end!==data.end||row.bars?.at(-1)?.[0]!==data.end)))
      throw new Error('观察窗口未更新');
  }
}
async function init(){
  if(location.protocol==='file:') document.querySelectorAll('header a[href="../../"]').forEach(a=>a.href='https://gg1839587690-lab.github.io/stock-screener-pages/');
  [baseline,watch]=await Promise.all([decode(window.shapeHistory),loadWatch()]);
  verifyWatch(watch);
  if(!Array.isArray(window.shapeSTDays))throw new Error('ST 历史记录未加载');
  riskDays=new Set(window.shapeSTDays);
  const options=new URLSearchParams(location.search);
  for(const key of ['star','gem'])$(key).onchange=applyFilters;
  rebuildHistory();
  buildPeriods();
  $('years').onclick=e=>{if(e.target.dataset.years)chooseYears(Number(e.target.dataset.years));};
  onRow('splits',i=>{
    $('period').value=periods[i].value;
    update();setTab('history');
    $('dates').scrollIntoView();
  });
  templates=baseline.refs.map(t=>({...baseline.records.find(r=>r.symbol===t.symbol&&r.day===t.day),...t}));
  cards();
  $('gates').innerHTML=gates.map(([score,name])=>
    `<button data-level="${score}" title="${score>0?'严格结构，形态相似度 ≥ '+score+' 分':name}">${name}</button>`).join('');
  $('gates').onclick=e=>{
    if(e.target.dataset.level==null)return;
    level=Number(e.target.dataset.level);
    applyFilters();
  };
  $('presets').onclick=e=>{
    const name=e.target.dataset.preset;
    if(name==='none')activate([]);
    else if(combos.has(name))activate(strength,combos.get(name));
  };
  $('chips').innerHTML=Object.entries(factors).map(([k,[name]])=>`<button data-key="${k}">${name}</button>`).join('');
  $('chips').onclick=e=>{
    const k=e.target.dataset.key;if(!k)return;
    if(selected.has(k)) selected.delete(k);else selected.add(k);
    applyFilters();
  };
  $('fields').innerHTML=fields.map(([,label],i)=>`<label>${label}<input id="f${i}" type="number" step="any" placeholder="不限"></label>`).join('');
  $('fields').oninput=applyFilters;
  $('period').onchange=()=>{update();setTab('history');};
  $('reset').onclick=()=>{$('star').checked=$('gem').checked=true;$('period').value='all';$('order').value='day';activate([],80);setTab('watch');};
  $('latest').onclick=$('goWatch').onclick=()=>{setTab('watch');$('list').scrollIntoView();};
  $('tabs').onclick=e=>{if(e.target.dataset.tab)setTab(e.target.dataset.tab);};
  $('day').onchange=$('outcome').onchange=$('order').onchange=$('query').oninput=filterList;
  $('prev').onclick=()=>{page--;drawList();$('list').scrollIntoView();};
  $('next').onclick=()=>{page++;drawList();$('list').scrollIntoView();};
  $('csv').onclick=download;
  onRow('signals',i=>{reveal=false;show(i,visible);});
  onRow('compare',i=>{activate(comparisons[i][0]);$('study').scrollIntoView();});
  $('cards').onclick=e=>{const b=e.target.closest('button');if(b){reveal=false;show(Number(b.dataset.index),templates);}};
  $('mode').onclick=e=>{if(e.target.dataset.future!=null){reveal=e.target.dataset.future==='1';show(currentIndex);}};
  $('ref').onchange=comparePath;
  $('close').onclick=()=>$('detail').close();
  $('detail').onclose=()=>{requestId++;};
  $('back').onclick=()=>show(currentIndex-1);
  $('forward').onclick=()=>show(currentIndex+1);
  $('detail').onkeydown=e=>{
    if(e.target.tagName==='SELECT')return;
    if(e.key==='ArrowLeft')$('back').click();
    if(e.key==='ArrowRight')$('forward').click();
  };
  window.addEventListener('resize',()=>{if($('detail').open){quotes?.resize();paths?.resize();}});
  $('loading').hidden=true;$('report').hidden=false;
  restoreFilters(options);
  initCombos();
  update();
  const requested=options.get('years');
  if(['2','5'].includes(requested))await chooseYears(Number(requested));
  if(location.protocol!=='file:'){
    document.addEventListener('visibilitychange',checkWatch);
    window.setInterval(checkWatch,300000);
  }
}
init().catch(error=>{$('loading').hidden=false;$('loading').textContent='样本读取失败，请刷新页面或使用新版 Chrome、Edge、Safari。';console.error(error);});

