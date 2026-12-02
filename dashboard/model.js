// The value model, run again in the browser. lib/model.ts writes board.json; this file recomputes every
// row's implied value from the row's own snapshot figures (TVL, 7-day change, months with no token
// recorded, category, chains) and the fitted coefficients in RADAR.recipe. No name is looked up.
//   implied value = launchValue (what the token is worth if it launches) x launchOdds (chance it launches)
(function () {
  'use strict';
  var clamp = function (x, lo, hi) { return Math.min(hi, Math.max(lo, x)); };
  var r3 = function (x) { return Math.round(x * 1000) / 1000; };

  /** 7d TVL change, clamped to [-50%, +100%], damped by a 0.35 power: momentum counts, a spike does not dominate. */
  function growthFactor(d7, M) {
    var g = clamp(d7 === null ? 0 : d7, M.growth[0], M.growth[1]);
    return r3(Math.pow(1 + g / 100, M.growth[2]));
  }

  /** Months running with no token recorded: rises to 1.15x at 18 months, then decays 0.6%/month to a 0.85x floor. */
  function tokenlessFactor(mo, M) {
    if (mo <= M.ramp_months) return r3(0.78 + (0.37 * mo) / M.ramp_months);
    return r3(Math.max(0.85, 1.15 - (mo - M.ramp_months) * 0.006));
  }

  /** Chain count, relative to one chain: (1 + chains)^0.15 / 2^0.15. */
  function chainFactor(n, M) { return r3(Math.pow(1 + Math.max(1, n), M.chain_exp) / Math.pow(2, M.chain_exp)); }

  /** The factors of launchValue; a term dropped by the held-out stepwise test (M.terms) is 1. */
  function factors(r, M) {
    var T = M.terms;
    return {
      cat: T.cat && M.cat_mult[r.c] !== undefined ? M.cat_mult[r.c] : 1,
      g: T.g ? growthFactor(r.d7, M) : 1,
      age: T.age ? tokenlessFactor(r.mo, M) : 1,
      chains: T.chains ? chainFactor(r.ch.length, M) : 1
    };
  }

  /** If it launches: exp(alpha + beta ln TVL), the live-token fit, x every kept factor. */
  function launchValue(r, M) {
    var f = factors(r, M);
    return Math.max(1, Math.round(Math.exp(M.alpha + M.beta * Math.log(r.tvl)) * f.cat * f.g * f.age * f.chains));
  }

  /** Logistic odds that a protocol like this carries a token, fitted on every non-derived protocol in the snapshot. */
  function launchOdds(r, M) {
    var cl = M.cat_logit[r.c] !== undefined ? M.cat_logit[r.c] : M.base_logit;
    var x = [1, Math.log(r.tvl) - 18, Math.log(1 + r.mo) - 2.5, Math.log(1 + Math.max(1, r.ch.length)) - 1, cl, r.ld,
      clamp(r.d7 === null ? 0 : r.d7, -50, 100) / 100];
    var z = 0;
    for (var i = 0; i < 7; i++) z += x[i] * M.w[i];
    return r3(clamp(1 / (1 + Math.exp(-clamp(z, -20, 20))), 0.08, 0.92));
  }

  function impliedValue(r, M) { return Math.max(1, Math.round(launchValue(r, M) * launchOdds(r, M))); }

  /** How many board rows this file reproduces exactly, and the first that does not. */
  function audit(R) {
    var ok = 0, bad = null;
    R.rows.forEach(function (r) {
      if (impliedValue(r, R.recipe) === r.v) ok++; else if (!bad) bad = r.s;
    });
    return { ok: ok, n: R.rows.length, bad: bad };
  }

  window.RadarModel = { growthFactor: growthFactor, tokenlessFactor: tokenlessFactor, chainFactor: chainFactor, factors: factors, launchValue: launchValue, launchOdds: launchOdds, impliedValue: impliedValue, audit: audit };
})();
