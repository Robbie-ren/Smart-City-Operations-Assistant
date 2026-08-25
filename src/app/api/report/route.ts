import { NextResponse } from "next/server";
import { fileIncidentReport } from "@/lib/agent/vision";
import { getReportDetail } from "@/lib/incidentStore";

export const runtime = "nodejs";
// Two model calls in sequence (vision, then classification), so this needs the
// same headroom as the agent routes rather than the 10s Hobby default.
export const maxDuration = 60;

/**
 * Maps an upstream failure to something an operator can act on, the same way
 * /api/chat does. The raw message is kept alongside it for the console.
 */
function operatorMessage(raw: string): string {
  const message = raw.toLowerCase();

  if (message.includes("openai_api_key")) {
    return "The server has no OpenAI API key configured, so the photo cannot be analysed.";
  }
  if (message.includes("data url") || message.includes("too large")) {
    return raw;
  }
  if (message.includes("rate limit") || message.includes("429")) {
    return "The vision model is rate limited right now. Wait a few seconds and file the report again.";
  }
  if (message.includes("timeout") || message.includes("aborted")) {
    return "Analysing the photo took too long. Try a smaller image, or file the report with text only.";
  }
  if (message.includes("invalid_image") || message.includes("unsupported image")) {
    return "That image could not be read. Try a PNG or JPEG.";
  }
  return "The report could not be filed. See the server log for details.";
}

export async function POST(request: Request) {
  let body: { text?: string; image?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await fileIncidentReport({ text: body.text, image: body.image });

    // A submission that could not be classified is a 200 with a reason, not an
    // error: the system worked, and the answer is "this is not an incident".
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    console.error("[/api/report]", message);
    return NextResponse.json(
      { error: operatorMessage(message), detail: message.slice(0, 300) },
      { status: 500 }
    );
  }
}

/**
 * Serves the photo and the raw assessment for one reported incident.
 *
 * These are held back from the Incident object on purpose — incidents travel
 * into model prompts through the `search_incidents` tool, and a base64 image
 * has no business being there. The detail card fetches them here instead.
 */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required." }, { status: 400 });
  }

  const detail = getReportDetail(id);
  if (!detail) {
    return NextResponse.json(
      { error: "No reported incident with that id in this server process." },
      { status: 404 }
    );
  }

  return NextResponse.json(detail);
}
