// Token radar model: snapshot in, ranked board of pre-token protocols out.
//
// implied_value = tvl x categoryMultiple x growthFactor x tokenlessFactor
//
//   categoryMultiple  market cap / TVL of the snapshot's own live-token protocols in the same category,
//                     the median in log space, shrunk toward the all-category median by SHRINK
//                     pseudo-samples, clamped to [MULT_MIN, MULT_MAX]. Learned from the snapshot, never
//                     a list of names.
//   growthFactor      (1 + clamp(change_7d, -50, 100) / 100) ^ GROWTH_EXP; null change counts as 0.
//   tokenlessFactor   months tracked with no token recorded: ramps 0.70 -> 1.20 over the first 18
//                     months (a launch window opening), then fades 1 % a month to a 0.80 floor
//                     (a long tokenless run makes a launch less likely). Unknown listing = 12 months.
//
// Protocols that record a token (mcap, gecko id or symbol) are kept apart as the "live" benchmark set;
// they never enter the ranked board. Below the floor the board applies the watchlist's own exclusion
// rule (bridges, liquid staking, CEX, wrapped/staked names, version markers, exchange-branded products):
// those are products of a token that already trades, or have nothing on-chain to farm.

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
  shrink: 4,
  mult_min: 0.05,
  mult_max: 3,
  growth_lo: -50,
  growth_hi: 100,
  growth_exp: 0.5,
  ramp_months: 18,
  unknown_months: 12,
  airdrop_share: 0.07,
  skip_categories: ['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC'],
};

export interface Step {
  text: string;
  cost: string;
  time: string;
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
  s: string;
  n: string;
  c: string;
  ch: string[];
  tvl: number;
  d7: number | null;
  mo: number;
  w: boolean;
  v: number;
  f: [number, number, number];
  e: number;
  plan: Step[];
}

const DAY = 86_400_000;
const isLive = (p: Protocol) => p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
const DERIVED = /\b(wrapped|staked|staking)\b|\s(v\d+|\d+\.0)$|^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;
export const derivedProduct = (p: Protocol) => PARAMS.skip_categories.includes(p.category ?? '') || DERIVED.test(p.name);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Snapshot;
  if (!Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) throw new Error('snapshot lacks protocols or watchlist');
  return s;
}

function logMedian(xs: number[]): number {
  const ls = xs.map(Math.log).sort((a, b) => a - b);
  const m = ls.length >> 1;
  return ls.length % 2 ? ls[m]! : (ls[m - 1]! + ls[m]!) / 2;
}

/** Category multiples learned from the live-token protocols of the same snapshot. */
export function categoryMultiples(protocols: Protocol[]) {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const r = p.mcap_usd / p.tvl_usd;
    all.push(r);
    const k = p.category ?? 'Other';
    ratios.set(k, [...(ratios.get(k) ?? []), r]);
  }
  const global = logMedian(all);
  const table = new Map<string, { mult: number; n: number }>();
  for (const [k, rs] of ratios) {
    const blended = (rs.length * logMedian(rs) + PARAMS.shrink * global) / (rs.length + PARAMS.shrink);
    table.set(k, { mult: round3(clamp(Math.exp(blended), PARAMS.mult_min, PARAMS.mult_max)), n: rs.length });
  }
  return { global: round3(clamp(Math.exp(global), PARAMS.mult_min, PARAMS.mult_max)), table, n_live: all.length };
}

export function tokenlessMonths(p: Protocol, asOf: string): number {
  if (p.listed_at === null) return PARAMS.unknown_months;
  return Math.max(0, Math.round(((Date.parse(asOf) - Date.parse(p.listed_at)) / DAY / 30.44) * 10) / 10);
}

export function tokenlessFactor(months: number): number {
  if (months <= PARAMS.ramp_months) return round3(0.7 + (0.5 * months) / PARAMS.ramp_months);
  return round3(Math.max(0.8, 1.2 - (months - PARAMS.ramp_months) * 0.01));
}

export function growthFactor(change: number | null): number {
  const g = clamp(change ?? 0, PARAMS.growth_lo, PARAMS.growth_hi);
  return round3((1 + g / 100) ** PARAMS.growth_exp);
}

// ---- farm plans --------------------------------------------------------------------------------

const L2 = new Set(['Arbitrum', 'Base', 'Optimism', 'Linea', 'Scroll', 'zkSync Era', 'Blast', 'Mantle', 'Unichain', 'Katana', 'Ink', 'Starknet', 'Polygon zkEVM', 'Mode', 'Taiko', 'Sonic', 'Polygon', 'Hemi', 'Plasma']);

function gasOf(chain: string): { label: string; tx: number } {
  if (chain === 'Ethereum') return { label: 'Ethereum mainnet', tx: 6 };
  if (chain === 'Bitcoin') return { label: 'Bitcoin', tx: 4 };
  if (L2.has(chain)) return { label: chain, tx: 0.1 };
  return { label: chain, tx: 0.2 };
}

/** Cheapest listed chain to farm on: lowest gas, Ethereum only if alone. */
function homeChain(chains: string[]): string {
  if (chains.length === 0) return 'Ethereum';
  return [...chains].sort((a, b) => gasOf(a).tx - gasOf(b).tx || a.localeCompare(b))[0]!;
}

const usd = (x: number) =>
  x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `$${Math.round(x / 1e3)}k` : `$${x.toFixed(2)}`;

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

const ACTION: Record<Kind, [string, string]> = {
  lend: ['Supply a stablecoin and borrow 30 % of it back against the deposit', 'both supply and borrow sides usually earn points; keep health factor above 2.0'],
  dex: ['Add a concentrated position on the deepest stable or ETH pair, range +/-5 %', 'swap volume and in-range liquidity are what point programs count'],
  vault: ['Deposit USDC into the protocol’s largest vault and leave it untouched', 'curated vaults usually score by deposit size x days held'],
  perp: ['Open a delta-neutral position: deposit margin, take a small hedged trade or deposit into the LP/vault side', 'trading volume and LP days are the usual point drivers; keep leverage at or under 2x'],
  rwa: ['Mint or buy the protocol’s yield-bearing asset and hold it in the wallet', 'holding balance x days is the common criterion; KYC may be required for primary mint'],
  chain: ['Bridge to the chain and use 3 to 5 of its native apps (swap, lend, LP)', 'chain drops weight distinct days active, distinct contracts and bridged value'],
  bridge: ['Bridge the same value out and back across two routes, then repeat weekly', 'bridges score volume, number of distinct weeks and distinct chains'],
  stake: ['Stake the base asset through the protocol and hold the receipt token', 'staked amount x time is usually counted; read the unbonding period first'],
  other: ['Use the core product with a small balance at least once a week', 'repeat use over many weeks is the safest criterion when none is published'],
};

export function farmPlan(p: Protocol, implied: number, months: number): { plan: Step[]; perK: number } {
  const home = homeChain(p.chains);
  const gas = gasOf(home);
  const kind = kindOf(p.category);
  const [act, why] = ACTION[kind];
  const ticket = p.tvl_usd >= 5e8 ? 5000 : p.tvl_usd >= 5e7 ? 2000 : 1000;
  const perK = Math.round(((implied * PARAMS.airdrop_share) / p.tvl_usd) * 1000);
  const txs = kind === 'lend' || kind === 'dex' ? 3 : 2;
  const fees = (t: number) => (t * gas.tx < 1 ? `under $1 gas` : `about ${usd(t * gas.tx)} gas`);
  const others = p.chains.length > 1 ? ` (${p.chains.length} chains listed; ${gas.label} is the cheapest to farm on)` : '';
  const plan: Step[] = [
    {
      text: `Fund a fresh wallet on ${gas.label}${others} with ${usd(ticket)} in USDC or the chain's base asset plus gas money; check the official app address from the protocol's own docs.`,
      cost: `${usd(ticket)} capital + ${fees(2)}`,
      time: '15 min',
    },
    {
      text: `${act} on ${p.name}: ${why}.`,
      cost: fees(txs),
      time: '20 min',
    },
    {
      text: `Hold the position for at least 8 weeks and top it up once after week 4; ${usd(ticket)} is ${((ticket / p.tvl_usd) * 100).toPrecision(2)} % of today's ${usd(p.tvl_usd)} TVL.`,
      cost: `opportunity cost of ${usd(ticket)}; ${fees(1)} per top-up`,
      time: '8+ weeks, 5 min/week',
    },
    {
      text: `Track points or a public leaderboard weekly; exit if TVL falls 30 % below ${usd(p.tvl_usd)} or the 7-day change stays negative for 3 weeks (now ${p.change_7d === null ? 'not reported' : `${p.change_7d.toFixed(1)} %`}).`,
      cost: 'free',
      time: '5 min/week',
    },
    {
      text: `Expected value check: if a ${Math.round(PARAMS.airdrop_share * 100)} % community drop priced at the ${usd(implied)} implied value went pro-rata to TVL, each $1,000 held earns about ${usd(perK)}. ${months < 6 ? 'Tracked under 6 months: early, so the per-$1k share is likely higher.' : months > 30 ? 'Tracked over 2.5 years with no token recorded: treat the drop as uncertain and size down.' : 'Inside the usual 6 to 30 month launch window.'}`,
      cost: 'free',
      time: '2 min',
    },
  ];
  return { plan, perK };
}

// ---- board -------------------------------------------------------------------------------------

export function buildRadar(s: Snapshot) {
  const mult = categoryMultiples(s.protocols);
  const watch = new Set(s.watchlist);
  const rows: RadarRow[] = [];
  for (const p of s.protocols) {
    const onWatch = watch.has(p.slug);
    if (!onWatch && (isLive(p) || derivedProduct(p))) continue;
    const m = mult.table.get(p.category ?? 'Other')?.mult ?? mult.global;
    const g = growthFactor(p.change_7d);
    const mo = tokenlessMonths(p, s.as_of);
    const t = tokenlessFactor(mo);
    const v = Math.max(1, Math.round(p.tvl_usd * m * g * t));
    const { plan, perK } = farmPlan(p, v, mo);
    rows.push({ r: 0, s: p.slug, n: p.name, c: p.category ?? 'Other', ch: p.chains, tvl: p.tvl_usd, d7: p.change_7d, mo, w: onWatch, v, f: [m, g, t], e: perK, plan });
  }
  rows.sort((a, b) => b.v - a.v || a.s.localeCompare(b.s));
  rows.forEach((row, i) => (row.r = i + 1));
  const board: Row[] = rows.map((x) => ({
    slug: x.s,
    name: x.n,
    rank: x.r,
    implied_value_usd: x.v,
    farm_steps: x.plan.map((st) => `${st.text} [cost: ${st.cost}; time: ${st.time}]`),
  }));
  const live = s.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || a.slug.localeCompare(b.slug))
    .slice(0, 30)
    .map((p) => ({ s: p.slug, n: p.name, c: p.category ?? 'Other', sym: p.symbol, tvl: p.tvl_usd, mc: p.mcap_usd! }));
  const cats = [...mult.table].map(([c, x]) => ({ c, m: x.mult, n: x.n })).sort((a, b) => a.c.localeCompare(b.c));
  const radar = { as_of: s.as_of, source: s.source, floor: s.floor_usd, params: PARAMS, global_mult: mult.global, n_live: mult.n_live, cats, rows, live };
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
