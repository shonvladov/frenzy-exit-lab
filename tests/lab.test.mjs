import test from "node:test";
import assert from "node:assert/strict";
import { simulate, summarize, cleanPlan, histogram, cleanBars, planToParam, planFromParam } from "../public/assets/lab-engine.js";

const T0 = 1_800_000_000;
// minute bars: [t, o, h, l, c, v]
const bar = (m, o, h, l, c) => [T0 + m * 60, o, h, l, c, 1];
const NOFEE = { feePct: 0, slipPct: 0, netSol: 0, delayMin: 0, sizeSol: 1, horizonH: 16 };

test("take profit sells part, the rest exits at the window's end", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 1, 2.2, 1, 2), bar(2, 2, 2, 1.5, 1.5)];
  const r = simulate(bars, T0, [{ type: "tp", pct: 100, amt: 50 }], NOFEE);
  assert.equal(r.status, "ok");
  // half sold at 2.0 (the level), half at the last close 1.5 → 1.0 + 0.75 = 1.75 back on 1 SOL
  assert.ok(Math.abs(r.pnlSol - 0.75) < 1e-9, r.pnlSol);
  assert.equal(r.hitTp, true); assert.equal(r.timeExit, true);
});

test("stop loss fills first when a candle touches both", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 1, 3, 0.5, 1)];
  const r = simulate(bars, T0, [{ type: "tp", pct: 100, amt: 100 }, { type: "sl", pct: 30, amt: 100 }], NOFEE);
  assert.ok(Math.abs(r.pnlSol - (0.7 - 1)) < 1e-9, r.pnlSol);
  assert.equal(r.hitSl, true); assert.equal(r.hitTp, false);
});

test("a gap below the stop fills at the worse of open and close, not the level", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 0.4, 0.45, 0.3, 0.35)];
  const r = simulate(bars, T0, [{ type: "sl", pct: 30, amt: 100 }], NOFEE);
  assert.ok(Math.abs(r.pnlSol - (0.35 - 1)) < 1e-9, r.pnlSol);
});

test("a rug candle falls through the stop: it fills at the close", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 1, 1.05, 0.3, 0.32), bar(2, 0.32, 0.33, 0.3, 0.31)];
  const r = simulate(bars, T0, [{ type: "sl", pct: 30, amt: 100 }], NOFEE);
  assert.ok(Math.abs(r.pnlSol - (0.32 - 1)) < 1e-9, r.pnlSol);
  const dip = simulate([bar(0, 1, 1, 1, 1), bar(1, 1, 1.05, 0.6, 0.9)], T0, [{ type: "sl", pct: 30, amt: 100 }], NOFEE);
  assert.ok(Math.abs(dip.pnlSol - (0.7 - 1)) < 1e-9, dip.pnlSol);
});

test("fees and slippage make the round trip cost money", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 1, 1, 1, 1)];
  const r = simulate(bars, T0, [], { feePct: 1, slipPct: 2, netSol: 0.000105, delayMin: 0, sizeSol: 1 });
  // flat price: lose 2 × 1% fee, 2 × 2% slippage and two network fees
  assert.ok(r.pnlPct < -5.5 && r.pnlPct > -6.5, r.pnlPct);
});

test("entry waits for the delay and dead coins are flagged", () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(5, 2, 2, 2, 2), bar(30, 0.1, 0.1, 0.05, 0.05)];
  const r = simulate(bars, T0, [], { ...NOFEE, delayMin: 5 });
  assert.equal(r.entryT, T0 + 300);
  assert.equal(r.died, true);
  assert.ok(Math.abs(r.pnlPct - (-97.5)) < 1e-9, r.pnlPct);
});

test("no history after the delay → skipped, and the summary counts it", () => {
  const r = simulate([bar(0, 1, 1, 1, 1)], T0, [], { ...NOFEE, delayMin: 10 });
  assert.equal(r.status, "nodata");
  const s = summarize([r, simulate([bar(0, 1, 1, 1, 1), bar(1, 1, 1, 1, 2)], T0, [], NOFEE)], NOFEE);
  assert.equal(s.tested, 1); assert.equal(s.skipped, 1); assert.equal(s.wins, 1);
});

test("plan cleaning follows the exit-strategy editor's rules", () => {
  const p = cleanPlan([{ type: "sl", pct: 120, amt: 100 }, { type: "tp", pct: 300, amt: 100 }, { type: "tp", pct: 50, amt: 25 }, { type: "sl", pct: 20, amt: 100 }]);
  assert.deepEqual(p, [{ type: "tp", pct: 50, amt: 25 }, { type: "tp", pct: 300, amt: 100 }, { type: "sl", pct: 20, amt: 100 }]);
});

test("histogram bands add up to the coins tested", () => {
  const rs = [-90, -60, -30, -10, 10, 50, 200].map(p => ({ status: "ok", pnlPct: p }));
  const h = histogram(rs);
  assert.equal(h.reduce((s, b) => s + b.n, 0), 7);
  assert.ok(h.every(b => b.n === 1));
});

// ---- server side: CoinGecko answers → our rows (no network) ----
import { cohortRows, getCohort, getBars, handleLab } from "../server/lab.mjs";
const MINT = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", POOL = "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT";
const WSOL = "So11111111111111111111111111111111111111112";
const page = n => ({
  data: Array.from({ length: n }, (_, i) => ({ id: "solana_p" + i, attributes: { address: i ? POOL.slice(0, 42) + "ABCDEFGHJKLMNPQRSTUVWXYZ"[i % 24] + "abcdefghijk"[Math.floor(i / 24)] : POOL, name: "DOG / SOL", pool_created_at: "2026-12-11T10:00:00Z", fdv_usd: "41000", reserve_in_usd: "9000", volume_usd: { h24: "120000" } },
    relationships: { base_token: { data: { id: "solana_" + MINT } }, quote_token: { data: { id: "solana_" + WSOL } } } })),
  included: [{ id: "solana_" + MINT, attributes: { name: "Dog", symbol: "DOG", image_url: "https://assets.example/dog.png" } }]
});

test("cohort rows keep SOL-quoted pools with their token details", () => {
  const rows = cohortRows(page(1));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { pool: POOL, mint: MINT, created: Date.parse("2026-12-11T10:00:00Z") / 1000, name: "Dog", symbol: "DOG", image: "https://assets.example/dog.png", fdv: 41000, reserve: 9000, vol24: 120000 });
  const bad = page(1); bad.data[0].relationships.quote_token.data.id = "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  assert.equal(cohortRows(bad).length, 0);
});

test("cohort pages through the megafilter and stops on a short page", async () => {
  const calls = [];
  const fetcher = async url => { calls.push(url); return { ok: true, status: 200, json: async () => page(calls.length === 1 ? 20 : 3) }; };
  const out = await getCohort("24-48", "k", fetcher);
  assert.equal(out.status, 200);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /megafilter\?networks=solana&dexes=pumpswap&pool_created_hour_min=24&pool_created_hour_max=48/);
});

test("a rejected key reads as 'not set up', and bars ask for the hours after creation", async () => {
  const out = await getCohort("24-48", "k", async () => ({ ok: false, status: 401, json: async () => ({}) }));
  assert.equal(out.status, 503); assert.equal(out.body.off, true);
  let asked = "";
  const created = Math.floor(Date.now() / 1000) - 30 * 3600;
  const got = await getBars(POOL, created, "k", async url => { asked = url; return { ok: true, status: 200, json: async () => ({ data: { attributes: { ohlcv_list: [[created + 120, 1, 2, 0.5, 1.5, 10], [created + 60, 1, 1, 1, 1, 5]] } } }) }; });
  assert.equal(got.ok, true); assert.equal(got.done, true);
  assert.deepEqual(got.bars.map(b => b[0]), [created + 60, created + 120]);
  assert.match(asked, new RegExp("before_timestamp=" + (created + 1000 * 60 + 60)));
  assert.match(asked, /currency=token/);
});

test("zero-volume candles are skipped and one-candle spikes are capped", () => {
  const bars = [[T0, 1, 1, 1, 1, 5], [T0 + 60, 1, 5000, 1, 1, 5], [T0 + 120, 1, 1, 1, 900, 0], [T0 + 180, 1, 1, 1, 1, 5]];
  const r = simulate(bars, T0, [{ type: "tp", pct: 400, amt: 100 }], NOFEE);
  // the 5000x wick is capped at 2x the candle's body, so a +400% take profit never fills; the 900x close had no volume
  assert.equal(r.hitTp, false);
  assert.ok(Math.abs(r.peakPct - 100) < 1e-9, r.peakPct);
  assert.ok(Math.abs(r.pnlPct) < 1e-9, r.pnlPct);
});

test("dust candles (a sliver of the usual volume) can't print a price", () => {
  const bars = [[T0, 1, 1, 1, 1, 50], [T0 + 60, 1, 1.2, 1, 1.1, 40], [T0 + 120, 1.1, 1.2, 1, 1.1, 45], [T0 + 180, 900, 900, 900, 900, 0.01]];
  const r = simulate(bars, T0, [], NOFEE);
  assert.ok(Math.abs(r.lastPx - 1.1) < 1e-9, r.lastPx);
  assert.ok(r.peakPct < 25, r.peakPct);
});

test("a spike that comes straight back is skipped, a bad open is fixed", () => {
  const bars = [[T0, 1, 1, 1, 1, 50], [T0 + 60, 1, 1.1, 1, 1.05, 40], [T0 + 120, 1.05, 5000, 1, 4000, 45], [T0 + 180, 4000, 4000, 1, 1.1, 45], [T0 + 240, 0.000001, 1.2, 1, 1.15, 45]];
  const { rows, cut } = cleanBars(bars);
  assert.equal(cut, null);
  assert.deepEqual(rows.map(r => r[0]), [T0, T0 + 60, T0 + 180, T0 + 240]);
  assert.equal(rows[2][1], 1.05); assert.equal(rows[2][2], 1.1);
  assert.equal(rows[3][1], 1.1);
  const r = simulate(bars, T0, [], NOFEE);
  assert.ok(r.peakPct < 30, r.peakPct);
});

test("an unconfirmed jump up at the end leaves the coin out; a real dump stays", () => {
  const up = [[T0, 1, 1, 1, 1, 50], [T0 + 60, 1, 1.1, 1, 1.1, 40], [T0 + 120, 1.1, 1.2, 1, 1.2, 40], [T0 + 600, 1.2, 2e6, 0.02, 2e6, 25]];
  assert.equal(simulate(up, T0, [], NOFEE).status, "baddata");
  const down = [[T0, 1, 1, 1, 1, 50], [T0 + 60, 1, 1.1, 1, 1.1, 40], [T0 + 120, 1.1, 1.2, 1, 1.2, 40], [T0 + 600, 1.2, 1.3, 0.0001, 0.0002, 25]];
  const r = simulate(down, T0, [], NOFEE);
  assert.equal(r.status, "ok"); assert.ok(r.died);
  const s = summarize([simulate(up, T0, [], NOFEE), r, { status: "nodata" }], NOFEE);
  assert.equal(s.broken, 1); assert.equal(s.skipped, 1); assert.equal(s.tested, 1);
});

test("a plan survives the trip through a link, and junk in the link is ignored", () => {
  const plan = [{ type: "tp", pct: 100, amt: 50 }, { type: "tp", pct: 300, amt: 100 }, { type: "sl", pct: 30, amt: 100 }];
  assert.equal(planToParam(plan), "tp100x50,tp300x100,sl30x100");
  assert.deepEqual(planFromParam("tp100x50,tp300x100,sl30x100"), plan);
  assert.deepEqual(planFromParam("sl30x100,<script>,tp12.5x25"), [{ type: "tp", pct: 12.5, amt: 25 }, { type: "sl", pct: 30, amt: 100 }]);
  assert.equal(planFromParam("sl150x100"), null);
  assert.equal(planFromParam(""), null);
});

test("no data key: the endpoint says so instead of failing", async () => {
  const r = await handleLab({ action: "cohort", window: "24-48" }, "");
  assert.equal(r.status, 503); assert.equal(r.body.off, true);
  const bad = await handleLab({ action: "cohort", window: "1-2" }, "k");
  assert.equal(bad.status, 400);
});
