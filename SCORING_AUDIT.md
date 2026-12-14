# Unified Options + Futures + Price Action scoring

## Current unified 100-point candidate-level model

| Input | Weight |
|---|---:|
| Options total OI concentration | 3 |
| 2-minute OI + premium posture | 10 |
| 5-minute OI + premium posture | 12 |
| 15-minute OI + premium context | 5 |
| Session cumulative OI | 4 |
| Strike migration | 6 |
| Structural context | 15 |
| Verified price reactions | 15 |
| Futures OI positioning | 7 |
| Futures price + relative volume | 5 |
| Futures Volume Profile confluence | 8 |
| Spot/options depth near candidate | 6 |
| Futures depth mapped near candidate | 4 |
| **Total** | **100** |

This is the single displayed Support/Resistance score for each candidate. The Futures aggregate score remains a diagnostic sub-panel; it is never added again to the candidate score.

## Candidate-side directional interpretation

- Support: bullish Futures positioning / upward price-volume context is aligned; bearish context is opposing.
- Resistance: bearish Futures positioning / downward price-volume context is aligned; bullish context is opposing.
- Futures OI and price-volume are withheld for candidates farther than `max(2 × ATR, 0.3% of spot)` from the current spot.
- Mapped Futures profile uses VAL/POC for support and VAH/POC for resistance. Profile evidence is unavailable when the nearest relevant profile level is farther than 1.5 ATR.
- Futures and spot depth use only fresh, two-sided liquidity near the candidate. Futures depth prices are translated into spot coordinates with the same live basis.
- Basis is a coordinate conversion, not an independent score bonus.
- Price-volume requires fresh 2-minute price/volume deltas and at least three historical 2-minute volume baselines for a median relative-volume reference.
- Options premium is embedded in the OI+premium posture and is not awarded a second independent bonus.
- CVD/Delta has zero weight because a dependable aggressor-side trade feed is not available.
- OI-only candidates remain unconfirmed until qualifying price action confirms them.

## Calculation and coverage

`final score = sum((component_score / 100) × configured_weight)`

`coverage = sum(available configured weights)`

Unavailable inputs contribute zero points and reduce coverage. Weights are not redistributed. Component contributions sum to the final score, subject to rounding.

Strength labels require price confirmation and at least 80% coverage:
- STRONG: score >=80
- MODERATE: score >=60
- WEAK: score >=40
- VERY_WEAK: score <40
- LOW_COVERAGE: coverage <80
- UNCONFIRMED: no qualifying price confirmation

These are transparent heuristic starting weights, not empirically optimized parameters. Historical walk-forward validation is required before describing them as optimal or predictive probabilities.

## Data quality and operational limitations

- The 10-second recomputation cadence does not guarantee every upstream feed changes every 10 seconds.
- Per-field Futures OI, volume and price baselines retain independent observation timestamps.
- Spot/Futures quotes must be LIVE and fresh; future-dated timestamps are rejected.
- Futures profile is approximate candle-volume allocation, not trade-level volume-at-price.
- Futures profile cache must be recent; missing/stale profile data reduces coverage.
- Selected stock Futures contract is promoted to quote priority, but other F&O instruments remain rotation-polled.
- Full Next.js build, Vitest, live Upstox validation and historical outcome calibration must be run in an environment with installed project dependencies and valid market credentials.
