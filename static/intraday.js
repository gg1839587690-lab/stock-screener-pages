const intradayElement = id => document.getElementById(id);
const staticArchive = document.body.dataset.staticArchive === 'true';

async function archiveJson(path) {
  const revision = path.startsWith('archive/status/') ? Math.floor(Date.now()/300000) : cacheRevision;
  const response = await fetch(path+'?rev='+encodeURIComponent(revision), {cache:'no-cache'});
  if (!response.ok) throw new Error('此数据未包含在已发布的档案中。');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

let intradayContext = null;
let intradayContextKey = '';
let intradayRequest = 0;
let intradayPayload = null;
let intradayChart = null;

function intradayNode(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function showStockIntraday(stock, runId, target) {
  const key = stock ? `${runId}/${stock.symbol}/${target}/${staticArchive ? cacheRevision : ''}` : '';
  if (key === intradayContextKey && stock) return;
  intradayContextKey = key;
  intradayRequest++;
  intradayContext = stock ? {
    stock,
    runId,
    target
  } : null;
  intradayPayload = null;
  intradayChart?.clear();
  if (stock) {
    intradayElement('intraday-title').textContent = `${stock.name} ${stock.code} · 每日分时`;
    loadIntraday(target);
  } else {
    intradayElement('intraday-title').textContent = '每日分时';
    intradayElement('intraday-caption').textContent = '选择股票后查看分时价格和对应成交量';
    intradayElement('intraday-quote').textContent = '等待选择股票';
    intradayElement('intraday-date').replaceChildren(intradayNode('option', '选择分时日期'));
    intradayElement('intraday-message').textContent = '选择有入选记录的日期和股票后查看分时';
    intradayElement('intraday-message').hidden = false;
    ['intraday-previous', 'intraday-next', 'intraday-latest', 'intraday-refresh'].forEach(id => intradayElement(id).disabled = true);
  }
}

async function loadIntraday(day, force = false) {
  if (!intradayContext) return;
  const requestId = ++intradayRequest;
  const context = intradayContext;
  intradayElement('intraday-message').hidden = false;
  intradayElement('intraday-message').textContent = '正在加载分时价格与成交量…';
  intradayElement('intraday-quote').textContent = '正在读取对应交易日行情';
  try {
    let payload;
    if (staticArchive) {
      const days = await archiveJson(`archive/intraday/${context.stock.symbol}.bin`);
      const available = Object.keys(days).sort();
      const desired = day === 'latest' ? available.at(-1) || context.target : day;
      payload = {date: desired, available_dates: available, points: [], message: '未发布该日分时，可选择其他日期。', ...days[desired]};
    } else {
      const response = await fetch(`/api/runs/${context.runId}/stocks/${context.stock.symbol}/intraday?date=${encodeURIComponent(day)}${force ? '&refresh=1' : ''}`);
      payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '分时数据请求失败');
    }
    if (requestId !== intradayRequest) return;
    intradayPayload = payload;
    const options = payload.available_dates.slice().reverse().map(date => {
      const option = intradayNode('option', date);
      option.value = date;
      return option;
    });
    if (!payload.available_dates.includes(payload.date)) {
      const option = intradayNode('option', `${payload.date} · 暂无数据`);
      option.value = payload.date;
      options.unshift(option);
    }
    intradayElement('intraday-date').replaceChildren(...options);
    intradayElement('intraday-date').value = payload.date;
    const index = payload.available_dates.indexOf(payload.date);
    intradayElement('intraday-previous').disabled = index <= 0;
    intradayElement('intraday-next').disabled = index < 0 || index >= payload.available_dates.length - 1;
    intradayElement('intraday-latest').disabled = false;
    intradayElement('intraday-refresh').disabled = false;
    if (!payload.points.length) {
      intradayChart?.clear();
      intradayElement('intraday-caption').textContent = `${payload.date} · 分时数据暂不可用`;
      intradayElement('intraday-message').textContent = payload.message;
      intradayElement('intraday-quote').textContent = '可从日期栏选择已有数据的交易日';
      return;
    }
    intradayElement('intraday-caption').textContent = `${payload.date} · ${payload.source} · ${payload.interval}分钟分时 · 不复权价格 · 数据更新 ${payload.fetched_at.slice(11, 19)}`;
    intradayElement('intraday-footnote').textContent = `${payload.interval === 1 ? '每根量柱为该分钟成交量' : '历史数据按5分钟采样，每根量柱为对应5分钟成交量'} · 白线为价格，黄线为累计成交均价 · ${payload.message || (staticArchive ? '已发布分时数据' : '分时数据已保存到本地')}`;
    drawIntraday();
    intradayElement('intraday-message').hidden = true;
  } catch (error) {
    if (requestId !== intradayRequest) return;
    intradayChart?.clear();
    intradayElement('intraday-message').textContent = error.message;
    intradayElement('intraday-refresh').disabled = false;
  }
}

function intradayQuote(point) {
  if (!point || !intradayPayload) return;
  const previous = intradayPayload.previous_close;
  const change = previous ? (point.price / previous - 1) * 100 : null;
  const node = intradayElement('intraday-quote');
  node.replaceChildren(
    intradayNode('strong', `${intradayPayload.date} ${point.time}`),
    intradayNode('span', `价格 ${point.price.toFixed(2)}`),
    intradayNode('span', `均价 ${point.average.toFixed(3)}`),
    intradayNode('span', `涨幅 ${change == null ? '—' : change.toFixed(2) + '%'}`),
    intradayNode('span', `${intradayPayload.interval}分钟成交量 ${point.volume.toLocaleString('zh-CN')} 手`),
  );
}

function drawIntraday() {
  const payload = intradayPayload;
  if (!payload?.points.length) return;
  if (!intradayChart) {
    intradayChart = echarts.init(intradayElement('intraday-chart'), null, {
      renderer: 'canvas'
    });
    intradayChart.on('updateAxisPointer', event => {
      const axis = event.axesInfo?.find(info => info.axisDim === 'x');
      const point = axis && intradayPayload.points.find(item => item.time === intradayChart.getOption().xAxis[0].data[Number(axis.value)]);
      if (point) intradayQuote(point);
    });
    new ResizeObserver(() => intradayChart.resize()).observe(intradayElement('intraday-chart'));
  }
  const clocks = [];
  const step = payload.interval;
  for (const [start, end] of [
      [570, 690],
      [780, 900]
    ]) {
    for (let minute = start + (step === 5 ? 5 : 0); minute <= end; minute += step) {
      clocks.push(`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
    }
  }
  const times = [...new Set([...clocks, ...payload.points.map(point => point.time)])].sort();
  const byTime = new Map(payload.points.map(point => [point.time, point]));
  const previous = payload.previous_close;
  const values = payload.points.flatMap(point => [point.price, point.average]);
  const spread = previous ? Math.max(previous * .005, ...values.map(value => Math.abs(value - previous))) * 1.08 : null;
  const priceAxis = {
    type: 'value',
    scale: true,
    min: previous ? previous - spread : null,
    max: previous ? previous + spread : null,
    splitNumber: 4,
    axisLabel: {
      color: '#9ba8ba',
      formatter: value => value.toFixed(2)
    },
    splitLine: {
      lineStyle: {
        color: '#28313f',
        type: 'dashed'
      }
    },
  };
  const timeAxis = {
    type: 'category',
    data: times,
    boundaryGap: false,
    axisTick: {
      show: false
    },
    axisLine: {
      lineStyle: {
        color: '#384556'
      }
    },
    axisLabel: {
      color: '#93a1b4',
      interval: (index, value) => index === 0 || ['10:30', '11:30', '14:00', '15:00'].includes(value),
      formatter: value => value === '11:30' ? '11:30/13:00' : value,
      showMaxLabel: true,
    },
    axisPointer: {
      show: true,
      label: {
        backgroundColor: '#526274'
      }
    },
  };
  intradayChart.setOption({
    animation: false,
    backgroundColor: '#10151d',
    grid: [{
      left: 62,
      right: 70,
      top: 35,
      height: '55%'
    }, {
      left: 62,
      right: 70,
      top: '73%',
      height: '18%'
    }],
    legend: {
      data: ['分时价格', '成交均价'],
      top: 4,
      left: 40,
      textStyle: {
        color: '#bac5d6'
      }
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: {
        type: 'cross'
      },
      backgroundColor: '#1b2533',
      borderColor: '#4b5a70',
      textStyle: {
        color: '#dfe6f0'
      },
      formatter: params => {
        const point = byTime.get(times[params[0]?.dataIndex]);
        if (!point) return '';
        return `${payload.date} ${point.time}<br>价格 ${point.price.toFixed(2)}<br>均价 ${point.average.toFixed(3)}<br>${step}分钟成交量 ${point.volume.toLocaleString('zh-CN')} 手`;
      }
    },
    axisPointer: {
      link: [{
        xAxisIndex: [0, 1]
      }]
    },
    xAxis: [{
      ...timeAxis,
      axisLabel: {
        show: false
      }
    }, {
      ...timeAxis,
      gridIndex: 1
    }],
    yAxis: [priceAxis, {
      type: 'value',
      gridIndex: 1,
      splitNumber: 2,
      axisLabel: {
        color: '#93a1b4',
        formatter: value => value >= 10000 ? (value / 10000).toFixed(1) + '万' : value
      },
      splitLine: {
        lineStyle: {
          color: '#252f3c'
        }
      }
    }, {
      ...priceAxis,
      position: 'right',
      splitLine: {
        show: false
      },
      axisLabel: {
        color: '#93a1b4',
        formatter: value => previous ? ((value / previous - 1) * 100).toFixed(2) + '%' : ''
      }
    }, ],
    series: [{
      name: '分时价格',
      type: 'line',
      data: times.map(time => byTime.get(time)?.price ?? null),
      connectNulls: true,
      showSymbol: false,
      lineStyle: {
        width: 1.3,
        color: '#eef0f4'
      },
      itemStyle: {
        color: '#eef0f4'
      },
      markLine: previous ? {
        symbol: ['none', 'none'],
        silent: true,
        lineStyle: {
          color: '#7f8da1',
          type: 'dashed'
        },
        label: {
          formatter: `昨收 ${previous.toFixed(2)}`,
          color: '#94a3b8'
        },
        data: [{
          yAxis: previous
        }]
      } : undefined
    }, {
      name: '成交均价',
      type: 'line',
      data: times.map(time => byTime.get(time)?.average ?? null),
      connectNulls: true,
      showSymbol: false,
      lineStyle: {
        width: 1.2,
        color: '#e9c457'
      },
      itemStyle: {
        color: '#e9c457'
      }
    }, {
      name: '分时成交量',
      type: 'bar',
      xAxisIndex: 1,
      yAxisIndex: 1,
      barMaxWidth: 7,
      data: times.map(time => {
        const point = byTime.get(time);
        if (!point) return null;
        const index = payload.points.indexOf(point);
        const reference = payload.points[index - 1]?.price || previous || point.price;
        return {
          value: point.volume,
          itemStyle: {
            color: point.price >= reference ? '#ef5350' : '#23b77e'
          }
        };
      })
    }, ],
  }, true);
  intradayQuote(payload.points.at(-1));
}

intradayElement('intraday-date').addEventListener('change', () => loadIntraday(intradayElement('intraday-date').value));
intradayElement('intraday-refresh').addEventListener('click', () => loadIntraday(intradayPayload?.date || intradayContext?.target, true));
intradayElement('intraday-latest').addEventListener('click', () => loadIntraday('latest'));
intradayElement('intraday-previous').addEventListener('click', () => {
  const index = intradayPayload.available_dates.indexOf(intradayPayload.date);
  if (index > 0) loadIntraday(intradayPayload.available_dates[index - 1]);
});
intradayElement('intraday-next').addEventListener('click', () => {
  const index = intradayPayload.available_dates.indexOf(intradayPayload.date);
  if (index < intradayPayload.available_dates.length - 1) loadIntraday(intradayPayload.available_dates[index + 1]);
});
