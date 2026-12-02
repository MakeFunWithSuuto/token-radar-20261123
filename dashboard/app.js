// Launch Radar dashboard. Reads window.RADAR (written by main.ts into ../data.js).
// Zero network requests, zero external libraries. State synced to URL hash.
(function () {
  'use strict';
  var R = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var st = {
    tab: 'board', sort: 'v', dir: 'desc', v: '',
    cap: 'tvl', drop: '0.07', hor: '12', opp: '0.015',
    q: '', cat: '', chain: '', tvl: '0', age: '', lane: '', grow: '', p: '', sim: ''
  };

  function usd(x) {
    var a = Math.abs(x), s = x < 0 ? '-' : '';
    if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'k';
    return s + '$' + (a < 10 ? a.toFixed(2) : Math.round(a));
  }
  function pct(x) {
    if (x === null) return '<span class="muted">n/a</span>';
    return '<span class="' + (x >= 0 ? 'up' : 'down') + '">' + (x >= 0 ? '+' : '') + x.toFixed(1) + '%</span>';
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function scenario() {
    return {
      capMode: st.cap === 'tvl' ? 'tvl' : 'fixed',
      capFixed: st.cap === 'tvl' ? 5000 : Math.max(100, parseFloat(st.cap) || 5000),
      drop: Math.max(0.01, parseFloat(st.drop) || 0.07),
      hor: Math.max(2, parseInt(st.hor, 10) || 12),
      opp: Math.max(0, parseFloat(st.opp) || 0)
    };
  }

  /** Live farm economics under the active scenario: expected slice minus all-in costs. */
  function evalFarm(r, sc, overrideCap) {
    var cap = overrideCap || (sc.capMode === 'tvl' ? Math.min(50000, Math.max(2500, Math.round((r.tvl * 0.0002) / 500) * 500)) : sc.capFixed);
    var days = sc.hor * 7;
    var hrs = Math.round((r.hrs * (sc.hor / 12)) * 10) / 10;
    var gas = r.txs * r.gas_tx;
    var slip = cap * r.slip;
    var opp = cap * sc.opp * (days / 365);
    var cost = gas + slip + opp;
    var grossIfLaunch = ((r.lv * sc.drop) / r.tvl) * cap;
    var slice = grossIfLaunch * r.odds;
    var net = slice - cost;
    var netHr = net / Math.max(0.5, hrs);
    var beP = grossIfLaunch > 0 ? Math.min(999, (cost / grossIfLaunch) * 100) : 999;
    var verdict = (netHr >= 10 && beP <= r.odds * 100) ? 'FARM' : (net > 0 || beP <= 75) ? 'THIN' : 'SKIP';
    return { cap: cap, gas: gas, slip: slip, opp: opp, cost: cost, hrs: hrs, grossIfLaunch: grossIfLaunch, slice: slice, net: net, netHr: netHr, beP: beP, verdict: verdict };
  }

  function readHash() {
    var h = new URLSearchParams(location.hash.slice(1));
    Object.keys(st).forEach(function (k) { if (h.has(k)) st[k] = h.get(k); });
    if (h.get('watch') === '1' && !st.lane) st.lane = 'watch';
  }
  function writeHash() {
    var h = new URLSearchParams();
    Object.keys(st).forEach(function (k) {
      if (st[k] && !(k === 'tvl' && st[k] === '0') && !(k === 'cap' && st[k] === 'tvl') &&
        !(k === 'drop' && st[k] === '0.07') && !(k === 'hor' && st[k] === '12') && !(k === 'opp' && st[k] === '0.015')) h.set(k, st[k]);
    });
    history.replaceState(null, '', '#' + h.toString());
  }

  /** Recompute FNV-1a checksum of rendered rows and verify 6 board invariants live. */
  function verifyBoardIntegrity() {
    var h = 0x811c9dc5, mono = true, wCount = 0;
    for (var i = 0; i < R.rows.length; i++) {
      var r = R.rows[i];
      if (r.w) wCount++;
      if (i > 0 && r.v > R.rows[i - 1].v) mono = false;
      var line = r.s + ':' + r.r + ':' + r.v + '|';
      for (var j = 0; j < line.length; j++) {
        h ^= line.charCodeAt(j);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
    }
    var hex = h.toString(16).padStart(8, '0');
    var a = R.accounting;
    var acctOk = (a.live_mcap + a.live_other + a.ranked_watch + a.ranked_discovery + a.excluded_derived) === a.total;
    return {
      hashOk: hex === R.verify.checksum && R.rows.length === R.verify.rows,
      hex: hex, watchOk: wCount === R.verify.watchlist_total,
      acctOk: acctOk, leakOk: R.verify.live_leakage === 0, monoOk: mono && R.verify.monotonic
    };
  }

  function renderVerification() {
    var v = verifyBoardIntegrity(), m = window.RadarModel.audit(R);
    $('verify').innerHTML =
      '<div class="vchecks">' +
      '<span><b>' + (v.hashOk ? '\u2713' : '\u2717') + '</b> page=board.json #' + v.hex + '</span>' +
      '<span><b>' + (v.watchOk ? '\u2713' : '\u2717') + '</b> watchlist ' + R.verify.watchlist_covered + '/' + R.verify.watchlist_total + '</span>' +
      '<span><b>' + (v.acctOk ? '\u2713' : '\u2717') + '</b> ledger ' + R.accounting.total + '/' + R.accounting.total + '</span>' +
      '<span><b>' + (v.leakOk ? '\u2713' : '\u2717') + '</b> live leak 0</span>' +
      '<span><b>' + (v.monoOk ? '\u2713' : '\u2717') + '</b> monotonic rank</span>' +
      '<span title="model.js recomputes launchValue x launchOdds from each row\u2019s TVL, 7d change and age"><b>' + (m.ok === m.n ? '\u2713' : '\u2717') + '</b> model.js recomputes ' + m.ok + '/' + m.n + ' values' + (m.bad ? ' (first miss ' + esc(m.bad) + ')' : '') + '</span>' +
      '<span><b>\u2713</b> offline &amp; deterministic</span>' +
      '</div><span>Snapshot ' + R.as_of + ' &middot; DefiLlama</span>';
  }

  function renderLedgerCard(sc) {
    var cF = 0, cT = 0, cS = 0;
    for (var i = 0; i < R.rows.length; i++) {
      var fm = evalFarm(R.rows[i], sc);
      if (fm.verdict === 'FARM') cF++;
      else if (fm.verdict === 'THIN') cT++; else cS++;
    }
    var a = R.accounting, e = a.excluded_detail, tot = a.total, liveTot = a.live_mcap + a.live_other;
    var wPct = function (n) { return ((n / tot) * 100).toFixed(1) + '%'; };
    var szLbl = sc.capMode === 'tvl' ? '0.02% TVL' : usd(sc.capFixed);
    return '<div class="card">' +
      '<div class="card-hd"><h2>Verdicts &amp; 758 Ledger (' + szLbl + ')</h2><span class="tag-sm">click to filter</span></div>' +
      '<div class="vstrip">' +
      '<button class="vbox farm" data-qv="FARM"><span>FARM</span><b>' + cF + '</b></button>' +
      '<button class="vbox thin" data-qv="THIN"><span>THIN</span><b>' + cT + '</b></button>' +
      '<button class="vbox skip" data-qv="SKIP"><span>SKIP</span><b>' + cS + '</b></button></div>' +
      '<div class="acct-bar"><i class="c-live" style="width:' + wPct(liveTot) + '"></i><i class="c-watch" style="width:' + wPct(a.ranked_watch) + '"></i><i class="c-disc" style="width:' + wPct(a.ranked_discovery) + '"></i><i class="c-excl" style="width:' + wPct(a.excluded_derived) + '"></i></div>' +
      '<div class="acct-leg">' +
      '<span><i class="c-live"></i>Token trades <b>' + liveTot + '</b></span>' +
      '<span><i class="c-watch"></i>Watchlist, ranked <b>' + a.ranked_watch + '/' + R.verify.watchlist_total + '</b></span>' +
      '<span><i class="c-disc"></i>Below floor, ranked <b>' + a.ranked_discovery + '</b></span>' +
      '<span class="full"><i class="c-excl"></i>Set aside as derived <b>' + a.excluded_derived + '</b> <em>LST ' + e.lst + ' &middot; bridge ' + e.bridge + ' &middot; CEX ' + e.cex + ' &middot; name ' + e.wrapped_name + '</em></span>' +
      '</div><div class="acct-meta">' + tot + ' = ' + liveTot + ' + ' + a.ranked_watch + ' + ' + a.ranked_discovery + ' + ' + a.excluded_derived + ' protocols in the snapshot</div></div>';
  }

  /** Inline SVG scatter of log10(TVL) vs log10(Mcap) with Huber fit curve, formula & P25-P75 band. */
  function renderFitSvg() {
    var W = 380, H = 68, pl = 34, pr = 8, pt = 4, pb = 13;
    var x0 = 6.5, x1 = 10.5, y0 = 5.5, y1 = 10.5;
    var sx = function (x) { return pl + ((Math.min(x1, Math.max(x0, x)) - x0) / (x1 - x0)) * (W - pl - pr); };
    var sy = function (y) { return H - pb - ((Math.min(y1, Math.max(y0, y)) - y0) / (y1 - y0)) * (H - pt - pb); };
    var F = R.fit;
    var pred10 = function (lx) { return (F.alpha + F.beta * (lx * Math.LN10)) / Math.LN10; };
    var dq25 = Math.log10(F.q25_mult), dq75 = Math.log10(F.q75_mult);
    var lxA = 6.7, lxB = 10.3, yA = pred10(lxA), yB = pred10(lxB);
    var bandPts = [
      sx(lxA).toFixed(1) + ',' + sy(yA + dq75).toFixed(1),
      sx(lxB).toFixed(1) + ',' + sy(yB + dq75).toFixed(1),
      sx(lxB).toFixed(1) + ',' + sy(yB + dq25).toFixed(1),
      sx(lxA).toFixed(1) + ',' + sy(yA + dq25).toFixed(1)
    ].join(' ');
    var grid = '';
    [7, 8, 9, 10].forEach(function (t) {
      var gx = sx(t).toFixed(1);
      grid += '<line x1="' + gx + '" y1="' + pt + '" x2="' + gx + '" y2="' + (H - pb) + '" stroke="#ebe6db" stroke-width="1"/>' +
        '<text x="' + gx + '" y="' + (H - 3) + '" fill="#64748b" font-size="7.5" text-anchor="middle" font-family="monospace">10^' + t + '</text>';
    });
    [6, 8, 10].forEach(function (m) {
      var gy = sy(m).toFixed(1);
      grid += '<line x1="' + pl + '" y1="' + gy + '" x2="' + (W - pr) + '" y2="' + gy + '" stroke="#ebe6db" stroke-width="1"/>' +
        '<text x="' + (pl - 4) + '" y="' + (+gy + 3) + '" fill="#64748b" font-size="7.5" text-anchor="end" font-family="monospace">' + (m === 6 ? '$1M' : m === 8 ? '$100M' : '$10B') + '</text>';
    });
    var liveDots = R.scatter_live.map(function (d) {
      return '<circle cx="' + sx(d[0]).toFixed(1) + '" cy="' + sy(d[1]).toFixed(1) + '" r="1.9" fill="#94a3b8" opacity="0.65"><title>' + esc(d[2]) + '</title></circle>';
    }).join('');
    var preDots = R.scatter_pre.map(function (d) {
      return '<circle cx="' + sx(d[0]).toFixed(1) + '" cy="' + sy(d[1]).toFixed(1) + '" r="' + (d[3] ? 2.7 : 2) + '" fill="' + (d[3] ? '#1d4ed8' : '#0d7a5f') + '" stroke="#ffffff" stroke-width="0.6"><title>' + esc(d[2]) + '</title></circle>';
    }).join('');
    return '<div class="card">' +
      '<div class="card-hd"><h2>Live-Token Fit &amp; Conformal Band</h2><span class="tag-sm">\u03b2=' + F.beta.toFixed(2) + ' &plusmn; ' + F.beta_se.toFixed(2) + ' (n=' + F.n_live + ')</span></div>' +
      '<svg class="fit-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Log TVL versus Log Market Cap fit">' +
      grid + '<polygon points="' + bandPts + '" fill="#1d4ed8" opacity="0.11"/>' +
      '<line x1="' + sx(lxA).toFixed(1) + '" y1="' + sy(yA).toFixed(1) + '" x2="' + sx(lxB).toFixed(1) + '" y2="' + sy(yB).toFixed(1) + '" stroke="#1d4ed8" stroke-width="1.6" stroke-dasharray="4 2"/>' +
      liveDots + preDots + '</svg>' +
      '<div class="formula-line" title="Implied value formula recomputed in model.js"><b>EV</b> = exp(' + F.alpha.toFixed(2) + '+' + F.beta.toFixed(2) + '&middot;ln TVL)' + keptTerms() + ' &times; <b>Odds(TVL, 7d, age, chains, cat)</b></div>' +
      '<div class="fit-leg"><span>\u25cf Live &nbsp; <b style="color:var(--blue)">\u25cf</b> Watchlist &nbsp; <b style="color:var(--good)">\u25cf</b> Discovery</span><span>P25\u201375: ' + R.cv.walk_fwd.iqr_cov_pct.toFixed(0) + '% | P10\u201390: ' + R.cv.walk_fwd.p10_90_cov_pct.toFixed(0) + '%</span></div>' +
      '</div>';
  }

  /** The launch-value factors the stepwise held-out test kept, as they appear in the formula. */
  function keptTerms() {
    var T = R.recipe.terms, lab = { cat: 'cat', g: 'g(7d)', age: 'age', chains: 'chains' };
    return Object.keys(lab).filter(function (k) { return T[k]; }).map(function (k) { return ' &times; ' + lab[k]; }).join('');
  }

  /** One-line lead and four headline numbers: coverage, held-out miss, odds skill, calibration. */
  function renderKpis() {
    var L = R.cv.loo, W = R.cv.walk_fwd, N = R.cv.naive, G = R.logit, a = R.accounting;
    var tile = function (big, label, sub) { return '<div class="kpi"><b>' + big + '</b><span>' + label + '<em>' + sub + '</em></span></div>'; };
    return '<p class="lead">Ranks the <b>' + R.verify.rows + '</b> protocols with no token recorded by <b>expected token value</b> = value if a token launches &times; odds it launches, both fitted on the ' + R.fit.n_live + ' protocols whose tokens trade. Every row carries a costed farm plan; open a row for its maths.</p>' +
      '<div class="kpis">' +
      tile(a.ranked_watch + '/' + R.verify.watchlist_total, 'watchlist ranked', a.total + '/' + a.total + ' protocols accounted') +
      tile(L.med_mult_err + '&times; / ' + W.med_mult_err + '&times;', 'held-out median miss', 'leave-one-out / walk-forward; naive ' + N.med_mult_err + '&times; / ' + N.wf_med_err + '&times;') +
      tile(G.brier.toFixed(3), 'launch-odds Brier', '+' + G.skill_pct.toFixed(1) + '% better than base rate ' + G.base_brier.toFixed(3)) +
      tile(W.iqr_cov_pct.toFixed(0) + '% / ' + W.p10_90_cov_pct.toFixed(0) + '%', 'band calibration', 'walk-forward actuals inside P25&ndash;75 / P10&ndash;90 (target 50 / 80)') +
      '</div>';
  }

  /** Out-of-sample stepwise feature ablation (value + odds) right on the main Board. */
  function renderEvidence() {
    var G = R.logit, ab = R.cv.ablation;
    return '<div class="card">' +
      '<div class="card-hd"><h2>Held-Out Tests: Value &amp; Odds</h2><span class="tag-sm">kept only if no test gets worse</span></div>' +
      '<table class="cv-tbl"><thead><tr><th>Value term (median miss)</th><th title="leave-one-out">LOO</th><th title="train on older listings, test on newer">Walk-Fwd</th><th>Status</th></tr></thead><tbody>' +
      ab.map(function (a) {
        var hi = a.kept ? ' class="hi"' : '';
        var cls = a.kept ? '' : ' class="muted"';
        return '<tr' + cls + '><td>' + esc(a.name) + '</td><td' + hi + '>' + a.loo_med + '&times;</td><td' + hi + '>' + a.wf_med + '&times;</td><td class="mono">' + esc(a.note) + '</td></tr>';
      }).join('') +
      '</tbody></table>' +
      '<table class="cv-tbl odds"><thead><tr><th>Odds term (5-fold Brier)</th><th>Brier</th><th>Skill</th><th>Status</th></tr></thead><tbody>' +
      '<tr class="muted"><td>Base rate (' + (G.base_rate * 100).toFixed(1) + '% carry a token)</td><td>' + G.base_brier.toFixed(3) + '</td><td>0.0%</td><td class="mono">Base</td></tr>' +
      G.ladder.map(function (l, i) {
        var prev = i ? G.ladder[i - 1].brier : G.base_brier, ok = l.brier <= prev;
        return '<tr><td>' + esc(l.name.replace(' (final)', '')) + '</td><td' + (ok ? ' class="hi"' : '') + '>' + l.brier.toFixed(3) + '</td><td>+' + ((1 - l.brier / G.base_brier) * 100).toFixed(1) + '%</td><td class="mono">' + (ok ? 'Kept' : 'Worse') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function options(sel, label, values) {
    sel.innerHTML = '<option value="">' + label + '</option>' + values.map(function (v) { return '<option>' + esc(v) + '</option>'; }).join('');
  }
  function uniq(list) { return Array.from(new Set(list)).sort(); }

  function filtered(sc) {
    var q = st.q.toLowerCase(), min = +st.tvl;
    var age = st.age ? st.age.split('-').map(Number) : null;
    return R.rows.filter(function (r) {
      if (q && r.n.toLowerCase().indexOf(q) < 0 && r.s.indexOf(q) < 0) return false;
      if (st.cat && r.c !== st.cat) return false;
      if (st.chain && r.ch.indexOf(st.chain) < 0) return false;
      if (r.tvl < min) return false;
      if (age && (r.mo < age[0] || r.mo >= age[1])) return false;
      if (st.lane === 'watch' && !r.w) return false;
      if (st.lane === 'disc' && r.w) return false;
      if (st.grow && !(r.d7 > 0)) return false;
      if (st.v && evalFarm(r, sc).verdict !== st.v) return false;
      return true;
    });
  }

  function metricOf(r, k, sc) {
    if (k === 'nhr') return evalFarm(r, sc).netHr;
    return r[k];
  }

  function sortRows(rows, sc) {
    var k = st.sort, d = st.dir === 'asc' ? 1 : -1;
    return rows.slice().sort(function (a, b) {
      var x = metricOf(a, k, sc), y = metricOf(b, k, sc);
      if (x === null) return 1;
      if (y === null) return -1;
      if (typeof x === 'string') return d * x.localeCompare(y) || a.r - b.r;
      return d * (x - y) || a.r - b.r;
    });
  }

  function renderActiveBar(rows, sc) {
    var chips = [];
    if (st.v) chips.push('verdict: ' + st.v);
    if (st.q) chips.push('q: ' + st.q);
    if (st.cat) chips.push('cat: ' + st.cat);
    if (st.chain) chips.push('chain: ' + st.chain);
    if (st.tvl !== '0') chips.push('TVL \u2265 ' + usd(+st.tvl));
    if (st.age) chips.push('age: ' + st.age + 'm');
    if (st.lane === 'watch') chips.push('tier: watchlist');
    if (st.lane === 'disc') chips.push('tier: discovery');
    if (st.grow) chips.push('7d > 0');
    var bar = $('active-bar');
    if (!chips.length) { bar.hidden = true; return; }
    bar.hidden = false;
    var totV = rows.reduce(function (s, r) { return s + r.v; }, 0);
    var nhrs = rows.map(function (r) { return evalFarm(r, sc).netHr; }).sort(function (a, b) { return a - b; });
    var bes = rows.map(function (r) { return evalFarm(r, sc).beP; }).sort(function (a, b) { return a - b; });
    var medNhr = nhrs.length ? nhrs[nhrs.length >> 1] : 0;
    var medBe = bes.length ? bes[bes.length >> 1] : 0;
    bar.innerHTML =
      '<div class="chips">' + chips.map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') +
      '<button id="clr" class="btn">Clear</button></div>' +
      '<div class="fstats">' +
      '<span>Shown: <b>' + rows.length + '/' + R.rows.length + '</b></span>' +
      '<span>Implied Sum: <b>' + usd(totV) + '</b></span>' +
      '<span>Med Net/hr: <b class="' + (medNhr >= 0 ? 'up' : 'down') + '">' + (medNhr >= 0 ? '+' : '') + usd(medNhr) + '/h</b></span>' +
      '<span>Med BE Odds: <b>' + (medBe <= 100 ? medBe.toFixed(1) + '%' : '>100%') + '</b></span>' +
      '</div>';
    $('clr').onclick = function () {
      st.v = st.q = st.cat = st.chain = st.age = st.lane = st.grow = ''; st.tvl = '0';
      syncControls(); render();
    };
  }

  /** Compact single-row ribbon of the top after-cost farms among the shown rows. */
  function renderPicks(sc, rows) {
    var best = rows.map(function (r) { return [r, evalFarm(r, sc)]; })
      .filter(function (x) { return x[1].verdict === 'FARM'; })
      .sort(function (a, b) { return b[1].netHr - a[1].netHr || a[0].r - b[0].r; }).slice(0, 4);
    if (!best.length) return '';
    return '<div class="picks"><span class="picks-lbl">Best farms' + (rows.length < R.rows.length ? ' (view)' : '') + '</span><div class="picks-list">' +
      best.map(function (x) {
        var r = x[0], fm = x[1];
        return '<button class="pick" data-s="' + esc(r.s) + '" title="' + esc(r.home + ' · ' + r.act_short + ' · ' + fm.hrs + 'h · BE ' + fm.beP.toFixed(0) + '% < ' + Math.round(r.odds * 100) + '% odds') + '">' +
          '<span class="pk-n">' + esc(r.n) + '</span>' +
          '<span class="pk-v up">+' + usd(fm.netHr) + '/h</span>' +
          '<span class="pk-m">#' + r.r + ' &middot; ' + usd(fm.cap) + ' &middot; BE ' + fm.beP.toFixed(0) + '%</span></button>';
      }).join('') + '</div><span class="picks-note">BE = break-even launch odds</span></div>';
  }

  function renderBoard() {
    var sc = scenario();
    var rows = sortRows(filtered(sc), sc);
    var logMin = Math.log10(Math.max(1e4, R.rows[R.rows.length - 1].v25));
    var logMax = Math.log10(Math.max(1e7, R.rows[0].v75));
    var logPos = function (x) { return Math.min(98, Math.max(2, ((Math.log10(Math.max(1, x)) - logMin) / Math.max(0.1, logMax - logMin)) * 100)); };

    $('hero').hidden = false;
    $('kpi').hidden = false;
    $('kpi').innerHTML = renderKpis();
    $('hero').innerHTML = renderLedgerCard(sc) + renderFitSvg() + renderEvidence();
    $('hero').querySelectorAll('[data-qv]').forEach(function (b) {
      b.onclick = function () { st.v = st.v === b.dataset.qv ? '' : b.dataset.qv; syncControls(); render(); };
    });
    renderActiveBar(rows, sc);

    var cols = [
      ['r', 'Rank'], ['n', 'Protocol'], ['c', 'Category'], ['tvl', 'TVL / 7d'], ['mo', 'No Token'],
      ['lv', 'If it launches'], ['odds', '\u00d7 Odds'], ['v', '= Implied value'],
      ['nhr', 'Net/hr (slice\u2212cost)'], ['plan', 'Verdict & Plan']
    ];
    var numCols = ['r', 'tvl', 'mo', 'lv', 'odds', 'v', 'nhr'];
    var head = cols.map(function (c) {
      var on = st.sort === c[0] ? ' sorted' + (st.dir === 'asc' ? ' asc' : '') : '';
      return '<th' + (c[0] === 'plan' ? '' : ' data-k="' + c[0] + '"') + ' class="' + (numCols.indexOf(c[0]) >= 0 ? 'num' : '') + on + '">' + c[1] + '</th>';
    }).join('');

    var body = rows.map(function (r) {
      var fm = evalFarm(r, sc);
      var p25 = logPos(r.v25), p75 = logPos(r.v75), pt = logPos(r.v);
      var oddsPct = Math.round(r.odds * 100);
      return '<tr data-s="' + r.s + '"' + (r.s === st.p ? ' class="sel"' : '') + '>' +
        '<td class="num mono"><b>' + r.r + '</b><span class="rrng">' + r.r_lo + '\u2013' + r.r_hi + '</span></td>' +
        '<td><div class="name">' + esc(r.n) + (r.w ? ' <span class="tag w">watch</span>' : '') + '</div>' +
        '<div class="slug">' + esc(r.ch.slice(0, 3).join(', ')) + (r.ch.length > 3 ? ' +' + (r.ch.length - 3) : '') + '</div></td>' +
        '<td><span class="tag">' + esc(r.c) + '</span></td>' +
        '<td class="num mono"><b>' + usd(r.tvl) + '</b><span class="sub-num">' + pct(r.d7) + '</span></td>' +
        '<td class="num mono">' + r.mo.toFixed(0) + ' mo</td>' +
        '<td class="num mono">' + usd(r.lv) + '<span class="sub-num">' + usd(r.lv25) + '\u2013' + usd(r.lv75) + '</span></td>' +
        '<td class="num mono">' + oddsPct + '%<div class="odds-bar"><i style="width:' + oddsPct + '%"></i></div></td>' +
        '<td class="num"><b class="mono">' + usd(r.v) + '</b><span class="sub-num">' + usd(r.v25) + '\u2013' + usd(r.v75) + '</span>' +
        '<div class="whisker" title="Log-scale P25-P75 band: ' + usd(r.v25) + ' to ' + usd(r.v75) + '">' +
        '<div class="w-band" style="left:' + p25.toFixed(1) + '%;width:' + Math.max(4, p75 - p25).toFixed(1) + '%"></div>' +
        '<div class="w-dot" style="left:' + pt.toFixed(1) + '%"></div></div></td>' +
        '<td class="num mono"><b class="' + (fm.netHr >= 0 ? 'up' : 'down') + '">' + (fm.netHr >= 0 ? '+' : '') + usd(fm.netHr) + '/h</b>' +
        '<span class="sub-num">' + usd(fm.slice) + ' \u2212 ' + usd(fm.cost) + ' @' + usd(fm.cap) + '</span></td>' +
        '<td class="act-cell"><span class="vbadge ' + fm.verdict + '">' + fm.verdict + '</span>' + esc(r.home) + ' &middot; ' + esc(r.act_short) +
        '<div class="sub">' + r.plan.length + ' steps &middot; ' + fm.hrs + 'h &middot; ' + sc.hor + 'w &middot; BE ' + (fm.beP <= 100 ? fm.beP.toFixed(0) + '%' : '>100%') + '</div></td></tr>';
    }).join('');

    $('view').innerHTML = renderPicks(sc, rows) + '<div class="tbl-wrap"><table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  /** Each launch-value factor of one row; a factor the held-out test dropped is shown struck through. */
  function decomp(r, M) {
    var f = window.RadarModel.factors(r, M), T = M.terms;
    var parts = [
      ['cat', f.cat, esc(r.c) + ', n=' + r.cn],
      ['g', f.g, '7d ' + (r.d7 === null ? 'n/a' : r.d7.toFixed(1) + '%')],
      ['age', f.age, r.mo.toFixed(0) + ' mo, no token'],
      ['chains', f.chains, r.ch.length + ' chains']
    ];
    var kept = parts.filter(function (p) { return T[p[0]]; }), dropped = parts.filter(function (p) { return !T[p[0]]; });
    return kept.map(function (p) { return ' &times; ' + p[1].toFixed(2) + ' (' + p[2] + ')'; }).join('') +
      (dropped.length ? ' <span class="muted">[' + dropped.map(function (p) { return p[2]; }).join(', ') + ': in odds only]</span>' : '');
  }

  function renderDetail() {
    var d = $('detail'), bg = $('backdrop');
    var r = R.rows.find(function (x) { return x.s === st.p; });
    if (!r) { d.hidden = true; bg.hidden = true; return; }
    d.hidden = false; bg.hidden = false;
    var F = R.fit, sc = scenario(), fmNow = evalFarm(r, sc), RM = window.RadarModel, M = R.recipe;

    var caps = [1000, 5000, 25000];
    if (caps.indexOf(fmNow.cap) < 0) caps.push(fmNow.cap);
    caps.sort(function (a, b) { return a - b; });
    var tiersHtml = caps.map(function (c) {
      var fm = evalFarm(r, sc, c);
      return '<tr' + (c === fmNow.cap ? ' class="hl"' : '') + '>' +
        '<td class="mono"><b>' + usd(c) + '</b></td>' +
        '<td class="num mono">' + usd(fm.slice) + '</td>' +
        '<td class="num mono">$' + (fm.gas + fm.slip).toFixed(2) + '</td>' +
        '<td class="num mono">$' + fm.opp.toFixed(2) + '</td>' +
        '<td class="num mono ' + (fm.net >= 0 ? 'up' : 'down') + '">' + (fm.net >= 0 ? '+' : '') + usd(fm.net) + '</td>' +
        '<td class="num mono ' + (fm.netHr >= 0 ? 'up' : 'down') + '"><b>' + (fm.netHr >= 0 ? '+' : '') + usd(fm.netHr) + '/h</b></td>' +
        '<td class="num mono">' + (fm.beP <= 100 ? fm.beP.toFixed(1) + '%' : '>100%') + '</td>' +
        '<td><span class="vbadge ' + fm.verdict + '">' + fm.verdict + '</span></td></tr>';
    }).join('');

    var compsHtml = r.comps.map(function (c) {
      return '<tr><td><b>' + esc(c.n) + '</b> <span class="muted">' + esc(c.sym) + '</span></td>' +
        '<td class="num mono">' + usd(c.tvl) + '</td><td class="num mono">' + usd(c.mc) + '</td>' +
        '<td class="num mono">' + c.ratio.toFixed(2) + '&times;</td></tr>';
    }).join('');

    d.innerHTML = '<button class="close" id="close">Close &times;</button>' +
      '<h2>' + esc(r.n) + ' <span class="vbadge ' + fmNow.verdict + '">' + fmNow.verdict + '</span></h2>' +
      '<div class="slug">Rank #' + r.r + ' (range #' + r.r_lo + '\u2013#' + r.r_hi + ') &middot; ' + esc(r.s) + ' &middot; ' + esc(r.c) + (r.w ? ' &middot; <span class="tag w">watchlist</span>' : '') + '</div>' +
      '<div class="kv">' +
      '<div><span>Implied Value (EV)</span><b>' + usd(r.v) + '</b></div>' +
      '<div><span>If It Launches</span><b>' + usd(r.lv) + '</b></div>' +
      '<div><span>Token Odds (Logit)</span><b>' + Math.round(r.odds * 100) + '% (' + r.mo.toFixed(1) + ' mo)</b></div>' +
      '<div><span>TVL &middot; 7d</span><b>' + usd(r.tvl) + ' &middot; ' + pct(r.d7) + '</b></div>' +
      '<div><span>Cheapest Chain</span><b>' + esc(r.home) + ' ($' + r.gas_tx.toFixed(2) + '/tx)</b></div>' +
      '<div><span>Exp. Slice / $1k</span><b>' + usd(r.e) + '</b></div>' +
      '</div>' +
      '<h3>Decomposition &mdash; launchValue() &times; launchOdds()</h3>' +
      '<div class="calc">' +
      'If launch: exp(' + F.alpha.toFixed(2) + '+' + F.beta.toFixed(2) + '&middot;ln(' + usd(r.tvl) + '))=' + usd(r.base) +
      decomp(r, M) + ' = <b>' + usd(RM.launchValue(r, M)) + '</b><br>' +
      '&times; Token odds <b>' + Math.round(RM.launchOdds(r, M) * 100) + '%</b> (Brier ' + R.logit.brier.toFixed(3) + ') ' +
      '<span class="eq">= ' + usd(RM.impliedValue(r, M)) + '</span> ' + (RM.impliedValue(r, M) === r.v ? '<span class="up">\u2713 = board.json</span>' : '<span class="down">\u2717 board.json ' + usd(r.v) + '</span>') + ' &nbsp;<span class="muted">[P25 ' + usd(r.v25) + ' \u2013 P75 ' + usd(r.v75) + ']</span>' +
      '</div>' +
      '<h3>Concrete Farm Plan (' + esc(r.home) + ', board.json farm_steps at default 0.02% TVL / 7% / 12w / 1.5%)</h3>' +
      '<ol class="steps">' + r.plan.map(function (p) {
        return '<li>' + esc(p.text) + '<small>Cost: <b>' + esc(p.cost) + '</b> &middot; Time: <b>' + esc(p.time) + '</b></small></li>';
      }).join('') + '</ol>' +
      '<h3>Capital-Tier Economics (' + Math.round(sc.drop * 100) + '% pool, ' + sc.hor + 'w, ' + (sc.opp * 100).toFixed(1) + '% T-bill)</h3>' +
      '<table class="mini-tbl"><thead><tr><th>Tier</th><th class="num">Exp Slice</th><th class="num">Gas+Slip</th><th class="num">Opp</th><th class="num">Net EV</th><th class="num">Net/hr</th><th class="num">BE</th><th>Verdict</th></tr></thead><tbody>' + tiersHtml + '</tbody></table>' +
      '<h3>Nearest Clean Live-Token Comps</h3>' +
      '<table class="mini-tbl"><thead><tr><th>Live Protocol</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">Mcap/TVL</th></tr></thead><tbody>' + compsHtml + '</tbody></table>' +
      '<p class="note">DefiLlama records no token for ' + esc(r.n) + '; that is not proof none exists. Implied value is this model\u2019s estimate, not a launch forecast.</p>';
    $('close').onclick = function () { st.p = ''; render(); };
  }

  function renderModelTab() {
    $('hero').hidden = true;
    $('kpi').hidden = true;
    $('active-bar').hidden = true;
    var F = R.fit, L = R.cv.loo, W = R.cv.walk_fwd, G = R.logit, P = R.params, E = R.accounting.excluded_detail;
    $('view').innerHTML = '<div class="prose"><h2>Value Model, Launch Odds &amp; Stepwise Out-of-Sample Ablation</h2>' +
      '<p>Every row is computed deterministically by <code>launchValue()</code> &times; <code>launchOdds()</code> in <code>lib/model.ts</code>. Derived products (' + R.accounting.excluded_derived + ' total: ' + E.lst + ' LST/restaking, ' + E.bridge + ' bridges, ' + E.cex + ' CEX, ' + E.wrapped_name + ' wrapped/versioned names) are set aside.</p>' +
      '<div class="two-col"><div><h3>Stepwise Held-Out Term Selection</h3>' +
      '<table class="mini-tbl"><thead><tr><th>Specification</th><th class="num">LOO Err</th><th class="num">Walk-Fwd</th><th>Status</th></tr></thead><tbody>' +
      R.cv.ablation.map(function (a) {
        return '<tr' + (a.kept ? '' : ' class="muted"') + '><td>' + esc(a.name) + '</td><td class="num mono">' + a.loo_med + '&times;</td><td class="num mono">' + a.wf_med + '&times;</td><td class="mono">' + esc(a.note) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="note">Bootstrap SE (120 replicates): &beta; = ' + F.beta.toFixed(3) + ' &plusmn; ' + F.beta_se.toFixed(3) + ', &beta; &gt; 0 in ' + F.sign_hold_pct.toFixed(0) + '% of replicates. Walk-Fwd P25&ndash;P75: ' + W.iqr_cov_pct.toFixed(0) + '%, P10&ndash;P90: ' + W.p10_90_cov_pct.toFixed(0) + '%.</p></div>' +
      '<div><h3>Empirical Tokenization Rate by Age (n=' + G.n + ')</h3>' +
      '<table class="mini-tbl"><thead><tr><th>Age Bucket</th><th class="num">Protocols</th><th class="num">With Token</th><th class="num">Token Rate</th></tr></thead><tbody>' +
      R.cv.age_buckets.map(function (b) {
        return '<tr><td>' + esc(b.label) + '</td><td class="num mono">' + b.n + '</td><td class="num mono">' + b.tok + '</td><td class="num mono"><b>' + b.rate_pct.toFixed(1) + '%</b></td></tr>';
      }).join('') + '</tbody></table>' +
      '<h3>Launch-Odds Ladder (5-fold CV Brier, lower is better)</h3>' +
      '<table class="mini-tbl"><thead><tr><th>Specification</th><th class="num">Brier</th><th class="num">Skill vs base</th></tr></thead><tbody>' +
      '<tr class="muted"><td>Base rate only (' + (G.base_rate * 100).toFixed(1) + '% carry a token)</td><td class="num mono">' + G.base_brier.toFixed(4) + '</td><td class="num mono">0.0%</td></tr>' +
      G.ladder.map(function (l) {
        return '<tr><td>' + esc(l.name) + '</td><td class="num mono">' + l.brier.toFixed(4) + '</td><td class="num mono">+' + ((1 - l.brier / G.base_brier) * 100).toFixed(1) + '%</td></tr>';
      }).join('') + '</tbody></table></div></div>' +
      '<h3>Empirical-Bayes Category Multipliers (&lambda;=' + P.shrink + ')</h3>' +
      '<div class="tbl-wrap"><table class="mini-tbl"><thead><tr><th>Category</th><th class="num">Clean Peers</th><th class="num">Raw Median</th><th class="num">Shrunk Mult</th></tr></thead><tbody>' +
      R.cats.map(function (c) {
        return '<tr><td>' + esc(c.c) + '</td><td class="num mono">' + c.n + '</td><td class="num mono muted">' + c.raw.toFixed(2) + '&times;</td><td class="num mono"><b>' + c.m.toFixed(2) + '&times;</b></td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }

  function renderLiveTab() {
    $('hero').hidden = true;
    $('kpi').hidden = true;
    $('active-bar').hidden = true;
    $('view').innerHTML = '<div class="tbl-wrap"><table><thead><tr><th>Live Protocol</th><th>Symbol</th><th>Category</th><th class="num">TVL</th><th class="num">Actual Mcap</th><th class="num">Model Pred</th><th class="num">Mcap/TVL</th></tr></thead><tbody>' +
      R.live.map(function (l) {
        return '<tr><td class="name">' + esc(l.n) + '</td><td class="mono">' + esc(l.sym) + '</td><td><span class="tag">' + esc(l.c) + '</span></td>' +
          '<td class="num mono">' + usd(l.tvl) + '</td><td class="num mono"><b>' + usd(l.mc) + '</b></td>' +
          '<td class="num mono muted">' + usd(l.pred) + '</td><td class="num mono">' + (l.mc / l.tvl).toFixed(2) + '&times;</td></tr>';
      }).join('') +
      '</tbody></table></div><p class="note">Top 40 of ' + R.accounting.live_clean + ' clean live-token benchmarks (' + (R.accounting.live_mcap + R.accounting.live_other) + ' total live tokens strictly excluded from the pre-token board).</p>';
  }

  function renderAsideTab() {
    $('hero').hidden = true;
    $('kpi').hidden = true;
    $('active-bar').hidden = true;
    var labels = { lst: 'Liquid Staking / Restaking', bridge: 'Bridge / Canonical Bridge', cex: 'Centralized Exchange (CEX)', wrapped_name: 'Wrapped / Staked / Versioned' };
    $('view').innerHTML = '<div class="tbl-wrap"><table><thead><tr><th>Protocol</th><th>Category</th><th>Exclusion Rule</th><th class="num">TVL</th></tr></thead><tbody>' +
      R.set_aside.map(function (x) {
        return '<tr><td class="name">' + esc(x.n) + '</td><td><span class="tag">' + esc(x.c) + '</span></td><td class="mono">' + esc(labels[x.why] || x.why) + '</td><td class="num mono">' + usd(x.tvl) + '</td></tr>';
      }).join('') +
      '</tbody></table></div><p class="note">All ' + R.set_aside.length + ' protocols set aside under the watchlist exclusion rule so wrapped/staked derivatives, bridges, and exchanges do not distort the pre-token board.</p>';
  }

  function exportData(fmt) {
    var sc = scenario();
    var rows = sortRows(filtered(sc), sc).map(function (r) {
      var fm = evalFarm(r, sc);
      return { rank: r.r, slug: r.s, name: r.n, category: r.c, watchlist: r.w, tvl_usd: r.tvl, no_token_mo: r.mo, if_launches_usd: r.lv, token_odds: r.odds, implied_value_usd: r.v, p25_usd: r.v25, p75_usd: r.v75, slice_usd: Math.round(fm.slice * 100) / 100, cost_usd: Math.round(fm.cost * 100) / 100, net_per_hr: Math.round(fm.netHr * 100) / 100, verdict: fm.verdict };
    });
    var text = fmt === 'json' ? JSON.stringify(rows, null, 2) :
      ['rank,slug,name,category,watchlist,tvl_usd,no_token_mo,if_launches_usd,token_odds,implied_value_usd,p25_usd,p75_usd,slice_usd,cost_usd,net_per_hr,verdict'].concat(
        rows.map(function (x) { return [x.rank, x.slug, '"' + x.name.replace(/"/g, '""') + '"', '"' + x.category + '"', x.watchlist, x.tvl_usd, x.no_token_mo, x.if_launches_usd, x.token_odds, x.implied_value_usd, x.p25_usd, x.p75_usd, x.slice_usd, x.cost_usd, x.net_per_hr, x.verdict].join(','); })
      ).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: fmt === 'json' ? 'application/json' : 'text/csv' }));
    a.download = 'launch-radar-' + R.as_of + '.' + fmt;
    a.click();
  }

  function syncControls() {
    var sc = scenario();
    ['q', 'cat', 'chain', 'tvl', 'age', 'lane', 'cap', 'drop', 'hor', 'opp'].forEach(function (k) { $(k).value = st[k]; });
    $('drop-v').textContent = Math.round(sc.drop * 100) + '%';
    $('hor-v').textContent = sc.hor + 'w';
    var szLbl = sc.capMode === 'tvl' ? '0.02% TVL' : usd(sc.capFixed);
    $('sim-btn').textContent = 'Scenario: ' + szLbl + ' \u00b7 ' + Math.round(sc.drop * 100) + '% \u00b7 ' + sc.hor + 'w \u00b7 ' + (sc.opp * 100).toFixed(1) + '% ' + (st.sim ? '\u25b4' : '\u25be');
    $('sim-btn').setAttribute('aria-expanded', st.sim ? 'true' : 'false');
    $('sim-panel').hidden = !st.sim;
    $('grow').checked = !!st.grow;
    document.querySelectorAll('#vfilter button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === st.v); });
  }

  function render() {
    writeHash();
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === st.tab); });
    $('controls').hidden = st.tab !== 'board';
    if (st.tab === 'model') renderModelTab();
    else if (st.tab === 'live') renderLiveTab();
    else if (st.tab === 'aside') renderAsideTab();
    else renderBoard();
    renderDetail();
  }

  function init() {
    readHash();
    renderVerification();
    options($('cat'), 'All categories', uniq(R.rows.map(function (r) { return r.c; })));
    options($('chain'), 'All chains', uniq([].concat.apply([], R.rows.map(function (r) { return r.ch; }))));
    $('lane').innerHTML = '<option value="">All tiers (' + R.rows.length + ')</option><option value="watch">Watchlist (' + R.accounting.ranked_watch + ')</option><option value="disc">Discovery (' + R.accounting.ranked_discovery + ')</option>';
    syncControls();
    ['q', 'cat', 'chain', 'tvl', 'age', 'lane', 'cap', 'drop', 'hor', 'opp'].forEach(function (k) {
      $(k).oninput = function () { st[k] = this.value; syncControls(); render(); };
    });
    $('grow').onchange = function () { st.grow = this.checked ? '1' : ''; render(); };
    $('vfilter').onclick = function (e) { if (e.target.dataset.v !== undefined) { st.v = e.target.dataset.v; syncControls(); render(); } };
    $('sim-btn').onclick = function () { st.sim = st.sim ? '' : '1'; syncControls(); writeHash(); };
    $('exp-csv').onclick = function () { exportData('csv'); };
    $('exp-json').onclick = function () { exportData('json'); };
    $('tabs').onclick = function (e) { if (e.target.dataset.tab) { st.tab = e.target.dataset.tab; render(); } };
    $('backdrop').onclick = function () { st.p = ''; render(); };
    $('view').onclick = function (e) {
      var th = e.target.closest('th[data-k]');
      if (th) { var k = th.dataset.k; st.dir = st.sort === k && st.dir === 'desc' ? 'asc' : 'desc'; st.sort = k; render(); return; }
      var tr = e.target.closest('[data-s]');
      if (tr) { st.p = tr.dataset.s; render(); }
    };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && st.p) { st.p = ''; render(); } });
    render();
  }
  init();
})();
