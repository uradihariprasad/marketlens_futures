import type { Quote } from "./types";

export type FuturesEvidenceStatus = "LIVE" | "STALE" | "PARTIAL" | "UNAVAILABLE";
export interface FuturesShadowInput {
  instrumentKey: string;
  tradingSymbol: string;
  expiry: number | null;
  future: Quote | null;
  spot: Quote | null;
  history: {
    at: number;
    oi: number | null; oiAt?: number | null;
    volume: number | null; volumeAt?: number | null;
    ltp: number | null; ltpAt?: number | null;
  }[];
  profile: { mode?: string; poc: number | null; vah: number | null; val: number | null; hvn: number[]; lvn: number[] } | null;
  now?: number;
}
export interface FuturesIntelligence {
  mode: "SHADOW_ONLY";
  status: FuturesEvidenceStatus;
  futuresInstrumentKey: string;
  tradingSymbol: string;
  expiry: number | null;
  capturedAt: number | null;
  ageMs: number | null;
  spotPrice: number | null;
  futuresPrice: number | null;
  basis: number | null;
  spotMappedProfile: { poc: number | null; vah: number | null; val: number | null; hvn: number[]; lvn: number[] } | null;
  /** Futures depth translated into spot-price coordinates using the same live basis. */
  spotMappedDepth: { bids: { p: number; q: number }[]; asks: { p: number; q: number }[]; capturedAt: number; quality: string; levels: 0 | 1 | 5 } | null;
  priceChangePct2m: number | null;
  volumeDelta2m: number | null;
  relativeVolume2m: number | null;
  oiChangePct: number | null;
  interpretation: "LONG_BUILDUP" | "SHORT_BUILDUP" | "SHORT_COVERING" | "LONG_UNWINDING" | "MIXED" | "INSUFFICIENT_DATA";
  components: { key: string; label: string; configuredWeight: number; score: number | null; contribution: number; status: FuturesEvidenceStatus; detail: string }[];
  score: number | null;
  coverage: number;
  note: string;
}

const weights = { oi: 30, priceVolume: 25, profile: 25, basis: 10, depth: 10 } as const;
const clamp = (v: number) => Math.max(0, Math.min(100, v));
const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

export function buildFuturesIntelligence(input: FuturesShadowInput): FuturesIntelligence {
  const now = input.now ?? Date.now();
  const q = input.future;
  const ageMs = q ? Math.max(0, now - q.localTs) : null;
  const rawFutureAge = q ? now - q.localTs : null;
  const fresh = !!q && q.quality === "LIVE" && rawFutureAge !== null && rawFutureAge >= -2_000 && rawFutureAge <= 25_000 && finite(q.ltp);
  const hist = [...input.history].sort((a, b) => a.at - b.at);
  // Select each field independently using its actual observation timestamp.
  // Legacy rows without field timestamps are accepted only when the field is
  // non-null; new rows never inherit a timestamp for carried-forward values.
  const fieldAt = (row: typeof hist[number], field: "oi" | "volume" | "ltp") => {
    const explicit = row[`${field}At`];
    // Explicit null means the current REST response did NOT observe this
    // field; only undefined is a legacy row without per-field timestamps.
    if (explicit === null) return null;
    if (typeof explicit === "number") return explicit;
    return row[field] !== null ? row.at : null;
  };
  const priorField = (field: "oi" | "volume" | "ltp", ms: number) =>
    [...hist].reverse().find((row) => {
      const observedAt = fieldAt(row, field);
      return observedAt !== null && observedAt <= now - ms && finite(row[field]);
    }) ?? null;
  const oiTwo = priorField("oi", 2 * 60_000);
  const oiFive = priorField("oi", 5 * 60_000);
  const priceTwo = priorField("ltp", 2 * 60_000);
  const priceFive = priorField("ltp", 5 * 60_000);
  const volumeTwo = priorField("volume", 2 * 60_000);
  // OI windows are independent. A 2m observation must never masquerade as 5m.
  const oiDelta2m = fresh && finite(q?.oi) && finite(oiTwo?.oi) ? q.oi - oiTwo.oi : null;
  const oiDelta5m = fresh && finite(q?.oi) && finite(oiFive?.oi) ? q.oi - oiFive.oi : null;
  // Choose the longest window that has BOTH an OI and price baseline. A 5m
  // OI-only baseline must not block a valid aligned 2m OI+price pair.
  const validFiveMinutePrice = finite(priceFive?.ltp) && priceFive!.ltp! > 0;
  const validTwoMinutePrice = finite(priceTwo?.ltp) && priceTwo!.ltp! > 0;
  const oiWindow = oiDelta5m !== null && validFiveMinutePrice ? "5m"
    : oiDelta2m !== null && validTwoMinutePrice ? "2m" : null;
  const oiDelta = oiWindow === "5m" ? oiDelta5m : oiWindow === "2m" ? oiDelta2m : null;
  const oiBase = oiWindow === "5m" ? oiFive?.oi : oiWindow === "2m" ? oiTwo?.oi : null;
  const oiChangePct = oiDelta !== null && finite(oiBase) && oiBase > 0 ? oiDelta / oiBase * 100 : null;
  // Pair OI and price changes over the same window for buildup classification.
  const positioningPriceBase = (oiWindow === "5m" ? priceFive?.ltp : oiWindow === "2m" ? priceTwo?.ltp : null) ?? null;
  const positioningPxDeltaPct = fresh && finite(q?.ltp) && finite(positioningPriceBase) && positioningPriceBase > 0
    ? ((q.ltp - positioningPriceBase) / positioningPriceBase) * 100 : null;
  const pxBase = priceTwo?.ltp ?? null;
  const pxDeltaPct = fresh && finite(q?.ltp) && finite(pxBase) && pxBase > 0 ? ((q.ltp - pxBase) / pxBase) * 100 : null;
  const volBase = volumeTwo?.volume ?? null;
  const volumeDelta = fresh && finite(q?.volumeCum) && finite(volBase) ? q.volumeCum - volBase : null;
  const historicalTwoMinuteDeltas: number[] = [];
  for (const row of hist) {
    if (!finite(row.volume) || fieldAt(row, "volume") === null) continue;
    const base = [...hist].reverse().find((candidate) =>
      finite(candidate.volume) && fieldAt(candidate, "volume") !== null
      && fieldAt(candidate, "volume")! <= row.at - 2 * 60_000
    );
    if (base && finite(base.volume)) {
      const delta = row.volume - base.volume;
      if (delta > 0) historicalTwoMinuteDeltas.push(delta);
    }
  }
  const recentVolumeDeltas = historicalTwoMinuteDeltas.slice(-12).sort((a, b) => a - b);
  const medianTwoMinuteVolume = recentVolumeDeltas.length >= 3
    ? recentVolumeDeltas[Math.floor(recentVolumeDeltas.length / 2)] : null;
  const relativeVolume2m = volumeDelta !== null && volumeDelta > 0 && medianTwoMinuteVolume !== null && medianTwoMinuteVolume > 0
    ? volumeDelta / medianTwoMinuteVolume : null;
  let interpretation: FuturesIntelligence["interpretation"] = "INSUFFICIENT_DATA";
  if (oiDelta !== null && positioningPxDeltaPct !== null) {
    if (oiDelta > 0 && positioningPxDeltaPct > 0) interpretation = "LONG_BUILDUP";
    else if (oiDelta > 0 && positioningPxDeltaPct < 0) interpretation = "SHORT_BUILDUP";
    else if (oiDelta < 0 && positioningPxDeltaPct > 0) interpretation = "SHORT_COVERING";
    else if (oiDelta < 0 && positioningPxDeltaPct < 0) interpretation = "LONG_UNWINDING";
    else interpretation = "MIXED";
  }
  // This layer has no S/R level price input, so it cannot decide whether a
  // positioning pattern confirms support or resistance. Score data availability
  // neutrally; expose the directional positioning label as context only.
  const oiScore = oiDelta !== null && (oiDelta2m !== null || oiDelta5m !== null) && interpretation !== "INSUFFICIENT_DATA" ? 50 : null;
  const pvScore = pxDeltaPct !== null && relativeVolume2m !== null ? clamp(50 + Math.sign(pxDeltaPct) * Math.min(35, Math.max(0, relativeVolume2m - 0.5) * 20)) : null;
  const spotAgeMs = input.spot ? Math.max(0, now - input.spot.localTs) : null;
  const rawSpotAge = input.spot ? now - input.spot.localTs : null;
  const spotFresh = !!input.spot && input.spot.quality === "LIVE" && rawSpotAge !== null && rawSpotAge >= -2_000 && rawSpotAge <= 25_000 && finite(input.spot.ltp);
  const basis = fresh && spotFresh && finite(q?.ltp) && finite(input.spot?.ltp) ? q.ltp - input.spot.ltp : null;
  const profileAvailable = !!input.profile && input.profile.mode !== "UNAVAILABLE"
    && [input.profile.poc, input.profile.vah, input.profile.val].some(finite);
  const depthAvailable = fresh && !!q && q.depthLevels > 0 && (q.bids?.length ?? 0) > 0 && (q.asks?.length ?? 0) > 0;
  const bidQty = depthAvailable ? (q!.bids ?? []).reduce((s, x) => s + x.q, 0) : 0;
  const askQty = depthAvailable ? (q!.asks ?? []).reduce((s, x) => s + x.q, 0) : 0;
  const depthScore = depthAvailable && bidQty + askQty > 0 ? clamp((bidQty / (bidQty + askQty)) * 100) : null;
  const mapped = basis !== null && profileAvailable && input.profile ? {
    poc: finite(input.profile.poc) ? input.profile.poc - basis : null,
    vah: finite(input.profile.vah) ? input.profile.vah - basis : null,
    val: finite(input.profile.val) ? input.profile.val - basis : null,
    hvn: input.profile.hvn.map((x) => x - basis), lvn: input.profile.lvn.map((x) => x - basis),
  } : null;
  const mappedDepth = basis !== null && depthAvailable && q ? {
    bids: (q.bids ?? []).map((x) => ({ p: x.p - basis, q: x.q })),
    asks: (q.asks ?? []).map((x) => ({ p: x.p - basis, q: x.q })),
    capturedAt: q.localTs, quality: q.quality, levels: q.depthLevels,
  } : null;
  const rows = [
    { key: "oi", label: "Futures OI positioning", configuredWeight: weights.oi, score: oiScore, status: oiScore === null ? "UNAVAILABLE" as const : "LIVE" as const, detail: oiScore === null ? "Need fresh OI plus independent timestamped 2m and/or 5m baseline" : `${interpretation} (${oiWindow ?? "no window"} aligned OI/price reference); ΔOI 2m ${oiDelta2m === null ? "N/A" : `${oiDelta2m > 0 ? "+" : ""}${oiDelta2m}`} · 5m ${oiDelta5m === null ? "N/A" : `${oiDelta5m > 0 ? "+" : ""}${oiDelta5m}`}; positioning context only, not level-direction confirmation` },
    { key: "priceVolume", label: "Price + relative volume", configuredWeight: weights.priceVolume, score: pvScore, status: pvScore === null ? "UNAVAILABLE" as const : "LIVE" as const, detail: pvScore === null ? "Need fresh price plus at least three historical 2m volume baselines" : `2m price change ${pxDeltaPct!.toFixed(3)}%; volume delta ${volumeDelta}; relative volume ${relativeVolume2m!.toFixed(2)}x; momentum context only` },
    { key: "profile", label: "Futures volume profile", configuredWeight: weights.profile, score: profileAvailable ? 50 : null as number | null, status: profileAvailable ? "LIVE" as const : "UNAVAILABLE" as const, detail: profileAvailable ? `Validated profile supplied; candidate-specific POC/VAH/VAL confluence is scored per S/R level${input.profile?.mode ? ` (${input.profile.mode})` : ""}` : "Futures candle profile unavailable; no profile points awarded" },
    { key: "basis", label: "Spot-futures basis", configuredWeight: weights.basis, score: basis === null ? null : 50, status: basis === null ? "UNAVAILABLE" as const : "LIVE" as const, detail: basis === null ? "Need simultaneously fresh spot and matching-expiry futures quotes" : `Basis ${basis.toFixed(2)} points; neutral context score` },
    { key: "depth", label: "Futures market depth", configuredWeight: weights.depth, score: depthScore, status: depthScore === null ? "UNAVAILABLE" as const : "LIVE" as const, detail: depthScore === null ? "Fresh two-sided depth unavailable" : `Top-book bid quantity share ${depthScore.toFixed(1)}% (context only; not proof of defence)` },
  ];
  const earned = rows.reduce((s, r) => s + (r.score === null ? 0 : r.score * r.configuredWeight / 100), 0);
  const coverage = rows.reduce((s, r) => s + (r.score === null ? 0 : r.configuredWeight), 0);
  const status: FuturesEvidenceStatus = !q ? "UNAVAILABLE" : !fresh ? "STALE" : coverage === 100 ? "LIVE" : "PARTIAL";
  return {
    mode: "SHADOW_ONLY", status, futuresInstrumentKey: input.instrumentKey, tradingSymbol: input.tradingSymbol,
    expiry: input.expiry, capturedAt: q?.localTs ?? null, ageMs, spotPrice: input.spot?.ltp ?? null,
    futuresPrice: q?.ltp ?? null, basis, spotMappedProfile: mapped, interpretation,
    spotMappedDepth: mappedDepth,
    priceChangePct2m: pxDeltaPct,
    volumeDelta2m: volumeDelta,
    relativeVolume2m,
    oiChangePct,
    components: rows.map((r) => ({ ...r, contribution: r.score === null ? 0 : r.score * r.configuredWeight / 100 })),
    score: coverage > 0 ? clamp(earned) : null, coverage,
    note: "Futures evidence is supplied to candidate-level unified S/R scoring. This instrument-level score remains diagnostic only. Fixed 100-point denominator; missing inputs reduce coverage. Profile is approximate candle-volume allocation, not trade-derived.",
  };
}
