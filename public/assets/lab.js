// Exit Lab page (new in December 2026). Fetches a cohort of pump.fun graduates and their 1-minute history from
// /api/lab (CoinGecko data), then replays the visitor's exit plan with lab-engine.js. Changing the plan or the costs
// re-runs the numbers at once without fetching again; changing the window fetches a new cohort.
import { DEFAULTS, DEFAULT_PLAN, cleanPlan, cleanOpts, simulate, summarize, histogram, planToParam, planFromParam } from "./lab-engine.js";

const CFG = window.FRENZY_CONFIG || {};
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const SITE_KEY = LOCAL ? "" : (CFG.turnstileSiteKey || "");
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const session = {
  get() { const s = LS.get("fz.session", null); return s && s.token && s.exp > Date.now() + 60000 ? s.token : null; },
  set(token, exp) { LS.set("fz.session", { token, exp }); },
  clear() { LS.set("fz.session", null); }
};

const APP = String(CFG.appUrl || "").replace(/\/$/, "");   // where the Frenzy terminal lives ("" = this site)

const linked = planFromParam(new URLSearchParams(location.search).get("plan"));
let plan = linked || cleanPlan(LS.get("fz.lab.plan", null) || savedPlan() || DEFAULT_PLAN());
let data = null;             // { window, pools, bars: { pool: [...] } }
let busy = false;

function savedPlan() {
  const s = LS.get("mf.settings", null), a = s && s.autoTpsl;
  const p = a && Array.isArray(a.orders) ? cleanPlan(a.orders) : [];
  return p.length ? p : null;
}

/* ---------- human check (the same Turnstile session as the terminal) ---------- */
let gateWait = null;
function needSession() {
  if (!SITE_KEY || session.get()) return Promise.resolve();
  if (gateWait) return gateWait;
  gateWait = new Promise(resolve => {
    $("#lb-gate").hidden = false;
    const render = () => window.turnstile.render("#lb-ts", {
      sitekey: SITE_KEY, theme: "dark",
      callback: async token => {
        try {
          const r = await fetch("/api/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }).then(x => x.json());
          if (!r || !r.session) throw new Error("no session");
          session.set(r.session, r.exp || Date.now() + 12 * 3600e3);
          $("#lb-gate").hidden = true; gateWait = null; resolve();
        } catch (e) { $("#lb-gate-msg").textContent = "That didn't go through. Try the check again."; }
      }
    });
    if (window.turnstile) render();
    else { const s = document.createElement("script"); s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; s.async = true; s.onload = render; document.head.appendChild(s); }
  });
  return gateWait;
}

async function api(body) {
  await needSession();
  const headers = { "Content-Type": "application/json" }, tok = session.get();
  if (tok) headers["x-frenzy-session"] = tok;
  const r = await fetch("/api/lab", { method: "POST", headers, body: JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) {}
  if (r.status === 401 && SITE_KEY) { session.clear(); return api(body); }
  if (!r.ok) { const e = new Error((j && j.error) || "Something went wrong."); e.status = r.status; throw e; }
  return j;
}

/* ---------- plan editor ---------- */
function renderPlan() {
  const box = $("#lb-plan");
  if (!plan.length) { box.innerHTML = `<p class="lb-note">No levels: the test just holds to the end of the history.</p>`; return; }
  box.innerHTML = plan.map((o, i) => `<div class="lb-lvl ${o.type}" data-i="${i}">
      <select data-k="type" aria-label="Level type"><option value="tp"${o.type === "tp" ? " selected" : ""}>Take profit</option><option value="sl"${o.type === "sl" ? " selected" : ""}>Stop loss</option></select>
      <label><span>${o.type === "tp" ? "at +" : "at −"}</span><input data-k="pct" type="number" min="0.1" step="any" value="${o.pct}" inputmode="decimal" aria-label="Move from entry in percent"><span>%</span></label>
      <label><span>sell</span><input data-k="amt" type="number" min="1" max="100" step="1" value="${o.amt}" inputmode="numeric" aria-label="Percent of what you hold to sell"><span>%</span></label>
      <button type="button" class="lb-x" data-k="del" aria-label="Remove this level">×</button>
    </div>`).join("");
}
function readPlan() {
  const rows = [...document.querySelectorAll(".lb-lvl")].map(el => ({
    type: el.querySelector('[data-k="type"]').value, pct: +el.querySelector('[data-k="pct"]').value, amt: +el.querySelector('[data-k="amt"]').value
  }));
  plan = cleanPlan(rows);
  LS.set("fz.lab.plan", plan);
}
$("#lb-plan").addEventListener("change", e => {
  const lvl = e.target.closest(".lb-lvl"); if (!lvl) return;
  readPlan(); renderPlan(); recompute();
});
$("#lb-plan").addEventListener("click", e => {
  if (e.target.dataset.k !== "del") return;
  const i = +e.target.closest(".lb-lvl").dataset.i;
  plan.splice(i, 1); LS.set("fz.lab.plan", plan); renderPlan(); recompute();
});
$("#lb-add").addEventListener("click", () => {
  if (plan.length >= 6) return status("Up to 6 levels.");
  const hasSl = plan.some(o => o.type === "sl");
  plan = cleanPlan(plan.concat(hasSl ? [{ type: "tp", pct: 50, amt: 50 }] : [{ type: "sl", pct: 30, amt: 100 }]));
  LS.set("fz.lab.plan", plan); renderPlan(); recompute();
});
$("#lb-mine").addEventListener("click", () => {
  const p = savedPlan();
  if (!p) return status("No saved exit strategy found in this browser. Set one on any coin in the terminal, or edit the levels here.");
  plan = p; LS.set("fz.lab.plan", plan); renderPlan(); recompute(); status("Loaded the exit strategy saved in Frenzy.");
});
$("#lb-reset").addEventListener("click", () => { plan = cleanPlan(DEFAULT_PLAN()); LS.set("fz.lab.plan", plan); renderPlan(); recompute(); });

/* ---------- options ---------- */
function opts() {
  return cleanOpts({ delayMin: +$("#lb-delay").value, sizeSol: +$("#lb-size").value, feePct: +$("#lb-fee").value, slipPct: +$("#lb-slip").value, netSol: +$("#lb-net").value, horizonH: +$("#lb-hz").value });
}
["#lb-delay", "#lb-size", "#lb-fee", "#lb-slip", "#lb-net", "#lb-hz"].forEach(s => $(s).addEventListener("change", recompute));
$("#lb-win").addEventListener("change", () => { if (data && data.window !== $("#lb-win").value) status("Window changed: press Run to load those coins."); });
function status(t) { $("#lb-status").textContent = t || ""; }

/* ---------- loading ---------- */
async function run() {
  if (busy) return;
  busy = true; $("#lb-run").disabled = true;
  const win = $("#lb-win").value;
  try {
    let cohort = data && data.window === win ? data : null;
    if (!cohort) {
      status("Finding every coin that graduated in that window…");
      const c = await api({ action: "cohort", window: win });
      cohort = { window: win, pools: c.pools || [], bars: {}, fetched: c.fetched };
      if (!cohort.pools.length) { data = cohort; status("No coins in that window right now. Try another one."); renderResults(); return; }
    }
    const todo = cohort.pools.filter(p => !cohort.bars[p.pool]);
    let done = cohort.pools.length - todo.length, retries = 0;
    for (let i = 0; i < todo.length; i += 8) {
      status(`Loading real history: ${done} of ${cohort.pools.length} coins…`);
      const chunk = todo.slice(i, i + 8);
      try {
        const b = await api({ action: "bars", pools: chunk.map(p => ({ pool: p.pool, created: p.created })) });
        Object.assign(cohort.bars, b.bars || {});
      } catch (e) {
        if (e.status === 429 && retries++ < 4) { await new Promise(r => setTimeout(r, 4000 * retries)); i -= 8; continue; }
        throw e;
      }
      done += chunk.length;
      data = cohort; recompute();
    }
    data = cohort;
    status(`Tested on ${cohort.pools.length} coins that graduated ${win.replace("-", " to ")} hours ago.`);
    recompute();
  } catch (e) {
    status(e.status === 503 ? "Exit Lab's data source isn't switched on yet. Try again later." : e.message);
  } finally { busy = false; $("#lb-run").disabled = false; }
}
$("#lb-form").addEventListener("submit", e => { e.preventDefault(); run(); });

/* ---------- results ---------- */
const pc = (v, d = 1) => v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + "%";
const sol = v => v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(Math.abs(v) >= 10 ? 1 : 3) + " SOL";
const cls = v => v > 0 ? "up" : v < 0 ? "down" : "";
const ago = t => { const h = (Date.now() / 1000 - t) / 3600; return h < 1 ? Math.round(h * 60) + " min ago" : Math.round(h) + " h ago"; };

let lastRows = [];
function recompute() {
  if (!data || !data.pools) return;
  const o = opts();
  lastRows = data.pools.filter(p => data.bars[p.pool]).map(p => ({ p, r: simulate(data.bars[p.pool], p.created, plan, o) }));
  renderResults();
}

function bars(results, key) {
  const h = histogram(results, key), max = Math.max(1, ...h.map(b => b.n));
  return `<div class="lb-hist">${h.map(b => `<div class="lb-hb ${b.hi <= 0 ? "down" : "up"}"><i style="height:${Math.round(b.n / max * 100)}%"></i><b>${b.n}</b><span>${esc(b.label)}</span></div>`).join("")}</div>`;
}

function renderResults() {
  const res = $("#lb-res"), empty = $("#lb-empty");
  if (!data || !lastRows.length) { res.hidden = true; empty.hidden = false; return; }
  const o = opts(), rs = lastRows.map(x => x.r), s = summarize(rs, o);
  empty.hidden = true; res.hidden = false;
  const levels = plan.length ? plan.map(x => x.type === "tp" ? `TP +${x.pct}% (sell ${x.amt}%)` : `SL −${x.pct}% (sell ${x.amt}%)`).join(" · ") : "no levels";
  const rows = lastRows.slice().sort((a, b) => (b.r.status === "ok") - (a.r.status === "ok") || (b.r.pnlPct || 0) - (a.r.pnlPct || 0));
  res.innerHTML = `
    <p class="lb-plan-line"><b>Plan:</b> ${esc(levels)} · buy ${o.delayMin ? o.delayMin + " min after graduation" : "at graduation"} · ${o.sizeSol} SOL per coin</p>
    <div class="lb-cards">
      <div class="lb-card main"><span>Your plan, ${s.tested} coins</span><b class="${cls(s.totalSol)}">${sol(s.totalSol)}</b><small>on ${s.staked.toFixed(2)} SOL put in · average ${pc(s.avgPct)} · median ${pc(s.medianPct)}</small></div>
      <div class="lb-card"><span>Just holding</span><b class="${cls(s.holdTotalSol)}">${sol(s.holdTotalSol)}</b><small>average ${pc(s.holdAvgPct)} · median ${pc(s.holdMedianPct)}</small></div>
      <div class="lb-card"><span>Coins in profit</span><b>${s.wins} of ${s.tested}</b><small>${s.winRate == null ? "" : Math.round(s.winRate) + "% with your plan · " + s.holdWins + " if holding"}</small></div>
      <div class="lb-card risk"><span>Coins that died</span><b class="down">${s.died} of ${s.tested}</b><small>last price 90%+ below entry</small></div>
    </div>
    <div class="lb-cards slim">
      <div class="lb-card"><span>Take profits hit</span><b>${s.tpHits}</b></div>
      <div class="lb-card"><span>Stops hit</span><b>${s.slHits}</b></div>
      <div class="lb-card"><span>Still holding at the end</span><b>${s.timeExits}</b></div>
      <div class="lb-card"><span>Worst coin</span><b class="down">${pc(s.worstPct)}</b></div>
      <div class="lb-card"><span>Best coin</span><b class="up">${pc(s.bestPct)}</b></div>
    </div>
    <div class="lb-hists">
      <div><h3>Your plan: coins by result</h3>${bars(rs, "pnlPct")}</div>
      <div><h3>Just holding: coins by result</h3>${bars(rs, "holdPct")}</div>
    </div>
    ${s.skipped ? `<p class="lb-note">${s.skipped} coin${s.skipped > 1 ? "s" : ""} had no trades after your entry time and ${s.skipped > 1 ? "are" : "is"} left out.</p>` : ""}
    ${s.broken ? `<p class="lb-note">${s.broken} coin${s.broken > 1 ? "s" : ""} had a price print we couldn't confirm (a jump of more than 4x right at the end of the history) and ${s.broken > 1 ? "are" : "is"} left out rather than counted as a win.</p>` : ""}
    <div class="lb-tablewrap"><table class="lb-table">
      <thead><tr><th>Coin</th><th>Graduated</th><th class="n">Your plan</th><th>Exits</th><th class="n">Worst dip</th><th class="n">Peak</th><th class="n">Holding</th></tr></thead>
      <tbody>${rows.map(({ p, r }) => r.status !== "ok"
        ? `<tr class="skip"><td>${coin(p)}</td><td>${ago(p.created)}</td><td colspan="5" class="dim">${r.status === "baddata" ? "price data we couldn't confirm, left out" : "no trades after your entry time"}</td></tr>`
        : `<tr><td>${coin(p)}${r.died ? ` <em class="dead">dead</em>` : ""}</td><td>${ago(p.created)}</td>
            <td class="n ${cls(r.pnlPct)}">${pc(r.pnlPct)}</td><td class="ex">${exitsTxt(r)}</td>
            <td class="n down">${pc(r.maxDrawPct, 0)}</td><td class="n up">${pc(r.peakPct, 0)}</td><td class="n ${cls(r.holdPct)}">${pc(r.holdPct)}</td></tr>`).join("")}</tbody>
    </table></div>
    <div class="lb-cta">
      <button type="button" class="lb-btn go" id="lb-use">Use this plan in Frenzy</button>
      <button type="button" class="lb-btn ghost" id="lb-share">Copy a link to this plan</button>
      <a class="lb-btn ghost" href="${APP}/">Practice it on paper</a>
    </div>
    <p class="lb-attr">Data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">CoinGecko</a> · ${data.fetched ? "coins listed " + ago(data.fetched) : ""}</p>`;
  $("#lb-use").addEventListener("click", usePlan);
  $("#lb-share").addEventListener("click", sharePlan);
}

function coin(p) {
  const img = p.image ? `<img src="${esc(p.image)}" alt="" width="20" height="20" loading="lazy" referrerpolicy="no-referrer">` : `<i class="ph"></i>`;
  return `<a class="lb-coin" href="${APP}/#/token/${esc(p.mint)}" title="${esc(p.name)}">${img}<span>${esc(p.symbol || p.name || p.mint.slice(0, 4))}</span></a>`;
}
function exitsTxt(r) {
  const map = { tp: "TP", sl: "Stop", time: "End" };
  return r.exits.map(x => `<span class="x ${x.reason}">${map[x.reason]}${x.frac < 1 ? " " + Math.round(x.frac * 100) + "%" : ""}</span>`).join("");
}

// saves the plan as the terminal's exit strategy (turned on for the next buys)
function usePlan() {
  if (APP && APP !== location.origin) { location.href = APP + "/lab?plan=" + encodeURIComponent(planToParam(plan)); return; }
  const s = LS.get("mf.settings", {}) || {};
  s.autoTpsl = { on: plan.length > 0, orders: plan.map(o => ({ type: o.type, pct: o.pct, amt: o.amt, done: false })) };
  LS.set("mf.settings", s);
  status(plan.length ? "Saved as your exit strategy in Frenzy. It applies to your next buys." : "No levels to save.");
}

// a link anyone can open to test the same plan
async function sharePlan() {
  if (!plan.length) return status("No levels to share.");
  const url = (APP || location.origin) + "/lab?plan=" + planToParam(plan);
  try { await navigator.clipboard.writeText(url); status("Link copied: " + url); }
  catch (e) { status("Copy this link: " + url); }
}

renderPlan();
if (linked) { LS.set("fz.lab.plan", plan); status("Loaded the plan from the link. Press Run to test it."); }
else if (!SITE_KEY && !LOCAL) status("");
