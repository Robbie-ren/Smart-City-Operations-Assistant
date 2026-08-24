import { NextResponse } from "next/server";
import { describeGraph } from "@/lib/agent/graph";
import { FAST_MODEL, QUALITY_MODEL, tracingStatus } from "@/lib/agent/model";
import { TOOL_SPECS } from "@/lib/agent/toolRegistry";

export const runtime = "nodejs";

/** Powers the demo panel: what the graph looks like and how it is configured. */
export async function GET() {
  return NextResponse.json({
    ...describeGraph(),
    tools: Object.values(TOOL_SPECS).map((spec) => ({
      name: spec.name,
      description: spec.description,
    })),
    models: { fast: FAST_MODEL, quality: QUALITY_MODEL },
    tracing: tracingStatus(),
  });
}
