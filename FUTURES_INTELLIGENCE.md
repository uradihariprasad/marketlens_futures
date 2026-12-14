# Futures Intelligence and unified scoring

Futures data is acquired independently from the underlying spot quote. OI, cumulative volume and LTP retain independent observation timestamps. Explicit null field timestamps mean that the current REST response did not observe that field and must never be treated as a fresh baseline.

## Futures diagnostic aggregate

The diagnostic aggregate has fixed weights: OI 30, price/relative-volume 25, profile 25, basis 10, depth 10. This aggregate is displayed for diagnostics only and is NOT added to the unified S/R score.

- OI interpretation pairs OI and price deltas from the same 2m or 5m window.
- 2m and 5m OI baselines are independent; no window substitutes for another.
- Relative volume requires at least three historical 2-minute cumulative-volume windows to establish a median baseline.
- Basis requires fresh LIVE underlying and matching-expiry Futures quotes.
- Futures depth aggregate is diagnostic; candidate-level score uses only mapped liquidity close to the candidate.
- Profile is approximate candle-volume allocation, not trade-level volume-at-price.

## Unified candidate-level score

| Component | Weight |
|---|---:|
| Options OI + premium | 40 |
| Structural context | 15 |
| Verified price reactions | 15 |
| Futures OI positioning | 7 |
| Futures price + relative volume | 5 |
| Futures profile confluence | 8 |
| Spot/options depth near candidate | 6 |
| Mapped Futures depth near candidate | 4 |
| **Total** | **100** |

Futures OI and price-volume are evaluated directionally against each candidate. Bullish positioning is supportive context for support and opposing context for resistance; bearish positioning is the inverse. Intensity is capped and normalized from observed OI percentage change / relative volume. Candidates farther than max(2 ATR, 0.3% of spot) do not consume Futures OI/price-volume evidence.

Futures POC/VAH/VAL and depth are translated into spot coordinates using a fresh synchronized basis. Basis is not an independent score bonus. Support profile confluence prioritizes VAL/POC; resistance prioritizes VAH/POC. A profile farther than 1.5 ATR from the candidate is unavailable for that candidate.

The selected F&O equity's nearest eligible Futures contract is promoted to quote priority and its 1-minute candles are hydrated at a bounded 60-second cadence for profile calculation. Other equities remain subject to rotation and provider rate limits.

## Validation boundary

All scores are fixed-weight confluence measures, not probabilities. Missing evidence reduces coverage and is not redistributed. OI-only candidates remain unconfirmed until price action confirms them. Historical walk-forward calibration, full Vitest/Next build, live Upstox verification and deployment validation remain necessary before production claims.
