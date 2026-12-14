# Repository Audit Report — F&O Intraday Intelligence

## 1. What the repository actually contained (verified, not assumed)

Inspection of the working tree found a **bare Next.js 16 + PostgreSQL/Drizzle
starter**, and nothing else:

| Expectation (from the brief) | Finding |
|---|---|
| `src/lib/market/srEngine.ts` (existing S/R engine) | **Absent** — file did not exist |
| `src/components/PriceChart.tsx` | **Absent** — created fresh (Lightweight Charts v4) |
| FastAPI / Python backend | **Absent** — no Python runtime exists in this deployment |
| Broker integration / WebSocket handlers | **Absent** |
| Data models / migrations | **Absent** — `schema.ts` was an empty stub |

Pre-existing files: Next.js app shell, `/api/health`, empty Drizzle schema, DB
pool. No F&O logic at all. Conclusion: this was a **greenfield build**, not a
completion of working code. Nothing was "assumed to work" — everything was
implemented and explicitly type-checked.

## 2. Architecture decision (documented per rule 12)

The brief targets FastAPI + a separate React/Vite frontend. The deployment
platform for this project is a **single Next.js (App Router) fullstack runtime
with PostgreSQL/Drizzle**; two long-lived web servers are not available.
Therefore the canonical backend layer was implemented as a **server-side
TypeScript module tree** (`src/lib/market/*`) with the same logical separation
the brief demands — broker adapter (`upstox.ts`), ingestion/orchestration
(`engine.ts`), candles (`candles.ts`), indicators, structure, volume profile,
S/R engine (`srEngine.ts`), order flow (`orderflow.ts`), options engine, scanner,
and trade-decision engine (`signals.ts`) — exposed through typed API routes. The
frontend renders validated backend outputs only; it does not reimplement trading
logic. If a separate FastAPI service is later introduced, the provider-independent
canonical models in `types.ts` are the port seam.

## 3. Provider verification performed (rule 5)

Verified live from this environment before coding:

- `GET /v2/historical-candle/...` — HTTP 200 without auth; used for candle
  hydration (index candles verified to carry zero volume).
- Instrument master (`assets.upstox.com/.../NSE.json.gz` / `BSE.json.gz`) —
  reachable, ~2 MB gzipped; fields sampled (`segment`, `instrument_type`,
  `instrument_key`, `expiry`, `tick_size`, `trading_symbol`).
- Token-gated surfaces (quotes, option chain) are documented in
  `upstox.ts` with token lifecycle, limits and error handling.
- REST quote packets carry **no aggressor-side trade flags / trade ids** →
  order-flow exactness is impossible on this surface. Hence the capability
  gate: EXACT = unavailable, ESTIMATED = tick-rule, always labelled.

## 4. Rule-by-rule compliance mapping (non-negotiable rules)

| # | Rule | Implementation |
|---|---|---|
| 1 | No mock data | All figures from Upstox or derived from it; empty/quality states shown otherwise |
| 2 | No placeholders | Every module fully implemented; capability gaps are explicit statuses |
| 3 | No false claims | System tab shows live capability matrix, engine counters |
| 4 | No fake Delta/CVD | `ESTIMATED` tick-rule labels everywhere; `UNAVAILABLE` where impossible |
| 5 | OI-only ≠ confirmed S/R | `srEngine.ts` provenance groups; upgrade needs price-action; provenance preserved |
| 6 | No depth- inferred aggressor | Depth used only for bid/ask display |
| 7 | No look-ahead | Pivots emitted only after right-bar confirmation; closed-bar triggers only |
| 8 | No forced trades | `deriveSignals` returns `[]`; UI renders "No qualifying setups" |
| 9 | Score ≠ probability | Labelled confluence score in UI + docs |
| 10 | No fabricated fills | Gap report; volume profile `UNAVAILABLE` without volume |
| 11 | No secret exposure | Token server-side only; login API returns booleans; error redaction |
| 12 | Architecture preserved/documented | This file; single Next.js runtime decision |
| 13 | Provenance & timestamp semantics | `Quote.exchangeTs/lastTradeTs/localTs` separated; IST session model in `types.ts` |
| 14 | Traceable signals | `trace.rules` + `trace.inputs` persisted to `signals` table |
| 15 | Honest capability status | Capability matrix UI + per-feature method/limitation |

## 5. Known limitations (honest)

- REST polling (~8 s) is not tick-by-tick; estimated flow merges intra-interval trades.
- Historical tick replay unavailable on Upstox REST.
- RVOL uses a uniform intraday-distribution approximation (disclosed in UI).
- Stock-level option chains are not polled (index chains only) — documented in the Option Desk.
- The protobuf WebSocket feed is out of scope for this deployment.


## 6. Option-chain-only S/R update (2026-12-07)

Added real rolling 2m OI and premium windows, an option-chain-only 0–100 dynamic S/R scorer, strike-writing migration, rapid OI warnings, and a dedicated `/api/sr` derived-data endpoint polled by the S/R panel every 15 seconds. The endpoint does not make additional Upstox requests; it recalculates from the latest cached chain snapshot. Existing chart-structure/confluence S/R remains a separate panel and is not mixed into the option-chain-only score.


## 7. Option-chain-only dynamic S/R methodology

## Scope

`src/lib/market/optionChainSR.ts` is a separate option-chain-only S/R intelligence layer. It does not use chart candles, VWAP, volume profile, market depth, CVD, or structural pivots. Existing chart-structure zones remain available separately in the chart/confluence panel; they are not inputs to this option-chain score.

## Inputs

For each underlying + expiry + strike, the engine retains timestamped CE/PE OI and LTP snapshots. It calculates independent rolling 2m, 5m, and 15m windows from real observations, plus session OI context. Premium deltas are calculated against the same time baselines as their corresponding OI windows.

The 2m baseline has a tighter ±45-second match tolerance. 5m/15m use ±150 seconds. A baseline outside tolerance is unavailable; the engine does not substitute a stale observation.

## Score (0–100)

| Component | Max |
|---|---:|
| Total OI concentration | 10 |
| 2m rapid OI signal | 25 |
| 5m OI signal | 25 |
| 15m OI context | 5 |
| Premium confirmation (2m=9, 5m=8, 15m=3) | 20 |
| Strike migration proximity | 5 |
| Positioning persistence | 10 |
| **Total** | **100** |

A likely writing pattern is positive OI change with falling option premium. Negative OI with rising premium is treated as possible unwinding. Positive OI and rising premium is treated as possible buying, not as automatic support/resistance. These remain probabilistic interpretations.

Support candidates are PE OI concentrations below spot; resistance candidates are CE OI concentrations above spot. Immediate levels are nearest qualifying strikes. Primary levels are the highest-scoring candidates on each side.

## Status and refresh

The S/R panel polls `/api/sr` every 15 seconds. This route reads the server's cached option-chain observations and does not call Upstox. The underlying option chain continues to refresh through the existing coordinated chain scheduler (nominally 30 seconds, subject to scheduler configuration and rate limiting).

A status trend is recalculated only when a newer provider snapshot arrives. If a 15-second UI refresh sees the same source snapshot, it preserves the last trend rather than resetting it to STABLE. Trend classification prioritizes 2m (55%) and 5m (45%) writing/unwinding evidence. 15m is context only and cannot override a fresh 2m/5m shift. If required history is missing, the level is labelled INSUFFICIENT_DATA.

## Important limitations

- A 15-second display refresh does not mean new exchange data arrives every 15 seconds.
- OI and premium do not reveal the identity or intent of individual traders.
- OI-only levels are positioning candidates, not confirmed price rejection levels.
- Scores are strength/confluence measures, not calibrated probabilities.
- The in-memory OI history must warm up after a process restart. Until real baselines exist, the corresponding windows remain COLLECTING.
- Rapid 2m alerts use a material OI-change threshold or acceleration versus the 5m/15m per-minute rate, together with an interpretable premium signal; a single OI jump alone is not treated as a confirmed writer action. A 2m unwind/buying signal opposing 5m writing also creates a scalping reversal watch.


## Scalping-first update

2m and 5m OI windows receive 25 points each; 2m/5m premium confirmation is prioritized. 15m OI and premium are context only and cannot overpower a fresh 2m/5m change. The 2m window is compared with the 5m per-minute rate for rapid-change alerts. UI S/R status refresh remains 15 seconds from cached provider snapshots; it does not imply a fresh exchange snapshot every 15 seconds.


## 8. Deployment hardening from uploaded source review

- Render build no longer calls `npm ci` because the supplied repository does not include a lockfile. It installs the exact pinned direct dependency versions with `npm install --include=dev`, then runs typecheck, lint, tests, and production build.
- Added `test` and `test:watch` package scripts for the existing Vitest suite.
- Converted the Drizzle config to TypeScript and reads `DATABASE_URL` from the environment. No database URL or password is stored in source.
- `render.yaml` remains a native Node service; no Docker runtime is required.
- A PostgreSQL credential was present in the uploaded Drizzle config. It has been removed from the project. Rotate that database credential before deploying because it was included in the uploaded archive.
