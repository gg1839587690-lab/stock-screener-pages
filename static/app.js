const $ = id => document.getElementById(id);
const labels = {
  running: '运行中',
  complete: '已完成',
  partial: '已完成 · 部分数据缺失',
  failed: '失败',
  interrupted: '已中断'
};
const issueStates = ['error', 'stale', 'gap', 'missing'];
const periods = [5, 14, 40, 60, 120, 250, 550];
const maColors = ['#eeeeee', '#f3d44e', '#e985e7', '#43cfe2', '#f59b46', '#73acff', '#a8db79'];
const pageSize = 40;
const initialParameters = new URLSearchParams(window.location.search);
let current = null;
let selectedId = Number(initialParameters.get('run_id')) || null;
let followLatest = selectedId == null;
let archives = [];
let page = 1;
let latestRunning = false;
let busy = false;
let refreshQueued = false;
let selectedSymbol = null;
let chartKey = '';
let chartPayload = null;
let chartRange = 120;
let chart = null;
let cacheRevision = '';
let selectedStrategy = initialParameters.get('strategy') || 'ma-pullback';
let selectedCategory = selectedStrategy === 'hot-limit-volume' ? 'short-term' : 'trend';
let strategyDefinitions = [];
let strategyRuns = [];
let chartMode = 'snapshot';
let calendarMonth = '';
let reviewFilter = 'all';
let resultView = 'prices';
let priceSort = null;
const number = value => value == null ? '—' : Number(value).toFixed(4);

function displayedPeriods() {
  return current?.strategy_id === 'above-ma-platform' ? [5, 14, 40, 60, 120, 240, 550] : periods;
}

function renderUpdateBatch(batch) {
  $('global-update').hidden = !batch;
  if (!batch) return;
  const names = {queued: '待更新', running: '更新中', complete: '完成', partial: '部分数据缺失',
    failed: '失败', skipped: '已是最新', interrupted: '已中断'};
  $('global-update-status').textContent = `${batch.target || '确认交易日中'} · ${batch.done}/${batch.total} · ${names[batch.state]}`;
  $('global-update-message').textContent = batch.message;
  $('global-update-progress').max = batch.total;
  $('global-update-progress').value = batch.done;
  $('global-update-items').replaceChildren(...batch.items.map(item => {
    const node = element('div', null, `update-item state-${item.state}`);
    node.append(element('strong', item.name), element('span', names[item.state] || item.state));
    if ((staticArchive || item.strategy_id === 'shapes-14608' || item.missing_intraday) && item.message)
      node.append(element('small', item.message));
    if (item.matched != null) node.append(element('small', `入选 ${item.matched}只`));
    if (item.state === 'running' && item.total) node.append(element('small', `${item.done}/${item.total}`));
    return node;
  }));
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(url, options) {
  if (staticArchive) {
    const route = new URL(url, window.location.href);
    if (route.pathname === '/api/status') {
      const id = route.searchParams.get('strategy');
      return archiveJson(`archive/status/${encodeURIComponent(id)}.bin`);
    }
    const run = route.pathname.match(/^\/api\/runs\/(\d+)$/);
    if (run) return archiveJson(`archive/runs/${run[1]}.bin`);
    const chart = route.pathname.match(/^\/api\/runs\/(\d+)\/stocks\/([a-z0-9]+)\/chart$/);
    if (chart) {
      const mode = route.searchParams.get('mode') === 'latest' ? 'latest' : 'snapshot';
      const data = await archiveJson(`archive/charts/${chart[1]}/${chart[2]}-${mode}.bin`);
      if (data.error) throw new Error(data.error);
      return data;
    }
    throw new Error('已发布的档案仅供查看。');
  }
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

function notice(text, tone = '') {
  $('notice').textContent = text;
  $('notice').className = `notice ${tone}`;
}

function archiveDate() {
  return current?.context?.ranking_date || current?.target;
}

function renderCalendar() {
  if (!calendarMonth) calendarMonth = (archiveDate() || archives[0]?.date || new Date().toLocaleDateString('sv-SE')).slice(0, 7);
  const [year, month] = calendarMonth.split('-').map(Number);
  const signature = JSON.stringify([calendarMonth, archiveDate(), archives]);
  if ($('calendar-days').dataset.signature === signature) return;
  $('calendar-days').dataset.signature = signature;
  $('calendar-month').value = calendarMonth;
  const oldest = archives.at(-1)?.date.slice(0, 7);
  const newest = archives[0]?.date.slice(0, 7);
  $('calendar-month').min = oldest || calendarMonth;
  $('calendar-month').max = newest || calendarMonth;
  $('calendar-previous').disabled = !oldest || calendarMonth <= oldest;
  $('calendar-next').disabled = !newest || calendarMonth >= newest;
  const fragment = document.createDocumentFragment();
  const offset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  for (let index = 0; index < offset; index++) fragment.append(element('span', '', 'calendar-spacer'));
  const byDate = new Map(archives.map(entry => [entry.date, entry]));
  for (let day = 1; day <= new Date(year, month, 0).getDate(); day++) {
    const date = `${calendarMonth}-${String(day).padStart(2, '0')}`;
    const entry = byDate.get(date);
    const button = element('button', String(day), date === archiveDate() ? 'selected' : '');
    button.disabled = !entry;
    const weekendLabel = entry?.trade_date ? '，周日热门榜' : '';
    button.setAttribute('aria-label', `${date}${weekendLabel}${entry ? `，入选${entry.matched}只` : '，暂无记录'}`);
    if (entry) {
      button.append(element('small', entry.available === false ? '未覆盖' : entry.trade_date ? '周日榜' : `${entry.matched}只`));
      button.addEventListener('click', () => {
        selectDay(entry);
        closeCalendar();
      });
    }
    fragment.append(button);
  }
  $('calendar-days').replaceChildren(fragment);
}

function closeCalendar() {
  $('date-calendar').hidden = true;
  $('date-picker').setAttribute('aria-expanded', 'false');
}

function renderArchive() {
  const target = archiveDate() || archives[0]?.date;
  $('date-picker').textContent = target ? `${target} ▾` : '选择选股日期 ▾';
  renderCalendar();
  const recentSignature = JSON.stringify([target, archives.slice(0, 7)]);
  if ($('recent-days').dataset.signature !== recentSignature) {
    $('recent-days').dataset.signature = recentSignature;
    $('recent-days').replaceChildren(...archives.slice(0, 7).reverse().map(entry => {
      const button = element('button', entry.date.slice(5), entry.date === target ? 'active' : '');
      const summary = entry.available === false ? '未覆盖' : `${entry.matched}只入选`;
      button.append(element('small', entry.trade_date ? `周日榜 · ${summary}` : summary));
      button.setAttribute('aria-label', `查看${entry.date}，入选${entry.matched}只`);
      button.addEventListener('click', () => selectDay(entry));
      return button;
    }));
  }
  const index = archives.findIndex(entry => entry.date === archiveDate());
  $('older-day').disabled = index < 0 || index >= archives.length - 1;
  $('newer-day').disabled = index <= 0;
  $('latest-day').disabled = followLatest;
  $('archive-caption').textContent = `已保存 ${archives.length} 个日期的记录 · 同日默认展示最近一次完成的筛选`;
  const batches = strategyRuns.filter(run => run.target && run.target === current?.target && run.state !== 'building');
  const batchOptions = batches.map(run => {
    const kind = run.origin === 'weekend' ? '周日热门榜' : run.origin === 'backfill' ? '历史回溯' : '每日筛选';
    const option = element('option', `${run.started.slice(11, 19)} · ${run.version.split('-').at(-1)} · ${kind} · ${run.matched}只 · ${labels[run.state]}`);
    option.value = run.id;
    return option;
  });
  if (!batchOptions.length) batchOptions.push(element('option', '当日筛选批次'));
  const batchSignature = JSON.stringify(batches.map(run => [run.id, run.state, run.matched]));
  if ($('run-history').dataset.signature !== batchSignature) {
    $('run-history').replaceChildren(...batchOptions);
    $('run-history').dataset.signature = batchSignature;
  }
  $('run-history').value = selectedId;
  $('run-history').disabled = batches.length === 0;
}

function selectDay(entry) {
  if (!entry) return;
  selectedId = entry.run_id;
  followLatest = false;
  page = 1;
  selectedSymbol = null;
  refresh();
}

function ratio(value) {
  return value == null ? '—' : `${Number(value).toFixed(2)}倍`;
}

function money(value) {
  if (value == null) return '—';
  return value >= 100000000 ? `${(value / 100000000).toFixed(2)}亿` : `${(value / 10000).toFixed(0)}万`;
}

function boardLabel(row) {
  if (!row.limit_streak) return '未收盘涨停';
  if (row.limit_streak_bounded === false) return `至少${row.limit_streak}连板${row.board_statistics_text ? ' · ' + row.board_statistics_text : ''}`;
  return row.limit_streak === 1 ? '首板' : `${row.limit_streak}连板`;
}

function shortObservations(row) {
  const items = [row.one_price_board ? '一字板，留意次日开板承接' : '换手涨停，观察次日承接'];
  if (row.board_breaks) items.push(`盘中炸板${row.board_breaks}次`);
  if (row.last_seal_time >= '14:30:00') items.push('尾盘封板');
  if (row.volume_vs_previous >= 2) items.push(`较昨日放量${ratio(row.volume_vs_previous)}`);
  if (row.volume_vs_previous < 1) items.push('较昨日缩量，仍满足5日前2');
  return items;
}

function hotRankText(row) {
  if (row.hot_ranks) {
    return Object.entries(row.hot_ranks).map(([source, rank]) => `${source === 'ths' ? '同花顺' : '东财'}第${rank}`).join(' · ');
  }
  return row.hot_rank ? `东财第${row.hot_rank}名` : '涨停池替代热门榜';
}

function appendShortCells(tr, row) {
  tr.append(element('td', hotRankText(row)));
  const board = element('td');
  board.append(element('span', boardLabel(row), 'streak-badge'));
  board.append(element('small', `涨幅 ${row.change_pct.toFixed(2)}%`));
  tr.append(board);
  const volume = element('td', null, 'selection-dates');
  volume.append(element('strong', `第${row.volume_rank5}/5名`), element('small', `${Math.round(row.volume).toLocaleString()}手`));
  tr.append(volume);
  const comparison = element('td', `前4日均量 ${ratio(row.volume_vs_prev4)}`, 'selection-dates');
  comparison.append(element('small', `较昨日 ${ratio(row.volume_vs_previous)}`));
  tr.append(comparison, element('td', `${row.turnover_pct.toFixed(2)}%`));
  const seal = element('td', `最后 ${row.last_seal_time}`, 'selection-dates');
  seal.append(element('small', `首次 ${row.first_seal_time}`), element('small', `炸板${row.board_breaks}次 · 封单${money(row.seal_fund)}`));
  const observations = element('td', null, 'short-observations');
  shortObservations(row).forEach(text => observations.append(element('small', text)));
  tr.append(seal, observations);
}

function renderShortContext() {
  const context = current?.context;
  $('short-context').hidden = selectedCategory !== 'short-term' || !context;
  if ($('short-context').hidden) return;
  const captured = context.hot_snapshot?.captured_at.replace('T', ' ').slice(0, 19);
  $('short-context').replaceChildren(
    element('strong', context.scope_label || '短线观察'),
    element('span', `${context.ranking_stage || ''}${captured ? ' · 热门榜采集于 ' + captured : ''}`),
    element('span', context.selection_scope === 'unavailable' ? '该日数据未覆盖，入选名单尚无法确认。' : `${context.pool_source} ${context.limit_pool_count} 只 · 本次候选 ${context.candidate_count} 只 · 成交量排名包含当日`),
  );
  if (context.ranking_date) {
    $('short-context').prepend(element('strong', `周日热门榜 ${context.ranking_date} · 上个交易日行情 ${context.trade_date}`));
  }
  (context.provider_status || []).forEach(source => {
    const capturedAt = source.captured_at?.replace('T', ' ').slice(0, 19);
    $('short-context').append(element('span', `${source.source} · ${source.available ? '已取得前10' : '该日未覆盖'}${capturedAt ? ' · ' + capturedAt : ''}`));
  });
  const reviewLink = element('a', '查看收盘情绪与热门股复盘 →');
  reviewLink.href = '#short-review';
  $('short-context').append(reviewLink);
}

function activeStock() {
  return current?.results.find(row => row.symbol === selectedSymbol)
    || current?.context?.review?.stocks.find(row => row.symbol === selectedSymbol);
}

function renderShortReview() {
  const review = current?.context?.review;
  $('short-review').hidden = selectedCategory !== 'short-term';
  $('review-nav').hidden = $('short-review').hidden;
  if ($('short-review').hidden) return;
  const market = review?.market;
  const captured = review?.captured_at?.replace('T', ' ').slice(0, 19);
  $('review-caption').textContent = review ? `${review.date} · 收盘量价复盘 · ${captured ? '数据采集于 ' + captured : ''}` : '该批次尚未保存复盘，切换最新批次可查看';
  $('review-phase').textContent = market?.phase || '等待复盘数据';
  $('review-metrics').replaceChildren();
  $('review-commentary').replaceChildren();
  $('review-structure').replaceChildren();
  $('review-method').replaceChildren();
  if (review?.error) $('review-commentary').append(element('p', `复盘数据暂未取得。${review.error}`));
  if (market) {
    const metrics = market.metrics;
    const percent = value => value == null ? '未覆盖' : `${Number(value).toFixed(1)}%`;
    const values = [
      ['收盘涨停', `${metrics.limit_up_count}只`, metrics.previous_limit_up_count == null ? '前日未覆盖' : `前日 ${metrics.previous_limit_up_count}只`],
      ['最高连板', `${metrics.max_height}板`, `首板 ${metrics.first_board_count}只 · 连板 ${metrics.multi_board_count}只`],
      ['昨日涨停晋级', percent(metrics.promotion_rate_pct), metrics.promoted_count == null ? '前日名单未覆盖' : `${metrics.promoted_count}只继续封板`],
      ['封板率', percent(metrics.seal_rate_pct), metrics.broken_count == null ? '炸板数据未覆盖' : `收盘炸板 ${metrics.broken_count}只`],
      ['昨日涨停均涨幅', percent(metrics.previous_avg_change_pct), `样本 ${metrics.previous_performance_sample}只`],
      ['收盘跌停', metrics.limit_down_count == null ? '未覆盖' : `${metrics.limit_down_count}只`, metrics.previous_drop5_count == null ? '昨日涨停负反馈待补' : `昨涨停跌幅≥5% ${metrics.previous_drop5_count}只`],
    ];
    values.forEach(([label, value, note]) => {
      const item = element('article');
      item.append(element('span', label), element('strong', value), element('small', note));
      $('review-metrics').append(item);
    });
    market.paragraphs.forEach(text => $('review-commentary').append(element('p', text)));
    $('review-commentary').append(element('p', market.judgment, 'review-judgment'));
    const ladder = element('div');
    ladder.append(element('strong', '连板梯队'));
    metrics.ladder.forEach(item => ladder.append(element('span', `${item.height}板 ${item.count}只`, 'ladder-item')));
    const recent = element('div');
    recent.append(element('strong', '近期涨停数量'));
    (review.recent || []).forEach(item => recent.append(element('span', `${item.date.slice(5)} ${item.limit_up_count}只`, 'ladder-item')));
    const industries = element('div');
    industries.append(element('strong', '涨停股行业分布'));
    (metrics.leading_industries || []).forEach(item => industries.append(element('span', `${item.name} ${item.count}只`, 'ladder-item')));
    $('review-structure').append(ladder, recent, industries);
    $('review-method').append(element('p', market.method), element('p', '封板率为收盘涨停数除以收盘涨停数与未封住炸板股数之和。晋级率为昨日涨停股中今日继续涨停的比例。'));
  }
  if (review?.historical_note) $('review-method').append(element('p', review.historical_note));
  Object.values(review?.coverage_errors || {}).forEach(text => $('review-method').append(element('p', text)));
  const sources = element('p', null, 'review-sources');
  (review?.sources || []).forEach(source => {
    const link = element('a', source.name);
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    sources.append(link);
  });
  $('review-method').append(sources);
  renderReviewStocks();
}

function renderReviewStocks() {
  const stocks = current?.context?.review?.stocks || [];
  const shown = stocks.filter(row => reviewFilter === 'all' || (reviewFilter === 'matched' ? row.status === 'matched' : row.status !== 'matched'));
  $('review-stocks').replaceChildren(...shown.map(row => {
    const card = element('article', null, `review-stock ${row.status === 'matched' ? 'is-matched' : ''}`);
    const heading = element('div', null, 'review-stock-title');
    const title = element('h4', `${row.name} ${row.code}`);
    heading.append(title, element('span', row.decision, 'review-decision'));
    card.append(heading, element('p', hotRankText(row), 'review-ranks'), element('p', row.selection_reason),
      element('p', row.judgment, 'stock-judgment'), element('p', row.next_session, 'next-session'));
    if (row.concepts?.length) card.insertBefore(element('p', `同花顺题材标签 · ${row.concepts.join(' / ')}`, 'review-ranks'), card.children[2]);
    if (row.review_has_chart) {
      const button = element('button', '查看K线与分时', 'secondary');
      button.addEventListener('click', () => {
        selectStock(row);
        $('chart-panel').scrollIntoView({behavior: 'smooth', block: 'start'});
      });
      card.append(button);
    }
    return card;
  }));
  if (!shown.length) $('review-stocks').append(element('p', stocks.length ? '该分类下暂无标的' : '该日缺少可用的热门股复盘记录'));
  document.querySelectorAll('#review-filters button').forEach(button => {
    const active = button.dataset.filter === reviewFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

const priceColumns = [
  ['股票 / 代码'], ['连续入选与起止日期', 'streak_days'], ['首次入选次日开盘'], ['本次入选次日开盘'],
  ['当前价（更新日）'], ['首次至今涨幅', 'since_start_pct'], ['本次至今涨幅', 'since_selection_pct'],
  ['最大涨幅', 'max_gain_pct'], ['最大跌幅', 'max_loss_pct'], ['操作']
];
const closeFormat = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 4});

function streakColumn(row) {
  const cell = element('td', null, 'selection-dates');
  const days = row.streak_days;
  const start = row.streak_start_date;
  const end = row.selection_date || row.date;
  const unbounded = !row.streak_bounded;
  const badge = element('span', days == null ? '天数未知' : days === 1 && !unbounded ? (row.break_date ? '再入选' : '首日入选')
    : `连续 ${days} 天${unbounded ? '+' : ''}`, 'streak-badge');
  badge.classList.toggle('first-day', !(days >= 2));
  cell.title = days == null ? '交易日历暂不可用' : unbounded
    ? '更早的连续记录未覆盖。首次价格和涨幅从已知起点计算。'
    : '按同一策略版本连续入选的交易日计算，中断后重新计数。';
  const dates = start && start !== end ? `${start} 至 ${end}` : end;
  cell.append(badge, element('small', (start && unbounded ? '已知 ' : '') + dates));
  if (row.break_date) {
    const count = row.previous_days + (row.previous_bounded ? '' : '+');
    const ago = row.break_age == null ? '' : ` · 距今 ${row.break_age} 天`;
    if (days === 1) badge.classList.add('returning');
    cell.append(element('small', `上轮连选 ${count} 天 · 中断 ${row.break_days} 天`, 'previous-run'),
      element('small', `${row.break_date} 中断${ago}`));
    cell.title += `\n上轮 ${row.previous_start_date} 至 ${row.previous_end_date}，连选${row.previous_bounded ? '' : '至少'} ${row.previous_days} 个交易日。`
      + `\n${row.break_date} 起连续 ${row.break_days} 个交易日未入选。`
      + (row.break_as_of ? `截至 ${row.break_as_of}，距中断日 ${row.break_age} 个交易日。` : '');
  }
  return cell;
}

function closeCell(price, label, note) {
  const td = element('td', Number.isFinite(price) ? closeFormat.format(price) : '—', 'price-cell');
  td.dataset.label = label;
  if (note) td.append(element('small', note));
  return td;
}

function entryCell(row, first) {
  const key = first ? 'first_open' : 'selection_open';
  const date = row[key + '_date'];
  const close = first ? row.streak_start_close : row.selection_close;
  const snapshot = first ? row.start_snapshot : row.selection_snapshot;
  const label = first ? '首次入选次日开盘' : '本次入选次日开盘';
  const note = (snapshot ? '快照收 ' : '入选收 ') + (Number.isFinite(close) ? closeFormat.format(close) : '—');
  const td = closeCell(row[key], label, note);
  if (Number.isFinite(row[key])) {
    td.title = `${date} 开盘价，作为${first ? '首次至今涨幅及最大涨跌幅' : '本次至今涨幅'}的计算基准`;
  } else {
    const pending = row[key + '_state'] === 'pending';
    td.firstChild.textContent = pending ? '待次日开盘' : '缺开盘价';
    td.classList.add('pending-open');
    td.title = pending ? '下一交易日收盘行情更新后计算' : (date || '下一交易日') + ' 缺少有效开盘价，不顺延';
  }
  return td;
}

function changeCell(value, label, state) {
  const amount = Number.isFinite(value) ? Number(value.toFixed(2)) : null;
  const td = element('td', amount == null ? '—' : (amount > 0 ? '+' : '') + amount.toFixed(2) + '%',
    'change-cell ' + (amount > 0 ? 'gain' : amount < 0 ? 'loss' : 'flat'));
  td.dataset.label = label;
  if (amount == null) td.title = state === 'pending' ? '待次日开盘行情更新' : '缺少有效次日开盘价或最新收盘价';
  return td;
}

function extremeCell(row, key, label) {
  const value = row[key + '_pct'];
  const date = row[key + '_date'];
  const day = row[key + '_day'];
  const td = changeCell(value, label);
  td.classList.add('extreme-cell');
  const missing = row.range_missing_days;
  let note;
  if (date && day) {
    note = `第${day}天 · ${date.slice(5)}`;
    td.title = `${date}，本轮首次入选后的第 ${day} 个交易日，首次达到该${label}`;
  } else if (value === 0) {
    note = key === 'max_gain' ? '未上涨' : '未下跌';
    td.title = '已观察日内' + (key === 'max_gain' ? '最高价未超过' : '最低价未跌破') + '首次入选次日开盘价';
  } else {
    note = row.first_open_state === 'pending' ? '待次日' : '缺行情';
    td.title = note === '待次日' ? '首次入选后尚无新的收盘行情' : '缺少有效次日开盘价或区间高低价';
  }
  if (missing) {
    td.title += `。区间缺 ${missing} 个交易日行情，仅统计有行情的交易日`;
    if (value != null) note += ' *';
  }
  td.append(element('small', note));
  return td;
}

function appendPriceCells(tr, row) {
  const last = closeCell(row.current_close, '当前价', row.current_date || '暂无行情');
  last.classList.add('latest-close');
  if (row.current_stale) {
    last.lastChild.textContent = '截至 ' + row.current_date;
    last.title = '该股最新交易日缺行情，按所示日期的收盘价计算涨幅';
    last.classList.add('older-close');
  }
  tr.append(streakColumn(row), entryCell(row, true), entryCell(row, false), last,
    changeCell(row.since_start_pct, '首次至今涨幅', row.first_open_state),
    changeCell(row.since_selection_pct, '本次至今涨幅', row.selection_open_state),
    extremeCell(row, 'max_gain', '最大涨幅'), extremeCell(row, 'max_loss', '最大跌幅'));
}

function resultHeading(label, key) {
  const th = element('th', key ? null : label);
  th.scope = 'col';
  if (!key) return th;
  const direction = priceSort?.key === key ? priceSort.direction : 0;
  th.setAttribute('aria-sort', direction === -1 ? 'descending' : direction ? 'ascending' : 'none');
  const button = element('button', null, 'price-sort');
  button.append(element('span', label, 'sort-label'));
  button.setAttribute('aria-label', label);
  button.dataset.short = {streak_days: '连续', since_start_pct: '首次至今', since_selection_pct: '本次至今'}[key] || label;
  button.dataset.sort = key;
  const firstDirection = key === 'max_loss_pct' ? 1 : -1;
  const nextDirection = !direction ? firstDirection : direction === firstDirection ? -firstDirection : 0;
  button.title = nextDirection === 1 ? '从低到高' : nextDirection ? '从高到低' : '恢复默认顺序';
  const arrow = element('span', direction === -1 ? '↓' : direction ? '↑' : '↕', 'sort-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  button.append(arrow);
  button.onclick = () => {
    priceSort = nextDirection ? {key, direction: nextDirection} : null;
    page = 1;
    renderTable();
    $('results-table').parentElement.scrollTop = 0;
    $('table-head').querySelector(`[data-sort="${key}"]`).focus({preventScroll: true});
  };
  th.append(button);
  return th;
}

function renderTable() {
  const prices = resultView === 'prices';
  $('results-table').classList.toggle('price-table', prices);
  $('result-hint').textContent = prices
    ? '两段涨幅分别从首次、本次入选的次日开盘算起。最大涨跌幅从首次入选次日开盘算起，含当天盘中高低价。天数均按交易日计算。'
      + (current?.results.some(row => row.range_missing_days) ? ' * 区间行情不全。' : '')
    : '点击整行查看 K 线和分时，支持 Enter 键选择。';
  const text = $('search').value.trim().toLowerCase();
  const rows = (current?.results || []).filter(row =>
    row.status === 'matched' && (!text || `${row.code} ${row.name}`.toLowerCase().includes(text))
  ).sort((a, b) => selectedCategory === 'short-term'
    ? (a.hot_rank ?? 999) - (b.hot_rank ?? 999) || b.limit_streak - a.limit_streak || a.code.localeCompare(b.code)
    : a.code.localeCompare(b.code));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  page = Math.min(page, pages);
  const header = element('tr');
  if (prices) {
    if (priceSort) {
      const {key, direction} = priceSort;
      rows.sort((a,b) => a[key] == null || b[key] == null
        ? Number(a[key] == null) - Number(b[key] == null) : direction * (a[key] - b[key]));
    }
    priceColumns.forEach(([label, key]) => header.append(resultHeading(label, key)));
  } else {
    const headings = selectedCategory === 'short-term'
      ? ['股票 / 代码', '热门排名', '涨停 / 连板', '近5日成交量', '量能对比', '换手率', '封板情况', '观察要点', '操作']
      : ['股票 / 代码', '连续入选与起止日期', '调整与回撤', '前复权收盘', 'MA5', 'MA14', 'MA40', '操作'];
    headings.forEach(label => header.append(resultHeading(label)));
  }
  $('table-head').replaceChildren(header);
  const body = document.createDocumentFragment();
  rows.slice((page - 1) * pageSize, page * pageSize).forEach(row => {
    const tr = element('tr', null, row.symbol === selectedSymbol ? 'selected-stock' : '');
    tr.tabIndex = 0;
    tr.setAttribute('aria-selected', String(row.symbol === selectedSymbol));
    tr.setAttribute('aria-label', `${row.name} ${row.code}，点击查看图表`);
    const choose = () => {
      selectStock(row);
      $('chart-panel').scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      });
    };
    tr.addEventListener('click', choose);
    tr.addEventListener('keydown', event => {
      if (event.target === tr && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        choose();
      }
    });
    const nameCell = element('td', null, 'stock-name');
    nameCell.append(element('span', row.name), element('small', row.code));
    if (!prices && selectedCategory === 'short-term') nameCell.append(element('small', row.selection_date || row.date));
    tr.append(nameCell);
    if (prices) {
      appendPriceCells(tr, row);
    } else if (selectedCategory === 'short-term') {
      appendShortCells(tr, row);
    } else {
      const adjustment = element('td', row.adjustment_start || '—', 'selection-dates');
      if (row.adjustment_start) {
        adjustment.append(element('small', `当前 ${drawdownText(row.current_drawdown_pct)}`));
        adjustment.append(element('small', `最大回撤 ${Number(row.max_drawdown_pct).toFixed(2)}%`));
      }
      tr.append(streakColumn(row), adjustment);
      ['close', 'ma5', 'ma14', 'ma40'].forEach(key => tr.append(element('td', number(row[key]))));
    }
    const action = element('td');
    const rules = element('button', '入选原因', 'detail-button');
    rules.addEventListener('click', event => {
      event.stopPropagation();
      showDetail(row);
    });
    action.append(rules);
    tr.append(action);
    body.append(tr);
  });
  $('table-body').replaceChildren(body);
  $('empty').hidden = rows.length > 0;
  if (current) {
    const pending = current.state === 'running';
    const unavailable = current.context?.selection_scope === 'unavailable';
    $('empty').querySelector('h3').textContent = text ? '没有匹配的入选股票' : pending ? '筛选正在进行中' : unavailable ? '该日数据未覆盖' : '当天暂无入选股票';
    $('empty').querySelector('p').textContent = unavailable ? '涨停池缺失，无法确认该日入选名单。可查看其他日期。' : pending ? '筛选结果会自动更新。' : '可切换其他选股日期，运行状态和数据覆盖情况显示在页面上方。';
  }
  $('table-summary').textContent = `当日入选 ${current?.matched || 0} 只 · 当前显示 ${rows.length} 只`;
  $('page-label').textContent = `${page} / ${pages}`;
  $('previous').disabled = page <= 1;
  $('next').disabled = page >= pages;
}

function renderRun() {
  if (!current) return;
  if (current.definition) renderDefinition(current.definition);
  renderShortContext();
  renderShortReview();
  $('matched').textContent = current.matched;
  $('coverage').textContent = `${current.done} / ${current.total}`;
  $('short').textContent = current.counts.short || 0;
  $('issues').textContent = issueStates.reduce((sum, key) => sum + (current.counts[key] || 0), 0);
  $('result-count').textContent = current.matched;
  const finished = current.finished?.replace('T', ' ').slice(0, 19);
  const recordType = current.origin === 'backfill'
    ? selectedCategory === 'short-term' ? '历史回溯 · 当日涨停池与近5日量能' : '历史回溯 · 当前股票池及前复权口径'
    : current.origin === 'weekend' ? `周日热门榜 · ${archiveDate()}`
    : current.origin === 'backfill_job' ? '历史补算任务' : '每日选股记录';
  $('data-caption').textContent = `${current.strategy_name || '均线多头回调'} · ${current.version} · ${current.target || '准备中'} · ${recordType} · ${labels[current.state]} · ${finished ? '保存于 ' + finished : '开始于 ' + current.started.replace('T', ' ').slice(0, 19)}`;
  notice(current.message.replace('请查看数据问题并重试', '可稍后重试'), ['failed', 'interrupted'].includes(current.state) ? 'error' : current.state === 'partial' ? 'warning' : '');
  $('progress-box').hidden = current.state !== 'running';
  $('progress-text').textContent = current.message;
  const progress = current.total ? Math.round(current.done / current.total * 100) : 0;
  $('progress').value = progress;
  $('progress-number').textContent = `${progress}%`;
  $('export').disabled = current.matched === 0 || current.state === 'running';
  renderArchive();
  const selected = activeStock() || [...current.results].sort((a, b) =>
    selectedCategory === 'short-term' ? (a.hot_rank ?? 999) - (b.hot_rank ?? 999) || b.limit_streak - a.limit_streak || a.code.localeCompare(b.code) : a.code.localeCompare(b.code))[0];
  selectedSymbol = selected?.symbol || null;
  renderTable();
  if (selected) loadChart(selected);
  else clearChart();
  showStockIntraday(selected, current.id, current.target);
}

function showDetail(row) {
  $('detail-title').textContent = `${row.name} · ${row.code}`;
  const fragment = document.createDocumentFragment();
  fragment.append(element('p', `入选日期 ${row.date} · ${row.source}前复权日线`, 'detail-note'));
  const values = element('div', null, 'detail-values');
  const valueKeys = row.volume_window ? ['close', 'limit_price', 'volume', 'volume_rank5'] : ['close', ...displayedPeriods().map(period => `ma${period}`)];
  const shortLabels = {close: '前复权收盘价', limit_price: '涨停价（不复权）', volume: '成交量（手）', volume_rank5: '近5日量排名'};
  valueKeys.forEach(key => {
    const cell = element('div', row.volume_window ? shortLabels[key] : key === 'close' ? '收盘价' : key.toUpperCase());
    cell.append(element('strong', number(row[key])));
    values.append(cell);
  });
  fragment.append(values);
  if (row.volume_window) {
    const summary = element('p', `${boardLabel(row)} · ${hotRankText(row)} · 换手率 ${Number(row.turnover_pct).toFixed(2)}% · ${row.industry || ''}`, 'detail-note');
    fragment.append(summary);
    const table = element('table', null, 'volume-window');
    const heading = element('tr');
    ['交易日', '成交量（手）', '5日内名次'].forEach(label => heading.append(element('th', label)));
    table.append(heading);
    row.volume_window.forEach(day => {
      const rank = 1 + row.volume_window.filter(other => other.volume > day.volume).length;
      const item = element('tr', null, day.date === row.date ? 'selected-volume' : '');
      item.append(element('td', day.date), element('td', Math.round(day.volume).toLocaleString()), element('td', `第${rank}名`));
      table.append(item);
    });
    fragment.append(table);
    fragment.append(element('p', `首次封板 ${row.first_seal_time} · 最后封板 ${row.last_seal_time} · 炸板${row.board_breaks}次 · 封单金额 ${money(row.seal_fund)} · 成交额 ${money(row.amount)}`, 'detail-note'));
    fragment.append(element('p', shortObservations(row).join(' · '), 'detail-note'));
  }
  const explanations = [
    'MA40 > MA60 > MA120 > MA250 > MA550',
    'MA5 > MA40，且 MA14 > MA40',
    `MA5 ${number(row.ma5)} < 近15日最高 ${number(row.peak5)}`,
    `MA14 ${number(row.ma14)} < 近15日最高 ${number(row.peak14)}`,
    `近10个交易日，每日最低价 ≥ 当日 MA40${row.min_gap == null ? '' : '，最小距离 ' + Number(row.min_gap).toFixed(3) + '%'}`,
  ];
  if (row.rule_details) {
    row.rule_details.forEach(rule => {
      const node = element('div', `${rule.passed ? '✓' : '×'} ${rule.name}`, `detail-rule ${rule.passed ? 'pass' : 'fail'}`);
      node.append(element('p', rule.value, 'detail-note'));
      fragment.append(node);
    });
  } else {
    row.checks.forEach((passed, index) => fragment.append(element('div', `${passed ? '✓' : '×'}  ${explanations[index]}`, `detail-rule ${passed ? 'pass' : 'fail'}`)));
  }
  $('detail-content').replaceChildren(fragment);
  $('detail').showModal();
}

function selectStock(row) {
  selectedSymbol = row.symbol;
  renderTable();
  loadChart(row);
  showStockIntraday(row, current.id, current.target);
}

function clearChart() {
  chartKey = '';
  chartPayload = null;
  chart?.clear();
  $('chart-title').textContent = '入选股票 K 线';
  $('chart-caption').textContent = '此日尚无可查看的入选股票';
  $('chart-message').hidden = false;
  $('chart-message').textContent = '选择有入选记录的日期后查看 K 线';
  $('quote-strip').textContent = '等待选择股票';
  $('selection-timeline').hidden = true;
  $('selection-timeline').replaceChildren();
}

function drawdownText(value) {
  if (value == null) return '—';
  return value < 0 ? `较高点上涨 ${Math.abs(value).toFixed(2)}%` : `回撤 ${Number(value).toFixed(2)}%`;
}

function renderSelectionTimeline(stock, date) {
  const fragment = document.createDocumentFragment();
  const items = [
    [stock.streak_bounded ? '本轮首次入选' : '已知连续入选起点', stock.streak_start_date || date,
      `连续 ${stock.streak_days || 1} 个交易日${stock.streak_bounded ? '' : '，更早记录尚未覆盖'}`],
    ['本次选股日期', date, stock.volume_rank5 ? '量能统计截至该交易日收盘' : '回撤统计截至该交易日收盘'],
  ];
  if (stock.status !== 'matched') {
    items[0] = ['筛选结果', stock.status === 'unmatched' ? '未入选' : '数据待补', stock.selection_reason || stock.reason || '查看热门股复盘中的具体原因'];
    items[1] = ['观察日期', date, '量价分析截至该交易日收盘'];
  }
  if (stock.adjustment_start) {
    items.push(['开始调整', stock.adjustment_start, `首波高点 ${stock.adjustment_peak_date} · ${Number(stock.adjustment_peak_price).toFixed(3)}`]);
    items.push(['高点至本次收盘', drawdownText(stock.current_drawdown_pct), `期内最大回撤 ${Number(stock.max_drawdown_pct).toFixed(2)}% · ${stock.adjustment_low_date}`]);
  }
  if (stock.volume_rank5) {
    items.push(['当日封板', boardLabel(stock), `${hotRankText(stock)}${stock.turnover_pct == null ? '' : ' · 换手 ' + Number(stock.turnover_pct).toFixed(2) + '%'}`]);
    items.push(['近5日成交量', `第 ${stock.volume_rank5} / 5 名`, `较前4日均量 ${ratio(stock.volume_vs_prev4)} · 较昨日 ${ratio(stock.volume_vs_previous)}`]);
    if (stock.in_limit_pool !== false) {
      items.push(['封板情况', stock.last_seal_time, `首次 ${stock.first_seal_time} · 炸板${stock.board_breaks}次`]);
      items.push(['观察要点', stock.one_price_board ? '一字板' : '换手涨停', shortObservations(stock).join(' · ')]);
    }
  }
  items.forEach(([label, value, note]) => {
    const item = element('div');
    item.append(element('span', label), element('strong', value), element('small', note));
    fragment.append(item);
  });
  $('selection-timeline').replaceChildren(fragment);
  $('selection-timeline').hidden = false;
}

function renderDefinition(definition) {
  $('strategy-version').textContent = `${definition.version} · 每个策略独立归档`;
  $('coverage-note').textContent = definition.category === 'short-term' ? '当日热门涨停交集，或涨停池替代范围' : '沪深北 A 股，未添加其他排除项';
  if ($('rule-list').dataset.version === definition.version) return;
  $('rule-list').dataset.version = definition.version;
  $('strategy-title').textContent = definition.name;
  $('strategy-summary').textContent = definition.description;
  $('rule-title').textContent = definition.name;
  $('rule-description').textContent = definition.description;
  $('rule-version').textContent = definition.version;
  $('rule-count').textContent = `满足 ${definition.rules.length} 项策略条件`;
  $('minimum-history').textContent = `当前策略至少需要${definition.min_history}条日线`;
  $('rule-list').replaceChildren(...definition.rules.map(rule => element('li', rule)));
}

function clearRun() {
  current = null;
  $('short-context').hidden = true;
  $('short-review').hidden = true;
  selectedSymbol = null;
  ['matched', 'coverage', 'short', 'issues'].forEach(id => $(id).textContent = '—');
  $('result-count').textContent = '0';
  $('data-caption').textContent = '等待当前策略的筛选记录';
  $('progress-box').hidden = true;
  $('export').disabled = true;
  $('empty').querySelector('h3').textContent = '当前策略暂无筛选记录';
  $('empty').querySelector('p').textContent = '运行筛选或补算历史后，在这里查看入选股票。';
  renderTable();
  clearChart();
  showStockIntraday(null, null, null);
}

async function loadChart(row) {
  const mode = chartMode;
  const key = `${current.id}/${row.symbol}/${mode}/${mode === 'latest' ? cacheRevision : ''}`;
  if (key === chartKey) return;
  chartKey = key;
  $('chart-title').textContent = `${row.name} ${row.code}`;
  $('chart-caption').textContent = `入选日期 ${current.target}`;
  $('chart-message').hidden = false;
  $('chart-message').textContent = '正在加载日 K 线…';
  chart?.clear();
  try {
    const payload = await api(`/api/runs/${current.id}/stocks/${row.symbol}/chart?mode=${mode}`);
    if (key !== chartKey) return;
    chartPayload = payload;
    renderSelectionTimeline(payload.stock, payload.selected_date);
    const snapshotLabel = payload.origin === 'backfill' ? '历史回溯快照（当前复权口径）' : '入选时历史快照';
    $('chart-caption').textContent = `${payload.is_review ? '观察于' : '入选于'} ${payload.selected_date} · 行情截至 ${payload.last_date} · ${payload.source} · ${mode === 'snapshot' ? snapshotLabel : '当前缓存前复权口径'}`;
    const markerHint = '细虚线标记本轮入选起点，底部三角标记其他日期';
    $('chart-footnote').textContent = mode === 'snapshot'
      ? `${snapshotLabel} · 红涨绿跌 · ${markerHint}`
      : `最近下载的已收盘行情 · ${markerHint} · 复权基准可能与历史快照不同`;
    drawChart();
    $('chart-message').hidden = true;
  } catch (error) {
    if (key !== chartKey) return;
    chartKey = '';
    chartPayload = null;
    $('chart-message').textContent = error.message;
    $('quote-strip').textContent = 'K 线加载失败，可重新选择股票或切换查看模式';
  }
}

function showQuote(index) {
  const bar = chartPayload?.bars[index];
  if (!bar) return;
  const previousClose = chartPayload.bars[index - 1]?.close;
  const change = previousClose ? (bar.close / previousClose - 1) * 100 : null;
  const color = previousClose == null ? '#d7dce5' : bar.close >= previousClose ? '#ef5350' : '#23b77e';
  const fragment = document.createDocumentFragment();
  fragment.append(element('strong', bar.date));
  [
    ['开', bar.open],
    ['高', bar.high],
    ['低', bar.low],
    ['收', bar.close]
  ].forEach(([label, value]) => {
    const node = element('span', `${label} ${number(value)}`);
    node.style.color = color;
    fragment.append(node);
  });
  fragment.append(element('span', `涨幅 ${change == null ? '—' : change.toFixed(2) + '%'}`));
  fragment.append(element('span', `成交量 ${Number(bar.volume).toLocaleString('zh-CN')} 手`));
  $('quote-strip').replaceChildren(fragment);
}

function drawChart() {
  if (!chartPayload || !chartPayload.bars.length) return;
  if (!window.echarts) {
    $('chart-message').textContent = '本地图表组件加载失败，请刷新网页';
    return;
  }
  if (!chart) {
    chart = echarts.init($('kline-chart'), null, {
      renderer: 'canvas'
    });
    chart.on('updateAxisPointer', event => {
      const axis = event.axesInfo?.find(info => info.axisDim === 'x');
      if (axis) showQuote(Number(axis.value));
    });
    new ResizeObserver(() => chart.resize()).observe($('kline-chart'));
  }
  const bars = chartPayload.bars;
  const chartPeriods = displayedPeriods();
  const dates = bars.map(bar => bar.date);
  const stock = chartPayload.stock;
  const showMarkers = $('chart-markers').checked;
  const firstDate = stock.streak_start_date || chartPayload.selected_date;
  const firstSelection = showMarkers && stock.status === 'matched' && dates.includes(firstDate)
    ? {date: firstDate, label: stock.streak_bounded ? '本轮首次入选' : '已知连续入选起点'}
    : null;
  const markers = new Map();
  function markDate(day, label, color) {
    if (!showMarkers || !day || !dates.includes(day)) return;
    const existing = markers.get(day);
    if (existing) { existing.name += `、${label}`; return; }
    markers.set(day, {name: label, value: [day, 0], itemStyle: {color}, date: day});
  }
  if (chartPayload.selected_date !== firstSelection?.date) {
    markDate(chartPayload.selected_date, stock.status === 'matched' ? '本次入选' : '观察日', '#f0bb4b');
  }
  markDate(stock.adjustment_start, '开始调整', '#77b5f6');
  const peakBar = bars.find(bar => bar.date === stock.first_peak_date);
  const axis = {
    type: 'category',
    data: dates,
    boundaryGap: true,
    axisLine: {
      lineStyle: {
        color: '#414954'
      }
    },
    axisTick: {
      show: false
    },
    axisLabel: {
      color: '#9ca7b8',
      fontSize: 11
    },
    splitLine: {
      show: false
    },
    axisPointer: {
      show: true,
      label: {
        backgroundColor: '#566477'
      }
    },
  };
  const movingAverages = chartPeriods.map((period, index) => ({
    name: `MA${period}`,
    type: 'line',
    data: bars.map(bar => bar[`ma${period}`]),
    showSymbol: false,
    connectNulls: false,
    lineStyle: {
      width: period === 40 ? 1.6 : 1,
      color: maColors[index]
    },
    itemStyle: {
      color: maColors[index]
    },
    emphasis: {
      disabled: true
    },
  }));
  const startValue = chartRange === 'all' ? 0 : Math.max(0, bars.length - chartRange);
  chart.setOption({
    animation: false,
    backgroundColor: '#10151d',
    color: maColors,
    legend: {
      data: chartPeriods.map(period => `MA${period}`),
      top: 8,
      left: 42,
      right: 25,
      textStyle: {
        color: '#c3ccda',
        fontSize: 11
      },
      itemWidth: 16,
      itemHeight: 2
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: {
        type: 'cross'
      },
      backgroundColor: 'rgba(22,29,40,.96)',
      borderColor: '#4b596d',
      textStyle: {
        color: '#e1e7ef',
        fontSize: 12
      },
      position: [52, 44],
      formatter: params => {
        const bar = bars.find(bar => bar.date === params[0]?.axisValue) || bars[params[0]?.dataIndex];
        if (!bar) return '';
        const dateLabels = [];
        if (bar.date === firstSelection?.date) {
          dateLabels.push(firstSelection.label);
          if (bar.date === chartPayload.selected_date) dateLabels.push('本次入选');
        }
        if (markers.has(bar.date)) dateLabels.push(markers.get(bar.date).name);
        return `${bar.date}${dateLabels.length ? '<br>' + dateLabels.join('、') : ''}<br>开 ${number(bar.open)}　高 ${number(bar.high)}<br>收 ${number(bar.close)}　低 ${number(bar.low)}<br>` +
          chartPeriods.map((period, index) => `<span style="color:${maColors[index]}">MA${period} ${number(bar[`ma${period}`])}</span>`).join('<br>');
      }
    },
    axisPointer: {
      link: [{
        xAxisIndex: [0, 1]
      }],
      label: {
        backgroundColor: '#526073'
      }
    },
    grid: [{
      left: 58,
      right: 65,
      top: 50,
      height: '58%'
    }, {
      left: 58,
      right: 65,
      top: '74%',
      height: '14%'
    }],
    xAxis: [{
      ...axis,
      axisLabel: {
        show: false
      },
      min: 'dataMin',
      max: 'dataMax'
    }, {
      ...axis,
      gridIndex: 1
    }],
    yAxis: [{
      type: 'value',
      scale: true,
      position: 'right',
      splitNumber: 5,
      axisLabel: {
        color: '#9ca7b8'
      },
      splitLine: {
        lineStyle: {
          color: '#262e3a',
          type: 'dashed'
        }
      },
      axisPointer: {
        label: {
          precision: 3
        }
      }
    }, {
      type: 'value',
      gridIndex: 1,
      scale: true,
      position: 'right',
      splitNumber: 2,
      axisLabel: {
        color: '#8a96a8',
        formatter: value => value >= 10000 ? (value / 10000).toFixed(0) + '万' : value
      },
      splitLine: {
        lineStyle: {
          color: '#242c37'
        }
      }
    }, ],
    dataZoom: [{
      type: 'inside',
      xAxisIndex: [0, 1],
      startValue,
      endValue: bars.length - 1
    }, {
      type: 'slider',
      xAxisIndex: [0, 1],
      bottom: 7,
      height: 21,
      startValue,
      endValue: bars.length - 1,
      borderColor: '#374151',
      textStyle: {
        color: '#aeb8c7'
      },
      fillerColor: 'rgba(89,120,161,.2)',
      dataBackground: {
        lineStyle: {
          color: '#51617a'
        },
        areaStyle: {
          color: '#283448'
        }
      }
    }, ],
    series: [{
        name: '本轮入选起点',
        type: 'custom',
        z: 1,
        silent: true,
        clip: true,
        tooltip: {show: false},
        encode: {x: 0},
        data: firstSelection ? [[firstSelection.date]] : [],
        renderItem: (params, api) => {
          const grid = params.coordSys;
          const [x] = api.coord([api.value(0), 0]);
          if (x < grid.x || x > grid.x + grid.width) return;
          return {
            type: 'line',
            shape: {x1: x, x2: x, y1: grid.y, y2: grid.y + grid.height},
            style: {stroke: '#8cdcc8', lineWidth: 1, opacity: 0.52, lineDash: [4, 3]},
          };
        },
      }, {
        name: '日K',
        type: 'candlestick',
        data: bars.map(bar => [bar.open, bar.close, bar.low, bar.high]),
        itemStyle: {
          color: '#ef5350',
          color0: '#23b77e',
          borderColor: '#ef5350',
          borderColor0: '#23b77e'
        },
        markPoint: peakBar ? {symbolSize: 22, itemStyle: {color: '#69a8e9'},
          label: {formatter: `首波高点\n${stock.first_peak_date}`, position: 'top', color: '#8bbbed', fontSize: 10},
          data: [{coord: [stock.first_peak_date, peakBar.high]}]} : undefined,
        markArea: stock.adjustment_start && dates.includes(stock.adjustment_start) ? {
          silent: true, itemStyle: {color: 'rgba(71,139,200,.08)'}, label: {show: false},
          data: [[{xAxis: stock.adjustment_start}, {xAxis: chartPayload.selected_date}]],
        } : undefined,
      },
      ...movingAverages, {
        name: '日期标记', type: 'scatter', xAxisIndex: 1, yAxisIndex: 1,
        data: [...markers.values()], symbol: 'triangle', symbolSize: 9,
        symbolOffset: [0, 11], clip: false,
        label: {show: false}, emphasis: {scale: 1.4},
        tooltip: {trigger: 'item', formatter: point => `${point.data.name}<br>${point.data.date}`},
        z: 8,
      }, {
        name: '成交量（手）',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: bars.map(bar => ({
          value: bar.volume,
          itemStyle: {
            color: bar.close >= bar.open ? '#ef5350' : '#23b77e'
          }
        })),
        markPoint: stock.volume_window ? {
          symbol: 'pin', symbolSize: 22, itemStyle: {color: '#d4ab46'},
          label: {formatter: point => `第${point.value}`, color: '#17202c', fontSize: 9},
          data: stock.volume_window.map(day => ({
            coord: [day.date, day.volume], value: 1 + stock.volume_window.filter(other => other.volume > day.volume).length,
          })).filter(point => point.value <= 2 && dates.includes(point.coord[0])),
        } : undefined,
      },
    ],
  }, true);
  showQuote(bars.length - 1);
}

async function refresh() {
  if (busy) {
    refreshQueued = true;
    return;
  }
  busy = true;
  try {
    const requestedStrategy = selectedStrategy;
    const status = await api(`/api/status?strategy=${encodeURIComponent(requestedStrategy)}`);
    if (requestedStrategy !== selectedStrategy) {
      refreshQueued = true;
      return;
    }
    strategyDefinitions = status.strategies;
    const definitions = strategyDefinitions.filter(item => item.category === selectedCategory);
    const optionsSignature = definitions.map(item => item.id).join('/');
    if ($('strategy').dataset.options !== optionsSignature) {
      $('strategy').dataset.options = optionsSignature;
      $('strategy').replaceChildren(...definitions.map(item => {
        const option = element('option', item.name);
        option.value = item.id;
        return option;
      }));
    }
    document.querySelectorAll('#strategy-categories button').forEach(button => {
      const active = button.dataset.category === selectedCategory;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    $('strategy').value = selectedStrategy;
    const definition = definitions.find(item => item.id === selectedStrategy);
    renderDefinition(!followLatest && current?.strategy_id === selectedStrategy && current.definition ? current.definition : definition);
    if (staticArchive) {
      const scheduleLabel = status.scheduled_time ? `每日 ${status.scheduled_time} 开始筛选 · ` : '';
      $('schedule').textContent = scheduleLabel + `发布于 ${status.published_at.slice(0, 16).replace('T', ' ')}`;
    } else {
      $('schedule').textContent = status.schedule?.installed ? `已登记每日 ${status.schedule.time} 更新` : '手动更新可用';
    }
    archives = status.archives;
    strategyRuns = status.runs;
    cacheRevision = status.published_at || (status.runs[0] ? `${status.runs[0].id}/${status.runs[0].state}` : '');
    latestRunning = Boolean(status.active_job) || status.update_batch?.state === 'running';
    renderUpdateBatch(status.update_batch);
    const visibleRuns = staticArchive ? status.runs : status.runs.filter(run => run.version === definition.version);
    if (staticArchive && selectedId != null && !status.runs.some(run => run.id === selectedId)) {
      selectedId = null;
      followLatest = true;
    }
    const selectedRunning = visibleRuns.find(run => run.state === 'running');
    $('refresh').disabled = latestRunning;
    $('force').disabled = latestRunning;
    $('backfill').disabled = latestRunning;
    $('refresh').querySelector('span').textContent = latestRunning ? '更新进行中' : '更新全部策略';
    if (visibleRuns.length || (!followLatest && selectedId != null)) {
      if (followLatest || selectedId == null) {
        selectedId = selectedRunning ? selectedRunning.id : archives[0]?.run_id || visibleRuns[0].id;
      }
      const loadingId = selectedId;
      const result = await api(`/api/runs/${loadingId}`);
      if (loadingId === selectedId && result.strategy_id === requestedStrategy) {
        current = result;
        renderRun();
        const attempt = visibleRuns[0];
        if (followLatest && attempt && attempt.id !== current.id && ['failed', 'interrupted'].includes(attempt.state)) {
          notice(`最近一次更新未完成。${attempt.message}。当前展示已保存的选股结果。`, 'error');
        }
      }
    } else {
      clearRun();
      renderArchive();
      notice(`${definition.name}尚无筛选记录，可点击“更新全部策略”或“补算本策略近30天”。`);
    }
  } catch (error) {
    notice(staticArchive ? '读取最新档案失败，请稍后刷新。' : `连接本地服务失败。${error.message}。请重新双击启动文件。`, 'error');
  } finally {
    busy = false;
    if (refreshQueued) {
      refreshQueued = false;
      refresh();
    }
  }
}

async function update(force) {
  if (force && !window.confirm('将重新获取全市场行情并更新全部策略，耗时较长。继续吗？')) return;
  $('refresh').disabled = true;
  $('force').disabled = true;
  try {
    const result = await api('/api/update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Local-App': 'stock-screen'
      },
      body: JSON.stringify({
        force
      })
    });
    selectedId = null;
    followLatest = true;
    page = 1;
    selectedSymbol = null;
    await refresh();
  } catch (error) {
    notice(error.message, 'error');
    $('refresh').disabled = latestRunning;
    $('force').disabled = latestRunning;
  }
}

$('refresh').addEventListener('click', () => update(false));
$('force').addEventListener('click', () => update(true));
$('strategy').addEventListener('change', () => {
  changeStrategy($('strategy').value);
});

function changeStrategy(strategyId) {
  selectedStrategy = strategyId;
  selectedCategory = strategyDefinitions.find(item => item.id === strategyId)?.category || 'trend';
  const url = new URL(window.location.href);
  url.searchParams.set('strategy', selectedStrategy);
  url.searchParams.delete('run_id');
  window.history.replaceState(null, '', url);
  selectedId = null;
  selectedSymbol = null;
  followLatest = true;
  page = 1;
  archives = [];
  strategyRuns = [];
  calendarMonth = '';
  clearRun();
  renderArchive();
  refresh();
}

document.querySelectorAll('#strategy-categories button').forEach(button => button.addEventListener('click', () => {
  const first = strategyDefinitions.find(item => item.category === button.dataset.category);
  if (first && selectedCategory !== button.dataset.category) changeStrategy(first.id);
}));
$('run-history').addEventListener('change', () => {
  selectedId = Number($('run-history').value);
  followLatest = false;
  selectedSymbol = null;
  page = 1;
  refresh();
});
$('backfill').addEventListener('click', async () => {
  $('backfill').disabled = true;
  try {
    const result = await api('/api/backfill', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Local-App': 'stock-screen'
      },
      body: JSON.stringify({
        days: 30,
        strategy_id: selectedStrategy
      })
    });
    selectedId = result.run_id;
    followLatest = true;
    selectedSymbol = null;
    await refresh();
  } catch (error) {
    notice(error.message, 'error');
    $('backfill').disabled = latestRunning;
  }
});
$('date-picker').addEventListener('click', () => {
  const opening = $('date-calendar').hidden;
  $('date-calendar').hidden = !opening;
  $('date-picker').setAttribute('aria-expanded', String(opening));
  if (opening) {
    calendarMonth = (archiveDate() || archives[0]?.date || '').slice(0, 7);
    renderCalendar();
  }
});
$('calendar-month').addEventListener('change', () => {
  if ($('calendar-month').value) {
    calendarMonth = $('calendar-month').value;
    renderCalendar();
  }
});

function shiftCalendar(offset) {
  const [year, month] = calendarMonth.split('-').map(Number);
  const value = new Date(year, month - 1 + offset, 1);
  calendarMonth = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
  renderCalendar();
}
$('calendar-previous').addEventListener('click', () => shiftCalendar(-1));
$('calendar-next').addEventListener('click', () => shiftCalendar(1));
document.addEventListener('click', event => {
  if (!event.target.closest('.date-picker-wrap')) closeCalendar();
});
$('older-day').addEventListener('click', () => selectDay(archives[archives.findIndex(entry => entry.date === archiveDate()) + 1]));
$('newer-day').addEventListener('click', () => selectDay(archives[archives.findIndex(entry => entry.date === archiveDate()) - 1]));
$('latest-day').addEventListener('click', () => {
  followLatest = true;
  selectedSymbol = null;
  page = 1;
  refresh();
});
for (const tab of $('result-views').children) {
  tab.addEventListener('click', () => {
    resultView = tab.dataset.resultView;
    for (const button of $('result-views').children) {
      button.classList.toggle('active', button === tab);
      button.setAttribute('aria-pressed', String(button === tab));
    }
    page = 1;
    renderTable();
    $('results-table').parentElement.scrollTo(0, 0);
  });
}
$('search').addEventListener('input', () => {
  page = 1;
  renderTable();
});
$('previous').addEventListener('click', () => {
  page--;
  renderTable();
});
$('next').addEventListener('click', () => {
  page++;
  renderTable();
});
$('export').addEventListener('click', () => {
  if (current) window.location.href = staticArchive ? `archive/csv/${current.id}.csv` : `/api/runs/${current.id}/export`;
});
$('close-detail').addEventListener('click', () => $('detail').close());
$('detail').addEventListener('click', event => {
  if (event.target === $('detail')) $('detail').close();
});

async function copyShareLink() {
  const field = $('share-url');
  if (!field.value) return;
  try {
    await navigator.clipboard.writeText(field.value);
    $('share-status').textContent = '链接已复制，可粘贴发送给其他人。';
  } catch {
    field.focus();
    field.select();
    const copied = document.execCommand('copy');
    $('share-status').textContent = copied ? '链接已复制，可粘贴发送给其他人。' : '链接已选中，可长按或使用复制快捷键复制。';
  }
}

$('share-page').addEventListener('click', async () => {
  $('share-dialog').showModal();
  $('share-status').textContent = '正在准备分享链接…';
  $('share-url').value = '';
  $('copy-share').disabled = true;
  try {
    let base;
    if (staticArchive) {
      base = new URL('./', window.location.href);
    } else if (document.body.dataset.sharedView === 'true' && window.location.hostname.endsWith('.trycloudflare.com')) {
      base = window.location.origin;
    } else {
      let result = await api('/api/share');
      if (!result.url && !result.read_only) {
        $('share-status').textContent = '正在建立公网分享，首次启动可能需要稍等…';
        result = await api('/api/share', {method: 'POST', headers: {'X-Local-App': 'stock-screen'}});
      }
      base = result.url;
    }
    if (!base) throw new Error('分享服务尚未启动，请在电脑本地页面点击“分享网页”。');
    const url = new URL(base);
    url.searchParams.set('strategy', selectedStrategy);
    if (current?.target) url.searchParams.set('run_id', current.id);
    $('share-url').value = url.href;
    $('copy-share').disabled = false;
    await copyShareLink();
  } catch (error) {
    $('share-status').textContent = error.message;
  }
});
$('copy-share').addEventListener('click', copyShareLink);
$('close-share').addEventListener('click', () => $('share-dialog').close());
$('share-dialog').addEventListener('click', event => {
  if (event.target === $('share-dialog')) $('share-dialog').close();
});
document.querySelectorAll('#chart-modes button').forEach(button => button.addEventListener('click', () => {
  chartMode = button.dataset.mode;
  document.querySelectorAll('#chart-modes button').forEach(item => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  const row = activeStock();
  if (row) loadChart(row);
}));

$('chart-markers').addEventListener('change', drawChart);
document.querySelectorAll('#review-filters button').forEach(button => button.addEventListener('click', () => {
  reviewFilter = button.dataset.filter;
  renderReviewStocks();
}));
document.querySelectorAll('#chart-ranges button').forEach(button => button.addEventListener('click', () => {
  chartRange = button.dataset.range === 'all' ? 'all' : Number(button.dataset.range);
  document.querySelectorAll('#chart-ranges button').forEach(item => item.classList.toggle('active', item === button));
  drawChart();
}));

function expandChart(expanded) {
  $('chart-panel').classList.toggle('expanded', expanded);
  document.body.classList.toggle('chart-expanded', expanded);
  $('fullscreen-chart').textContent = expanded ? '收起图表' : '放大看图';
  $('fullscreen-chart').setAttribute('aria-expanded', String(expanded));
  chart?.resize();
}
$('fullscreen-chart').addEventListener('click', () => {
  expandChart(!$('chart-panel').classList.contains('expanded'));
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    expandChart(false);
    closeCalendar();
  }
});
refresh();
if (!staticArchive) setInterval(refresh, 5000);
else {
  const checkArchive = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', checkArchive);
  setInterval(checkArchive, 300000);
}
