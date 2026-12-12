// Exit Lab engine (new in December 2026, for the Long Tail hackathon): replays an exit plan on the real 1-minute
// history of pump.fun coins after they graduated to PumpSwap, dead ones included. Pure functions: no DOM, no
// network, so the same numbers come out in the browser and in tests/lab.test.mjs.
//
// Assumptions, all shown on the page next to the results:
// - Entry: the open of the first 1-minute candle at least `delayMin` minutes after the pool was created, made worse
//   by `slipPct`. Frenzy's fee (`feePct`) and the network fee (`netSol`) come out of every buy and sell.
// - Levels are % moves from your entry price, as in Frenzy's exit strategy: a take profit sells `amt`% of what you
//   still hold when a candle's high reaches it; a stop loss sells `amt`% when a candle's low reaches it.
// - If one candle touches both a stop and a take profit, the stop is assumed to fill first (the worse case).
// - A candle that opens past a level fills at its open, not at the level (gaps are not free). A stop in a candle that
//   closes below it fills at that close: in a rug the price falls through your level faster than an order can fill.
// - Whatever is still held when the history window ends is sold at the last close ("time" exit).
// - A coin counts as dead when its last price in the window is 90% or more below your entry.
// - Data cleaning, so a bad print can't make a plan look good:
//   * candles with no real volume are skipped (none, or under 0.5% of the pool's median candle: dust trades that can
//     print any price);
//   * a jump of more than 4x from the last good close that comes back within 5 candles is a bad print, so those
//     candles are skipped; a bad opening price is replaced by the last good close;
//   * a jump up of more than 4x at the very end of the history, with nothing after it to confirm it, can't be
//     checked, so the coin is left out as "broken data" when that jump falls inside the test;
//   * a candle's high is capped at 2x its open/close (a one-candle spike in a thin pool isn't a price you could have
//     sold at). Lows are not capped: a real dump fills a stop badly too.
export const SPIKE_CAP = 2, DUST_SHARE = 0.005, JUMP = 4, REVERT_BARS = 5;

// returns { rows: [[t, o, h, l, c], ...] sorted, cut: time of an unconfirmed jump up at the end, or null }
export function cleanBars(bars) {
  const valid = (Array.isArray(bars) ? bars : []).filter(b => Array.isArray(b) && b.length >= 5 && b.slice(0, 5).every(Number.isFinite) && b[1] > 0 && b[2] > 0 && b[3] > 0 && b[4] > 0);
  const vols = valid.map(b => +b[5]).filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const dust = vols.length ? vols[vols.length >> 1] * DUST_SHARE : 0;
  const rows = valid.filter(b => !(b.length > 5 && Number.isFinite(+b[5]) && (+b[5] <= 0 || +b[5] < dust)))
    .map(b => b.slice(0, 5)).sort((a, b) => a[0] - b[0]);
  if (!rows.length) return { rows: [], cut: null };
  const first = rows.slice(0, 5).map(b => b[4]).sort((a, b) => a - b);
  let g = first[first.length >> 1], cut = null;
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const [t, o0, h0, l0, c] = rows[i];
    const off = x => x > g * JUMP || x < g / JUMP;
    if (off(c)) {
      let back = -1;
      for (let j = i + 1; j < rows.length && j <= i + REVERT_BARS; j++) if (!off(rows[j][4])) { back = j; break; }
      if (back >= 0) { i = back - 1; continue; }
      if (c > g && rows.length - 1 - i < REVERT_BARS) { cut = t; break; }
    }
    const badOpen = off(o0) && !off(c), o = badOpen ? g : o0;
    const top = Math.max(o, c), bottom = Math.min(o, c);
    // when the open was a bad print, the candle's wicks came from it too: keep only the open-close range
    out.push(badOpen ? [t, o, top, bottom, c] : [t, o, Math.max(top, Math.min(h0, top * SPIKE_CAP)), Math.min(bottom, l0), c]);
    g = c;
  }
  return { rows: out, cut };
}

export const DEFAULTS = Object.freeze({ delayMin: 5, sizeSol: 1, feePct: 1, slipPct: 2, netSol: 0.000105, horizonH: 16 });
export const DEFAULT_PLAN = () => [{ type: "tp", pct: 100, amt: 50 }, { type: "tp", pct: 300, amt: 100 }, { type: "sl", pct: 30, amt: 100 }];

// the same rules as Frenzy's exit strategy editor: up to 6 levels, TPs above 0%, stops between 0% and 100%
export function cleanPlan(list) {
  const out = (Array.isArray(list) ? list : []).map(o => o && typeof o === "object" ? {
    type: o.type === "sl" ? "sl" : "tp", pct: Math.round(+o.pct * 10) / 10, amt: Math.round(+o.amt)
  } : null).filter(o => o && o.pct > 0 && (o.type === "tp" ? o.pct <= 10000 : o.pct < 100) && o.amt >= 1 && o.amt <= 100).slice(0, 6);
  return out.sort((a, b) => a.type !== b.type ? (a.type === "tp" ? -1 : 1) : a.pct - b.pct);
}

// a plan can travel in a link: ?plan=tp100x50,tp300x100,sl30x100 (type, % move from entry, % of the bag to sell)
export function planToParam(p) { return cleanPlan(p).map(o => o.type + o.pct + "x" + o.amt).join(","); }
export function planFromParam(q) {
  if (!q) return null;
  const p = cleanPlan(String(q).split(",").slice(0, 6).map(x => { const m = /^(tp|sl)(\d+(?:\.\d)?)x(\d{1,3})$/.exec(x.trim()); return m && { type: m[1], pct: +m[2], amt: +m[3] }; }).filter(Boolean));
  return p.length ? p : null;
}

const num = (v, d) => (Number.isFinite(+v) ? +v : d);
export function cleanOpts(o) {
  o = o || {};
  return {
    delayMin: Math.min(240, Math.max(0, Math.round(num(o.delayMin, DEFAULTS.delayMin)))),
    sizeSol: Math.min(1000, Math.max(0.01, num(o.sizeSol, DEFAULTS.sizeSol))),
    feePct: Math.min(10, Math.max(0, num(o.feePct, DEFAULTS.feePct))),
    slipPct: Math.min(50, Math.max(0, num(o.slipPct, DEFAULTS.slipPct))),
    netSol: Math.min(0.05, Math.max(0, num(o.netSol, DEFAULTS.netSol))),
    horizonH: Math.min(48, Math.max(1, num(o.horizonH, DEFAULTS.horizonH)))
  };
}

// bars: [[t, open, high, low, close, volume], ...] in seconds, any order; prices in SOL per token
export function simulate(bars, created, plan, opts) {
  const o = cleanOpts(opts), levels = cleanPlan(plan);
  const { rows, cut } = cleanBars(bars);
  const start = created + o.delayMin * 60, end = created + o.horizonH * 3600;
  const i0 = rows.findIndex(b => b[0] >= start);
  if (cut != null && cut >= start && cut <= end) return { status: "baddata" };
  if (i0 < 0 || rows[i0][0] > end) return { status: "nodata" };
  const fee = o.feePct / 100, slip = o.slipPct / 100;
  const rawEntry = rows[i0][1], entryPx = rawEntry * (1 + slip);
  const spend = o.sizeSol - o.netSol;
  let held = spend > 0 ? spend * (1 - fee) / entryPx : 0, proceeds = 0, minLow = rawEntry, peak = rawEntry, last = rows[i0];
  const exits = [], done = levels.map(() => false);
  const sell = (t, px, frac, reason) => {
    const qty = frac >= 1 ? held : held * frac;
    if (!(qty > 0)) return;
    const fill = px * (1 - slip), got = qty * fill * (1 - fee) - o.netSol;
    held -= qty; proceeds += got;
    exits.push({ t, px: fill, frac: Math.min(1, frac), reason, sol: got });
  };
  for (let i = i0; i < rows.length && held > 1e-12; i++) {
    const [t, op, hi, lo, cl] = rows[i];
    if (t > end) break;
    last = rows[i];
    minLow = Math.min(minLow, lo); peak = Math.max(peak, hi);
    // stops first (the worse case when one candle touches both)
    levels.forEach((L, k) => {
      if (done[k] || L.type !== "sl" || held <= 1e-12) return;
      const lvl = entryPx * (1 - L.pct / 100);
      if (lo <= lvl) { done[k] = true; sell(t, Math.min(lvl, op, cl), L.amt / 100, "sl"); }
    });
    levels.forEach((L, k) => {
      if (done[k] || L.type !== "tp" || held <= 1e-12) return;
      const lvl = entryPx * (1 + L.pct / 100);
      if (hi >= lvl) { done[k] = true; sell(t, Math.max(lvl, op), L.amt / 100, "tp"); }
    });
  }
  // the rest at the window's last close
  const tail = rows.filter(b => b[0] <= end).pop() || last;
  if (held > 1e-12) sell(tail[0], tail[4], 1, "time");
  const pnlSol = proceeds - o.sizeSol;
  const holdQty = spend > 0 ? spend * (1 - fee) / entryPx : 0;
  const holdSol = holdQty * tail[4] * (1 - slip) * (1 - fee) - o.netSol - o.sizeSol;
  const reasons = exits.map(x => x.reason);
  return {
    status: "ok",
    entryT: rows[i0][0], entryPx, lastPx: tail[4], lastT: tail[0],
    exits, pnlSol, pnlPct: pnlSol / o.sizeSol * 100,
    holdSol, holdPct: holdSol / o.sizeSol * 100,
    maxDrawPct: (minLow / rawEntry - 1) * 100, peakPct: (peak / rawEntry - 1) * 100,
    hitTp: reasons.includes("tp"), hitSl: reasons.includes("sl"), timeExit: reasons.includes("time"),
    died: tail[4] <= rawEntry * 0.1
  };
}

const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function summarize(results, opts) {
  const o = cleanOpts(opts), ok = results.filter(r => r && r.status === "ok");
  const pct = ok.map(r => r.pnlPct), hold = ok.map(r => r.holdPct);
  const sum = a => a.reduce((s, x) => s + x, 0);
  return {
    tested: ok.length, skipped: results.filter(r => !r || r.status === "nodata").length, broken: results.filter(r => r && r.status === "baddata").length,
    wins: ok.filter(r => r.pnlSol > 0).length,
    winRate: ok.length ? ok.filter(r => r.pnlSol > 0).length / ok.length * 100 : null,
    avgPct: ok.length ? sum(pct) / ok.length : null, medianPct: median(pct),
    totalSol: sum(ok.map(r => r.pnlSol)), staked: ok.length * o.sizeSol,
    worstPct: ok.length ? Math.min(...pct) : null, bestPct: ok.length ? Math.max(...pct) : null,
    tpHits: ok.filter(r => r.hitTp).length, slHits: ok.filter(r => r.hitSl).length, timeExits: ok.filter(r => r.timeExit).length,
    died: ok.filter(r => r.died).length,
    holdAvgPct: ok.length ? sum(hold) / ok.length : null, holdMedianPct: median(hold), holdTotalSol: sum(ok.map(r => r.holdSol)),
    holdWins: ok.filter(r => r.holdSol > 0).length
  };
}

// buckets for the results chart: the share of coins in each P&L band
export const BANDS = [[-Infinity, -75, "≤ −75%"], [-75, -50, "−75 to −50%"], [-50, -25, "−50 to −25%"], [-25, 0, "−25 to 0%"], [0, 25, "0 to +25%"], [25, 100, "+25 to +100%"], [100, Infinity, "> +100%"]];
export function histogram(results, key = "pnlPct") {
  const ok = results.filter(r => r && r.status === "ok");
  return BANDS.map(([lo, hi, label]) => ({ label, lo, hi, n: ok.filter(r => r[key] > lo && r[key] <= hi || (lo === -Infinity && r[key] <= hi)).length }));
}
