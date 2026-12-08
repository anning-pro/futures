/* 沪锌量价分析与回测核心模块（纯计算，无界面依赖）
 * 所有信号只用当日及之前的数据，在下一交易日开盘执行，避免"用未来数据"。
 */
(function (root) {
  'use strict';
  const LOT = 5; // 每手 5 吨，1 点 = 5 元/手

  // ---------- 数据准备 ----------
  function prepare(raw) {
    const rows = [];
    for (const r of raw) {
      const o = +r.o, h = +r.h, l = +r.l, c = +r.c, v = +r.v, p = +r.p;
      let s = +r.s;
      if (!(v > 0) || !(c > 0)) continue; // 去掉无成交的占位行（节假日重复行）
      if (!(s > 0)) s = c;
      rows.push({ d: r.d, o, h, l, c, v, p, s, amt: v * LOT * s / 1e8 }); // 成交额，亿元（与朋友表口径一致）
    }
    // 衍生指标
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], pr = rows[i - 1];
      r.tr = pr ? Math.max(r.h - r.l, Math.abs(r.h - pr.c), Math.abs(r.l - pr.c)) : r.h - r.l;
      r.ret = pr ? (r.c / pr.c - 1) * 100 : 0;
      r.dp = pr ? r.p - pr.p : 0;
      // 主力换月：持仓突变 >25% 视为换月日，量价规律统计里剔除
      r.roll = pr ? Math.abs(r.dp) / pr.p > 0.25 : false;
    }
    sma(rows, 'tr', 20, 'atr');
    sma(rows, 'c', 20, 'ma20');
    sma(rows, 'c', 60, 'ma60');
    sma(rows, 'amt', 20, 'amt20');
    return rows;
  }

  function sma(rows, key, n, out) {
    let sum = 0;
    for (let i = 0; i < rows.length; i++) {
      sum += rows[i][key];
      if (i >= n) sum -= rows[i - n][key];
      rows[i][out] = i >= n - 1 ? sum / n : null;
    }
  }

  // ---------- 波段划分（ZigZag，按最高/最低价，反向回撤 t% 确认拐点） ----------
  // 返回 pivots：{i 拐点所在日, type 'H'|'L', price, ci 被确认的日子}
  // 以及 trend（当前进行中的方向）、ext（当前进行中波段的极值日）
  function zigzag(rows, tPct) {
    const t = tPct / 100;
    const pivots = [];
    let trend = 0, hiI = 0, loI = 0, ext = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (trend === 0) {
        if (r.h > rows[hiI].h) hiI = i;
        if (r.l < rows[loI].l) loI = i;
        if (rows[hiI].h / rows[loI].l - 1 >= t) {
          if (loI < hiI) { pivots.push({ i: loI, type: 'L', price: rows[loI].l, ci: i }); trend = 1; ext = hiI; }
          else { pivots.push({ i: hiI, type: 'H', price: rows[hiI].h, ci: i }); trend = -1; ext = loI; }
        }
      } else if (trend === 1) {
        if (r.h >= rows[ext].h) ext = i;
        else if (r.l <= rows[ext].h * (1 - t)) {
          pivots.push({ i: ext, type: 'H', price: rows[ext].h, ci: i });
          let m = ext + 1; for (let k = ext + 1; k <= i; k++) if (rows[k].l < rows[m].l) m = k;
          trend = -1; ext = m;
        }
      } else {
        if (r.l <= rows[ext].l) ext = i;
        else if (r.h >= rows[ext].l * (1 + t)) {
          pivots.push({ i: ext, type: 'L', price: rows[ext].l, ci: i });
          let m = ext + 1; for (let k = ext + 1; k <= i; k++) if (rows[k].h > rows[m].h) m = k;
          trend = 1; ext = m;
        }
      }
    }
    return { pivots, trend, ext };
  }

  function cumAmt(rows, a, b) { let s = 0; for (let k = a + 1; k <= b; k++) s += rows[k].amt; return s; }
  function cumVol(rows, a, b) { let s = 0; for (let k = a + 1; k <= b; k++) s += rows[k].v; return s; }

  // 波段列表（含当前进行中的一段）
  function swings(rows, tPct, wave) {
    wave = wave || 10000;
    const z = zigzag(rows, tPct);
    const P = z.pivots.slice();
    const list = [];
    const mk = (a, b, ongoing) => {
      const sp = P[a], start = sp.i;
      const end = ongoing ? rows.length - 1 : P[b].i;
      const dir = sp.type === 'L' ? 1 : -1;
      const endPrice = ongoing ? (dir === 1 ? rows[z.ext].h : rows[z.ext].l) : P[b].price;
      const totalMove = endPrice - sp.price;
      let cum = 0, hitI = null;
      for (let k = start + 1; k <= end; k++) { cum += rows[k].amt; if (hitI === null && cum >= wave) hitI = k; }
      const hitDone = hitI !== null && totalMove !== 0 ? (rows[hitI].c - sp.price) / totalMove * 100 : null;
      return {
        dir, startI: start, endI: end, startD: rows[start].d, endD: rows[end].d,
        startP: sp.price, endP: endPrice, move: totalMove, pct: totalMove / sp.price * 100,
        days: end - start, amt: cum, vol: cumVol(rows, start, end) / 1e4,
        perPt: Math.abs(totalMove) > 0 ? cum / Math.abs(totalMove) : null,
        hitD: hitI !== null ? rows[hitI].d : null, hitDone, ongoing: !!ongoing,
        extI: ongoing ? z.ext : end,
      };
    };
    for (let k = 0; k + 1 < P.length; k++) list.push(mk(k, k + 1, false));
    if (P.length) list.push(mk(P.length - 1, null, true));
    return { list, zz: z };
  }

  // 当前波段：成交额进度与历史对比
  function currentSwingStats(rows, sw, wave) {
    const cur = sw.list[sw.list.length - 1];
    if (!cur) return null;
    const done = sw.list.filter(s => !s.ongoing);
    const last = rows[rows.length - 1];
    const curMovePct = (last.c - cur.startP) / cur.startP * 100 * cur.dir; // 到最新收盘，顺波段方向的幅度
    const sameDir = done.filter(s => s.dir === cur.dir);
    const reached = sameDir.filter(s => Math.abs(s.pct) >= curMovePct);
    const remain = reached.map(s => Math.abs(s.pct) - curMovePct).sort((a, b) => a - b);
    const amts = done.map(s => s.amt).sort((a, b) => a - b);
    const biggerAmt = done.filter(s => s.amt > cur.amt).length;
    const hits = done.filter(s => s.hitDone !== null).map(s => s.hitDone);
    return {
      cur, curMovePct, last,
      waveProgress: cur.amt / wave * 100,
      medianAmt: median(amts), amtRank: done.length ? biggerAmt / done.length * 100 : null,
      nSame: sameDir.length, nReached: reached.length,
      pReach: sameDir.length ? reached.length / sameDir.length * 100 : null,
      remainMedian: median(remain), remainP25: quantile(remain, 0.25), remainP75: quantile(remain, 0.75),
      hitDoneMean: hits.length ? mean(hits) : null, nHits: hits.length,
      extPrice: cur.endP, extD: rows[cur.extI].d,
    };
  }

  // ---------- 量价规律 ----------
  function patterns(rows, fwd) {
    fwd = fwd || 5;
    const n = rows.length;
    const fr = i => (i + fwd < n ? (rows[i + fwd].c / rows[i].c - 1) * 100 : null);
    const groups = {
      '价涨仓增（多头主动加仓）': [], '价涨仓减（空头回补）': [],
      '价跌仓增（空头主动加仓）': [], '价跌仓减（多头离场）': [],
    };
    const all = [];
    for (let i = 1; i < n; i++) {
      const r = rows[i], f = fr(i);
      if (f === null || r.roll || r.ret === 0 || r.dp === 0) continue;
      all.push(f);
      const k = (r.ret > 0 ? '价涨' : '价跌') + (r.dp > 0 ? '仓增' : '仓减');
      for (const g in groups) if (g.startsWith(k)) groups[g].push(f);
    }
    const summarize = (arr) => ({ n: arr.length, avg: mean(arr), up: arr.filter(x => x > 0).length / (arr.length || 1) * 100 });
    const oi = Object.keys(groups).map(k => Object.assign({ name: k }, summarize(groups[k])));
    const base = summarize(all);

    // 成交额（相对20日均值）分 5 档 → 次日波动、之后 fwd 日涨跌
    const items = [];
    for (let i = 20; i < n - 1; i++) {
      const r = rows[i]; if (!rows[i - 1].amt20 || r.roll) continue;
      items.push({ x: r.amt / rows[i - 1].amt20, next: Math.abs(rows[i + 1].ret), f: fr(i) });
    }
    items.sort((a, b) => a.x - b.x);
    const q = [];
    for (let b = 0; b < 5; b++) {
      const seg = items.slice(Math.floor(items.length * b / 5), Math.floor(items.length * (b + 1) / 5));
      const fs = seg.map(s => s.f).filter(v => v !== null);
      q.push({ name: ['很低', '偏低', '正常', '偏高', '很高'][b], lo: seg[0] && seg[0].x, hi: seg.length && seg[seg.length - 1].x,
        nextAbs: mean(seg.map(s => s.next)), fAvg: mean(fs), fUp: fs.filter(v => v > 0).length / (fs.length || 1) * 100, n: seg.length });
    }

    // 日 K 惯性：今天涨，明天也涨的概率
    let uu = 0, u = 0, dd = 0, d = 0;
    for (let i = 1; i < n - 1; i++) {
      if (rows[i].ret > 0) { u++; if (rows[i + 1].ret > 0) uu++; }
      else if (rows[i].ret < 0) { d++; if (rows[i + 1].ret < 0) dd++; }
    }
    // 连续 N 日同向后的下一日
    const streak = [];
    for (const len of [2, 3, 4]) {
      let cnt = 0, cont = 0;
      for (let i = len; i < n - 1; i++) {
        let up = true, dn = true;
        for (let k = 0; k < len; k++) { if (!(rows[i - k].ret > 0)) up = false; if (!(rows[i - k].ret < 0)) dn = false; }
        if (up || dn) { cnt++; if ((up && rows[i + 1].ret > 0) || (dn && rows[i + 1].ret < 0)) cont++; }
      }
      streak.push({ len, n: cnt, cont: cnt ? cont / cnt * 100 : null });
    }
    return { oi, base, q, inertia: { upUp: u ? uu / u * 100 : null, dnDn: d ? dd / d * 100 : null, nUp: u, nDn: d }, streak, fwd };
  }

  // ---------- 回测 ----------
  function mkTrade(rows, dir, ei, ep, xi, xp, reason, cost) {
    const pts = dir * (xp - ep) - cost;
    return { dir, entryI: ei, entryD: rows[ei].d, entryP: ep, exitI: xi, exitD: rows[xi].d, exitP: xp, reason,
      pts, pct: pts / ep * 100, yuan: pts * LOT, days: xi - ei };
  }
  // 开盘价/止损价取不利的一侧（跳空穿过止损时按开盘价成交）
  function stopHit(r, dir, stop) {
    if (dir === 1 && r.l <= stop) return Math.min(r.o, stop);
    if (dir === -1 && r.h >= stop) return Math.max(r.o, stop);
    return null;
  }

  // 策略 1：通道突破（收盘突破前 N 日最高/最低 → 次日开盘进场；收盘跌破前 M 日低点离场；ATR 止损）
  function stratBreakout(rows, opt) {
    const N = opt.N, M = opt.M, k = opt.atrK, cost = opt.cost, sides = opt.sides;
    const trades = [];
    let pos = null, pendEntry = 0, pendExit = false;
    const hiN = i => { let m = -Infinity; for (let j = i - N; j < i; j++) m = Math.max(m, rows[j].h); return m; };
    const loN = i => { let m = Infinity; for (let j = i - N; j < i; j++) m = Math.min(m, rows[j].l); return m; };
    const loM = i => { let m = Infinity; for (let j = i - M; j < i; j++) m = Math.min(m, rows[j].l); return m; };
    const hiM = i => { let m = -Infinity; for (let j = i - M; j < i; j++) m = Math.max(m, rows[j].h); return m; };
    const start = Math.max(N, M, 20);
    for (let i = start; i < rows.length; i++) {
      const r = rows[i];
      if (pendExit && pos) { trades.push(mkTrade(rows, pos.dir, pos.i, pos.p, i, r.o, '通道反向跌破/突破', cost)); pos = null; }
      pendExit = false;
      if (pendEntry && !pos) {
        const atr = rows[i - 1].atr || r.tr;
        pos = { dir: pendEntry, i, p: r.o, stop: r.o - pendEntry * k * atr };
      }
      pendEntry = 0;
      if (pos) {
        const x = stopHit(r, pos.dir, pos.stop);
        if (x !== null && !(i === pos.i && false)) { trades.push(mkTrade(rows, pos.dir, pos.i, pos.p, i, x, 'ATR止损', cost)); pos = null; }
      }
      if (pos) {
        if (pos.dir === 1 && r.c < loM(i)) pendExit = true;
        if (pos.dir === -1 && r.c > hiM(i)) pendExit = true;
      }
      if (!pos || pendExit) {
        if (r.c > hiN(i) && sides !== 'short' && !(pos && pos.dir === 1)) pendEntry = 1;
        else if (r.c < loN(i) && sides !== 'long' && !(pos && pos.dir === -1)) pendEntry = -1;
      }
    }
    const n = rows.length, last = rows[n - 1];
    const lvl = {
      longTrig: Math.max(...rows.slice(n - N, n).map(r => r.h)),
      shortTrig: Math.min(...rows.slice(n - N, n).map(r => r.l)),
      exitLong: Math.min(...rows.slice(n - M, n).map(r => r.l)),
      exitShort: Math.max(...rows.slice(n - M, n).map(r => r.h)),
      atr: last.atr,
    };
    return { trades, open: pos ? openState(rows, pos, cost) : null, pending: pendEntry, pendExit, lvl };
  }

  // 策略 2：波段反转确认（ZigZag 从极值反向回撤 T% 确认拐点 → 次日开盘反手；止损放在拐点极值外）
  // 可选过滤：上一段累计成交额 ≥ minAmt 亿才做（检验"1 万亿一个波段"思路）
  function stratSwing(rows, opt) {
    const z = zigzag(rows, opt.T);
    const P = z.pivots, cost = opt.cost, trades = [];
    let pos = null, pendSig = null;
    for (let k = 1; k < P.length; k++) {
      const pv = P[k], prev = P[k - 1];
      if (pv.ci + 1 >= rows.length) pendSig = pv.type === 'H' ? -1 : 1; // 今天刚确认的新拐点，明天开盘执行
      const ei = pv.ci + 1;
      // 先处理旧仓：在新信号的执行日开盘离场（若之前没被止损）
      if (pos) {
        let closed = false;
        for (let i = pos.i; i < Math.min(ei, rows.length); i++) {
          const x = stopHit(rows[i], pos.dir, pos.stop);
          if (x !== null) { trades.push(mkTrade(rows, pos.dir, pos.i, pos.p, i, x, '拐点止损', cost)); closed = true; break; }
        }
        if (!closed && ei < rows.length) trades.push(mkTrade(rows, pos.dir, pos.i, pos.p, ei, rows[ei].o, '反向拐点确认', cost));
        if (!closed && ei >= rows.length) break; // 信号在最后一天，旧仓仍持有
        pos = null;
      }
      if (ei >= rows.length) { pos = { pendingSignal: true, dir: pv.type === 'H' ? -1 : 1, pivot: pv }; break; }
      const prevAmt = cumAmt(rows, prev.i, pv.i);
      if (prevAmt < opt.minAmt) continue;
      const dir = pv.type === 'H' ? -1 : 1;
      if ((opt.sides === 'long' && dir === -1) || (opt.sides === 'short' && dir === 1)) continue;
      const buf = pv.price * opt.stopBuf / 100;
      pos = { dir, i: ei, p: rows[ei].o, stop: dir === 1 ? pv.price - buf : pv.price + buf, prevAmt };
    }
    let open = null, pending = pendSig;
    if (pos && pos.pendingSignal) pos = null;
    else if (pos) {
      // 检查进场后至今是否已止损
      let closed = false;
      for (let i = pos.i; i < rows.length; i++) {
        const x = stopHit(rows[i], pos.dir, pos.stop);
        if (x !== null) { trades.push(mkTrade(rows, pos.dir, pos.i, pos.p, i, x, '拐点止损', cost)); closed = true; break; }
      }
      if (!closed) open = openState(rows, pos, cost);
    }
    const extP = z.trend === 1 ? rows[z.ext].h : z.trend === -1 ? rows[z.ext].l : null;
    const lastPv = P[P.length - 1];
    return { trades, open, pending, lvl: { trend: z.trend, extP, extD: z.ext != null ? rows[z.ext].d : null,
      revTrig: extP ? (z.trend === 1 ? extP * (1 - opt.T / 100) : extP * (1 + opt.T / 100)) : null,
      curAmt: lastPv ? cumAmt(rows, lastPv.i, rows.length - 1) : 0 } };
  }

  // 策略 3：价跌仓增后做多（统计上之后 5 日上涨概率偏高），持有 H 日，ATR 止损
  function stratOiDip(rows, opt) {
    const H = opt.hold, k = opt.atrK, cost = opt.cost, trades = [];
    let pos = null;
    for (let i = 21; i < rows.length; i++) {
      const r = rows[i];
      if (pos) {
        if (i - pos.i >= H) { trades.push(mkTrade(rows, 1, pos.i, pos.p, i, r.o, `持有${H}日到期`, cost)); pos = null; }
        else { const x = stopHit(r, 1, pos.stop); if (x !== null) { trades.push(mkTrade(rows, 1, pos.i, pos.p, i, x, 'ATR止损', cost)); pos = null; } }
      }
      const pr = rows[i - 1];
      if (!pos && pr.ret < 0 && pr.dp > 0 && !pr.roll && (opt.needTrend ? pr.c > pr.ma60 : true)) {
        pos = { dir: 1, i, p: r.o, stop: r.o - k * (pr.atr || pr.tr) };
        const x = stopHit(r, 1, pos.stop);
        if (x !== null) { trades.push(mkTrade(rows, 1, pos.i, pos.p, i, x, 'ATR止损', cost)); pos = null; }
      }
    }
    const last = rows[rows.length - 1];
    const sigToday = last.ret < 0 && last.dp > 0 && !last.roll && (opt.needTrend ? last.c > last.ma60 : true);
    return { trades, open: pos ? Object.assign(openState(rows, pos, cost), { daysLeft: H - (rows.length - 1 - pos.i) }) : null,
      pending: sigToday ? 1 : 0, lvl: { atr: last.atr } };
  }

  function openState(rows, pos, cost) {
    const last = rows[rows.length - 1];
    const pts = pos.dir * (last.c - pos.p) - cost;
    return { dir: pos.dir, entryD: rows[pos.i].d, entryP: pos.p, stop: pos.stop, pts, pct: pts / pos.p * 100, yuan: pts * LOT };
  }

  function stats(trades) {
    const n = trades.length;
    if (!n) return { n: 0 };
    const w = trades.filter(t => t.pts > 0), l = trades.filter(t => t.pts <= 0);
    const gw = w.reduce((s, t) => s + t.pts, 0), gl = -l.reduce((s, t) => s + t.pts, 0);
    let eq = 0, peak = 0, mdd = 0; const curve = [];
    for (const t of trades) { eq += t.yuan; peak = Math.max(peak, eq); mdd = Math.max(mdd, peak - eq); curve.push([t.exitD, Math.round(eq)]); }
    return {
      n, win: w.length / n * 100, avgPct: mean(trades.map(t => t.pct)),
      avgWin: w.length ? mean(w.map(t => t.pct)) : 0, avgLoss: l.length ? mean(l.map(t => t.pct)) : 0,
      pf: gl > 0 ? gw / gl : null, totalYuan: eq, mdd, avgDays: mean(trades.map(t => t.days)), curve,
      longN: trades.filter(t => t.dir === 1).length,
    };
  }
  function byYear(trades) {
    const m = {};
    for (const t of trades) { const y = t.exitD.slice(0, 4); (m[y] = m[y] || []).push(t); }
    return Object.keys(m).sort().map(y => Object.assign({ year: y }, stats(m[y])));
  }

  // ---------- 综合：下一周期参考 ----------
  // 只有在所选区间内历史上整体赚钱（盈亏比>1 且至少 5 笔）的策略才参与投票
  function outlook(rows, res, cs) {
    const last = rows[rows.length - 1];
    const ok = s => s.stats.n >= 5 && s.stats.pf !== null && s.stats.pf > 1;
    const s1 = res.breakout, s2 = res.swing;
    const votes = [];
    votes.push({ name: '通道突破', v: s1.open ? s1.open.dir : s1.pending || 0, eligible: ok(s1) });
    votes.push({ name: '波段反转确认', v: s2.pending || (s2.open ? s2.open.dir : s2.lvl.trend || 0), eligible: ok(s2) });
    const maV = last.ma20 && last.ma60 ? (last.c > last.ma60 && last.ma20 > last.ma60 ? 1 : last.c < last.ma60 && last.ma20 < last.ma60 ? -1 : 0) : 0;
    votes.push({ name: '均线结构(20/60日)', v: maV, eligible: true });
    const score = votes.reduce((s, x) => s + (x.eligible ? x.v : 0), 0);
    const opp = votes.some(x => x.eligible && x.v !== 0 && Math.sign(x.v) !== Math.sign(score));
    const bias = Math.abs(score) >= 2 && !opp ? Math.sign(score) : 0;
    return { votes, score, bias, last, cs, nEligible: votes.filter(v => v.eligible).length };
  }

  // 参数敏感性：同一策略换几档参数，看结果是否稳定
  function sensitivity(rows, opt) {
    const out = { breakout: [], swing: [] };
    for (const N of [10, 20, 30, 40, 60]) {
      const r = stratBreakout(rows, { N, M: Math.round(N / 2), atrK: opt.atrK, cost: opt.cost, sides: opt.sides });
      out.breakout.push(Object.assign({ param: `N=${N}, M=${Math.round(N / 2)}` }, stats(r.trades)));
    }
    for (const T of [5, 6, 7, 8, 10, 12]) {
      const r = stratSwing(rows, { T, minAmt: opt.minAmt, cost: opt.cost, sides: opt.sides, stopBuf: 0.5 });
      out.swing.push(Object.assign({ param: `${T}%` }, stats(r.trades)));
    }
    return out;
  }

  function run(raw, opt) {
    const all = prepare(raw);
    const rows = opt.from ? all.filter(r => r.d >= opt.from) : all;
    const sw = swings(rows, opt.swingT, opt.wave);
    const cs = currentSwingStats(rows, sw, opt.wave);
    const pat = patterns(rows, 5);
    const breakout = stratBreakout(rows, { N: opt.N, M: opt.M, atrK: opt.atrK, cost: opt.cost, sides: opt.sides });
    const swing = stratSwing(rows, { T: opt.revT, minAmt: opt.minAmt, cost: opt.cost, sides: opt.sides, stopBuf: 0.5 });
    const swingNoF = opt.minAmt > 0 ? stratSwing(rows, { T: opt.revT, minAmt: 0, cost: opt.cost, sides: opt.sides, stopBuf: 0.5 }) : swing;
    const oidip = stratOiDip(rows, { hold: opt.hold, atrK: opt.atrK, cost: opt.cost, needTrend: false });
    const res = { breakout, swing, swingNoF, oidip };
    for (const k in res) { res[k].stats = stats(res[k].trades); res[k].years = byYear(res[k].trades); }
    return { rows, sw, cs, pat, res, out: outlook(rows, res, cs), sens: sensitivity(rows, opt) };
  }

  // ---------- 工具 ----------
  function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
  function quantile(a, q) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const p = (s.length - 1) * q, lo = Math.floor(p); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (p - lo); }
  function median(a) { return quantile(a, 0.5); }

  const api = { sensitivity, prepare, zigzag, swings, currentSwingStats, patterns, stratBreakout, stratSwing, stratOiDip, stats, byYear, run, LOT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ZN = api;
})(this);
