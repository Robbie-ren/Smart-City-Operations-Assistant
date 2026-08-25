import { NextResponse } from "next/server";
import {
  classifyIncident,
  dailySituationReport,
  detectCascades,
  findCascadeCandidates,
  rankPriorities,
} from "@/lib/agent/capabilities";
import { riskForecast } from "@/lib/agent/risk";
import { generateCoordinationPlan } from "@/lib/agent/coordination";

export const runtime = "nodejs";
export const maxDuration = 60;

type Action = "classify" | "priorities" | "cascades" | "sitrep" | "risk" | "coordinate";

const ACTIONS: Action[] = [
  "classify",
  "priorities",
  "cascades",
  "sitrep",
  "risk",
  "coordinate",
];

export async function POST(request: Request) {
  let body: {
    action?: string;
    text?: string;
    window_minutes?: number;
    incident_id?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const action = body.action as Action | undefined;
  if (!action || !ACTIONS.includes(action)) {
    return NextResponse.json(
      { error: `action must be one of: ${ACTIONS.join(", ")}` },
      { status: 400 }
    );
  }

  try {
    const started = Date.now();

    switch (action) {
      case "classify": {
        const text = body.text?.trim();
        if (!text) {
          return NextResponse.json(
            { error: "text is required for classify." },
            { status: 400 }
          );
        }
        const classification = await classifyIncident(text);
        return NextResponse.json({
          action,
          classification,
          elapsed_ms: Date.now() - started,
        });
      }

      case "priorities": {
        const ranking = await rankPriorities();
        return NextResponse.json({
          action,
          ranking,
          elapsed_ms: Date.now() - started,
        });
      }

      case "cascades": {
        const windowMinutes = body.window_minutes ?? 180;
        const analysis = await detectCascades(windowMinutes);
        return NextResponse.json({
          action,
          window_minutes: windowMinutes,
          // The deterministic pre-filter is returned alongside the model's
          // conclusion so the UI can show what was proximity vs what was inferred.
          candidates: findCascadeCandidates(windowMinutes),
          analysis,
          elapsed_ms: Date.now() - started,
        });
      }

      case "sitrep": {
        const { stats, report } = await dailySituationReport();
        return NextResponse.json({
          action,
          stats,
          report,
          elapsed_ms: Date.now() - started,
        });
      }

      case "risk": {
        // The deterministic assessment is returned alongside the model's
        // wording, so the UI can show which rule fired on which numbers
        // rather than asking anyone to take the narrative on trust.
        const { assessments, flagged, forecast } = await riskForecast();
        return NextResponse.json({
          action,
          assessments,
          flagged,
          forecast,
          elapsed_ms: Date.now() - started,
        });
      }

      case "coordinate": {
        const incidentId = body.incident_id?.trim();
        if (!incidentId) {
          return NextResponse.json(
            { error: "incident_id is required for coordinate." },
            { status: 400 }
          );
        }

        const result = await generateCoordinationPlan(incidentId);
        if ("error" in result) {
          return NextResponse.json({ error: result.error }, { status: 400 });
        }

        return NextResponse.json({
          action,
          incident_id: result.incident.id,
          plan: result.plan,
          elapsed_ms: Date.now() - started,
        });
      }
    }
  } catch (err) {
    const message = (err as Error).message;
    console.error(`[/api/capabilities:${action}]`, message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
