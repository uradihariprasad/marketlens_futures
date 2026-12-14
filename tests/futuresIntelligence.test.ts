import { describe, expect, it } from "vitest";
import { buildFuturesIntelligence } from "../src/lib/market/futuresIntelligence";
import type { Quote } from "../src/lib/market/types";

const now = 1_800_000_000_000;
const quote = (patch: Partial<Quote> = {}): Quote => ({
  instrumentKey: "NSE_FO|FUT1", source: "UPSTOX_REST_POLL", exchangeTs: now, lastTradeTs: now,
  localTs: now, ltp: 25100, ltq: 1, volumeCum: 50000, oi: 120000, open: 25000,
  high: 25150, low: 24950, close: 25000, netChange: 100, atp: 25080,
  bid: { p: 25099, q: 100 }, ask: { p: 25101, q: 80 },
  bids: [{ p: 25099, q: 100 }], asks: [{ p: 25101, q: 80 }], depthLevels: 5, quality: "LIVE", ...patch,
});

describe("futures shadow intelligence", () => {
  it("does not award OI or price-volume points without timestamped baselines", () => {
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: now + 86400000, future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }), history: [], profile: null, now });
    expect(result.components.find((x) => x.key === "oi")?.score).toBeNull();
    expect(result.components.find((x) => x.key === "priceVolume")?.score).toBeNull();
    expect(result.basis).toBe(25);
    expect(result.coverage).toBe(20);
    expect(result.mode).toBe("SHADOW_ONLY");
  });
  it("does not treat carried-forward OI/volume values as fresh timestamped baselines", () => {
    const history = [
      { at: now - 6 * 60000, oi: 100000, oiAt: null, volume: 40000, volumeAt: null, ltp: 25000, ltpAt: now - 6 * 60000 },
    ];
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null, future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }), history, profile: null, now });
    expect(result.components.find((x) => x.key === "oi")?.score).toBeNull();
    expect(result.components.find((x) => x.key === "priceVolume")?.score).toBeNull();
  });
  it("falls back to an aligned 2m OI+price pair when the 5m price baseline is missing", () => {
    const history = [
      { at: now - 6 * 60000, oi: 100000, volume: 40000, ltp: 25000 },
      { at: now - 2 * 60000, oi: 110000, volume: 45000, ltp: 25050 },
    ];
    // Explicitly invalidate the 5m price observation while retaining 5m OI.
    history[0].ltp = null as unknown as number;
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null, future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }), history, profile: null, now });
    expect(result.interpretation).toBe("LONG_BUILDUP");
    expect(result.components.find((x) => x.key === "oi")?.detail).toContain("2m aligned");
  });
  it("requires a fresh spot quote before calculating futures basis", () => {
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null, future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", localTs: now - 60000, quality: "STALE" }), history: [], profile: null, now });
    expect(result.basis).toBeNull();
    expect(result.components.find((x) => x.key === "basis")?.score).toBeNull();
  });
  it("labels futures stale and does not use stale quote as live evidence", () => {
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null, future: quote({ localTs: now - 60000, quality: "STALE" }), spot: null, history: [], profile: null, now });
    expect(result.status).toBe("STALE");
    expect(result.score).toBeNull();
  });
  it("classifies price-up and OI-up as long buildup only with a real baseline", () => {
    const history = [
      { at: now - 6 * 60000, oi: 100000, volume: 40000, ltp: 25000 },
      { at: now - 2 * 60000, oi: 110000, volume: 45000, ltp: 25050 },
    ];
    const result = buildFuturesIntelligence({ instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null, future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }), history, profile: null, now });
    expect(result.interpretation).toBe("LONG_BUILDUP");
    expect(result.components.find((x) => x.key === "oi")?.score).not.toBeNull();
  });
  it("maps validated profile and fresh Futures depth into spot coordinates", () => {
    const result = buildFuturesIntelligence({
      instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null,
      future: quote(), spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }),
      history: [],
      profile: { mode: "APPROXIMATE", poc: 25100, vah: 25150, val: 25050, hvn: [25110], lvn: [25080] },
      now,
    });
    expect(result.spotMappedProfile?.poc).toBe(25075);
    expect(result.spotMappedProfile?.vah).toBe(25125);
    expect(result.spotMappedDepth?.bids[0].p).toBe(25074);
    expect(result.components.find((x) => x.key === "profile")?.status).toBe("LIVE");
  });

  it("rejects future-dated quote timestamps", () => {
    const result = buildFuturesIntelligence({
      instrumentKey: "NSE_FO|FUT1", tradingSymbol: "NIFTY FUT", expiry: null,
      future: quote({ localTs: now + 10_000 }),
      spot: quote({ instrumentKey: "NSE_INDEX|NIFTY", ltp: 25075 }),
      history: [], profile: null, now,
    });
    expect(result.status).toBe("STALE");
    expect(result.basis).toBeNull();
  });

});
