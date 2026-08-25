import { NextResponse } from "next/server";
import { submitCitizenReport } from "@/lib/citizenIntake";
import { getCitizenReportsFor } from "@/lib/incidentStore";

export const runtime = "nodejs";
// Vision then classification, same as /api/report — well past the 10s default.
export const maxDuration = 60;

/** Upstream failures, phrased for a member of the public rather than an operator. */
function citizenMessage(raw: string): string {
  const message = raw.toLowerCase();

  if (message.includes("openai_api_key")) {
    return "The reporting service is not configured right now. Please try again later.";
  }
  if (message.includes("data url") || message.includes("too large")) {
    return raw;
  }
  if (message.includes("rate limit") || message.includes("429")) {
    return "The service is busy right now. Please wait a few seconds and submit again.";
  }
  if (message.includes("timeout") || message.includes("aborted")) {
    return "That took too long to process. Try a smaller photo, or submit without one.";
  }
  if (message.includes("invalid_image") || message.includes("unsupported image")) {
    return "That image could not be read. Please try a PNG or JPEG.";
  }
  return "Your report could not be submitted. Please try again.";
}

export async function POST(request: Request) {
  let body: {
    reported_by?: string;
    description?: string;
    location?: string;
    image?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await submitCitizenReport({
      reported_by: body.reported_by,
      description: body.description,
      location: body.location,
      image: body.image,
    });

    // A complaint that could not be classified comes back as a 200 with a
    // reason. Nothing failed; the answer is "this is not something we can file".
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message;
    console.error("[/api/citizen]", message);
    return NextResponse.json(
      { error: citizenMessage(message), detail: message.slice(0, 300) },
      { status: 500 }
    );
  }
}

/** The complaints linked to one incident, for the operator's detail card. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("incident_id");
  if (!id) {
    return NextResponse.json({ error: "incident_id is required." }, { status: 400 });
  }

  return NextResponse.json({ reports: getCitizenReportsFor(id) });
}
