# Exit Lab: would your exit plan have survived the last pump.fun graduates?

**Live:** https://frenzytrade.com/lab · **Demo video (2:34):** https://x.com/frenzytrade/status/2131775156674539778

Exit Lab takes **every** pump.fun coin that graduated to PumpSwap in a 24-hour window, including the ones that died, and replays your take-profit and stop-loss plan on their real minute-by-minute history, after fees and slippage. In about 15 seconds you see what your plan would have done, next to what simply holding would have done, coin by coin.

Most "backtests" people share for meme coins are run on the coins that survived. Exit Lab starts from the full list of graduates in the window, so the dead ones count too. The numbers are usually humbling, and that's the point: test the plan before you trade it.

Data provided by [CoinGecko](https://www.coingecko.com/en/api).

![Exit Lab results for a take profit at +100% and a stop at −30%](screenshots/overview.png)

## What's new since December 1, 2026

Exit Lab is a new, separate feature of [Frenzy](https://frenzytrade.com), a paper-first Solana meme coin terminal that existed before the hackathon. Everything in this repository was built from December 12, 2026 for the Long Tail hackathon:

- **The page** (`public/index.html`, `public/assets/lab.js`, `lab.css`): pick a window, edit an exit plan (up to 6 take-profit and stop-loss levels, each selling a share of what you still hold), set entry delay, size, fees, slippage and how long to hold, then run it.
- **The engine** (`public/assets/lab-engine.js`): a pure, tested simulator. No DOM, no network: the same numbers come out in the browser and in the tests.
- **The data endpoint** (`server/lab.mjs`, `POST /api/lab`): fetches the cohort and the 1-minute candles from CoinGecko and caches them. The key never reaches the browser.
- **Plan links**: `?plan=tp100x50,tp300x100,sl30x100` opens Exit Lab with that plan loaded, so a plan can be shared and tested by anyone.
- **Hand-off to the terminal**: "Use this plan in Frenzy" saves the plan as the terminal's exit strategy, so it fires on your next paper or live buys.

The rest of Frenzy (terminal, paper trading, Academy) is not in this repository.

## How it works

1. **Cohort.** The server asks CoinGecko's on-chain megafilter for every Solana pool on PumpSwap created between 6–24, 24–48 or 48–72 hours ago, newest first (up to 60), whatever happened to them since. Only SOL-quoted pools are kept.
2. **History.** For each pool it fetches 1-minute OHLCV in SOL per token, from creation to about 16.6 hours later (1,000 candles), 8 pools per request.
3. **Replay.** In the browser, `simulate()` buys at the open of the first candle at least N minutes after graduation (worse by your slippage), takes Frenzy's fee and the network fee on every buy and sell, then walks the candles:
   - a take profit sells its share when a candle's high reaches it; a stop sells when a candle's low reaches it;
   - if one candle touches both, the stop counts first (the worse case);
   - a candle that opens past a level fills at its open, and a stop in a candle that closes below it fills at that close, because in a rug the price falls through your level faster than an order can fill;
   - whatever is left is sold at the last close of the window.
4. **Results.** Totals, average and median for your plan and for just holding, coins in profit, coins that died (last price 90%+ below entry), how many take profits and stops fired, two histograms and a per-coin table.

Changing the plan or the costs re-runs the numbers instantly without fetching again.

### Keeping the numbers honest

Thin pools print bad prices. Without cleaning, one dust trade can turn a dead coin into a "+2,000,000%" win and wreck the averages. So, before anything is replayed:

- candles with no real volume (none, or under 0.5% of the pool's median candle) are skipped;
- a jump of more than 4x from the last good close that comes back within 5 candles is treated as a bad print and skipped; a bad opening price is replaced by the last good close;
- a jump up of more than 4x at the very end of the history, with nothing after it to confirm it, is dropped and the last confirmed price is used (the coin stays in the sample, dead or not; the page says how many);
- a candle's high is capped at 2x its open or close. Lows are not capped: a real dump fills a stop badly too.

Every one of these rules has a test in `tests/lab.test.mjs`, and each one makes results worse for the plan, never better.

![The results: two histograms and the per-coin table](screenshots/results.png)

## How the CoinGecko API is used

CoinGecko data is the whole input: without it there is nothing to replay.

| Endpoint | What for |
|---|---|
| `GET /onchain/pools/megafilter?networks=solana&dexes=pumpswap&pool_created_hour_min=…&pool_created_hour_max=…&sort=pool_created_at_desc&include=base_token,quote_token` | The cohort: every PumpSwap pool created in the window, with token name, symbol, image, FDV, reserve and 24h volume. Up to 3 pages. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&limit=1000&currency=token&token=base&before_timestamp=…` | 1-minute candles priced in SOL from the pool's creation, which the engine replays. |

- The key is sent only from the server (`x-cg-pro-api-key`), read from `COINGECKO_API_KEY`. Without a key the endpoint answers `503 { off: true }` and the page says so.
- Responses are cached in memory: a cohort for 30 minutes, a finished history (older than its 1,000 minutes) for a day, a history still in progress for 10 minutes. Every visitor in the same half hour shares one cohort.
- A 401/403 from CoinGecko becomes a clear "data key isn't set up", a 429 becomes "busy, try again", and the page retries 429s with backoff.
- The megafilter needs an Analyst plan or higher.

## How Solana is used

- **The market being tested is Solana's.** pump.fun coins launch on Solana; when one graduates, its liquidity moves to a PumpSwap pool on Solana. Exit Lab works on those pools: pool addresses, token mints, prices in SOL, sizes in SOL.
- **Solana costs are in the math.** Every simulated buy and sell pays Solana's network fee (0.000105 SOL by default, editable) on top of Frenzy's fee and slippage.
- **The plan goes back to a Solana terminal.** "Use this plan in Frenzy" saves the levels as Frenzy's exit strategy. On frenzytrade.com that strategy is set on your next buy, on paper or live (live trades are Jupiter swaps on Solana, signed by your own wallet). Each coin in the table links to its page in the terminal.

## Run it yourself

Node 18 or newer, no dependencies.

```bash
git clone <this repository>
cd frenzy-exit-lab
cp .env.example .env      # put your CoinGecko API key in .env
npm start                 # http://localhost:8787
npm test                  # engine and endpoint tests
```

`.env.example`:

```
COINGECKO_API_KEY=
PORT=8787
```

The local server (`server.mjs`) serves `public/` and answers `POST /api/lab` with the same logic as the live site, with a limit of 40 data requests a minute per visitor. On frenzytrade.com the same endpoint also sits behind a Cloudflare Turnstile human check.

![The plan editor](screenshots/plan-editor.png)

## Files

```
public/index.html            the page
public/assets/lab.js         page logic: plan editor, loading, results, plan links
public/assets/lab-engine.js  the simulator and data cleaning (pure functions)
public/assets/lab.css        styles
server/lab.mjs               POST /api/lab: CoinGecko cohort + candles, cached
server.mjs                   local server, no dependencies
tests/lab.test.mjs           node --test: engine, cleaning, plan links, endpoint
```

## Not financial advice

Exit Lab shows what a plan would have done on past data, with simplifying assumptions (1-minute candles, fills at the levels described above). It doesn't predict anything. Frenzy is paper-first for exactly this reason: practice before you trade real money.
