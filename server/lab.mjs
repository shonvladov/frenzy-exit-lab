// Exit Lab data endpoint (POST /api/lab), standalone version of the one running on frenzytrade.com.
// Real history of pump.fun coins that graduated to PumpSwap, dead ones included, from CoinGecko's on-chain API.
// The page replays the visitor's exit plan on it in the browser (public/assets/lab-engine.js); this module only
// fetches and caches the data.
//   { action: "cohort", window: "24-48" }
//       → { window, pools: [{ pool, mint, name, symbol, image, created, fdv, reserve, vol24 }], fetched }
//         every PumpSwap pool created in that window of hours ago (CoinGecko megafilter, newest first, up to 60),
//         whatever happened to it since, so the sample has no survivorship bias.
//   { action: "bars", pools: [{ pool, created }] }   (up to 8 per call)
//       → { bars: { <pool>: [[t, o, h, l, c, v], ...] } }  1-minute candles, price in SOL, from the pool's creation
//         to ~16.6 hours later (CoinGecko pool OHLCV).
// Data provided by CoinGecko (https://www.coingecko.com/en/api). The key stays on the server (COINGECKO_API_KEY).
// Cached in memory: a cohort for 30 minutes, a finished history (older than its 1,000 minutes) for a day.

// CoinGecko pool OHLCV → [[t, o, h, l, c, v], ...] sorted, junk rows dropped
export function normList(raw) {
  const list = raw && raw.data && raw.data.attributes && Array.isArray(raw.data.attributes.ohlcv_list) ? raw.data.attributes.ohlcv_list : null;
  if (!list) return null;
  const seen = new Set(), out = [];
  for (const x of list) {
    if (!Array.isArray(x) || x.length < 6) continue;
    const r = x.slice(0, 6).map(Number);
    if (!(r[0] > 1.5e9 && r[0] < 4e9) || seen.has(r[0])) continue;
    if (!(r[1] > 0 && r[2] > 0 && r[3] > 0 && r[4] > 0) || !r.every(isFinite) || r[5] < 0) continue;
    seen.add(r[0]); out.push(r);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const API = "https://pro-api.coingecko.com/api/v3/onchain";
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WSOL = "So11111111111111111111111111111111111111112";
export const WINDOWS = { "6-24": [6, 24], "24-48": [24, 48], "48-72": [48, 72] };
const PAGES = 3, MAX_BARS_POOLS = 8, BARS = 1000;
const COHORT_TTL = 30 * 60e3, DONE_TTL = 24 * 3600e3, LIVE_TTL = 10 * 60e3;
const mem = new Map();

async function cached(key) {
  const hit = mem.get(key);
  return hit && Date.now() < hit.exp ? hit.body : null;
}
async function store(key, body, ttl) {
  mem.set(key, { body, exp: Date.now() + ttl });
  if (mem.size > 800) mem.delete(mem.keys().next().value);
}

const cg = (path, key, fetcher) => fetcher(API + path, { headers: { accept: "application/json", "x-cg-pro-api-key": key }, signal: AbortSignal.timeout(9000) });
const fail = r => r.status === 401 || r.status === 403 ? { status: 503, body: { error: "Exit Lab's data key isn't set up.", off: true } }
  : r.status === 429 ? { status: 429, body: { error: "Busy. Try again in a moment." } } : { status: 502, body: { error: "The data service didn't answer." } };

// one megafilter page → our pool rows (SOL-quoted PumpSwap pools only)
export function cohortRows(raw) {
  const inc = new Map(((raw && raw.included) || []).map(x => [x.id, x]));
  const out = [];
  for (const p of (raw && raw.data) || []) {
    const a = p && p.attributes || {}, rel = p && p.relationships || {};
    const baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id || "";
    const quoteId = rel.quote_token && rel.quote_token.data && rel.quote_token.data.id || "";
    const mint = baseId.replace(/^solana_/, ""), quote = quoteId.replace(/^solana_/, "");
    const created = Math.floor(Date.parse(a.pool_created_at) / 1000);
    if (!ADDR_RE.test(a.address || "") || !ADDR_RE.test(mint) || (quote && quote !== WSOL) || !(created > 1.5e9)) continue;
    const t = inc.get(baseId), ta = t && t.attributes || {};
    const n = v => (Number.isFinite(+v) ? +v : null);
    out.push({
      pool: a.address, mint, created,
      name: String(ta.name || (a.name || "").split(" / ")[0] || "").slice(0, 60), symbol: String(ta.symbol || "").slice(0, 20),
      image: typeof ta.image_url === "string" && /^https:\/\//.test(ta.image_url) ? ta.image_url : null,
      fdv: n(a.fdv_usd), reserve: n(a.reserve_in_usd), vol24: n(a.volume_usd && a.volume_usd.h24)
    });
  }
  return out;
}

export async function getCohort(win, key, fetcher = fetch) {
  const [lo, hi] = WINDOWS[win];
  const pools = [], seen = new Set();
  for (let page = 1; page <= PAGES; page++) {
    const q = new URLSearchParams({ networks: "solana", dexes: "pumpswap", pool_created_hour_min: String(lo), pool_created_hour_max: String(hi), sort: "pool_created_at_desc", include: "base_token,quote_token", page: String(page) });
    const r = await cg("/pools/megafilter?" + q, key, fetcher);
    if (!r.ok) { if (pools.length) break; return fail(r); }
    const rows = cohortRows(await r.json());
    for (const x of rows) if (!seen.has(x.pool)) { seen.add(x.pool); pools.push(x); }
    if (rows.length < 20) break;
  }
  return { status: 200, body: { window: win, pools, fetched: Math.floor(Date.now() / 1000) } };
}

export async function getBars(pool, created, key, fetcher = fetch) {
  const now = Math.floor(Date.now() / 1000), endT = created + BARS * 60 + 60;
  const q = new URLSearchParams({ aggregate: "1", limit: String(BARS), currency: "token", token: "base", include_empty_intervals: "false" });
  if (endT < now) q.set("before_timestamp", String(endT));
  const r = await cg("/networks/solana/pools/" + pool + "/ohlcv/minute?" + q, key, fetcher);
  if (r.status === 404) return { ok: true, bars: [], done: endT < now };
  if (!r.ok) return { ok: false, res: fail(r) };
  const bars = normList(await r.json());
  if (!bars) return { ok: false, res: { status: 502, body: { error: "The data service answered oddly." } } };
  return { ok: true, bars: bars.filter(b => b[0] >= created - 60), done: endT < now };
}

// one request body → { status, body }
export async function handleLab(body, key) {
  if (!key) return { status: 503, body: { error: "Exit Lab's data key isn't set up (COINGECKO_API_KEY).", off: true } };
  const action = body && body.action;
  try {
    if (action === "cohort") {
      const win = String(body.window || "24-48");
      if (!WINDOWS[win]) return { status: 400, body: { error: "Bad request." } };
      const ck = "c:" + win + ":" + Math.floor(Date.now() / COHORT_TTL);
      const hit = await cached(ck);
      if (hit) return { status: 200, body: Object.assign({}, hit, { cached: true }) };
      const out = await getCohort(win, key);
      if (out.status === 200) await store(ck, out.body, COHORT_TTL);
      return out;
    }
    if (action === "bars") {
      const list = Array.isArray(body.pools) ? body.pools.slice(0, MAX_BARS_POOLS) : [];
      const now = Date.now() / 1000;
      if (!list.length || !list.every(p => p && ADDR_RE.test(String(p.pool || "")) && +p.created > 1.5e9 && +p.created < now + 60)) return { status: 400, body: { error: "Bad request." } };
      const bars = {};
      let err = null;
      await Promise.all(list.map(async p => {
        const pool = String(p.pool), created = Math.floor(+p.created), ck = "b:" + pool + ":" + created;
        const hit = await cached(ck);
        if (hit) { bars[pool] = hit; return; }
        const got = await getBars(pool, created, key);
        if (!got.ok) { err = err || got.res; return; }
        bars[pool] = got.bars;
        await store(ck, got.bars, got.done ? DONE_TTL : LIVE_TTL);
      }));
      if (!Object.keys(bars).length && err) return err;
      return { status: 200, body: { bars } };
    }
    return { status: 400, body: { error: "Bad request." } };
  } catch (e) {
    return { status: 502, body: { error: "The data service didn't answer." } };
  }
}
