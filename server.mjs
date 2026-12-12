// Local server for Exit Lab: serves public/ and answers POST /api/lab. No dependencies (Node 18+).
//   cp .env.example .env    # put your CoinGecko API key in it
//   npm start               # then open http://localhost:8787
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handleLab } from "./server/lab.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUB = join(ROOT, "public");
// .env, if there is one (KEY=value lines)
if (existsSync(join(ROOT, ".env"))) for (const line of readFileSync(join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const PORT = +process.env.PORT || 8787;
const KEY = process.env.COINGECKO_API_KEY || "";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain; charset=utf-8" };

// 40 data requests a minute per visitor, like the live site
const hits = new Map();
const limited = ip => { const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000); h.push(now); hits.set(ip, h); return h.length > 40; };

const send = (res, status, body, type = "application/json") => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/lab") {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
    if (limited(req.socket.remoteAddress || "")) return send(res, 429, { error: "Busy. Try again in a moment." });
    let raw = ""; for await (const c of req) { raw += c; if (raw.length > 20000) return send(res, 413, { error: "Too big." }); }
    let body; try { body = JSON.parse(raw); } catch (e) { return send(res, 400, { error: "Bad request." }); }
    const out = await handleLab(body, KEY);
    return send(res, out.status, out.body);
  }
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  if (!path || path === "lab") path = "index.html";
  const file = join(PUB, path);
  if (!file.startsWith(PUB)) return send(res, 403, "Forbidden", "text/plain");
  try { send(res, 200, await readFile(file), TYPES[extname(file)] || "application/octet-stream"); }
  catch (e) { send(res, 404, "Not found", "text/plain"); }
}).listen(PORT, () => console.log(`Exit Lab on http://localhost:${PORT}` + (KEY ? "" : "  (no COINGECKO_API_KEY yet: the page loads, data requests answer 503)")));
