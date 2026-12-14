/**
 * Option-chain-only dynamic support/resistance snapshot.
 * This route reads server-cached option-chain observations and never polls
 * Upstox itself. The UI refreshes this derived view every 10 seconds.
 */
import { NextResponse } from "next/server";
import { ensureBoot } from "@/lib/market/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const key = searchParams.get("instrumentKey") ?? "";
  if (!key) return NextResponse.json({ ok: false, state: "FAILED", error: "instrumentKey required" }, { status: 400 });
  const e = await ensureBoot();
  // Prioritise the selected underlying on the next bounded chain-scheduler pass.
  // This does not trigger an extra provider request from this route.
  e.setFocus(key);
  const result = e.getOptionChainSR(key);
  if ("error" in result) {
    return NextResponse.json({ ok: false, state: result.state, error: result.error, asOf: Date.now() }, { status: result.state === "REQUIRES_TOKEN" ? 401 : 202 });
  }
  return NextResponse.json({ ok: true, state: "LOADED", optionChainSR: result, asOf: Date.now() });
}
