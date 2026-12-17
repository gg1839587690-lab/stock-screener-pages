'use strict';
const $ = id => document.getElementById(id);
const positive = '#cf584d';
const negative = '#138773';
const count = n => n.toLocaleString('zh-CN');
const pct = n => n == null ? '—' : (n * 100).toFixed(2) + '%';
const signed = n => n > 0 ? '+' + pct(n) : pct(n);
const tone = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const label = id => $(id).selectedOptions[0].textContent;
const pageSize = 15;
let archive, study, quotes, monthsChart, histChart;
let version = 'revised';
let exit = 5;
let expanded = false;
let rows = [], visible = [], page = 0, currentIndex = 0;
let reveal = true;
let stats = [];
let loadingChart = 0;

async function decode(payload) {
  const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}
function element(tag, text, style = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}
function actionRow(action) {
  const tr = document.createElement('tr');
  tr.tabIndex = 0;
  tr.onclick = action;
  tr.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      action();
    }
  };
  return tr;
}
function pressed(id, value) {
  for (const button of $(id).children) {
    button.setAttribute('aria-pressed', Object.values(button.dataset)[0] === String(value));
  }
}
function dateAllowed(row) {
  if ($('period').value === 'train') return row.reason ? row.signal <= '2025-12-16' : row.sell && row.sell <= '2025-12-16';
  if ($('period').value === 'test') return row.signal > '2025-12-16';
  if ($('period').value === 'recent') return row.signal > '2026-06-16';
  return true;
}
function trade(row, id) {
  if (row.reason) return {...row, id, mask: row[version], result: null};
  const leg = row[exit];
  let result = leg.ret;
  if (result != null && $('cost').value === 'net') result = (1 + result) * 0.99869 / 1.00081 - 1;
  if (Math.abs(result) < 1e-11 && result != null) result = 0;
  return {...row, id, mask: leg[version], sell: leg.sell, trigger: leg.trigger, days: leg.days, result};
}
function summarize(items) {
  const values = items.map(r => r.result).sort((a, b) => a - b);
  const n = values.length;
  const wins = values.filter(v => v > 0);
  const losses = values.filter(v => v < 0);
  const ratio = wins.length && losses.length ? -mean(wins) / mean(losses) : null;
  return {
    n, wins: wins.length, rate: n ? wins.length / n : null, avg: mean(values),
    median: n ? (values[Math.floor(n / 2)] + values[Math.floor((n - 1) / 2)]) / 2 : null,
    holding: mean(items.map(r => r.days)), ratio, gain: mean(wins), loss: mean(losses),
  };
}
function metric(name, value, note, style) {
  const box = element('div', name);
  box.append(element('strong', value, style), element('small', note));
  return box;
}
function renderStats(s, otherBase) {
  $('metrics').replaceChildren(
    metric('胜率', pct(s.rate), count(s.wins) + ' 笔盈利 / ' + count(s.n) + ' 笔平仓'),
    metric($('cost').value === 'net' ? '单笔平均净收益' : '单笔平均毛收益', signed(s.avg), '中位数 ' + signed(s.median), tone(s.avg)),
    metric('平均盈亏比', s.ratio?.toFixed(2) || '—', '盈 ' + pct(s.gain) + ' / 亏 ' + pct(s.loss)),
    metric('平均持有交易日', s.holding?.toFixed(2) || '—', '收盘跌破 MA' + exit + ' 后次日开盘卖出'),
  );
  const index = Number($('rule').value);
  const base = stats[0];
  const mode = index >= study.firstRound ? '事后探索 · ' : '';
  const versionName = version === 'revised' ? '修正版' : '原版';
  const period = versionName + ' · ' + label('period') + ' · MA' + exit + ' 离场 · ' + label('cost');
  $('compare-note').textContent = period + '。MA60 上行指高于 10 个交易日前。';
  $('sample-note').textContent = period + ' · ' + study.rules[index] + '。点击整行查看买卖过程。';
  const details = index === 0
    ? '同区间、同离场方式下，' + (version === 'revised' ? '原版' : '修正版') +
      '胜率为 ' + pct(otherBase.rate) + '，单笔平均收益为 ' + signed(otherBase.avg) + '。'
    : '对比本版基础条件，胜率变化 ' + ((s.rate - base.rate) * 100).toFixed(2) + ' 个百分点，单笔平均收益变化 ' + ((s.avg - base.avg) * 100).toFixed(2) + ' 个百分点。';
  $('summary').textContent = mode + study.rules[index] + '　' + details + '按每笔等权统计，未模拟账户资金分配。';
}
function chartBase(categories) {
  return {
    animation: false,
    grid: {left: 8, right: 10, top: 24, bottom: 22, containLabel: true},
    tooltip: {trigger: 'axis', confine: true, axisPointer: {type: 'shadow'}},
    xAxis: {type: 'category', data: categories, axisTick: {show: false}, axisLine: {lineStyle: {color: '#cad7d6'}},
      axisLabel: {fontSize: 11, color: '#637675', margin: 12}},
    yAxis: {type: 'value', splitNumber: 4, axisLabel: {fontSize: 11, color: '#637675'},
      splitLine: {lineStyle: {color: '#e8eeed', type: 'dashed'}}},
  };
}
function renderGraphs(closed) {
  const months = new Map();
  const bins = [0, 0, 0, 0, 0, 0];
  for (const item of closed) {
    const key = item.signal.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(item.result);
    const idx = [-.1, -.05, 0, .05, .1].findIndex(bound => item.result < bound);
    bins[idx < 0 ? 5 : idx]++;
  }
  const keys = [...months.keys()].sort();
  const monthOption = chartBase(keys);
  monthOption.xAxis.axisLabel.formatter = day => day.slice(2).replace('-', '/');
  monthOption.yAxis.axisLabel.formatter = '{value}%';
  monthOption.tooltip.formatter = args => {
    const key = args[0].name;
    const returns = months.get(key);
    return key + '　' + returns.length + ' 笔<br>单笔平均 ' + signed(mean(returns)) + '<br>胜率 ' + pct(returns.filter(r => r > 0).length / returns.length);
  };
  monthOption.series = [{type: 'bar', barMaxWidth: 30, barMinHeight: 2, cursor: 'pointer',
    data: keys.map(key => {
      const value = mean(months.get(key)) * 100;
      return {value, itemStyle: {color: value > 0 ? positive : negative, borderRadius: 3}};
    })}];
  monthsChart.setOption(monthOption, true);
  const labels = ['<−10%', '−10~−5', '−5~0', '0~5', '5~10', '≥10%'];
  const histOption = chartBase(labels);
  histOption.xAxis.axisLabel.interval = 0;
  histOption.xAxis.axisLabel.fontSize = 10;
  histOption.tooltip.formatter = args => args[0].name + '　' + count(args[0].value) + ' 笔<br>占比 ' + pct(args[0].value / closed.length);
  histOption.series = [{type: 'bar', barMaxWidth: 48, cursor: 'default', label: {show: true, position: 'top', fontSize: 10, color: '#405755'},
    data: bins.map((value, i) => ({value, itemStyle: {color: i < 3 ? negative : positive, borderRadius: [4, 4, 0, 0]}}))}];
  histChart.setOption(histOption, true);
}
function renderComparison() {
  const selected = Number($('rule').value);
  const fragment = document.createDocumentFragment();
  stats.forEach((s, index) => {
    const featured = ['base', 'rising60', 'volume', 'near60', 'slope_near', 'slope_quiet'];
    if (!expanded && index !== selected && !featured.includes(study.keys[index])) return;
    const tr = actionRow(() => {
      $('rule').value = index;
      render();
      $('samples').scrollIntoView();
    });
    if (index === selected) tr.className = 'active';
    const title = element('td', study.rules[index]);
    if (index >= study.firstRound) title.append(element('span', '事后探索'));
    tr.append(title, element('td', count(s.n)), element('td', pct(s.rate)), element('td', signed(s.avg), tone(s.avg)),
              element('td', signed(s.median), tone(s.median)), element('td', s.n ? s.holding.toFixed(2) + ' 日' : '—'));
    fragment.append(tr);
  });
  $('compare-body').replaceChildren(fragment);
  $('expand').textContent = expanded ? '收起' : '展开全部条件';
}
function render() {
  pressed('exit', exit);
  const candidates = archive.records.map(trade).filter(dateAllowed);
  const closed = candidates.filter(r => r.result != null);
  stats = study.rules.map((_, i) => summarize(closed.filter(r => r.mask & (1 << i))));
  rows = candidates.filter(r => r.mask & (1 << Number($('rule').value)));
  const otherVersion = version === 'revised' ? 'mask' : 'revised';
  renderStats(stats[Number($('rule').value)], summarize(closed.filter(r => r[exit][otherVersion] & 1)));
  renderGraphs(rows.filter(r => r.result != null));
  renderComparison();
  const months = [...new Set(rows.map(r => r.signal.slice(0, 7)))].sort().reverse();
  $('month').replaceChildren(new Option('全部月份', ''), ...months.map(m => new Option(m, m)));
  clearSearch();
}
function clearSearch() {
  $('query').value = '';
  $('month').value = '';
  $('state').value = 'all';
  $('sort').value = 'date';
  filter();
}
function filter() {
  const text = $('query').value.toLowerCase().replace(/\s/g, '');
  const state = $('state').value;
  const month = $('month').value;
  visible = rows.filter(r => {
    if (text && !(r.name + r.code).toLowerCase().replace(/\s/g, '').includes(text)) return false;
    if (month && !r.signal.startsWith(month)) return false;
    if (state === 'skip') return r.reason;
    if (r.reason) return false;
    if (state === 'open') return !r.sell;
    if (state === 'early') return r.trigger === r.buy;
    if (state === 'gain') return r.result > 0;
    if (state === 'loss') return r.result < 0;
    return true;
  });
  const sort = $('sort').value;
  visible.sort((a, b) => {
    if (sort === 'days') return (b.days || 0) - (a.days || 0);
    if (sort === 'date') return b.signal.localeCompare(a.signal);
    if (a.result == null || b.result == null) return Number(a.result == null) - Number(b.result == null);
    return sort === 'desc' ? b.result - a.result : a.result - b.result;
  });
  page = 0;
  renderPage();
}
function renderPage() {
  const start = page * pageSize;
  const fragment = document.createDocumentFragment();
  visible.slice(start, start + pageSize).forEach((r, i) => {
    const tr = actionRow(() => openTrade(start + i));
    const stock = element('td', r.name);
    stock.append(element('small', r.code.slice(2)));
    const result = r.reason || (r.sell ? signed(r.result) : '期末持仓');
    tr.append(stock, element('td', r.signal), element('td', result, tone(r.result)), element('td', r.buy || '—'),
              element('td', r.trigger || '—'), element('td', r.sell || '—'), element('td', r.days || '—'));
    fragment.append(tr);
  });
  if (!visible.length) {
    const tr = document.createElement('tr');
    const cell = element('td', '没有符合当前筛选的样本');
    cell.colSpan = 7;
    tr.append(cell);
    fragment.append(tr);
  }
  $('trades').replaceChildren(fragment);
  const pages = Math.ceil(visible.length / pageSize);
  $('count').textContent = '共 ' + count(visible.length) + ' 条记录';
  $('page').textContent = (pages ? page + 1 : 0) + ' / ' + pages;
  $('prev').disabled = !page;
  $('next').disabled = page + 1 >= pages;
  $('download').disabled = !visible.length;
}
function download() {
  const lines = [['代码','期末简称','金叉日','版本','附加条件','离场线','买入日','买入价','收盘跌破日','卖出日','卖出价','持有交易日',label('cost') + '收益率(%)','状态','距MA60(%)','相对前5日均量(倍)']];
  visible.forEach(r => lines.push([r.code, r.name, r.signal, version === 'revised' ? '修正版' : '原版', study.rules[$('rule').value], 'MA' + exit, r.buy,
    r.price?.toFixed(5), r.trigger, r.sell, r[exit]?.price?.toFixed(5), r.days, r.sell ? (100*r.result).toFixed(5) : '',
    r.reason || (r.sell ? '已平仓' : '期末持仓'), (r.gap * 100).toFixed(4), r.ratio]));
  function escapeCell(value) {
    const content = String(value ?? '').replaceAll('"', '""');
    return '"' + (/^[=+@]/.test(content) ? "'" : '') + content + '"';
  }
  const csv = lines.map(line => line.map(escapeCell).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff', csv], {type: 'text/csv;charset=utf-8'}));
  link.download = (version === 'revised' ? '修正版' : '原版') + '金叉样本-MA' + exit + '-' + $('period').value + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

// Load one compressed chart group on demand, also when opened from a local folder.
const chartGroups = new Map();
const pending = new Map();
window.loadBars = async (number, data) => {
  const task = pending.get(number);
  try {
    const group = await decode(data);
    if (chartGroups.size >= 5) chartGroups.delete(chartGroups.keys().next().value);
    chartGroups.set(number, group);
    task.resolve(group);
  } catch (error) {
    task.reject(error);
  } finally {
    pending.delete(number);
  }
};
async function barsFor(id) {
  const number = id % 96;
  if (chartGroups.has(number)) return chartGroups.get(number)[id];
  if (!pending.has(number)) {
    const script = document.createElement('script');
    const promise = new Promise((resolve, reject) => pending.set(number, {resolve, reject}));
    pending.get(number).promise = promise;
    script.src = 'bars-' + number + '.js';
    script.onload = () => script.remove();
    script.onerror = () => {
      pending.get(number).reject(new Error('图表数据文件读取失败'));
      pending.delete(number);
      script.remove();
    };
    document.head.append(script);
  }
  return (await pending.get(number).promise)[id];
}
function explain(row, bars) {
  const idx = bars.findIndex(b => b[0] === row.signal);
  const signal = bars[idx];
  const previous = bars[idx-1];
  const price = n => n.toFixed(4);
  const timeline = $('timeline');
  timeline.replaceChildren(element('b', '金叉 ' + row.signal + '（黄虚线）'));
  if (reveal && row.buy) {
    timeline.append(element('span', '买入 ' + row.buy + ' · ' + price(row.price)));
    if (row.trigger) timeline.append(element('span', '跌破 ' + row.trigger));
    if (row.sell) timeline.append(element('span', '卖出 ' + row.sell + ' · ' + price(row[exit].price)));
  }
  const alignment = version === 'revised'
    ? '当日收盘、MA5、MA14、MA60、MA120、MA250、MA550 依次为 ' + [signal[2], ...signal.slice(6, 12)].map(price).join(' > ')
    : '当日 MA14 / MA60 为 ' + price(signal[7]) + ' / ' + price(signal[8]) +
      '，MA120、MA250、MA550 依次为 ' + signal.slice(9, 12).map(price).join(' > ');
  $('explain').textContent = '金叉前一天 MA14 / MA60 为 ' + price(previous[7]) + ' / ' + price(previous[8]) +
    '。' + alignment + '。当日收盘偏离 MA60 ' + signed(row.gap) + '，成交量是前 5 日均量的 ' + row.ratio.toFixed(2) + ' 倍。';
  let note = '当前只显示截至金叉日的行情。观察均线斜率、股价位置和成交量后，切换到完整交易查看结果。';
  if (reveal && row.reason) {
    note = row.reason === '待买' ? '这是样本截止日的金叉，下一交易日开盘价尚未纳入本次回测。' : row.reason + '，跳过此次买入。';
  } else if (reveal && row.sell) {
    const trigger = bars.find(b => b[0] === row.trigger);
    const formula = $('cost').value === 'net' ? '卖价 × 0.99869 ÷（买价 × 1.00081）− 1' : '卖价 ÷ 买价 − 1';
    note = '跌破日收盘 ' + price(trigger[2]) + '，低于 MA' + exit + ' 的 ' + price(trigger[exit === 5 ? 6 : 7]) +
      '。持有 ' + row.days + ' 个交易日，' + formula + ' = ' + signed(row.result) + '。';
  } else if (reveal) {
    note = '期末仍持有，按末次收盘价计算的浮动毛收益为 ' + signed(row[exit].mark) + '，未计入胜率。';
  }
  $('calculation').textContent = note;
  if (reveal && row.buy) {
    const other = exit === 5 ? 14 : 5;
    const leg = row[other];
    let comparison = '另一种离场规则在此时仍持有前一笔，跳过本次金叉。';
    if (leg[version] & (1 << Number($('rule').value))) {
      const net = $('cost').value === 'net' ? (1 + leg.ret) * 0.99869 / 1.00081 - 1 : leg.ret;
      comparison = leg.sell ? '同一买点若改用 MA' + other + ' 离场，卖出日为 ' + leg.sell + '，收益率 ' + signed(net) + '。'
        : '若改用 MA' + other + ' 离场，期末仍持有。';
    }
    $('alternative').textContent = comparison;
  }
}
function drawTrade(row, history) {
  const bars = reveal ? history : history.filter(b => b[0] <= row.signal);
  const dates = bars.map(b => b[0]);
  const colors = ['#f3d05e','#e18df0','#55cde0','#92b3ff','#ed9363','#bcb7e9'];
  const periods = [5,14,60,120,250,550];
  const lines = periods.map((n,i) => ({
    name: 'MA' + n, type: 'line', data: bars.map(b => b[i+6]), showSymbol: false,
    lineStyle: {width: n <= 60 ? 1.6 : 1.1}, itemStyle: {color: colors[i]}, color: colors[i],
    emphasis: {disabled: true},
  }));
  const events = [[row.signal,'金叉','#ebcf72']];
  if (reveal) events.push([row.buy,'买入','#f4766f'],[row.trigger,'跌破','#dca4ff'],[row.sell,'卖出','#52cda0']);
  const datesToMark = events.filter(e => e[0]);
  const axis = {
    type: 'category', data: dates, axisLabel: {color: '#a4b2c3', formatter: s => s.slice(5), fontSize: 10},
    axisLine: {lineStyle: {color: '#445163'}}, axisTick: {show: false},
  };
  const priceAxis = {scale: true, axisLabel: {color: '#b0bfce', fontSize: 10},
    splitLine: {lineStyle: {color: '#273441'}}};
  quotes.setOption({
    animation: false, backgroundColor: '#111b26',
    legend: {data: periods.map(n => 'MA' + n), selected: {MA120:false,MA250:false,MA550:false},
      top: 9, itemWidth: 13, itemHeight: 7, itemGap: 10, textStyle: {color:'#cdd7df',fontSize:11}},
    axisPointer: {link: [{xAxisIndex:'all'}]},
    tooltip: {
      trigger:'axis', axisPointer:{type:'cross'}, confine:true, backgroundColor:'#152233ed',
      borderColor:'#485c72', textStyle:{color:'#e7eef9',fontSize:12}, renderMode:'richText',
      formatter: args => {
        const b = bars[args[0].dataIndex];
        const labels = datesToMark.filter(e => e[0] === b[0]).map(e => e[1]);
        return [b[0] + '  ' + labels.join('、'), '开 ' + b[1] + '  收 ' + b[2], '高 ' + b[3] + '  低 ' + b[4],
          '成交量 ' + count(b[5]) + ' 手', ...periods.map((n,i) => 'MA' + n + '   ' + (b[6+i] ?? '—'))].join('\n');
      },
    },
    grid: [{top:60, left:55, right:18, height:'52%'}, {left:55,right:18,top:'72%',height:'14%'}],
    xAxis: [{...axis,axisLabel:{show:false}}, {...axis,gridIndex:1}],
    yAxis: [priceAxis, {gridIndex:1, splitNumber:2, axisLabel:{color:'#a4b2c3',fontSize:10,formatter:v => (v/10000).toFixed(1)+'万'},splitLine:{show:false}}],
    dataZoom: [{type:'inside', xAxisIndex:[0,1], minValueSpan:8},
      {type:'slider', xAxisIndex:[0,1], bottom:4,height:16, borderColor:'#334559', showDetail:false, brushSelect:false}],
    series: [{
      name:'日K',type:'candlestick',data:bars.map(b => [b[1],b[2],b[4],b[3]]),
      itemStyle:{color:'#ef635d',borderColor:'#ef635d',color0:'#2ab78c',borderColor0:'#2ab78c'},
      markLine: {silent:true, symbol:'none', label:{show:false}, data:datesToMark.map(([day,name,color]) =>
        ({name,xAxis:day,lineStyle:{color,width:1,type:'dashed',opacity:.65}}))},
      markPoint: {silent:true,symbol:'triangle',symbolSize:10,
        data:datesToMark.filter(e => e[1] === '买入' || e[1] === '卖出').map(([day,name,color]) => {
          const buy = name === '买入';
          const bar = bars[dates.indexOf(day)];
          return {name,coord:[day,bar[buy ? 4 : 3]],symbolRotate:buy ? 0 : 180,symbolOffset:[0,buy ? 9 : -9],
            itemStyle:{color}, label:{show:true,formatter:name,position:buy?'bottom':'top',fontSize:11,color}};
        })},
    }, ...lines, {
      name:'成交量', type:'bar', xAxisIndex:1, yAxisIndex:1,
      data:bars.map(b => ({value:b[5],itemStyle:{color:b[2] >= b[1] ? '#ef635d' : '#2ab78c'}})),
    }],
  }, true);
}
async function openTrade(index) {
  currentIndex = index;
  const row = visible[index];
  const request = ++loadingChart;
  if (!$('detail').open) $('detail').showModal();
  $('stock').textContent = row.name + '　' + row.code.slice(2);
  const result = row.reason || (row.sell ? signed(row.result) : '期末持仓');
  $('trade-caption').textContent = 'MA' + exit + ' 离场　·　' + (reveal ? label('cost') + '　' + result : '截至金叉日');
  $('prior').disabled = index === 0;
  $('later').disabled = index >= visible.length-1;
  pressed('view', reveal ? 'all' : 'signal');
  $('timeline').textContent = '读取样本中…';
  $('explain').textContent = '';
  $('calculation').textContent = '';
  $('alternative').textContent = '';
  if (!quotes) {
    quotes = echarts.init($('kline'));
    new ResizeObserver(() => { if ($('detail').open) quotes.resize(); }).observe($('kline'));
  }
  quotes.clear();
  try {
    const history = await barsFor(row.id);
    if (request !== loadingChart) return;
    explain(row, history);
    drawTrade(row, history);
    quotes.resize();
  } catch (error) {
    $('timeline').textContent = 'K 线读取失败，请重新打开样本。';
    console.error(error);
  }
}
function preset(period, rule, state, sort) {
  exit = period;
  $('cost').value = 'net';
  $('period').value = 'all';
  $('rule').value = rule;
  render();
  $('state').value = state;
  $('sort').value = sort;
  filter();
}
function setVersion(next) {
  version = next;
  study = archive.versions[version];
  pressed('version', version);
  const revised = version === 'revised';
  $('condition').textContent = revised
    ? '收盘价 > MA5 > MA14 > MA60 > MA120 > MA250 > MA550'
    : 'MA120 > MA250 > MA550';
  $('condition-note').textContent = '前一日 MA14 ≤ MA60，金叉日 MA14 > MA60。' +
    (revised ? '修正版共 4,174 个信号。' : '原版共 11,688 个信号。');
  $('entry-rule').textContent = revised
    ? '还需 MA60 > MA120 > MA250 > MA550，MA5 同时高于 MA14 和 MA60，收盘价高于 MA5。'
    : '同时要求 MA120 > MA250 > MA550。';
  $('early-note').textContent = revised
    ? '已平仓的 4,133 笔交易中，983 笔买入当天收盘就低于 MA5，占 23.78%，平均亏损 2.84%。原版当天跌破的比例为 38.39%。'
    : '原版有 38.39% 的已平仓交易在买入当天收盘跌破 MA5，这组平均亏损 1.90%。';
  $('best-note').textContent = revised
    ? 'MA14 离场的单笔平均净收益为 +0.90%，中位数为 −2.25%。去掉盈利最高的 10 笔后均值为 +0.46%，单独剔除 2026 年 4 月发出的信号后为 −0.29%。'
    : '原版 MA14 离场的单笔平均净收益为 +0.17%。剔除盈利最高的 10 笔后为 −0.01%，单独剔除 2026 年 4 月发出的信号后为 −0.44%。';
  $('example-note').textContent = revised
    ? '若再要求 MA60 高于 10 个交易日前，MA14 离场胜率从 31.69% 升至 32.59%，单笔平均净收益为 +1.27%。前一年为 −0.67%，后一年为 +2.81%，收益集中在后一年。'
    : '要求 MA60 高于 10 个交易日前，再要求收盘距 MA60 不超过 3%，配合 MA5 离场，胜率升至 35.71%。后一年单笔平均净收益为 −0.01%。';
  $('rule').replaceChildren(...study.rules.map((name,i) =>
    new Option((i >= study.firstRound ? '探索 · ' : '') + name, i)));
  render();
}
async function init() {
  if (location.protocol === 'file:') {
    for (const link of document.querySelectorAll('header a[href="../../"]')) {
      link.href = 'https://gg1839587690-lab.github.io/stock-screener-pages/';
    }
  }
  archive = await decode(window.studyPayload);
  delete window.studyPayload;
  $('report').hidden = false;
  monthsChart = echarts.init($('months'));
  histChart = echarts.init($('hist'));
  const observer = new ResizeObserver(() => { monthsChart.resize(); histChart.resize(); });
  observer.observe($('months'));
  observer.observe($('hist'));
  monthsChart.on('click', event => {
    clearSearch();
    $('month').value = event.name;
    filter();
    $('samples').scrollIntoView();
  });
  for (const btn of $('exit').children) btn.onclick = () => { exit = Number(btn.dataset.period); render(); };
  for (const btn of $('version').children) btn.onclick = () => setVersion(btn.dataset.version);
  for (const id of ['rule','cost','period']) $(id).onchange = render;
  for (const id of ['sort','month','state']) $(id).onchange = filter;
  $('query').oninput = filter;
  $('clear').onclick = clearSearch;
  $('reset').onclick = () => preset(5,0,'all','date');
  $('example').onclick = () => {
    const revised = version === 'revised';
    preset(revised ? 14 : 5, study.keys.indexOf(revised ? 'rising60' : 'slope_near'), 'all', 'date');
    $('overview').scrollIntoView();
  };
  $('best').onclick = () => { preset(14,0,'gain','desc'); $('samples').scrollIntoView(); };
  $('early').onclick = () => { preset(5,0,'early','date'); $('samples').scrollIntoView(); };
  $('expand').onclick = () => { expanded = !expanded; renderComparison(); };
  $('prev').onclick = () => { page--; renderPage(); $('samples').scrollIntoView(); };
  $('next').onclick = () => { page++; renderPage(); $('samples').scrollIntoView(); };
  $('download').onclick = download;
  $('close').onclick = () => $('detail').close();
  $('detail').onclose = () => { loadingChart++; page = Math.floor(currentIndex/pageSize); renderPage(); };
  for (const btn of $('view').children) btn.onclick = () => { reveal = btn.dataset.view === 'all'; openTrade(currentIndex); };
  $('prior').onclick = () => openTrade(currentIndex-1);
  $('later').onclick = () => openTrade(currentIndex+1);
  setVersion('revised');
  $('loading').hidden = true;
}
init().catch(error => {
  $('loading').textContent = '回测数据未能读取，请用新版 Chrome 或 Edge 打开并刷新页面。';
  console.error(error);
});
