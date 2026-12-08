/* 沪锌分析网页：数据加载 + 渲染 */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const SINA = 'https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20{V}=/InnerFuturesNewService.getDailyKLine?symbol=ZN0';
  const CACHE_KEY = 'zn0_daily_cache_v1';
  const KEEP_FROM = '2012-01-01';
  const DEFAULTS = { from: '2021-12-01', swingT: 8, wave: 10000, sides: 'both', cost: 10, N: 20, M: 10, atrK: 2, revT: 8, minAmt: 0, hold: 5 };
  const STRAT_NAMES = { breakout: '策略一 通道突破', swing: '策略二 波段反转确认', swingNoF: '策略二（不过滤成交额）', oidip: '策略三 价跌仓增做多' };
  const UP = '#d63a3a', DOWN = '#1f9d55';
  let RAW = null, R = null, charts = {};

  // ---------------- 数据 ----------------
  function jsonp() {
    return new Promise((resolve, reject) => {
      const v = '_zn' + Date.now();
      const s = document.createElement('script');
      const timer = setTimeout(() => { cleanup(); reject(new Error('超时')); }, 15000);
      function cleanup() { clearTimeout(timer); s.remove(); try { delete window[v]; } catch (e) { window[v] = undefined; } }
      s.onload = () => { const d = window[v]; cleanup(); Array.isArray(d) && d.length ? resolve(d) : reject(new Error('空数据')); };
      s.onerror = () => { cleanup(); reject(new Error('网络错误')); };
      s.src = SINA.replace('{V}', v) + '&_=' + Date.now();
      document.head.appendChild(s);
    });
  }
  const slim = arr => arr.filter(r => r.d >= KEEP_FROM).map(r => ({ d: r.d, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, p: r.p, s: r.s }));

  async function loadData(force) {
    const errs = [];
    // 在线版：页面里内嵌了数据快照（在线环境无法直接请求新浪）
    if (window.ZN_ONLINE && window.ZN_SNAPSHOT) return { rows: window.ZN_SNAPSHOT.rows, src: '截至 ' + window.ZN_SNAPSHOT.rows[window.ZN_SNAPSHOT.rows.length - 1].d };
    // 公开版（GitHub Pages）：先用随页快照，再在浏览器里试着直连新浪补最新
    if (window.ZN_PUBLIC && window.ZN_SNAPSHOT && !force) { const r = window.ZN_SNAPSHOT.rows; return { rows: r, src: '快照，截至 ' + r[r.length - 1].d, snapshot: true }; }
    if (window.ZN_PUBLIC) {
      try {
        const d = slim(await jsonp());
        const snap = (window.ZN_SNAPSHOT && window.ZN_SNAPSHOT.rows) || [];
        if (snap.length && d[d.length - 1].d < snap[snap.length - 1].d) throw new Error('新浪数据比快照旧');
        return { rows: d, src: '新浪财经实时，截至 ' + d[d.length - 1].d };
      } catch (e) {
        const r = window.ZN_SNAPSHOT.rows;
        return { rows: r, src: '快照，截至 ' + r[r.length - 1].d, warn: '新浪直连失败：' + e.message };
      }
    }
    // 1) 通过本地 server.py（推荐，服务器端抓取并存到 data/）
    if (location.protocol.startsWith('http')) {
      try {
        const r = await fetch('api/data' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
        if (r.ok) { const j = await r.json(); if (j.rows && j.rows.length) return { rows: j.rows, src: j.source }; errs.push(j.error || '本地服务无数据'); }
      } catch (e) { errs.push('本地服务不可用'); }
    }
    // 2) 浏览器直接请求新浪（JSONP）
    try {
      const d = slim(await jsonp());
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), rows: d })); } catch (e) { /* 存储满了就算了 */ }
      return { rows: d, src: '新浪财经（实时拉取）' };
    } catch (e) { errs.push('新浪直连失败：' + e.message); }
    // 3) 浏览器缓存
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (c && c.rows && c.rows.length) return { rows: c.rows, src: '浏览器缓存（' + new Date(c.t).toLocaleString() + '）', warn: errs.join('；') };
    } catch (e) { /* ignore */ }
    // 4) 随附快照 data/zn0.js
    if (window.ZN_SNAPSHOT && window.ZN_SNAPSHOT.rows) return { rows: window.ZN_SNAPSHOT.rows, src: '本地快照（' + window.ZN_SNAPSHOT.fetched + '）', warn: errs.join('；') };
    throw new Error(errs.join('；') || '没有可用数据');
  }

  // ---------------- 参数 ----------------
  function readParams() {
    const f = $('#params'), o = {};
    for (const k in DEFAULTS) { const el = f.elements[k]; o[k] = typeof DEFAULTS[k] === 'number' ? +el.value : el.value; }
    return o;
  }
  function writeParams(o) { const f = $('#params'); for (const k in o) if (f.elements[k]) f.elements[k].value = o[k]; }

  // ---------------- 格式 ----------------
  const fx = (x, d = 0) => x === null || x === undefined || isNaN(x) ? '—' : (+x).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  const sg = (x, d = 1) => x === null || x === undefined || isNaN(x) ? '—' : (x > 0 ? '+' : '') + fx(x, d);
  const cls = x => x > 0 ? 'up' : x < 0 ? 'down' : '';
  const dirName = d => d === 1 ? '做多' : d === -1 ? '做空' : '空仓';
  const wan = x => x >= 10000 ? fx(x / 10000, 2) + ' 万亿' : fx(x) + ' 亿';

  // ---------------- 渲染：顶部报价 ----------------
  function renderQuote() {
    const r = R.rows, last = r[r.length - 1];
    $('#quote').innerHTML = `最新 ${last.d}　收盘 <b class="${cls(last.ret)}">${fx(last.c)}</b> <span class="${cls(last.ret)}">${sg(last.ret, 2)}%</span>　<span class="hide-s">成交额 ${fx(last.amt)} 亿</span>`;
  }

  // ---------------- 渲染：下一周期参考 ----------------
  function renderOutlook(P) {
    const { out, cs, res } = R;
    const last = out.last, b = out.bias, atr = last.atr;
    const s1 = res.breakout, s2 = res.swing, s3 = res.oidip;
    const cur = cs && cs.cur;
    const key = (k, v, sub) => `<div class="key"><span>${k}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const perLot = pts => `每手约 ${fx(Math.abs(pts) * 5)} 元`;
    let title, why, keys;
    const trendWords = out.votes.filter(v => v.eligible && v.v !== 0).map(v => v.name.replace('(20/60日)', '').replace('确认', '')).join('、');
    if (b === -1) {
      const stop = s1.lvl.shortTrig + P.atrK * atr;
      title = '偏空'; why = `${trendWords}都向下`;
      keys = key('做空条件', `收盘跌破 ${fx(s1.lvl.shortTrig)}`, `近 ${P.N} 日最低，次日开盘进场`) +
        key('止损', fx(stop), perLot(stop - s1.lvl.shortTrig)) +
        key('离场', `收盘升破 ${fx(s1.lvl.exitShort)}`, `近 ${P.M} 日最高`);
    } else if (b === 1) {
      const stop = s1.lvl.longTrig - P.atrK * atr;
      title = '偏多'; why = `${trendWords}都向上`;
      keys = key('做多条件', `收盘升破 ${fx(s1.lvl.longTrig)}`, `近 ${P.N} 日最高，次日开盘进场`) +
        key('止损', fx(stop), perLot(s1.lvl.longTrig - stop)) +
        key('离场', `收盘跌破 ${fx(s1.lvl.exitLong)}`, `近 ${P.M} 日最低`);
    } else {
      title = '观望'; why = '信号不一致，等价格给方向';
      keys = key('向上做多', `收盘 > ${fx(s1.lvl.longTrig)}`, `止损 ${fx(s1.lvl.longTrig - P.atrK * atr)}`) +
        key('向下做空', `收盘 < ${fx(s1.lvl.shortTrig)}`, `止损 ${fx(s1.lvl.shortTrig + P.atrK * atr)}`) +
        key('止损距离', `${fx(P.atrK * atr)} 点`, perLot(P.atrK * atr));
    }
    const notes = [];
    if (s3.pending) notes.push(`今天出现短线做多信号（价跌仓增）${b === -1 ? '，与偏空方向相反，做空等价格确认' : ''}`);
    else if (s3.open && b === -1) notes.push(`${s3.open.entryD} 起有短线做多信号（还剩 ${s3.open.daysLeft} 天），做空等价格确认`);
    if (cur) notes.push(`本轮${cur.dir === 1 ? '上涨' : '下跌'}已走 ${fx(cs.curMovePct, 1)}%，成交额 ${wan(cur.amt)}（设定值的 ${fx(cs.waveProgress)}%）。历史上类似行情之后再走 ${fx(cs.remainP25, 0)}–${fx(cs.remainP75, 0)}%`);

    $('#outlookBody').innerHTML = `
      <div class="hero b${b}"><div class="dir">${title}</div><div class="why">${why}</div></div>
      <div class="keys">${keys}</div>
      ${notes.length ? `<ul class="hints">${notes.map(n => `<li>${n}</li>`).join('')}</ul>` : ''}`;

    // 策略明细表放到折叠区
    const row = (key, s, state, next) => {
      const st = s.stats;
      return `<tr><td class="l">${STRAT_NAMES[key]}</td><td class="l">${state}</td><td class="l">${next}</td>
        <td>${fx(st.win, 0)}%</td><td>${st.pf ? fx(st.pf, 2) : '—'}</td><td class="${cls(st.totalYuan)}">${sg(st.totalYuan, 0)}</td></tr>`;
    };
    const posTxt = o => o ? `<span class="${o.dir === 1 ? 'up' : 'down'}">持${o.dir === 1 ? '多' : '空'}</span> ${o.entryD.slice(5)} @${fx(o.entryP)}，止损 ${fx(o.stop)}` : '空仓';
    const n1 = s1.pending ? `明日${dirName(s1.pending)}` : s1.pendExit ? '明日离场' : s1.open ? '持有' : '等突破';
    const n2 = s2.pending ? `明日${dirName(s2.pending)}` : s2.open ? `持有，${s2.lvl.trend === 1 ? '跌到' : '涨到'} ${fx(s2.lvl.revTrig)} 反手` : '等拐点';
    const n3 = s3.pending ? '明日做多' : s3.open ? `持有，还剩 ${s3.open.daysLeft} 天` : '等信号';
    $('#stratTable').innerHTML = `<table>
        <tr><th class="l">策略</th><th class="l">现在</th><th class="l">下一步</th><th>胜率</th><th>盈亏比</th><th>累计(元/手)</th></tr>
        ${row('breakout', s1, posTxt(s1.open), n1)}${row('swing', s2, posTxt(s2.open), n2)}${row('oidip', s3, posTxt(s3.open), n3)}
      </table><p class="note">盈亏比 > 1 才算历史上赚钱；只有赚钱的策略参与上面的方向判断。</p>`;
  }

  // ---------------- 渲染：K 线 ----------------
  function renderKline(P) {
    const rows = R.rows, sw = R.sw;
    const dates = rows.map(r => r.d);
    const k = rows.map(r => [r.o, r.c, r.l, r.h]);
    const amt = rows.map(r => ({ value: +r.amt.toFixed(1), itemStyle: { color: r.c >= r.o ? UP : DOWN, opacity: .55 } }));
    const oi = rows.map(r => +(r.p / 1e4).toFixed(2));
    const zz = new Array(rows.length).fill(null);
    const labels = [];
    sw.list.forEach((s, idx) => {
      zz[s.startI] = s.startP;
      const ei = s.ongoing ? s.extI : s.endI;
      zz[ei] = s.endP;
      labels.push({ coord: [dates[ei], s.endP], value: Math.round(s.amt) + '亿', dir: s.dir, ongoing: s.ongoing });
    });
    const markPts = labels.map(l => ({ coord: l.coord, value: l.value + (l.ongoing ? '(进行中)' : ''),
      symbol: 'pin', symbolSize: 1, label: { show: true, position: l.dir === 1 ? 'top' : 'bottom', color: '#1d2330', fontSize: 11, backgroundColor: 'rgba(255,255,255,.85)', padding: [1, 3] } }));

    // 交易标记
    const sel = $('#showTrades').value;
    const tradePts = [];
    if (sel && R.res[sel]) {
      for (const t of R.res[sel].trades) {
        tradePts.push({ coord: [t.entryD, t.entryP], value: t.dir === 1 ? '多' : '空', itemStyle: { color: t.dir === 1 ? UP : DOWN } });
        tradePts.push({ coord: [t.exitD, t.exitP], value: '平', itemStyle: { color: '#555' } });
      }
      const o = R.res[sel].open;
      if (o) tradePts.push({ coord: [o.entryD, o.entryP], value: o.dir === 1 ? '多' : '空', itemStyle: { color: o.dir === 1 ? UP : DOWN } });
    }

    const c = charts.kline || (charts.kline = echarts.init($('#kline')));
    const startPct = Math.max(0, 100 - (window.innerWidth < 600 ? 120 : 260) / rows.length * 100);
    c.setOption({
      animation: false,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, formatter: ps => {
        const i = ps[0].dataIndex, r = rows[i];
        return `${r.d}<br>开 ${fx(r.o)} 高 ${fx(r.h)}<br>低 ${fx(r.l)} 收 <b class="${cls(r.ret)}">${fx(r.c)}</b> (${sg(r.ret, 2)}%)<br>结算 ${fx(r.s)}<br>成交额 ${fx(r.amt)} 亿<br>持仓 ${fx(r.p / 1e4, 2)} 万手 (${sg(r.dp / 1e4, 2)})`;
      } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: window.innerWidth < 600 ? [{ left: 48, right: 10, top: 16, height: '58%' }, { left: 48, right: 40, top: '70%', height: '17%' }] : [{ left: 60, right: 50, top: 20, height: '58%' }, { left: 60, right: 50, top: '70%', height: '18%' }],
      xAxis: [{ type: 'category', data: dates, boundaryGap: true, axisLabel: { show: false } }, { type: 'category', gridIndex: 1, data: dates }],
      yAxis: [{ scale: true, splitLine: { lineStyle: { color: '#eee' } } },
        { gridIndex: 1, name: '成交额(亿)', nameTextStyle: { fontSize: 10 }, splitNumber: 2, splitLine: { show: false } },
        { gridIndex: 1, name: '持仓(万手)', nameTextStyle: { fontSize: 10 }, splitNumber: 2, position: 'right', splitLine: { show: false }, scale: true }],
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1], start: startPct, end: 100 }, { type: 'slider', xAxisIndex: [0, 1], start: startPct, end: 100, bottom: 4, height: 18 }],
      series: [
        { type: 'candlestick', name: 'K线', data: k, itemStyle: { color: UP, color0: DOWN, borderColor: UP, borderColor0: DOWN },
          markPoint: { data: tradePts, symbol: 'circle', symbolSize: 18, label: { color: '#fff', fontSize: 10 } } },
        { type: 'line', name: '波段', data: zz, connectNulls: true, symbol: 'circle', symbolSize: 5, lineStyle: { width: 2, color: '#2f5fd0' }, itemStyle: { color: '#2f5fd0' }, markPoint: { data: markPts } },
        { type: 'line', name: '20日均线', data: rows.map(r => r.ma20 && +r.ma20.toFixed(0)), symbol: 'none', lineStyle: { width: 1, color: '#e3a008' } },
        { type: 'line', name: '60日均线', data: rows.map(r => r.ma60 && +r.ma60.toFixed(0)), symbol: 'none', lineStyle: { width: 1, color: '#9b59b6' } },
        { type: 'bar', name: '成交额', xAxisIndex: 1, yAxisIndex: 1, data: amt },
        { type: 'line', name: '持仓', xAxisIndex: 1, yAxisIndex: 2, data: oi, symbol: 'none', lineStyle: { width: 1, color: '#555' } },
      ],
    }, true);
  }

  // ---------------- 渲染：波段与成交额 ----------------
  function renderSwings(P) {
    const { sw, cs } = R;
    const done = sw.list.filter(s => !s.ongoing);
    if (cs) {
      const cur = cs.cur;
      const pct = Math.min(cs.waveProgress, 300);
      const scale = Math.max(150, pct * 1.1);
      $('#progress').innerHTML = `
        <div class="progress-grid">
          <div class="stat"><div class="k">本轮成交额</div><div class="v">${wan(cur.amt)}</div><div class="s">${cur.days} 个交易日</div></div>
          <div class="stat"><div class="k">占"1 个波段"</div><div class="v">${fx(cs.waveProgress)}%</div><div class="s">设定 ${wan(P.wave)}</div></div>
          <div class="stat"><div class="k">历史到达设定值时走完</div><div class="v">${fx(cs.hitDoneMean)}%</div><div class="s">${cs.nHits} 段平均</div></div>
        </div>
        <div class="bar"><i style="width:${pct / scale * 100}%"></i><span class="mark" style="left:${100 / scale * 100}%"></span></div>
        <p class="note">竖线 = 设定值。成交额只能当"花了多少力气"的参考，转折要看价格。</p>`;
    }
    const bars = charts.swingBars || (charts.swingBars = echarts.init($('#swingBars')));
    bars.setOption({
      title: { text: '每个波段的累计成交额（亿）', textStyle: { fontSize: 13 } },
      tooltip: { trigger: 'axis', formatter: ps => { const s = sw.list[ps[0].dataIndex]; return `${s.startD} → ${s.endD}${s.ongoing ? '（进行中）' : ''}<br>${s.dir === 1 ? '上涨' : '下跌'} ${sg(s.pct, 1)}%，${s.days} 日<br>累计成交额 ${fx(s.amt)} 亿`; } },
      grid: { left: 60, right: 20, top: 40, bottom: 50 },
      xAxis: { type: 'category', data: sw.list.map(s => s.startD.slice(2, 7)), axisLabel: { rotate: 45, fontSize: 10 } },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: sw.list.map(s => ({ value: Math.round(s.amt), itemStyle: { color: s.dir === 1 ? UP : DOWN, opacity: s.ongoing ? .45 : .85, borderType: 'dashed', borderColor: '#333', borderWidth: s.ongoing ? 1 : 0 } })),
        markLine: { symbol: 'none', data: [{ yAxis: P.wave, name: '设定值' }], label: { formatter: '设定值', position: 'insideEndTop' }, lineStyle: { color: '#111', type: 'dashed' } } }],
    }, true);

    const sc = charts.swingScatter || (charts.swingScatter = echarts.init($('#swingScatter')));
    sc.setOption({
      title: { text: '成交额 vs 波段幅度', subtext: '如果"1万亿=1波段"成立，点会聚在虚线附近', textStyle: { fontSize: 13 }, subtextStyle: { fontSize: 11 } },
      tooltip: { formatter: p => { const s = p.data.s; return `${s.startD} → ${s.endD}<br>${sg(s.pct, 1)}%，${fx(s.amt)} 亿`; } },
      grid: { left: 50, right: 20, top: 60, bottom: 40 },
      xAxis: { type: 'value', name: '累计成交额(亿)', nameLocation: 'middle', nameGap: 25 },
      yAxis: { type: 'value', name: '幅度%' },
      series: [{ type: 'scatter', symbolSize: 11, data: done.map(s => ({ value: [Math.round(s.amt), +Math.abs(s.pct).toFixed(1)], s, itemStyle: { color: s.dir === 1 ? UP : DOWN } })),
        markLine: { symbol: 'none', data: [{ xAxis: P.wave }], lineStyle: { color: '#111', type: 'dashed' }, label: { formatter: '设定值', position: 'insideEndTop' } } }],
    }, true);

    $('#swingTable').innerHTML = `<table><tr><th>起点</th><th>终点</th><th>方向</th><th>起点价</th><th>终点价</th><th>幅度</th><th>交易日</th><th>累计成交额(亿)</th><th>每点成交额(亿)</th><th>达设定值日期</th><th>达到时走完</th></tr>
      ${sw.list.slice().reverse().map(s => `<tr><td>${s.startD}</td><td>${s.endD}${s.ongoing ? '（进行中）' : ''}</td><td class="${s.dir === 1 ? 'up' : 'down'}">${s.dir === 1 ? '上涨' : '下跌'}</td>
      <td>${fx(s.startP)}</td><td>${fx(s.endP)}</td><td class="${cls(s.pct)}">${sg(s.pct, 1)}%</td><td>${s.days}</td><td>${fx(s.amt)}</td><td>${fx(s.perPt, 2)}</td><td>${s.hitD || '—'}</td><td>${s.hitDone !== null ? fx(s.hitDone) + '%' : '—'}</td></tr>`).join('')}</table>`;
  }

  // ---------------- 渲染：量价规律 ----------------
  function renderPatterns() {
    const pat = R.pat;
    const c1 = charts.oi || (charts.oi = echarts.init($('#oiChart')));
    c1.setOption({
      title: { text: '价格 × 持仓变化 → 之后 5 日上涨概率', textStyle: { fontSize: 13 } },
      tooltip: { trigger: 'axis' }, grid: { left: 150, right: 40, top: 40, bottom: 30 },
      xAxis: { type: 'value', min: 35, max: 70, axisLabel: { formatter: '{value}%' } },
      yAxis: { type: 'category', data: pat.oi.map(x => x.name), axisLabel: { fontSize: 11 } },
      series: [{ type: 'bar', data: pat.oi.map(x => ({ value: +x.up.toFixed(1), itemStyle: { color: x.up > pat.base.up + 3 ? UP : x.up < pat.base.up - 3 ? DOWN : '#9aa3b2' } })), label: { show: true, position: 'right', formatter: '{c}%' },
        markLine: { symbol: 'none', data: [{ xAxis: +pat.base.up.toFixed(1) }], label: { formatter: '全部日子 {c}%' }, lineStyle: { type: 'dashed', color: '#111' } } }],
    }, true);
    $('#oiTable').innerHTML = `<table><tr><th>当日组合</th><th>样本</th><th>之后5日平均</th><th>上涨概率</th></tr>
      ${pat.oi.map(x => `<tr><td>${x.name}</td><td>${x.n}</td><td class="${cls(x.avg)}">${sg(x.avg, 2)}%</td><td>${fx(x.up, 1)}%</td></tr>`).join('')}
      <tr class="muted"><td>全部（基准）</td><td>${pat.base.n}</td><td>${sg(pat.base.avg, 2)}%</td><td>${fx(pat.base.up, 1)}%</td></tr></table>
      <p class="note">与基准差不到 5 个百分点基本算随机。</p>`;

    const c2 = charts.amt || (charts.amt = echarts.init($('#amtChart')));
    c2.setOption({
      title: { text: '当日成交额(相对20日均值)分5档 → 次日波动', textStyle: { fontSize: 13 } },
      tooltip: { trigger: 'axis' }, legend: { top: 22, textStyle: { fontSize: 11 } }, grid: { left: 50, right: 50, top: 60, bottom: 30 },
      xAxis: { type: 'category', data: pat.q.map(x => `${x.name}\n${fx(x.lo, 2)}~${fx(x.hi, 2)}倍`), axisLabel: { fontSize: 10 } },
      yAxis: [{ type: 'value', name: '次日|涨跌|%' }, { type: 'value', name: '5日上涨%', min: 30, max: 70 }],
      series: [{ type: 'bar', name: '次日平均波动幅度', data: pat.q.map(x => +x.nextAbs.toFixed(2)), itemStyle: { color: '#8fb0f5' } },
        { type: 'line', name: '之后5日上涨概率', yAxisIndex: 1, data: pat.q.map(x => +x.fUp.toFixed(1)), itemStyle: { color: '#e3a008' } }],
    }, true);
    const i = pat.inertia;
    $('#inertia').innerHTML = `<table><tr><th>日K惯性</th><th>样本</th><th>次日延续概率</th></tr>
      <tr><td>今天收涨 → 明天也涨</td><td>${i.nUp}</td><td>${fx(i.upUp, 1)}%</td></tr>
      <tr><td>今天收跌 → 明天也跌</td><td>${i.nDn}</td><td>${fx(i.dnDn, 1)}%</td></tr>
      ${pat.streak.map(s => `<tr><td>连续 ${s.len} 天同向 → 第 ${s.len + 1} 天延续</td><td>${s.n}</td><td>${fx(s.cont, 1)}%</td></tr>`).join('')}</table>
      <p class="note">接近 50% = 没有惯性，不宜追涨杀跌。</p>`;
  }

  // ---------------- 渲染：回测 ----------------
  function renderBacktest() {
    const keys = R.res.swingNoF !== R.res.swing ? ['breakout', 'swing', 'swingNoF', 'oidip'] : ['breakout', 'swing', 'oidip'];
    $('#btSummary').innerHTML = `<table><tr><th>策略</th><th>交易笔数</th><th>其中做多</th><th>胜率</th><th>平均每笔</th><th>平均盈利</th><th>平均亏损</th><th>盈亏比</th><th>累计(元/手)</th><th>最大回撤(元/手)</th><th>平均持有(日)</th></tr>
      ${keys.map(k => { const s = R.res[k].stats; return s.n ? `<tr><td>${STRAT_NAMES[k]}</td><td>${s.n}</td><td>${s.longN}</td><td>${fx(s.win, 1)}%</td><td class="${cls(s.avgPct)}">${sg(s.avgPct, 2)}%</td><td class="up">${sg(s.avgWin, 2)}%</td><td class="down">${sg(s.avgLoss, 2)}%</td><td>${s.pf ? fx(s.pf, 2) : '—'}</td><td class="${cls(s.totalYuan)}">${sg(s.totalYuan, 0)}</td><td>${fx(s.mdd)}</td><td>${fx(s.avgDays, 1)}</td></tr>` : `<tr><td>${STRAT_NAMES[k]}</td><td colspan="10" class="l muted">区间内没有交易</td></tr>`; }).join('')}</table>
      <p class="note">看盈亏比和累计，比看胜率更重要。1 点 = 5 元/手。</p>`;

    const eq = charts.eq || (charts.eq = echarts.init($('#equity')));
    const colors = { breakout: '#2f5fd0', swing: '#d63a3a', swingNoF: '#f0a0a0', oidip: '#e3a008' };
    eq.setOption({
      title: { text: '累计盈亏曲线（元/手，按平仓日）', textStyle: { fontSize: 13 } },
      tooltip: { trigger: 'axis' }, legend: { top: 22 }, grid: { left: 70, right: 20, top: 60, bottom: 30 },
      xAxis: { type: 'time' }, yAxis: { type: 'value' },
      series: keys.map(k => ({ type: 'line', step: 'end', name: STRAT_NAMES[k], data: [[R.rows[0].d, 0]].concat(R.res[k].stats.curve || []), symbol: 'none', lineStyle: { width: 2, color: colors[k] }, itemStyle: { color: colors[k] } })),
    }, true);

    const years = [...new Set(keys.flatMap(k => R.res[k].years.map(y => y.year)))].sort();
    $('#btYears').innerHTML = `<table><tr><th>年份</th>${keys.map(k => `<th colspan="3">${STRAT_NAMES[k]}</th>`).join('')}</tr>
      <tr><th></th>${keys.map(() => '<th>笔数</th><th>胜率</th><th>盈亏(元/手)</th>').join('')}</tr>
      ${years.map(y => `<tr><td>${y}</td>${keys.map(k => { const s = R.res[k].years.find(x => x.year === y); return s ? `<td>${s.n}</td><td>${fx(s.win, 0)}%</td><td class="${cls(s.totalYuan)}">${sg(s.totalYuan, 0)}</td>` : '<td>—</td><td>—</td><td>—</td>'; }).join('')}</tr>`).join('')}</table>`;
    const sens = (title, arr) => `<h3 style="font-size:14px;margin:14px 0 6px">${title}</h3><table><tr><th>参数</th><th>笔数</th><th>胜率</th><th>盈亏比</th><th>累计(元/手)</th><th>最大回撤</th></tr>
      ${arr.map(x => x.n ? `<tr><td>${x.param}</td><td>${x.n}</td><td>${fx(x.win, 0)}%</td><td>${x.pf ? fx(x.pf, 2) : '—'}</td><td class="${cls(x.totalYuan)}">${sg(x.totalYuan, 0)}</td><td>${fx(x.mdd)}</td></tr>` : `<tr><td>${x.param}</td><td colspan="5" class="l muted">无交易</td></tr>`).join('')}</table>`;
    $('#btSens').innerHTML = `<div class="grid2"><div>${sens('策略一 通道突破：不同突破天数', R.sens.breakout)}</div><div>${sens('策略二 波段反转：不同确认幅度', R.sens.swing)}</div></div>
      <p class="note">只有一档赚钱、相邻几档都亏，多半是巧合。</p>`;
    renderTrades();
  }
  function renderTrades() {
    const k = $('#tradeSel').value, s = R.res[k];
    const rows = s.trades.slice().reverse();
    $('#tradeList').innerHTML = `<table><tr><th>方向</th><th>进场日</th><th>进场价</th><th>离场日</th><th>离场价</th><th>原因</th><th>天数</th><th>盈亏(点)</th><th>盈亏%</th><th>元/手</th></tr>
      ${s.open ? `<tr><td class="${s.open.dir === 1 ? 'up' : 'down'}">${dirName(s.open.dir)}</td><td>${s.open.entryD}</td><td>${fx(s.open.entryP)}</td><td colspan="2" class="l">持仓中</td><td class="l">止损 ${fx(s.open.stop)}</td><td></td><td class="${cls(s.open.pts)}">${sg(s.open.pts, 0)}</td><td class="${cls(s.open.pct)}">${sg(s.open.pct, 2)}%</td><td class="${cls(s.open.yuan)}">${sg(s.open.yuan, 0)}</td></tr>` : ''}
      ${rows.map(t => `<tr><td class="${t.dir === 1 ? 'up' : 'down'}">${dirName(t.dir)}</td><td>${t.entryD}</td><td>${fx(t.entryP)}</td><td>${t.exitD}</td><td>${fx(t.exitP)}</td><td class="l">${t.reason}</td><td>${t.days}</td><td class="${cls(t.pts)}">${sg(t.pts, 0)}</td><td class="${cls(t.pct)}">${sg(t.pct, 2)}%</td><td class="${cls(t.yuan)}">${sg(t.yuan, 0)}</td></tr>`).join('')}</table>`;
  }

  // ---------------- 主流程 ----------------
  function recompute() {
    if (!RAW) return;
    const P = readParams();
    try { localStorage.setItem('zn0_params', JSON.stringify(P)); } catch (e) { /* ignore */ }
    document.querySelectorAll('.v-swingT').forEach(e => { e.textContent = P.swingT; });
    R = ZN.run(RAW, P);
    if (R.rows.length < 80) { $('#outlookBody').innerHTML = '<p class="err">统计区间太短（少于 80 个交易日），请把起始日往前调。</p>'; return; }
    renderQuote(); renderOutlook(P);
    for (const f of [renderKline, renderSwings, renderPatterns, renderBacktest]) {
      try { f(P); } catch (e) { console.error(e); } // 图表库没加载时，文字和表格仍然显示
    }
    window.__ZN_RESULT = R; // 方便调试
  }

  async function init(force) {
    const btn = $('#refresh');
    btn.disabled = true; $('#src').textContent = '正在获取数据…';
    try {
      const d = await loadData(force);
      RAW = d.rows;
      $('#src').innerHTML = '数据：' + d.src + (d.warn ? ` <span title="${d.warn}">⚠️ 未能获取最新</span>` : '');
      recompute();
      // 公开版：快照画完后，后台再试一次新浪，有更新的日期就重画
      if (d.snapshot) {
        loadData(true).then(n => {
          $('#src').innerHTML = '数据：' + n.src + (n.warn ? ` <span title="${n.warn}">（未能连上新浪，显示快照）</span>` : '');
          if (!n.warn && n.rows[n.rows.length - 1].d !== RAW[RAW.length - 1].d) { RAW = n.rows; recompute(); }
        });
      }
    } catch (e) {
      $('#src').textContent = '';
      $('#outlookBody').innerHTML = `<p class="err">数据加载失败：${e.message}</p><p>请确认能访问新浪财经，然后点"更新数据"重试。</p>`;
      $('#quote').textContent = '无数据';
    } finally { btn.disabled = false; }
  }

  // 在线版："更新数据"按钮 → 发给 Claude，由 Claude 补齐缺失交易日后重新发布页面
  function setupAskUpdate() {
    const btn = $('#askUpdate'), box = $('#askStatus');
    const say = (t) => { box.hidden = false; box.textContent = t; };
    const lastD = () => { const r = window.ZN_SNAPSHOT.rows; return r[r.length - 1].d; };
    btn.hidden = false;
    let comments = null;
    if (window.claude && typeof window.claude.use === 'function') {
      window.claude.use('comments').then(c => { comments = c; }).catch(() => { comments = null; });
    }
    btn.addEventListener('click', async () => {
      const fallback = `当前数据截至 ${lastD()}。这个页面暂时不能直接通知 Claude，请在项目对话里对 Claude 说"更新沪锌数据"，更新后刷新本页即可。`;
      if (!comments) { say(fallback); return; }
      btn.disabled = true;
      try {
        const st = await comments.canSendToClaude();
        if (st !== 'available') { say(st === 'no_session' ? '现在没有能接收请求的 Claude 对话。' + fallback : fallback); return; }
        const anchor = await comments.anchorFor(btn);
        await comments.sendToClaude({ anchor, text: `请更新沪锌数据：页面数据截至 ${lastD()}，请补齐 ${lastD()} 之后到最新交易日的日线数据，然后重新发布本页。` });
        say(`已发给 Claude：补齐 ${lastD()} 之后的数据。Claude 需要用你电脑上的 Claude 桌面应用去新浪取数，所以电脑要开着。完成后 Claude 会在评论里回复，届时刷新本页即可。`);
      } catch (e) {
        const code = e && e.code;
        if (code === 'consent_required') say('需要你先允许本页以你的身份发评论，然后再点一次"更新数据"。');
        else if (code === 'rate_limited') say('请求太频繁，请稍后再试。');
        else say(fallback);
      } finally { btn.disabled = false; }
    });
  }

  try { const p = JSON.parse(localStorage.getItem('zn0_params') || 'null'); if (p) writeParams(Object.assign({}, DEFAULTS, p)); } catch (e) { /* ignore */ }
  let tmr;
  $('#params').addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(recompute, 300); });
  $('#reset').addEventListener('click', () => { writeParams(DEFAULTS); recompute(); });
  if (window.ZN_ONLINE) { $('#refresh').style.display = 'none'; setupAskUpdate(); }
  $('#refresh').addEventListener('click', () => init(true));
  $('#showTrades').addEventListener('change', () => renderKline(readParams()));
  $('#tradeSel').addEventListener('change', renderTrades);
  window.addEventListener('resize', () => Object.values(charts).forEach(c => c.resize()));
  document.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => { if (d.open) Object.values(charts).forEach(c => c.resize()); }));
  init(false);
})();
