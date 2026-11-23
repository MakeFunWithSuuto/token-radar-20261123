// Launch Radar page. Reads window.RADAR (written by main.ts into ../data.js); no network, no framework.
// State lives in the URL hash so every view (sort, filters, open protocol) can be linked:
//   #tab=board&sort=v&dir=desc&q=&cat=&chain=&tvl=0&age=&watch=1&grow=1&p=<slug>
(function () {
  'use strict';
  var R = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var st = { tab: 'board', sort: 'v', dir: 'desc', q: '', cat: '', chain: '', tvl: '0', age: '', watch: '', grow: '', p: '' };

  function usd(x) {
    if (x >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
    if (x >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
    if (x >= 1e3) return '$' + Math.round(x / 1e3) + 'k';
    return '$' + Math.round(x);
  }
  function pct(x) { return x === null ? '<span class="muted">n/a</span>' : '<span class="' + (x >= 0 ? 'up' : 'down') + '">' + (x >= 0 ? '+' : '') + x.toFixed(1) + '%</span>'; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function readHash() {
    var h = new URLSearchParams(location.hash.slice(1));
    Object.keys(st).forEach(function (k) { if (h.has(k)) st[k] = h.get(k); });
  }
  function writeHash() {
    var h = new URLSearchParams();
    Object.keys(st).forEach(function (k) { if (st[k] && !(k === 'tvl' && st[k] === '0')) h.set(k, st[k]); });
    history.replaceState(null, '', '#' + h.toString());
  }

  // ---- filters ----
  function options(sel, label, values) {
    sel.innerHTML = '<option value="">' + label + '</option>' + values.map(function (v) { return '<option>' + esc(v) + '</option>'; }).join('');
  }
  function uniq(list) { return Array.from(new Set(list)).sort(); }

  function filtered() {
    var q = st.q.toLowerCase(), min = +st.tvl, age = st.age ? st.age.split('-').map(Number) : null;
    return R.rows.filter(function (r) {
      if (q && r.n.toLowerCase().indexOf(q) < 0 && r.s.indexOf(q) < 0) return false;
      if (st.cat && r.c !== st.cat) return false;
      if (st.chain && r.ch.indexOf(st.chain) < 0) return false;
      if (r.tvl < min) return false;
      if (age && (r.mo < age[0] || r.mo >= age[1])) return false;
      if (st.watch && !r.w) return false;
      if (st.grow && !(r.d7 > 0)) return false;
      return true;
    });
  }

  var COLS = [
    ['r', 'Rank'], ['n', 'Protocol'], ['c', 'Category'], ['tvl', 'TVL'], ['d7', '7d'], ['mo', 'No token for'],
    ['v', 'Implied value'], ['e', 'Drop / $1k'], ['plan', 'First farm step']
  ];

  function sortRows(rows) {
    var k = st.sort, d = st.dir === 'asc' ? 1 : -1;
    return rows.slice().sort(function (a, b) {
      var x = a[k], y = b[k];
      if (x === null) return 1; if (y === null) return -1;
      if (typeof x === 'string') return d * x.localeCompare(y) || a.r - b.r;
      return d * (x - y) || a.r - b.r;
    });
  }

  function renderStats(rows) {
    var w = R.rows.filter(function (r) { return r.w; });
    var tot = rows.reduce(function (s, r) { return s + r.v; }, 0);
    $('stats').innerHTML = [
      [R.rows.length, 'pre-token protocols ranked'],
      [w.length + ' / ' + w.length, 'watchlist covered (floor ' + usd(R.floor) + ')'],
      [usd(R.rows[0].v), 'top implied value: ' + esc(R.rows[0].n)],
      [usd(tot), 'implied value in view'],
      [R.n_live, 'live tokens calibrating the model']
    ].map(function (s) { return '<div class="stat"><b>' + s[0] + '</b><span>' + s[1] + '</span></div>'; }).join('');
  }

  function renderBoard() {
    var rows = sortRows(filtered());
    var max = R.rows[0].v;
    renderStats(rows);
    $('count').textContent = rows.length + ' of ' + R.rows.length + ' shown';
    var head = COLS.map(function (c) {
      var on = st.sort === c[0] ? ' sorted' + (st.dir === 'asc' ? ' asc' : '') : '';
      return '<th' + (c[0] === 'plan' ? '' : ' data-k="' + c[0] + '"') + ' class="' + (['tvl', 'd7', 'mo', 'v', 'e', 'r'].indexOf(c[0]) >= 0 ? 'num' : '') + on + '">' + c[1] + '</th>';
    }).join('');
    var body = rows.map(function (r) {
      return '<tr data-s="' + r.s + '"' + (r.s === st.p ? ' class="sel"' : '') + '>' +
        '<td class="num">' + r.r + '</td>' +
        '<td><div class="name">' + esc(r.n) + ' ' + (r.w ? '<span class="tag w">watchlist</span>' : '') + '</div><div class="slug">' + esc(r.ch.slice(0, 3).join(', ')) + (r.ch.length > 3 ? ' +' + (r.ch.length - 3) : '') + '</div></td>' +
        '<td><span class="tag">' + esc(r.c) + '</span></td>' +
        '<td class="num">' + usd(r.tvl) + '</td><td class="num">' + pct(r.d7) + '</td>' +
        '<td class="num">' + r.mo.toFixed(0) + ' mo</td>' +
        '<td class="num"><b>' + usd(r.v) + '</b><div class="bar"><i style="width:' + Math.max(2, Math.sqrt(r.v / max) * 100).toFixed(1) + '%"></i></div></td>' +
        '<td class="num">' + usd(r.e) + '</td>' +
        '<td class="next">' + esc(r.plan[1].text.split(':')[0]) + ' <b>(' + esc(r.plan[1].cost) + ')</b></td></tr>';
    }).join('');
    $('view').innerHTML = '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function renderModel() {
    var P = R.params;
    $('view').innerHTML = '<div class="prose"><h2>How implied value is computed</h2>' +
      '<p>Every row is scored by one function (<code>buildRadar</code> in lib/model.ts) from the snapshot’s own figures. No protocol name is special-cased.</p>' +
      '<p class="calc"><span class="eq">implied</span> = TVL × category multiple × growth factor × tokenless factor</p>' +
      '<ul><li><b>Category multiple</b>: median market cap / TVL of the ' + R.n_live + ' protocols in this snapshot whose token already trades, per category, in log space, shrunk toward the all-category median (' + R.global_mult + '×) by ' + P.shrink + ' pseudo-samples, clamped to ' + P.mult_min + '–' + P.mult_max + '×.</li>' +
      '<li><b>Growth factor</b>: (1 + 7-day TVL change)^' + P.growth_exp + ', change clamped to ' + P.growth_lo + '% … +' + P.growth_hi + '%. Missing change counts as flat.</li>' +
      '<li><b>Tokenless factor</b>: months since DefiLlama began tracking it with no token recorded. Rises 0.70 → 1.20 over the first ' + P.ramp_months + ' months as the launch window opens, then fades 1% a month to 0.80. Unknown listing date = ' + P.unknown_months + ' months.</li>' +
      '<li><b>Drop / $1k</b>: if ' + Math.round(P.airdrop_share * 100) + '% of the implied value went to depositors pro-rata to TVL, what $1,000 held would earn.</li></ul>' +
      '<p>Protocols that record a token are kept off the board (see Live tokens). Below the watchlist floor the board drops the same derived products the watchlist rule drops: ' + esc(P.skip_categories.join(', ')) + ', and wrapped/staked or exchange-branded names.</p>' +
      '<h3>Category multiples learned from this snapshot</h3><table><thead><tr><th>Category</th><th class="num">Live tokens</th><th class="num">Multiple</th></tr></thead><tbody>' +
      R.cats.map(function (c) { return '<tr><td>' + esc(c.c) + '</td><td class="num">' + c.n + '</td><td class="num">' + c.m + '×</td></tr>'; }).join('') +
      '</tbody></table><p class="note">A protocol “records no token” in DefiLlama; that is not proof it has none. Implied value is this board’s claim, not a forecast of a launch.</p></div>';
  }

  function renderLive() {
    $('view').innerHTML = '<table><thead><tr><th>Protocol</th><th>Symbol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap / TVL</th></tr></thead><tbody>' +
      R.live.map(function (l) { return '<tr><td class="name">' + esc(l.n) + '</td><td>' + esc(l.sym || '') + '</td><td><span class="tag">' + esc(l.c) + '</span></td><td class="num">' + usd(l.tvl) + '</td><td class="num">' + usd(l.mc) + '</td><td class="num">' + (l.mc / l.tvl).toFixed(2) + '×</td></tr>'; }).join('') +
      '</tbody></table><p class="note">Tokens already trading: shown as the market prices them, never ranked on the board. They calibrate the category multiples.</p>';
  }

  function renderDetail() {
    var d = $('detail');
    var r = R.rows.find(function (x) { return x.s === st.p; });
    if (!r) { d.hidden = true; return; }
    d.hidden = false;
    d.innerHTML = '<button class="close" id="close">Close ×</button>' +
      '<h2>' + esc(r.n) + '</h2><div class="slug">#' + r.r + ' · ' + esc(r.s) + ' · ' + esc(r.c) + (r.w ? ' · <span class="tag w">watchlist</span>' : '') + '</div>' +
      '<div class="kv"><div><span>Implied value</span><b>' + usd(r.v) + '</b></div><div><span>TVL</span><b>' + usd(r.tvl) + '</b></div>' +
      '<div><span>7-day change</span><b>' + pct(r.d7) + '</b></div><div><span>Tracked with no token recorded</span><b>' + r.mo.toFixed(1) + ' months</b></div>' +
      '<div><span>Chains</span><b>' + esc(r.ch.join(', ') || 'n/a') + '</b></div><div><span>Est. drop per $1,000 held</span><b>' + usd(r.e) + '</b></div></div>' +
      '<h3>Why this value</h3><p class="calc">' + usd(r.tvl) + ' TVL<br>× ' + r.f[0] + ' (' + esc(r.c) + ' multiple)<br>× ' + r.f[1] + ' (growth, 7d ' + (r.d7 === null ? 'n/a' : r.d7.toFixed(1) + '%') + ')<br>× ' + r.f[2] + ' (tokenless, ' + r.mo.toFixed(1) + ' mo)<br><span class="eq">= ' + usd(r.v) + '</span></p>' +
      '<h3>Farm plan</h3><ol class="steps">' + r.plan.map(function (p) { return '<li>' + esc(p.text) + '<small>Cost: <b>' + esc(p.cost) + '</b> · Time: <b>' + esc(p.time) + '</b></small></li>'; }).join('') + '</ol>' +
      '<p class="note">DefiLlama records no token for ' + esc(r.n) + '; that is not proof none exists. Verify contract addresses in the protocol’s own docs before depositing.</p>';
    $('close').onclick = function () { st.p = ''; render(); };
  }

  function render() {
    writeHash();
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === st.tab); });
    $('filters').hidden = st.tab !== 'board';
    if (st.tab === 'model') renderModel(); else if (st.tab === 'live') renderLive(); else renderBoard();
    renderDetail();
  }

  function init() {
    readHash();
    $('asof').textContent = 'snapshot ' + R.as_of + ' · DefiLlama';
    options($('cat'), 'All categories', uniq(R.rows.map(function (r) { return r.c; })));
    options($('chain'), 'All chains', uniq([].concat.apply([], R.rows.map(function (r) { return r.ch; }))));
    ['q', 'cat', 'chain', 'tvl', 'age'].forEach(function (k) { $(k).value = st[k]; $(k).oninput = function () { st[k] = this.value; render(); }; });
    ['watch', 'grow'].forEach(function (k) { $(k).checked = !!st[k]; $(k).onchange = function () { st[k] = this.checked ? '1' : ''; render(); }; });
    $('tabs').onclick = function (e) { if (e.target.dataset.tab) { st.tab = e.target.dataset.tab; render(); } };
    $('view').onclick = function (e) {
      var th = e.target.closest('th[data-k]');
      if (th) { var k = th.dataset.k; st.dir = st.sort === k && st.dir === 'desc' ? 'asc' : 'desc'; st.sort = k; render(); return; }
      var tr = e.target.closest('tr[data-s]');
      if (tr) { st.p = tr.dataset.s; render(); }
    };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && st.p) { st.p = ''; render(); } });
    render();
  }
  init();
})();
