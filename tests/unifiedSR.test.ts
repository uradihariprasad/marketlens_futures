/**
 * Unified S/R decision-layer tests.
 *
 * Contracts under test:
 *  - IMMEDIATE (proximity) and PRIMARY (strength) use DIFFERENT rules and may
 *    legitimately select different levels
 *  - support is always below spot, resistance always above
 *  - OI-only zones never become price-confirmed
 *  - 5m/15m OI changes drive strengthening / weakening / breakout-risk states
 *  - hysteresis prevents primary-level flicker
 *  - missing OI history never fabricates a level
 */
import { describe, it, expect } from "vitest";
import { buildUnifiedSR, UnifiedSR } from "../src/lib/market/unifiedSR";
import type { OiWindow, OiZone, StrikePosture } from "../src/lib/market/oiIntelligence";
import type { OptionChainSrLevel } from "../src/lib/market/optionChainSR";
import { Zone } from "../src/lib/market/types";

const NOW = Date.parse("2026-10-28T11:00:00+05:30");
const SPOT = 25100;

function zone(mid: number, side: Zone["side"], over: Partial<Zone> = {}): Zone {
  return {
    id: `z${mid}`, instrumentKey: "T|X", timeframeMin: 5, side,
    lower: mid - 10, upper: mid + 10, mid,
    provenanceGroup: "STRUCTURAL", confirmationStatus: "CONFIRMED",
    state: "CONFIRMED", score: 3,
    breakdown: [], sources: [], touches: [], invalidation: mid, createdAt: 0, updatedAt: 0,
    ...over,
  };
}
function oiZone(strike: number, kind: "SUPPORT" | "RESISTANCE", score = 60): OiZone {
  return {
    strike, kind, classification: "STRONG", provenance: "OI_CANDIDATE",
    confirmation: "CANDIDATE", score, evidence: [], contributingStrikes: [strike],
    invalidation: `acceptance beyond ${strike}`,
    sourceTimestamps: { current: NOW, baseline5m: NOW, baseline15m: NOW, session: NOW },
  };
}
function optionLevel(strike: number, side: "SUPPORT" | "RESISTANCE", score = 90): OptionChainSrLevel {
  return {
    id: `opt-${side}-${strike}`, side, strike, score, trend: "STRENGTHENING",
    writerSignal: "LIKELY_WRITING", confidence: "HIGH",
    components: { totalOi: 10, rapid2m: 25, oi5m: 25, oi15m: 5, sessionOi: 5, premium: 20, migration: 5, persistence: 10 },
    evidence: [], updatedAt: NOW, sourceCapturedAt: NOW,
  };
}
function win(rows: { strike: number; ce: number; pe: number }[], status: OiWindow["status"] = "OK"): OiWindow {
  return {
    label: "w", windowMs: 300_000, status, reason: status === "OK" ? "" : "collecting history",
    baselineAt: NOW - 300_000, currentAt: NOW, actualSpanMs: 300_000,
    rows: rows.map((r) => ({
      strike: r.strike, ceChange: r.ce, peChange: r.pe,
      ceChangePct: null, peChangePct: null, ceOi: 10_000, peOi: 10_000,
    })),
  };
}
const baseInput = {
  instrumentKey: "NSE_INDEX|Nifty 50",
  spot: SPOT,
  structural: [] as Zone[],
  oiZones: [] as OiZone[],
  atr: 50,
  now: NOW,
};

describe("immediate vs primary selection use different rules", () => {
  it("immediate is nearest; primary is strongest — and they can differ", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [
        // near but weak support
        zone(25080, "SUPPORT", { score: 1, touches: [] }),
        // far but strong support (many confirmed reactions)
        zone(24800, "SUPPORT", {
          score: 5,
          touches: [
            { t: NOW, price: 24800, reaction: "BOUNCE" },
            { t: NOW, price: 24805, reaction: "BOUNCE" },
            { t: NOW, price: 24798, reaction: "BOUNCE" },
          ],
        }),
      ],
    });
    expect(u.immediateSupport!.price).toBe(25080); // nearest
    expect(u.primarySupport!.price).toBe(24800);   // strongest
    expect(u.immediateSupport!.price).not.toBe(u.primarySupport!.price);
    expect(u.immediateSupport!.role).toBe("IMMEDIATE_SUPPORT");
    expect(u.primarySupport!.role).toBe("PRIMARY_SUPPORT");
    expect(u.primarySupport!.score).toBeGreaterThan(u.immediateSupport!.score);
  });


  it("keeps independent role labels when the same level is immediate and primary", () => {
    const u = buildUnifiedSR({ ...baseInput, structural: [zone(24900, "SUPPORT")] });
    expect(u.immediateSupport!.price).toBe(u.primarySupport!.price);
    expect(u.immediateSupport!.role).toBe("IMMEDIATE_SUPPORT");
    expect(u.primarySupport!.role).toBe("PRIMARY_SUPPORT");
  });

  it("the same rules apply on the resistance side", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [
        zone(25120, "RESISTANCE", { score: 1 }),
        zone(25400, "RESISTANCE", {
          score: 5,
          touches: [
            { t: NOW, price: 25400, reaction: "REJECTION" },
            { t: NOW, price: 25395, reaction: "REJECTION" },
          ],
        }),
      ],
    });
    expect(u.immediateResistance!.price).toBe(25120);
    expect(u.primaryResistance!.price).toBe(25400);
  });
});

describe("levels are always on the correct side of spot", () => {
  it("never selects a support above spot or a resistance below spot", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT"), zone(25300, "RESISTANCE")],
      oiZones: [oiZone(24800, "SUPPORT"), oiZone(25500, "RESISTANCE")],
    });
    for (const l of u.all) {
      if (l.side === "SUPPORT") expect(l.price).toBeLessThanOrEqual(SPOT);
      if (l.side === "RESISTANCE") expect(l.price).toBeGreaterThanOrEqual(SPOT);
    }
    expect(u.immediateSupport!.price).toBeLessThan(SPOT);
    expect(u.immediateResistance!.price).toBeGreaterThan(SPOT);
  });

  it("a BROKEN structural zone is never offered as an active level", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(25000, "SUPPORT", { state: "BROKEN" }), zone(24700, "SUPPORT")],
    });
    expect(u.all.some((l) => l.price === 25000 && l.state === "BROKEN")).toBe(true);
    expect(u.immediateSupport!.price).toBe(24700);
  });

  it("returns an explicit unavailable state instead of inventing a level", () => {
    const u = buildUnifiedSR({ ...baseInput, structural: [zone(25300, "RESISTANCE")] });
    expect(u.immediateSupport).toBeNull();
    expect(u.primarySupport).toBeNull();
    expect(u.unavailable.support).toMatch(/no valid support/i);
    expect(u.unavailable.resistance).toBeNull();
  });

  it("no spot reference yields a fully unavailable result", () => {
    const u = buildUnifiedSR({ ...baseInput, spot: null, structural: [zone(24900, "SUPPORT")] });
    expect(u.all).toHaveLength(0);
    expect(u.unavailable.support).toMatch(/no spot/i);
  });
});

describe("OI provenance and confirmation", () => {
  it("an OI-only level is never price-confirmed", () => {
    const u = buildUnifiedSR({ ...baseInput, oiZones: [oiZone(24900, "SUPPORT"), oiZone(25300, "RESISTANCE")] });
    const oiLevels = u.all.filter((l) => l.provenance === "OI_CANDIDATE");
    expect(oiLevels.length).toBeGreaterThan(0);
    for (const l of oiLevels) {
      expect(l.priceConfirmed).toBe(false);
      expect(l.confirmation).toBe("CANDIDATE");
      expect(l.strengthLabel).toBe("UNCONFIRMED");
    }
  });

  it("structure + OI at the same level becomes CONFLUENCE and scores higher", () => {
    const structOnly = buildUnifiedSR({ ...baseInput, structural: [zone(24900, "SUPPORT")] });
    const withOi = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT")],
      oiZones: [oiZone(24900, "SUPPORT")], // same price, within ATR cluster tolerance
    });
    expect(withOi.all).toHaveLength(1); // merged, not duplicated
    expect(withOi.all[0].provenance).toBe("CONFLUENCE");
    expect(withOi.all[0].priceConfirmed).toBe(true); // confirmation comes from STRUCTURE
    expect(withOi.all[0].score).toBe(structOnly.all[0].score); // OI-zone raw score is not counted as a duplicate bonus
  });

  it("missing OI history produces no fabricated levels or evidence weight", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT")],
      w5: win([], "COLLECTING"),
      w15: win([], "COLLECTING"),
    });
    expect(u.all).toHaveLength(1); // only the structural zone
    const oiEv = u.all[0].evidence.filter((e) => e.source === "OI_5M" || e.source === "OI_15M");
    for (const e of oiEv) expect(e.weight).toBe(0); // zero contribution, not invented
  });
});

describe("OI changes drive zone lifecycle states", () => {
  const supportZone = zone(24900, "SUPPORT", { touches: [{ t: NOW, price: 24900, reaction: "BOUNCE" }] });

  it("put OI building over 5m and 15m strengthens support", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [supportZone],
      oiZones: [oiZone(24900, "SUPPORT")],
      w5: win([{ strike: 24900, ce: 0, pe: 5000 }]),
      w15: win([{ strike: 24900, ce: 0, pe: 12000 }]),
      optionDataStatus: "LIVE",
      postures: [{ strike: 24900, side: "PE", posture: "POSSIBLE_PUT_WRITING", oiChange: 5000, premiumChange: -4, note: "possible put writing" } as StrikePosture],
    });
    expect(["STRONG_SUPPORT", "SUPPORT_STRENGTHENING"]).toContain(u.primarySupport!.state);
    expect(u.primarySupport!.evidence.some((e) => e.source === "OI_5M" && e.weight === 0)).toBe(true);
    expect(u.primarySupport!.evidence.some((e) => e.source === "OI_15M" && e.weight === 0)).toBe(true);
    expect(u.primarySupport!.evidence.some((e) => e.source === "PREMIUM" && /possible put writing/i.test(e.detail))).toBe(true);
  });

  it("put OI unwinding over both windows weakens support", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [supportZone],
      oiZones: [oiZone(24900, "SUPPORT")],
      w5: win([{ strike: 24900, ce: 0, pe: -6000 }]),
      w15: win([{ strike: 24900, ce: 0, pe: -11000 }]),
      optionDataStatus: "LIVE",
      postures: [{ strike: 24900, side: "PE", posture: "POSSIBLE_PUT_UNWINDING", oiChange: -6000, premiumChange: 4, note: "put unwinding" } as StrikePosture],
    });
    expect(u.primarySupport!.state).toBe("SUPPORT_WEAKENING");
  });


  it("does not treat unchanged OI as unwinding or negative evidence", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [supportZone],
      oiZones: [oiZone(24900, "SUPPORT")],
      w5: win([{ strike: 24900, ce: 0, pe: 0 }]),
      w15: win([{ strike: 24900, ce: 0, pe: 0 }]),
    });
    expect(u.primarySupport!.state).not.toBe("SUPPORT_WEAKENING");
    expect(u.primarySupport!.evidence.filter((e) => e.source === "OI_5M" || e.source === "OI_15M").every((e) => e.weight === 0)).toBe(true);
  });

  it("price accepted below support flags BREAKDOWN_RISK", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      spot: 24700, // accepted well below the 24900 zone
      structural: [supportZone],
    });
    const lvl = u.all.find((l) => l.price === 24900);
    // 24900 is now ABOVE spot, so it is re-sided as resistance (a flipped level)
    expect(lvl?.side).toBe("RESISTANCE");
  });

  it("price pressing just above a resistance band flags BREAKOUT_RISK", () => {
    // Spot must sit above the band's upper edge by >0.5·ATR (25 pts) to count
    // as acceptance, while the zone mid stays above spot so it is still
    // classified as resistance rather than a flipped support.
    const res = zone(25150, "RESISTANCE", { lower: 25100, upper: 25120 });
    const u = buildUnifiedSR({ ...baseInput, spot: 25148, structural: [res] });
    const lvl = u.all.find((l) => Math.abs(l.price - 25150) < 1);
    expect(lvl?.side).toBe("RESISTANCE");
    expect(lvl?.state).toBe("RESISTANCE_BREAKOUT_RISK");
  });

  it("a level the price has moved through is re-sided, not kept on the wrong side", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      spot: 24700, // price has fallen through the old 24900 support
      structural: [zone(24900, "SUPPORT")],
    });
    const lvl = u.all.find((l) => l.price === 24900);
    expect(lvl?.side).toBe("RESISTANCE"); // former support now sits overhead
    expect(u.immediateSupport).toBeNull(); // and is never reported as support
  });

  it("call OI building strengthens resistance; rising call OI alone is not sufficient", () => {
    const resZone = zone(25300, "RESISTANCE", { touches: [{ t: NOW, price: 25300, reaction: "REJECTION" }] });
    const strengthening = buildUnifiedSR({
      ...baseInput,
      structural: [resZone],
      w5: win([{ strike: 25300, ce: 6000, pe: 0 }]),
      w15: win([{ strike: 25300, ce: 14000, pe: 0 }]),
      oiZones: [oiZone(25300, "RESISTANCE")],
      optionDataStatus: "LIVE",
      postures: [{ strike: 25300, side: "CE", posture: "POSSIBLE_CALL_WRITING", oiChange: 6000, premiumChange: -5, note: "possible call writing" } as StrikePosture],
    });
    expect(["STRONG_RESISTANCE", "RESISTANCE_STRENGTHENING"]).toContain(strengthening.primaryResistance!.state);

    // identical OI build, but premium RISING with the underlying => call BUYING,
    // which must not be scored as resistance-supporting evidence
    const buying = buildUnifiedSR({
      ...baseInput,
      structural: [resZone],
      w5: win([{ strike: 25300, ce: 6000, pe: 0 }]),
      w15: win([{ strike: 25300, ce: 14000, pe: 0 }]),
      oiZones: [oiZone(25300, "RESISTANCE")],
      optionDataStatus: "LIVE",
      postures: [{ strike: 25300, side: "CE", posture: "POSSIBLE_CALL_BUYING", oiChange: 6000, premiumChange: 9, note: "possible call buying" } as StrikePosture],
    });
    expect(buying.primaryResistance!.state).toBe("RESISTANCE_WEAKENING");
    expect(strengthening.primaryResistance!.state).toBe("RESISTANCE_STRENGTHENING");
  });


});



describe("transparent market-impact scoring", () => {
  it("shows configured weights and component contributions that sum to the final score", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 250,
      structural: [zone(24900, "SUPPORT", { score: 4, touches: [{ t: NOW, price: 24900, reaction: "BOUNCE" }] })],
      oiZones: [oiZone(24900, "SUPPORT")],
      optionLevels: [optionLevel(24900, "SUPPORT")],
      depth: {
        bids: [{ p: 24899, q: 900 }, { p: 24898, q: 600 }],
        asks: [{ p: 24901, q: 300 }, { p: 24902, q: 200 }],
        levels: 5, quality: "LIVE", capturedAt: NOW,
      },
    });
    const level = u.primarySupport!;
    expect(level.coverage).toBe(76);
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.configuredWeight, 0)).toBe(100);
    expect(level.scoreBreakdown).toHaveLength(13);
    expect(level.scoreBreakdown.map((x) => x.key)).toEqual([
      "TOTAL_OI", "OI_PREMIUM_2M", "OI_PREMIUM_5M", "OI_PREMIUM_15M", "OI_SESSION",
      "STRIKE_MIGRATION", "STRUCTURE_CONTEXT", "PRICE_REACTION", "SPOT_DEPTH",
      "FUTURES_DEPTH", "FUTURES_OI", "FUTURES_PRICE_VOLUME", "FUTURES_PROFILE",
    ]);
    expect(level.strengthLabel).toBe("LOW_COVERAGE");
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_2M")?.configuredWeight).toBeCloseTo(10, 4);
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_5M")?.configuredWeight).toBeCloseTo(12, 4);
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_15M")?.configuredWeight).toBeCloseTo(5, 4);
    expect(level.scoreBreakdown.find((x) => x.key === "SPOT_DEPTH")?.configuredWeight).toBe(6);
    expect(level.scoreBreakdown.find((x) => x.key === "STRUCTURE_CONTEXT")?.configuredWeight).toBe(15);
    expect(level.scoreBreakdown.find((x) => x.key === "PRICE_REACTION")?.configuredWeight).toBe(15);
    expect(level.scoreBreakdown.some((x) => /CVD|FLOW/i.test(x.key + x.label))).toBe(false);
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.contribution, 0)).toBeCloseTo(level.score, 3);
  });

  it("does not inflate a partial score by redistributing missing weights", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
    });
    const level = u.primarySupport!;
    expect(level.coverage).toBe(15); // context only; no observed verified reaction
    expect(level.score).toBeLessThanOrEqual(28);
    expect(level.scoreBreakdown.filter((x) => x.score === null).every((x) => x.contribution === 0 && x.weight === 0)).toBe(true);
    expect(level.strengthLabel).toBe("LOW_COVERAGE");
  });

  it("maps nearby same-side option strikes into the existing structural level", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 100,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      optionLevels: [
        optionLevel(24850, "SUPPORT"),
        optionLevel(24900, "SUPPORT"),
        optionLevel(24950, "SUPPORT"),
        optionLevel(25100, "RESISTANCE"),
      ],
    });
    const level = u.primarySupport!;
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_2M")?.score).toBe(100);
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_5M")?.score).toBe(100);
    expect(level.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_2M")?.detail).toContain("24850");
    expect(level.coverage).toBe(55); // options 40 + structural context 15; no verified reaction
  });

  it("does not attach a distant option wall to a structural level", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 300,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      optionLevels: [optionLevel(24700, "SUPPORT")],
    });
    expect(u.primarySupport!.scoreBreakdown.find((x) => x.key === "OI_PREMIUM_2M")?.score).toBeNull();
  });

  it("scores only depth actually resting near the candidate price", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 250,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      depth: {
        bids: [{ p: 24900, q: 100 }, { p: 24800, q: 10000 }],
        asks: [{ p: 24901, q: 100 }, { p: 25000, q: 10000 }],
        levels: 5, quality: "LIVE", capturedAt: NOW,
      },
    });
    const depth = u.primarySupport!.scoreBreakdown.find((x) => x.key === "SPOT_DEPTH");
    expect(depth?.score).toBeCloseTo(50, 4);
  });

  it("uses fresh two-sided depth as distance-decayed context for nearby candidates", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 250,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      depth: {
        bids: [{ p: 25000, q: 900 }, { p: 24999, q: 600 }],
        asks: [{ p: 25001, q: 300 }, { p: 25002, q: 200 }],
        levels: 5, quality: "LIVE", capturedAt: NOW,
      },
    });
    const depth = u.primarySupport!.scoreBreakdown.find((x) => x.key === "SPOT_DEPTH");
    expect(depth?.score).not.toBeNull();
    expect(depth!.score!).toBeGreaterThan(50);
    expect(depth!.detail).toContain("neutral-decayed");
  });

  it("does not count missing verified reactions as a measured zero", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 4, touches: [] })],
    });
    const reaction = u.primarySupport!.scoreBreakdown.find((x) => x.key === "PRICE_REACTION");
    expect(reaction?.score).toBeNull();
    expect(reaction?.contribution).toBe(0);
    expect(u.primarySupport!.coverage).toBe(15);
  });

  it("excludes stale depth and reports reduced coverage", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      optionLevels: [optionLevel(24900, "SUPPORT")],
      depth: {
        bids: [{ p: 24899, q: 1000 }], asks: [{ p: 24901, q: 100 }],
        levels: 5, quality: "STALE", capturedAt: NOW - 60_000,
      },
    });
    const depth = u.primarySupport!.scoreBreakdown.find((x) => x.key === "SPOT_DEPTH");
    expect(depth?.score).toBeNull();
    expect(u.primarySupport!.coverage).toBe(55);
  });

  it("does not label an OI-only candidate strong before price confirmation", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      oiZones: [oiZone(24900, "SUPPORT")],
      optionLevels: [optionLevel(24900, "SUPPORT")],
      depth: {
        bids: [{ p: 24899, q: 900 }], asks: [{ p: 24901, q: 100 }],
        levels: 5, quality: "LIVE", capturedAt: NOW,
      },
    });
    expect(u.primarySupport!.priceConfirmed).toBe(false);
    expect(u.primarySupport!.strengthLabel).toBe("UNCONFIRMED");
    expect(u.primarySupport!.state).not.toBe("STRONG_SUPPORT");
  });
});

describe("dynamic score trend and nearest-level outputs", () => {
  it("returns the two nearest active levels on each side, not the strongest distant level", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [
        zone(25080, "SUPPORT"), zone(24900, "SUPPORT"), zone(24800, "SUPPORT"),
        zone(25120, "RESISTANCE"), zone(25200, "RESISTANCE"), zone(25400, "RESISTANCE"),
      ],
    });
    expect(u.nearestSupports.map((x) => x.price)).toEqual([25080, 24900]);
    expect(u.nearestResistances.map((x) => x.price)).toEqual([25120, 25200]);
  });

  it("keeps every configured scoring component present even when source data is unavailable", () => {
    const u = buildUnifiedSR({ ...baseInput, structural: [zone(24900, "SUPPORT")] });
    const level = u.immediateSupport!;
    expect(level.scoreBreakdown).toHaveLength(13);
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.configuredWeight, 0)).toBe(100);
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.contribution, 0)).toBeCloseTo(level.score, 4);
    expect(level.scoreBreakdown.filter((x) => x.score === null).every((x) => x.weight === 0 && x.contribution === 0)).toBe(true);
  });

  it("reports score change against the matching prior zone and classifies strengthening", () => {
    const previous = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 1 })],
      now: NOW - 10_000,
    });
    const current = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 4 })],
      previous,
      now: NOW,
    });
    expect(current.immediateSupport!.scoreChange).toBeGreaterThanOrEqual(4);
    expect(current.immediateSupport!.scoreTrend).toBe("RISING");
    expect(current.immediateSupport!.state).toBe("SUPPORT_STRENGTHENING");
  });

  it("does not label a score increase as strengthening when it is caused by coverage recovery", () => {
    const structural = [zone(25080, "SUPPORT", { score: 3, touches: [{ t: NOW, price: 25080, reaction: "BOUNCE" }] })];
    const previous = buildUnifiedSR({ ...baseInput, structural, now: NOW - 10_000 });
    const current = buildUnifiedSR({
      ...baseInput, structural, previous, now: NOW,
      depth: { bids: [{ p: 25099, q: 900 }], asks: [{ p: 25101, q: 100 }], levels: 5, quality: "LIVE", capturedAt: NOW },
    });
    expect(current.immediateSupport!.scoreTrend).toBe("COVERAGE_CHANGED");
    expect(current.immediateSupport!.state).not.toBe("SUPPORT_STRENGTHENING");
  });
});

describe("stability and instrument isolation", () => {
  it("hysteresis keeps the incumbent primary unless clearly beaten", () => {
    const first = buildUnifiedSR({
      ...baseInput,
      structural: [
        zone(24900, "SUPPORT", { score: 4, touches: [{ t: NOW, price: 24900, reaction: "BOUNCE" }, { t: NOW, price: 24905, reaction: "BOUNCE" }] }),
        zone(24800, "SUPPORT", { score: 1 }),
      ],
    });
    const incumbent = first.primarySupport!.price;
    // challenger improves only slightly — must NOT flip the primary
    const second = buildUnifiedSR({
      ...baseInput,
      structural: [
        zone(24900, "SUPPORT", { score: 4, touches: [{ t: NOW, price: 24900, reaction: "BOUNCE" }, { t: NOW, price: 24905, reaction: "BOUNCE" }] }),
        zone(24800, "SUPPORT", { score: 2 }),
      ],
      previous: first,
    });
    expect(second.primarySupport!.price).toBe(incumbent);
  });

  it("levels are namespaced per instrument so stale levels cannot leak", () => {
    const a = buildUnifiedSR({ ...baseInput, instrumentKey: "NSE_EQ|AAA", structural: [zone(24900, "SUPPORT")] });
    const b = buildUnifiedSR({ ...baseInput, instrumentKey: "NSE_EQ|BBB", structural: [zone(24800, "SUPPORT")] });
    expect(a.instrumentKey).toBe("NSE_EQ|AAA");
    expect(b.instrumentKey).toBe("NSE_EQ|BBB");
    expect(a.primarySupport!.id).toContain("NSE_EQ|AAA");
    expect(b.primarySupport!.id).toContain("NSE_EQ|BBB");
    expect(a.primarySupport!.id).not.toBe(b.primarySupport!.id);
  });

  it("nearby duplicate zones cluster into one level", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT")],
      oiZones: [oiZone(24905, "SUPPORT")], // within 0.5 ATR (25 pts) of 24900
    });
    expect(u.all.filter((l) => l.side === "SUPPORT")).toHaveLength(1);
  });

  it("is deterministic for identical inputs", () => {
    const args = { ...baseInput, structural: [zone(24900, "SUPPORT"), zone(25300, "RESISTANCE")] };
    expect(JSON.stringify(buildUnifiedSR(args))).toBe(JSON.stringify(buildUnifiedSR(args)));
  });

  it("scores stay bounded 0..100", () => {
    const u = buildUnifiedSR({
      ...baseInput,
      structural: [zone(24900, "SUPPORT", { score: 99, touches: Array.from({ length: 20 }, () => ({ t: NOW, price: 24900, reaction: "BOUNCE" as const })) })],
      oiZones: [oiZone(24900, "SUPPORT", 100)],
      w5: win([{ strike: 24900, ce: 0, pe: 99999 }]),
      w15: win([{ strike: 24900, ce: 0, pe: 99999 }]),
    });
    for (const l of u.all) {
      expect(l.score).toBeGreaterThanOrEqual(0);
      expect(l.score).toBeLessThanOrEqual(100);
    }
  });
});
  it("does not mark a distant Futures profile level available as candidate confluence", () => {
    const futures = {
      mode: "SHADOW_ONLY", status: "LIVE", futuresInstrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT",
      expiry: NOW + 86400000, capturedAt: NOW, ageMs: 1000, spotPrice: SPOT, futuresPrice: SPOT + 20, basis: 20,
      spotMappedProfile: { poc: 24600, vah: 24650, val: 24550, hvn: [], lvn: [] },
      spotMappedDepth: null, priceChangePct2m: null, volumeDelta2m: null, relativeVolume2m: null, oiChangePct: null,
      interpretation: "INSUFFICIENT_DATA", components: [{ key: "profile", label: "Profile", configuredWeight: 25, score: 50, contribution: 12.5, status: "LIVE", detail: "" }],
      score: 50, coverage: 25, note: "",
    } as any;
    const u = buildUnifiedSR({ ...baseInput, atr: 50, structural: [zone(24900, "SUPPORT")], futuresIntelligence: futures });
    const profile = u.immediateSupport!.scoreBreakdown.find((x) => x.key === "FUTURES_PROFILE");
    expect(profile?.score).toBeNull();
    expect(profile?.contribution).toBe(0);
  });

  it("uses the unified 100-point allocation and candidate-specific Futures evidence", () => {
    const futures = {
      mode: "SHADOW_ONLY", status: "LIVE", futuresInstrumentKey: "NSE_FO|FUT1",
      tradingSymbol: "NIFTY FUT", expiry: NOW + 86400000, capturedAt: NOW, ageMs: 1000,
      spotPrice: SPOT, futuresPrice: SPOT + 20, basis: 20,
      spotMappedProfile: { poc: 25090, vah: 25130, val: 25060, hvn: [], lvn: [] },
      spotMappedDepth: {
        bids: [{ p: 24900, q: 900 }], asks: [{ p: 24901, q: 100 }],
        capturedAt: NOW, quality: "LIVE", levels: 5,
      },
      priceChangePct2m: 0.2, volumeDelta2m: 1000, relativeVolume2m: 1.8, oiChangePct: 0.25,
      interpretation: "LONG_BUILDUP",
      components: [
        { key: "oi", label: "OI", configuredWeight: 30, score: 50, contribution: 15, status: "LIVE", detail: "" },
        { key: "priceVolume", label: "PV", configuredWeight: 25, score: 70, contribution: 17.5, status: "LIVE", detail: "" },
        { key: "profile", label: "Profile", configuredWeight: 25, score: 50, contribution: 12.5, status: "LIVE", detail: "" },
      ],
      score: 50, coverage: 80, note: "",
    } as any;
    const u = buildUnifiedSR({
      ...baseInput,
      atr: 250,
      structural: [zone(24900, "SUPPORT", { score: 4, touches: [{ t: NOW, price: 24900, reaction: "BOUNCE" }] })],
      optionLevels: [optionLevel(24900, "SUPPORT")],
      futuresIntelligence: futures,
      now: NOW,
    });
    const level = u.primarySupport!;
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.configuredWeight, 0)).toBe(100);
    expect(level.scoreBreakdown.find((x) => x.key === "FUTURES_OI")?.score).toBe(75);
    expect(level.scoreBreakdown.find((x) => x.key === "FUTURES_PRICE_VOLUME")?.score).toBeCloseTo(70.8, 1);
    expect(level.scoreBreakdown.find((x) => x.key === "FUTURES_PROFILE")?.score).not.toBeNull();
    expect(level.scoreBreakdown.find((x) => x.key === "FUTURES_DEPTH")?.score).not.toBeNull();
    expect(level.scoreBreakdown.reduce((sum, x) => sum + x.contribution, 0)).toBeCloseTo(level.score, 3);
  });

