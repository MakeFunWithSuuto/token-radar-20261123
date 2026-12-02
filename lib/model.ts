// Token launch radar model: snapshot in, ranked pre-token board out.
//
// Core equation (every protocol scored deterministically from snapshot figures alone):
//   implied_value_usd = round(launchValue(p) * launchOdds(p))
//
//   1. launchValue(p)  Conditional market cap if a token launches:
//      Base = exp(alpha + beta * ln(TVL) + catEffect(cat))
//        - alpha, beta  Huber-IRLS power-law fitted on clean non-derived live-token protocols.
//        - catEffect    Empirical-Bayes category median residual: (n_c / (n_c + SHRINK)) * med_c.
//      Candidate terms (category, 7d growth, months with no token, chain count) enter only if adding
//      each one, in that order, leaves both held-out errors (LOO and walk-forward) no worse.
//
//   2. launchOdds(p)   Empirical probability a protocol has/issues a token:
//      L2-regularized logistic regression on all 444 non-derived snapshot protocols using
//      [ln(TVL), ln(1+ageMo), ln(1+chains), EB category log-odds, hasListedAt, d7],
//      validated via 5-fold CV Brier score.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export const PARAMS = {
  shrink: 30,
  huber_delta: 1.35,
  odds_cat_shrink: 12,
  cat_log_min: -1.6,
  cat_log_max: 1.6,
  growth_lo: -50,
  growth_hi: 100,
  growth_exp: 0.35,
  chain_exp: 0.15,
  ramp_months: 18,
  unknown_months: 12,
  airdrop_share: 0.07,
  opp_rate_apy: 0.015,
  cap_tvl_share: 0.0002,
  cap_min: 2500,
  cap_max: 50000,
  horizon_weeks: 12,
  skip_categories: ['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC'],
};

export interface Step {
  text: string;
  cost: string;
  time: string;
}

export interface Comp {
  s: string;
  n: string;
  sym: string;
  tvl: number;
  mc: number;
  ratio: number;
}

export interface Row {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow {
  r: number;
  r_lo: number;
  r_hi: number;
  s: string;
  n: string;
  c: string;
  ch: string[];
  tvl: number;
  d7: number | null;
  mo: number;
  ld: 0 | 1; // listed_at known
  w: boolean;
  lv: number; // conditional launchValue ("If it launches")
  lv25: number;
  lv75: number;
  odds: number; // empirical launchOdds ("Token odds")
  v: number; // implied_value_usd = round(lv * odds)
  v25: number;
  v75: number;
  base: number;
  f: [number, number, number, number]; // [catMult, growthFactor, tokenlessFactor, chainFactor], 1 when the term was dropped
  cn: number;
  home: string;
  act_short: string;
  txs: number;
  gas_tx: number;
  slip: number;
  days: number;
  hrs: number;
  e: number;
  comps: Comp[];
  plan: Step[];
}

/** Which candidate value terms passed the held-out stepwise test (validateModel). */
export interface Terms {
  cat: boolean;
  g: boolean;
  age: boolean;
  chains: boolean;
}
export const NO_TERMS: Terms = { cat: false, g: false, age: false, chains: false };
const TERM_ORDER: { k: keyof Terms; name: string }[] = [
  { k: 'cat', name: '+ category (EB shrunk)' },
  { k: 'g', name: '+ 7d growth g(7d)^0.35' },
  { k: 'age', name: '+ months with no token (ramp)' },
  { k: 'chains', name: '+ chain count (chains^0.15)' },
];

export interface FitParams {
  terms: Terms;
  asOf: string;
  alpha: number;
  beta: number;
  catEff: Map<string, { eff: number; rawMed: number; mult: number; n: number }>;
  q10: number;
  q25: number;
  q75: number;
  q90: number;
  n_live: number;
}

export interface LogitModel {
  w: number[];
  catLogit: Map<string, number>;
  baseLogit: number;
  brier: number;
  base_brier: number;
  skill_pct: number;
  ladder: { name: string; brier: number }[];
  n: number;
  base_rate: number;
}

export interface AblationRow {
  name: string;
  loo_med: number;
  wf_med: number;
  note: string;
  kept: boolean;
}

const DAY = 86_400_000;
const isLive = (p: Protocol) => p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
const DERIVED_RE = /\b(wrapped|staked|staking)\b|\s(v\d+|\d+\.0)$|^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;

export function exclusionReason(p: Protocol): string | null {
  const c = p.category ?? '';
  if (c === 'CEX') return 'cex';
  if (c === 'Bridge' || c === 'Canonical Bridge') return 'bridge';
  if (c === 'Liquid Staking' || c === 'Liquid Restaking' || c === 'Restaked BTC') return 'lst';
  if (DERIVED_RE.test(p.name)) return 'wrapped_name';
  return null;
}

export const derivedProduct = (p: Protocol) => exclusionReason(p) !== null;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const sig = (z: number) => 1 / (1 + Math.exp(-clamp(z, -20, 20)));
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Snapshot;
  if (!Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) throw new Error('snapshot lacks protocols or watchlist');
  return s;
}

function quantile(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))]!;
}

function spearman(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const ranks = (arr: number[]) => {
    const idx = arr.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = new Array<number>(n);
    for (let i = 0; i < n; i++) out[idx[i]![1]] = i;
    return out;
  };
  const rx = ranks(xs), ry = ranks(ys);
  let d2 = 0;
  for (let i = 0; i < n; i++) d2 += (rx[i]! - ry[i]!) ** 2;
  return 1 - (6 * d2) / (n * (n * n - 1));
}

/** Deterministic PRNG (Mulberry32) for reproducible bootstrap SE and placebo control. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic FNV-1a 32-bit hex checksum for PAGE vs BOARD.json self-verification. */
export function boardChecksum(rows: Pick<Row, 'slug' | 'rank' | 'implied_value_usd'>[]): string {
  let h = 0x811c9dc5;
  for (const r of rows) {
    const line = `${r.slug}:${r.rank}:${r.implied_value_usd}|`;
    for (let i = 0; i < line.length; i++) {
      h ^= line.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return h.toString(16).padStart(8, '0');
}

export function tokenlessMonths(p: Protocol, asOf: string): number {
  if (p.listed_at === null) return PARAMS.unknown_months;
  return Math.max(0, Math.round(((Date.parse(asOf) - Date.parse(p.listed_at)) / DAY / 30.44) * 10) / 10);
}

export function tokenlessFactor(months: number): number {
  if (months <= PARAMS.ramp_months) return r3(0.78 + (0.37 * months) / PARAMS.ramp_months);
  return r3(Math.max(0.85, 1.15 - (months - PARAMS.ramp_months) * 0.006));
}

export function growthFactor(change: number | null): number {
  const g = clamp(change ?? 0, PARAMS.growth_lo, PARAMS.growth_hi);
  return r3((1 + g / 100) ** PARAMS.growth_exp);
}

export function chainFactor(chains: number): number {
  return r3((1 + Math.max(1, chains)) ** PARAMS.chain_exp / 2 ** PARAMS.chain_exp);
}

/** Log of the kept non-fitted factors (7d growth, months with no token, chains) for one protocol. */
function priorLog(p: Protocol, t: Terms, asOf: string): number {
  let z = 0;
  if (t.g) z += Math.log(growthFactor(p.change_7d));
  if (t.age) z += Math.log(tokenlessFactor(tokenlessMonths(p, asOf)));
  if (t.chains) z += Math.log(chainFactor(p.chains.length));
  return z;
}

/** Huber-IRLS power-law regression on ln(mcap) minus the kept factors, + Empirical-Bayes category shrinkage. */
export function fitHuberPowerLaw(train: Protocol[], terms: Terms, asOf: string, shrink = PARAMS.shrink): FitParams {
  const n = train.length;
  const useCat = terms.cat;
  const yOf = (p: Protocol) => Math.log(p.mcap_usd!) - priorLog(p, terms, asOf);
  const w = new Array<number>(n).fill(1);
  let alpha = 7, beta = 0.5;
  for (let it = 0; it < 16; it++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      const wi = w[i]!, x = Math.log(train[i]!.tvl_usd), y = yOf(train[i]!);
      sw += wi; sx += wi * x; sy += wi * y; sxx += wi * x * x; sxy += wi * x * y;
    }
    const mx = sx / sw, my = sy / sw;
    beta = (sxy - sw * mx * my) / (sxx - sw * mx * mx + 1e-9);
    alpha = my - beta * mx;
    for (let i = 0; i < n; i++) {
      const r = Math.abs(yOf(train[i]!) - (alpha + beta * Math.log(train[i]!.tvl_usd)));
      w[i] = r <= PARAMS.huber_delta ? 1 : PARAMS.huber_delta / r;
    }
  }

  const catEff = new Map<string, { eff: number; rawMed: number; mult: number; n: number }>();
  if (useCat) {
    const catRes = new Map<string, number[]>();
    for (const p of train) {
      const res = yOf(p) - (alpha + beta * Math.log(p.tvl_usd));
      const c = p.category ?? 'Other';
      const arr = catRes.get(c);
      if (arr) arr.push(res); else catRes.set(c, [res]);
    }
    for (const [c, rs] of catRes) {
      const rawMed = quantile(rs, 0.5);
      const eff = clamp((rs.length * rawMed) / (rs.length + shrink), PARAMS.cat_log_min, PARAMS.cat_log_max);
      catEff.set(c, { eff, rawMed, mult: r3(Math.exp(eff)), n: rs.length });
    }
  }

  const postRes = train.map((p) => {
    const ce = catEff.get(p.category ?? 'Other')?.eff ?? 0;
    return yOf(p) - (alpha + beta * Math.log(p.tvl_usd) + ce);
  });
  // Finite-sample conformal degrees-of-freedom inflation for calibrated out-of-sample intervals
  const dfInfl = Math.sqrt((n + 1) / Math.max(1, n - Math.min(n - 2, 2 + catEff.size * 0.45)));

  return {
    terms,
    asOf,
    alpha,
    beta,
    catEff,
    q10: quantile(postRes, 0.1) * dfInfl,
    q25: quantile(postRes, 0.25) * dfInfl,
    q75: quantile(postRes, 0.75) * dfInfl,
    q90: quantile(postRes, 0.9) * dfInfl,
    n_live: n,
  };
}

function predictLog(fit: FitParams, p: Protocol): number {
  const ce = fit.catEff.get(p.category ?? 'Other')?.eff ?? 0;
  return fit.alpha + fit.beta * Math.log(p.tvl_usd) + ce + priorLog(p, fit.terms, fit.asOf);
}

/** Empirical L2-regularized logistic model for launchOdds(p) with EB category log-odds. */
export function fitLaunchOdds(pool: Protocol[], asOf: string): LogitModel {
  const ordered = [...pool].sort((a, b) => a.slug.localeCompare(b.slug));
  const cs = PARAMS.odds_cat_shrink;

  const buildCatLogits = (tr: Protocol[]) => {
    const baseP = tr.filter(isLive).length / tr.length;
    const stats = new Map<string, [number, number]>();
    for (const p of tr) {
      const c = p.category ?? 'Other';
      const st = stats.get(c) ?? [0, 0];
      st[0] += isLive(p) ? 1 : 0;
      st[1] += 1;
      stats.set(c, st);
    }
    const map = new Map<string, number>();
    for (const [c, [pos, n]] of stats) {
      const pr = (pos + cs * baseP) / (n + cs);
      map.set(c, Math.log(pr / (1 - pr)));
    }
    return { map, baseLogit: Math.log(baseP / (1 - baseP)) };
  };

  const xOf = (p: Protocol, cl: Map<string, number>, bl: number) => [
    1,
    Math.log(p.tvl_usd) - 18,
    Math.log(1 + tokenlessMonths(p, asOf)) - 2.5,
    Math.log(1 + Math.max(1, p.chains.length)) - 1,
    cl.get(p.category ?? 'Other') ?? bl,
    p.listed_at !== null ? 1 : 0,
    clamp(p.change_7d ?? 0, -50, 100) / 100,
  ];

  const ALL = [1, 1, 1, 1, 1, 1, 1];
  const trainLogit = (tr: Protocol[], cl: Map<string, number>, bl: number, mask = ALL) => {
    const w = [0, 0, 0, 0, mask[4]!, 0, 0];
    for (let it = 0; it < 300; it++) {
      const g = [0, 0, 0, 0, 0, 0, 0];
      for (const p of tr) {
        const x = xOf(p, cl, bl).map((v, i) => v * mask[i]!);
        const y = isLive(p) ? 1 : 0;
        let z = 0;
        for (let i = 0; i < 7; i++) z += x[i]! * w[i]!;
        const pr = sig(z);
        for (let i = 0; i < 7; i++) g[i] = g[i]! + (pr - y) * x[i]!;
      }
      for (let i = 0; i < 7; i++) w[i] = w[i]! - 0.002 * (g[i]! + (i ? 2.0 * w[i]! : 0));
    }
    return w;
  };

  const baseRate = ordered.filter(isLive).length / ordered.length;
  const cvBrier = (mask: number[]) => {
    let sum = 0, base = 0;
    for (let k = 0; k < 5; k++) {
      const tr = ordered.filter((_, i) => i % 5 !== k);
      const te = ordered.filter((_, i) => i % 5 === k);
      const { map, baseLogit } = buildCatLogits(tr);
      const wk = trainLogit(tr, map, baseLogit, mask);
      for (const p of te) {
        const x = xOf(p, map, baseLogit);
        let z = 0;
        for (let i = 0; i < 7; i++) z += x[i]! * mask[i]! * wk[i]!;
        const y = isLive(p) ? 1 : 0;
        sum += (sig(z) - y) ** 2;
        base += (baseRate - y) ** 2;
      }
    }
    return { brier: sum, baseBrier: base };
  };
  const { brier, baseBrier } = cvBrier(ALL);
  const ladder = [
    { name: '+ TVL & months with no token', mask: [1, 1, 1, 0, 0, 0, 0] },
    { name: '+ chains, listed date, 7d change', mask: [1, 1, 1, 1, 0, 1, 1] },
    { name: '+ EB category log-odds (final)', mask: ALL },
  ].map((step) => ({ name: step.name, brier: r4(cvBrier(step.mask).brier / ordered.length) }));

  const fullCat = buildCatLogits(ordered);
  const fullW = trainLogit(ordered, fullCat.map, fullCat.baseLogit);
  return {
    w: fullW.map(r3),
    catLogit: fullCat.map,
    baseLogit: r3(fullCat.baseLogit),
    brier: r4(brier / ordered.length),
    base_brier: r4(baseBrier / ordered.length),
    skill_pct: r2((1 - brier / baseBrier) * 100),
    ladder,
    n: ordered.length,
    base_rate: r3(baseRate),
  };
}

export function launchOdds(p: Protocol, logit: LogitModel, asOf: string): number {
  const x = [
    1,
    Math.log(p.tvl_usd) - 18,
    Math.log(1 + tokenlessMonths(p, asOf)) - 2.5,
    Math.log(1 + Math.max(1, p.chains.length)) - 1,
    logit.catLogit.get(p.category ?? 'Other') ?? logit.baseLogit,
    p.listed_at !== null ? 1 : 0,
    clamp(p.change_7d ?? 0, -50, 100) / 100,
  ];
  let z = 0;
  for (let i = 0; i < 7; i++) z += x[i]! * logit.w[i]!;
  return r3(clamp(sig(z), 0.08, 0.92));
}

/** Out-of-sample LOO-CV, Expanding Walk-Forward, Bootstrap SE, Placebo Control, and Ablation. */
export function validateModel(cleanLive: Protocol[], asOf: string) {
  const dated = cleanLive.filter((p) => p.listed_at !== null).sort((a, b) => a.listed_at!.localeCompare(b.listed_at!) || a.slug.localeCompare(b.slug));
  const minTrain = Math.min(30, Math.floor(dated.length * 0.5));

  // 0. Stepwise term selection. Each candidate is added to the terms kept so far and stays only if the
  //    median held-out error is no worse on BOTH tests: leave-one-out and walk-forward (train on older listings).
  const heldOut = (t: Terms) => {
    const lo: number[] = [], wf: number[] = [];
    for (let i = 0; i < cleanLive.length; i++) {
      const te = cleanLive[i]!;
      lo.push(Math.abs(Math.log(te.mcap_usd!) - predictLog(fitHuberPowerLaw(cleanLive.filter((_, j) => j !== i), t, asOf), te)));
    }
    for (let i = minTrain; i < dated.length; i++) {
      const te = dated[i]!;
      wf.push(Math.abs(Math.log(te.mcap_usd!) - predictLog(fitHuberPowerLaw(dated.slice(0, i), t, asOf), te)));
    }
    return { loo: r2(Math.exp(quantile(lo, 0.5))), wf: r2(Math.exp(quantile(wf, 0.5))) };
  };
  let terms: Terms = { ...NO_TERMS };
  let cur = heldOut(terms);
  const ablation: AblationRow[] = [{ name: 'TVL power law (TVL^\u03b2) alone', loo_med: cur.loo, wf_med: cur.wf, note: 'Base', kept: true }];
  for (const cand of TERM_ORDER) {
    const next = { ...terms, [cand.k]: true };
    const sc = heldOut(next);
    const kept = sc.loo <= cur.loo && sc.wf <= cur.wf;
    const worse = [sc.loo > cur.loo ? 'LOO' : '', sc.wf > cur.wf ? 'walk-fwd' : ''].filter(Boolean).join(' + ');
    ablation.push({ name: cand.name, loo_med: sc.loo, wf_med: sc.wf, note: kept ? 'Kept' : `Dropped: ${worse} worse`, kept });
    if (kept) { terms = next; cur = sc; }
  }

  // 1. LOO-CV of the selected model
  const errs: number[] = [], absErrs: number[] = [], preds: number[] = [], actuals: number[] = [];
  let in50 = 0, in80 = 0;
  for (let i = 0; i < cleanLive.length; i++) {
    const tr = cleanLive.filter((_, j) => j !== i);
    const te = cleanLive[i]!;
    const f = fitHuberPowerLaw(tr, terms, asOf);
    const pr = predictLog(f, te);
    const ac = Math.log(te.mcap_usd!);
    errs.push(ac - pr);
    absErrs.push(Math.abs(ac - pr));
    preds.push(pr);
    actuals.push(ac);
    if (ac >= pr + f.q25 && ac <= pr + f.q75) in50++;
    if (ac >= pr + f.q10 && ac <= pr + f.q90) in80++;
  }
  const looQ25 = quantile(errs, 0.25);
  const looQ75 = quantile(errs, 0.75);
  const loo = {
    n: cleanLive.length,
    med_mult_err: r2(Math.exp(quantile(absErrs, 0.5))),
    log_rmse: r3(Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length)),
    spearman: r3(spearman(preds, actuals)),
    iqr_cov_pct: r2((100 * in50) / cleanLive.length),
    p10_90_cov_pct: r2((100 * in80) / cleanLive.length),
  };

  // 2. Expanding Walk-Forward CV (chronological by listed_at)
  const wfErrs: number[] = [], wfAbs: number[] = [], wfPreds: number[] = [], wfAct: number[] = [];
  let wfIn50 = 0, wfIn80 = 0;
  for (let i = minTrain; i < dated.length; i++) {
    const f = fitHuberPowerLaw(dated.slice(0, i), terms, asOf);
    const te = dated[i]!;
    const pr = predictLog(f, te);
    const ac = Math.log(te.mcap_usd!);
    wfErrs.push(ac - pr);
    wfAbs.push(Math.abs(ac - pr));
    wfPreds.push(pr);
    wfAct.push(ac);
    if (ac >= pr + f.q25 && ac <= pr + f.q75) wfIn50++;
    if (ac >= pr + f.q10 && ac <= pr + f.q90) wfIn80++;
  }
  const walk_fwd = {
    n: wfErrs.length,
    min_train: minTrain,
    cutoff: dated[minTrain]?.listed_at ?? '',
    med_mult_err: r2(Math.exp(quantile(wfAbs, 0.5))),
    log_rmse: r3(Math.sqrt(wfErrs.reduce((s, e) => s + e * e, 0) / wfErrs.length)),
    spearman: r3(spearman(wfPreds, wfAct)),
    iqr_cov_pct: r2((100 * wfIn50) / wfErrs.length),
    p10_90_cov_pct: r2((100 * wfIn80) / wfErrs.length),
  };

  // 3. Naive linear baseline
  const nAbs: number[] = [], nWfAbs: number[] = [];
  for (let i = 0; i < cleanLive.length; i++) {
    const tr = cleanLive.filter((_, j) => j !== i);
    const medR = quantile(tr.map((p) => Math.log(p.mcap_usd! / p.tvl_usd)), 0.5);
    nAbs.push(Math.abs(Math.log(cleanLive[i]!.mcap_usd!) - (Math.log(cleanLive[i]!.tvl_usd) + medR)));
  }
  for (let i = minTrain; i < dated.length; i++) {
    const medR = quantile(dated.slice(0, i).map((p) => Math.log(p.mcap_usd! / p.tvl_usd)), 0.5);
    nWfAbs.push(Math.abs(Math.log(dated[i]!.mcap_usd!) - (Math.log(dated[i]!.tvl_usd) + medR)));
  }
  const naive = {
    med_mult_err: r2(Math.exp(quantile(nAbs, 0.5))),
    wf_med_err: r2(Math.exp(quantile(nWfAbs, 0.5))),
  };

  // 4. Deterministic Bootstrap SE on beta (120 replicates)
  const rng = mulberry32(20261114);
  const betas: number[] = [];
  for (let b = 0; b < 120; b++) {
    const sample: Protocol[] = [];
    for (let i = 0; i < cleanLive.length; i++) sample.push(cleanLive[Math.floor(rng() * cleanLive.length)]!);
    betas.push(fitHuberPowerLaw(sample, NO_TERMS, asOf).beta);
  }
  const meanB = betas.reduce((s, v) => s + v, 0) / betas.length;
  const beta_se = r3(Math.sqrt(betas.reduce((s, v) => s + (v - meanB) ** 2, 0) / betas.length));
  const sign_hold_pct = r2((100 * betas.filter((b) => b > 0).length) / betas.length);

  // 5. Negative Control (shuffled mcap placebo test)
  const mcaps = cleanLive.map((p) => p.mcap_usd!);
  for (let i = mcaps.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [mcaps[i], mcaps[j]] = [mcaps[j]!, mcaps[i]!];
  }
  const shuffled = cleanLive.map((p, i) => ({ ...p, mcap_usd: mcaps[i]! }));
  const shAbs: number[] = [];
  for (let i = 0; i < shuffled.length; i++) {
    const f = fitHuberPowerLaw(shuffled.filter((_, j) => j !== i), terms, asOf);
    shAbs.push(Math.abs(Math.log(shuffled[i]!.mcap_usd!) - predictLog(f, shuffled[i]!)));
  }
  const placebo_med_err = r2(Math.exp(quantile(shAbs, 0.5)));

  return { terms, loo, walk_fwd, naive, beta_se, sign_hold_pct, placebo_med_err, ablation, loo_q25: looQ25, loo_q75: looQ75 };
}

/** Conditional launch valuation ("If it launches") + conformal P25-P75 band. */
export function launchValue(p: Protocol, fit: FitParams, asOf: string, q25: number, q75: number) {
  const catInfo = fit.catEff.get(p.category ?? 'Other');
  const catMult = catInfo?.mult ?? 1;
  const base = Math.exp(fit.alpha + fit.beta * Math.log(p.tvl_usd));
  const T = fit.terms;
  const g = T.g ? growthFactor(p.change_7d) : 1;
  const mo = tokenlessMonths(p, asOf);
  const t = T.age ? tokenlessFactor(mo) : 1;
  const c = T.chains ? chainFactor(p.chains.length) : 1;
  const lv = Math.max(1, Math.round(base * catMult * g * t * c));
  const lv25 = Math.max(1, Math.round(lv * Math.exp(q25)));
  const lv75 = Math.max(lv, Math.round(lv * Math.exp(q75)));
  return { lv, lv25, lv75, base: Math.round(base), catMult, catN: catInfo?.n ?? 0, g, mo, t, c };
}

// ---- farm plans & economics --------------------------------------------------------------------

const L2 = new Set([
  'Arbitrum', 'Base', 'Optimism', 'Linea', 'Scroll', 'zkSync Era', 'Blast', 'Mantle',
  'Unichain', 'Katana', 'Ink', 'Starknet', 'Polygon zkEVM', 'Mode', 'Taiko', 'Sonic',
  'Polygon', 'Hemi', 'Plasma', 'BOB', 'Berachain', 'Hyperliquid L1', 'Monad', 'Solana', 'Sui', 'Aptos',
]);

function gasOf(chain: string): { label: string; tx: number } {
  if (chain === 'Ethereum') return { label: 'Ethereum', tx: 6.0 };
  if (chain === 'Bitcoin') return { label: 'Bitcoin', tx: 4.0 };
  if (L2.has(chain)) return { label: chain, tx: 0.1 };
  return { label: chain, tx: 0.25 };
}

function homeChain(chains: string[]): string {
  if (chains.length === 0) return 'Ethereum';
  return [...chains].sort((a, b) => gasOf(a).tx - gasOf(b).tx || a.localeCompare(b))[0]!;
}

const usd = (x: number) =>
  x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(x < 10 ? 2 : 0)}`;

type Kind = 'lend' | 'dex' | 'vault' | 'perp' | 'rwa' | 'chain' | 'bridge' | 'stake' | 'other';

function kindOf(category: string | null): Kind {
  const c = (category ?? '').toLowerCase();
  if (/lending|cdp|collateral|credit/.test(c)) return 'lend';
  if (/dex|liquidity manager/.test(c)) return 'dex';
  if (/derivative|perp|options|prediction|basis|interest rate/.test(c)) return 'perp';
  if (/rwa|stablecoin|payments|card/.test(c)) return 'rwa';
  if (/curator|allocator|yield|farm|vault|index|insurance|cedefi/.test(c)) return 'vault';
  if (c === 'chain') return 'chain';
  if (/bridge/.test(c)) return 'bridge';
  if (/staking|restak|btc/.test(c)) return 'stake';
  return 'other';
}

const KIND_SPEC: Record<Kind, { tag: string; txs: number; hrs: number; slip: number; act: string; why: string }> = {
  lend: { tag: 'Lend/Borrow', txs: 6, hrs: 2.2, slip: 0.0005, act: 'Supply USDC and borrow 30% back against the deposit (HF > 2.2)', why: 'both supply and borrow sides accrue points' },
  dex: { tag: 'Conc. LP', txs: 8, hrs: 3.2, slip: 0.0015, act: 'Provide concentrated liquidity (+/-5% range) on the deepest stable/ETH pool', why: 'in-range liquidity days and fee share drive multipliers' },
  vault: { tag: 'Curated Vault', txs: 4, hrs: 1.5, slip: 0.0004, act: 'Deposit USDC into the deepest curated vault and hold uninterrupted', why: 'curated vaults score balance x consecutive days held' },
  perp: { tag: 'Hedged Perp/LP', txs: 10, hrs: 3.8, slip: 0.0018, act: 'Deposit into the LP vault or run a <=2x delta-neutral hedged position', why: 'trading volume and LP duration are primary point drivers' },
  rwa: { tag: 'RWA Mint/Hold', txs: 4, hrs: 1.5, slip: 0.0006, act: 'Mint or acquire the yield-bearing RWA receipt token and hold in wallet', why: 'time-weighted holding balance is standard; check KYC first' },
  chain: { tag: 'Bridge + 4 Apps', txs: 10, hrs: 3.5, slip: 0.0015, act: 'Bridge funds onto the network and interact with 3-5 native apps weekly', why: 'chain drops weight distinct active weeks and contracts' },
  bridge: { tag: '2-Route Bridge', txs: 8, hrs: 2.5, slip: 0.0012, act: 'Bridge capital across two distinct routes on a weekly cadence', why: 'bridges score cumulative volume and distinct weeks' },
  stake: { tag: 'Stake + Hold', txs: 4, hrs: 1.5, slip: 0.0005, act: 'Stake the base asset and retain the liquid receipt token without churning', why: 'staked balance x days is counted; check unbonding queue' },
  other: { tag: 'Weekly Core', txs: 6, hrs: 2.0, slip: 0.001, act: 'Execute core protocol actions weekly with a consistent non-dust balance', why: 'multi-week retention is safest when rules are unpublished' },
};

const KIND_RISK: Record<Kind, (cap: number) => string> = {
  lend: () => 'Borrow no more than 30% of the deposit and set a liquidation alert at health factor 1.6; if it fires, repay 10% of the loan rather than adding collateral',
  dex: () => 'Re-centre the range only after price has sat outside it for 48h, at most 3 times over the horizon; out-of-range days earn no fees or points',
  vault: () => "Read the curator's market list and withdrawal queue first; pick a vault with no single market above 40% of assets and redemption inside 7 days",
  perp: (cap) => `Prefer the LP-vault leg; a <=2x hedge on half the deposit at 10% APR funding adds about $${((cap / 2) * 0.1 * (PARAMS.horizon_weeks / 52)).toFixed(0)} over the horizon, which the economics below leave out`,
  rwa: () => 'Clear issuer KYC before funding (often 1-3 business days) and note the minimum subscription and redemption notice period',
  chain: () => 'Spread activity across distinct weeks (3-5 apps a week beats one busy day) and test the bridge-out route with $20 before moving size',
  bridge: () => 'Test each route with $20 before moving size, and never leave funds mid-bridge over a weekend',
  stake: () => 'Check the unbonding period and slashing history first; hold the liquid receipt rather than unstaking early, which forfeits accrued points',
  other: () => 'Read the points or terms page for anti-sybil rules: one wallet, steady balance, no wash activity',
};

/** Default deposit: 0.02% of TVL rounded to $500, clamped to $2.5k-$50k (the dashboard's default sizing). */
export function depositFor(tvl: number): number {
  return Math.min(PARAMS.cap_max, Math.max(PARAMS.cap_min, Math.round((tvl * PARAMS.cap_tvl_share) / 500) * 500));
}

/** Same rule as the dashboard's evalFarm: FARM needs >= $10/h and break-even odds under the model's odds. */
function verdictOf(netHr: number, beP: number, odds: number, net: number): string {
  if (netHr >= 10 && beP <= odds * 100) return 'FARM';
  return net > 0 || beP <= 75 ? 'THIN, farm only if already active there' : 'SKIP at this size';
}

export function farmPlan(p: Protocol, lv: number, months: number, odds: number) {
  const home = homeChain(p.chains);
  const gas = gasOf(home);
  const kind = kindOf(p.category);
  const spec = KIND_SPEC[kind];
  const weeks = PARAMS.horizon_weeks;
  const days = weeks * 7;
  const perK = Math.round(((lv * odds * PARAMS.airdrop_share) / p.tvl_usd) * 1000);

  const cap = depositFor(p.tvl_usd);
  const capTxt = `$${cap.toLocaleString('en-US')}`;
  const gasUsd = r2(spec.txs * gas.tx);
  const slipUsd = r2(cap * spec.slip);
  const oppUsd = r2(cap * PARAMS.opp_rate_apy * (days / 365));
  const totalCost = r2(gasUsd + slipUsd + oppUsd);
  const grossIfLaunch = r2(((lv * PARAMS.airdrop_share) / p.tvl_usd) * cap);
  const expSlice = r2(grossIfLaunch * odds);
  const net = r2(expSlice - totalCost);
  const beP = grossIfLaunch > 0 ? Math.min(999, r2((totalCost / grossIfLaunch) * 100)) : 999;

  const multi = p.chains.length > 1 ? ` (cheapest of ${p.chains.length} chains)` : '';
  const fees = (n: number) => (n * gas.tx < 1 ? `$${(n * gas.tx).toFixed(2)} gas` : `~$${(n * gas.tx).toFixed(0)} gas`);

  const d7 = p.change_7d;
  const d7Txt = d7 === null ? 'n/a' : `${d7 >= 0 ? '+' : ''}${d7.toFixed(1)}%`;
  const timing =
    d7 === null
      ? `No 7d change is reported for ${p.name}: deposit half now and the other half after one weekly TVL reading shows it is not draining`
      : d7 <= -10
        ? `${p.name}'s TVL moved ${d7Txt} in 7d (outflows): deposit half now, the second half in week 2 only if TVL holds above ${usd(p.tvl_usd * 0.9)}`
        : d7 >= 10
          ? `${p.name}'s TVL grew ${d7Txt} in 7d: deposit full size now, since every week of delay lets new deposits dilute a pro-rata points share`
          : `${p.name}'s TVL is steady (${d7Txt} in 7d): deposit full size in one go, no reason to stagger`;
  const ageNote =
    months > 30
      ? `; ${months.toFixed(0)} months with no token recorded is a long gap, so confirm a points or rewards page exists before committing`
      : months < 6
        ? `; only ${months.toFixed(0)} months tracked, so points rules may still change, re-read them in week 2`
        : `; ${months.toFixed(0)} months with no token recorded sits in the typical pre-launch window`;
  const entryMin = Math.round(spec.hrs * 20);
  const totalMin = 15 + 5 + entryMin + 10 + weeks * 5 + 20;
  const hrs = r2(totalMin / 60);
  const netHr = r2(net / hrs);

  const plan: Step[] = [
    {
      text: `Fund a dedicated wallet on ${gas.label}${multi} with ${capTxt} ${kind === 'stake' ? 'worth of the base asset it stakes' : 'USDC'} (0.02% of its ${usd(p.tvl_usd)} TVL, kept within $2.5k-$50k so the slice is neither dust nor whale-sized) plus a gas buffer; confirm contract addresses in ${p.name}'s official docs.`,
      cost: `${capTxt} capital + ${fees(1)}`,
      time: '15 min',
    },
    {
      text: `${timing}${ageNote}.`,
      cost: '$0',
      time: '5 min',
    },
    {
      text: `${spec.act} on ${p.name}: ${spec.why}.`,
      cost: `${fees(spec.txs - 3)} + $${slipUsd.toFixed(2)} slippage`,
      time: `${entryMin} min`,
    },
    {
      text: `${KIND_RISK[kind](cap)}.`,
      cost: '$0 (alerts and reading)',
      time: '10 min once',
    },
    {
      text: `Hold ${weeks} weeks with one week-4 top-up and a 5-minute Monday check of TVL and points; exit early if TVL falls >30% below ${usd(p.tvl_usd)} or the 7d change stays negative 3 weeks running. ${capTxt} is ${((cap / p.tvl_usd) * 100).toPrecision(2)}% of TVL; parking it costs $${oppUsd.toFixed(2)} at a ${(PARAMS.opp_rate_apy * 100).toFixed(1)}% net T-bill spread.`,
      cost: `$${oppUsd.toFixed(2)} opp + ${fees(1)}`,
      time: `${weeks} wks, ${weeks * 5} min of checks`,
    },
    {
      text: `At week ${weeks}, or on a token announcement, withdraw to the same wallet and keep it untouched until any claim window closes; claims usually go to the farming address.`,
      cost: fees(1),
      time: '20 min',
    },
    {
      text: `Economics (${capTxt}, 7% pool, ${Math.round(odds * 100)}% odds): expected slice $${expSlice.toFixed(0)} ($${grossIfLaunch.toFixed(0)} if launch) minus $${totalCost.toFixed(2)} cost over ${hrs.toFixed(1)}h of your time -> ${netHr >= 0 ? `+$${netHr.toFixed(1)}/h` : `-$${Math.abs(netHr).toFixed(1)}/h`}, BE odds ${beP <= 100 ? `${beP.toFixed(1)}%` : '>100%'}: ${verdictOf(netHr, beP, odds, net)}.`,
      cost: `$${totalCost.toFixed(2)} total`,
      time: `${hrs.toFixed(1)}h total`,
    },
  ];
  return { plan, perK, home: gas.label, act_short: spec.tag, txs: spec.txs, gas_tx: gas.tx, slip: spec.slip, days, hrs };
}

function nearestComps(p: Protocol, cleanLive: Protocol[]): Comp[] {
  const cat = p.category ?? 'Other';
  const same = cleanLive.filter((l) => (l.category ?? 'Other') === cat);
  const pool = same.length >= 3 ? same : cleanLive;
  const logT = Math.log(p.tvl_usd);
  return [...pool]
    .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - logT) - Math.abs(Math.log(b.tvl_usd) - logT) || a.slug.localeCompare(b.slug))
    .slice(0, 3)
    .map((l) => ({ s: l.slug, n: l.name, sym: l.symbol ?? '', tvl: l.tvl_usd, mc: l.mcap_usd!, ratio: r2(l.mcap_usd! / l.tvl_usd) }));
}

// ---- board builder -----------------------------------------------------------------------------

export function buildRadar(s: Snapshot) {
  const allLiveMcap = s.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const cleanLive = allLiveMcap.filter((p) => !derivedProduct(p)).sort((a, b) => a.slug.localeCompare(b.slug));
  const nonDerivedPool = s.protocols.filter((p) => !derivedProduct(p));

  const cv = validateModel(cleanLive, s.as_of);
  const fit = fitHuberPowerLaw(cleanLive, cv.terms, s.as_of);
  const logit = fitLaunchOdds(nonDerivedPool, s.as_of);
  const watch = new Set(s.watchlist);

  let liveOtherCount = 0;
  const excl = { bridge: 0, lst: 0, cex: 0, wrapped_name: 0 };
  const setAside: { s: string; n: string; c: string; tvl: number; why: string }[] = [];
  const rows: RadarRow[] = [];

  for (const p of s.protocols) {
    const onWatch = watch.has(p.slug);
    if (!onWatch && isLive(p)) {
      if (!(p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)) liveOtherCount++;
      continue;
    }
    const reason = exclusionReason(p);
    if (!onWatch && reason !== null) {
      excl[reason as keyof typeof excl]++;
      setAside.push({ s: p.slug, n: p.name, c: p.category ?? 'Other', tvl: p.tvl_usd, why: reason });
      continue;
    }
    const val = launchValue(p, fit, s.as_of, cv.loo_q25, cv.loo_q75);
    const odds = launchOdds(p, logit, s.as_of);
    const v = Math.max(1, Math.round(val.lv * odds));
    const v25 = Math.max(1, Math.round(val.lv25 * odds));
    const v75 = Math.max(v, Math.round(val.lv75 * odds));
    const fp = farmPlan(p, val.lv, val.mo, odds);
    rows.push({
      r: 0, r_lo: 1, r_hi: 1,
      s: p.slug, n: p.name, c: p.category ?? 'Other', ch: p.chains,
      tvl: p.tvl_usd, d7: p.change_7d, mo: val.mo, ld: p.listed_at !== null ? 1 : 0, w: onWatch,
      lv: val.lv, lv25: val.lv25, lv75: val.lv75, odds,
      v, v25, v75, base: val.base, f: [val.catMult, val.g, val.t, val.c], cn: val.catN,
      home: fp.home, act_short: fp.act_short, txs: fp.txs, gas_tx: fp.gas_tx,
      slip: fp.slip, days: fp.days, hrs: fp.hrs, e: fp.perK,
      comps: nearestComps(p, cleanLive), plan: fp.plan,
    });
  }

  rows.sort((a, b) => b.v - a.v || a.s.localeCompare(b.s));
  rows.forEach((row, i) => (row.r = i + 1));

  const vals = rows.map((x) => x.v);
  for (const row of rows) {
    let lo = 1;
    while (lo <= vals.length && vals[lo - 1]! > row.v75) lo++;
    let hi = vals.length;
    while (hi >= 1 && vals[hi - 1]! < row.v25) hi--;
    row.r_lo = Math.min(row.r, Math.max(1, lo));
    row.r_hi = Math.max(row.r, Math.min(vals.length, hi));
  }

  const board: Row[] = rows.map((x) => ({
    slug: x.s,
    name: x.n,
    rank: x.r,
    implied_value_usd: x.v,
    farm_steps: x.plan.map((st) => `${st.text} [cost: ${st.cost}; time: ${st.time}]`),
  }));

  const liveTop = [...cleanLive]
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || a.slug.localeCompare(b.slug))
    .slice(0, 40)
    .map((p) => ({
      s: p.slug, n: p.name, c: p.category ?? 'Other', sym: p.symbol ?? '',
      tvl: p.tvl_usd, mc: p.mcap_usd!, pred: Math.round(Math.exp(predictLog(fit, p))),
    }));

  const cats = [...fit.catEff]
    .map(([c, x]) => ({ c, m: x.mult, raw: r3(Math.exp(x.rawMed)), n: x.n }))
    .sort((a, b) => b.m - a.m || a.c.localeCompare(b.c));

  const scatter_live = cleanLive.map((p) => [r3(Math.log10(p.tvl_usd)), r3(Math.log10(p.mcap_usd!)), p.name, p.symbol ?? '']);
  const scatter_pre = rows.slice(0, 24).map((x) => [r3(Math.log10(x.tvl)), r3(Math.log10(x.lv)), x.n, x.w ? 1 : 0]);

  const rankedWatch = rows.filter((x) => x.w).length;
  const excludedTotal = excl.bridge + excl.lst + excl.cex + excl.wrapped_name;
  const accounting = {
    total: s.protocols.length,
    live_clean: cleanLive.length,
    live_mcap: allLiveMcap.length,
    live_other: liveOtherCount,
    ranked_watch: rankedWatch,
    ranked_discovery: rows.length - rankedWatch,
    excluded_derived: excludedTotal,
    excluded_detail: excl,
  };

  const verify = {
    checksum: boardChecksum(board),
    rows: board.length,
    watchlist_covered: rankedWatch,
    watchlist_total: s.watchlist.length,
    live_leakage: rows.filter((x) => {
      const orig = s.protocols.find((p) => p.slug === x.s);
      return orig ? isLive(orig) : false;
    }).length,
    monotonic: board.every((r, i) => i === 0 || r.implied_value_usd <= board[i - 1]!.implied_value_usd),
  };

  setAside.sort((a, b) => b.tvl - a.tvl || a.s.localeCompare(b.s));
  const ageBuckets = [
    { label: '< 6 mo', lo: 0, hi: 6 },
    { label: '6–18 mo', lo: 6, hi: 18 },
    { label: '18–36 mo', lo: 18, hi: 36 },
    { label: '36+ mo', lo: 36, hi: 999 },
  ].map((bk) => {
    const sub = nonDerivedPool.filter((p) => { const m = tokenlessMonths(p, s.as_of); return m >= bk.lo && m < bk.hi; });
    const tok = sub.filter(isLive).length;
    return { label: bk.label, n: sub.length, tok, rate_pct: sub.length ? r2((100 * tok) / sub.length) : 0 };
  });

  // Everything dashboard/model.js needs to recompute each row's implied value from its own TVL, 7d change and age.
  const recipe = {
    alpha: fit.alpha,
    beta: fit.beta,
    cat_mult: Object.fromEntries([...fit.catEff].map(([c, x]) => [c, x.mult])),
    cat_logit: Object.fromEntries(logit.catLogit),
    base_logit: logit.baseLogit,
    w: logit.w,
    terms: cv.terms,
    growth: [PARAMS.growth_lo, PARAMS.growth_hi, PARAMS.growth_exp],
    chain_exp: PARAMS.chain_exp,
    ramp_months: PARAMS.ramp_months,
  };

  const radar = {
    recipe,
    as_of: s.as_of,
    source: s.source,
    floor: s.floor_usd,
    params: PARAMS,
    fit: {
      alpha: r3(fit.alpha),
      beta: r3(fit.beta),
      beta_se: cv.beta_se,
      sign_hold_pct: cv.sign_hold_pct,
      q25_mult: r2(Math.exp(cv.loo_q25)),
      q75_mult: r2(Math.exp(cv.loo_q75)),
      n_live: fit.n_live,
    },
    logit: {
      w: logit.w,
      brier: logit.brier,
      base_brier: logit.base_brier,
      skill_pct: logit.skill_pct,
      n: logit.n,
      base_rate: logit.base_rate,
      ladder: logit.ladder,
    },
    cv: { loo: cv.loo, walk_fwd: cv.walk_fwd, naive: cv.naive, placebo_med_err: cv.placebo_med_err, ablation: cv.ablation, age_buckets: ageBuckets },
    accounting,
    verify,
    cats,
    scatter_live,
    scatter_pre,
    rows,
    live: liveTop,
    set_aside: setAside,
  };

  return { board, radar };
}

/** The gate's own checks, run before anything is written. */
export function boardIssue(board: Row[], s: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `${board.length} rows, need 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = s.watchlist.filter((w) => !slugs.has(w));
  if (missing.length) return `watchlist not covered: ${missing.join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank ${r.rank} at ${i}`;
    if (i && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `value rises at rank ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) return `bad value at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `steps count at ${r.slug}`;
    for (const st of r.farm_steps) if (st.trim().length < 20 || st.trim().length > 600) return `step length at ${r.slug}`;
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'all values equal';
  return null;
}

export const dataScript = (radar: unknown) => `window.RADAR=${JSON.stringify(radar)};\n`;
