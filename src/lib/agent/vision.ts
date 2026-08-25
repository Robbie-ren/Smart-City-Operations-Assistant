/**
 * Multimodal incident reporting.
 *
 * The pipeline is deliberately two stages rather than one:
 *
 *   photo ──> assessIncidentImage()  (vision model: what can you SEE?)
 *               │
 *               ├── operator's typed note (optional)
 *               ▼
 *          classifyIncident()  (the EXISTING text classifier, unmodified)
 *               │
 *               ▼
 *          IncidentClassification ──> incident store ──> everything downstream
 *
 * One combined vision+classification call would have been shorter, but it would
 * have duplicated the classifier's knowledge of districts, departments and
 * severity policy in a second prompt, and the two would drift. Splitting it
 * keeps a single source of truth for classification and makes the image just
 * another way of producing text for it. It also means the eval suite's
 * `classify` cases still cover the exact code path a photo report ends up in.
 *
 * Both stages run through `chatModel()`, so token accounting and LangSmith
 * tracing work with no changes to either.
 */
import { chatModel, assertOpenAIKey } from "./model";
import { classifyIncident } from "./capabilities";
import { ImageAssessmentSchema } from "./schemas";
import type { IncidentClassification } from "./schemas";
import type { ImageAssessment } from "@/lib/types";
import { resolveDistrict } from "@/lib/city";
import { addReportedIncident } from "@/lib/incidentStore";
import type { Incident } from "@/lib/types";

const ASSESS_SYSTEM = `You are looking at a photo submitted to a city operations centre by a
field officer or a resident. Report only what the image actually shows.

Your job is observation, not dispatch. Another system decides which district and which
department this belongs to — you do not know the city's geography, so never guess a
location from scenery, architecture, or vegetation. Only report a place name you can
literally read in the image.

Incident types you may assign:
- traffic_accident: a collision, a vehicle off the road, a vehicle on its side.
- road_blockage: something physically obstructing a road — a fallen tree, debris, a
  collapsed structure, an abandoned vehicle.
- water_issue: flooding, water across a road, a burst main, a surfacing leak.
- power_outage: downed lines, a failed substation, a dark street, a leaning pole.
- complaint: a nuisance or a service request with no immediate hazard.
- waste: dumped rubbish, an overflowing bin, fly-tipping.
- weather: storm damage, ice, or hazardous conditions not better described above.

Severity from the image alone:
- high: anyone visibly at risk, a person in or near the hazard, live electrical
  equipment, deep or fast-moving water, a road fully impassable.
- medium: clear disruption or damage with no one visibly at risk.
- low: a nuisance, minor damage, or a routine service request.

Set identifiable to FALSE — and leave type and severity null — whenever the image does
not plainly show one of those types. That includes an ordinary street scene with nothing
wrong, an indoor photo, a screenshot, an image too dark or too blurred to read, a
close-up with no context, or anything unrelated to city operations. A confident wrong
label costs an operator more than an honest "I cannot tell from this". Do not stretch to
fit a category.

Where several types could apply, choose the one describing the immediate hazard: a tree
across a road with a cable pulled down is a power_outage if the cable is live, otherwise
a road_blockage.`;

/**
 * Rejects anything that is not an inline image data URL before it reaches the
 * model. A remote URL would make the server fetch an arbitrary address on the
 * caller's behalf, so only base64 inline data is accepted.
 */
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/** ~6MB of base64, comfortably inside Vercel's request body limit. */
const MAX_DATA_URL_CHARS = 6_000_000;

export function assertUsableImage(dataUrl: string): void {
  if (!DATA_URL.test(dataUrl)) {
    throw new Error(
      "The image must be an inline PNG, JPEG, WebP or GIF data URL. Remote URLs are not accepted."
    );
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    throw new Error("That image is too large. Please use one under about 4MB.");
  }
}

export async function assessIncidentImage(
  dataUrl: string,
  note?: string
): Promise<ImageAssessment> {
  assertOpenAIKey();
  assertUsableImage(dataUrl);

  // The quality tier is gpt-4o, which is vision-capable; the fast tier's
  // gpt-4o-mini is too, but reading a scene for hazards is exactly the kind of
  // judgement the quality model is reserved for elsewhere in this project.
  const model = chatModel("quality").withStructuredOutput(ImageAssessmentSchema, {
    name: "assess_incident_image",
  });

  // The note is given as context but explicitly subordinated to the image, so a
  // mistaken caller description cannot talk the model out of what it can see.
  const promptText = note?.trim()
    ? `Assess this photo. The person submitting it wrote: "${note.trim()}"

Treat that note as a claim, not as fact. If the image does not support it, describe what the image actually shows and say so.`
    : "Assess this photo. No description was submitted with it.";

  return (await model.invoke(
    [
      { role: "system", content: ASSESS_SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: promptText },
          { type: "image_url", image_url: { url: dataUrl, detail: "auto" } },
        ],
      },
    ],
    { runName: "capability:assess_incident_image" }
  )) as ImageAssessment;
}

/**
 * Turns a photo assessment into the kind of prose the text classifier already
 * handles. The classifier is not told to trust it: the assessment is labelled
 * as coming from a photo so the classifier weighs it like any other second-hand
 * report, which is what keeps its severity and department policy authoritative.
 */
export function composeReportText(
  assessment: ImageAssessment | null,
  note: string | null
): string {
  const parts: string[] = [];

  if (note?.trim()) parts.push(`Reported by operator: ${note.trim()}`);

  if (assessment) {
    parts.push(`Photo submitted with this report. Analysis of the photo:`);
    parts.push(assessment.visible);

    if (assessment.identifiable) {
      parts.push(
        `The photo appears to show a ${assessment.type?.replace(/_/g, " ")} of ${assessment.severity} apparent severity.`
      );
    } else if (assessment.unclear_reason) {
      parts.push(`The photo could not be classified: ${assessment.unclear_reason}`);
    }

    if (assessment.location_hint) {
      parts.push(`A place name legible in the photo: ${assessment.location_hint}.`);
    }
    if (assessment.safety_concerns.length > 0) {
      parts.push(`Hazards visible in the photo: ${assessment.safety_concerns.join("; ")}.`);
    }
  }

  return parts.join("\n");
}

export interface ReportResult {
  incident: Incident | null;
  assessment: ImageAssessment | null;
  classification: IncidentClassification | null;
  /** Set when nothing could be filed, with the reason to show the operator. */
  rejected: string | null;
  elapsed_ms: number;
}

export interface ReportInput {
  text?: string | null;
  image?: string | null;
}

/**
 * Files a new incident from a typed note, a photo, or both.
 *
 * Returns `rejected` rather than throwing when the submission simply does not
 * describe an incident — an unreadable photo with no note is a normal outcome,
 * not a server error, and the operator needs to be told which it was.
 */
export async function fileIncidentReport(input: ReportInput): Promise<ReportResult> {
  const started = Date.now();
  const note = input.text?.trim() || null;
  const image = input.image?.trim() || null;

  if (!note && !image) {
    return {
      incident: null,
      assessment: null,
      classification: null,
      rejected: "Add a description, a photo, or both.",
      elapsed_ms: Date.now() - started,
    };
  }

  const assessment = image ? await assessIncidentImage(image, note ?? undefined) : null;

  // The honest-refusal path. An unreadable photo with nothing written alongside
  // it gives the classifier nothing to work from, and inventing a type here is
  // exactly the failure this feature has to avoid.
  if (assessment && !assessment.identifiable && !note) {
    return {
      incident: null,
      assessment,
      classification: null,
      rejected:
        assessment.unclear_reason ??
        "The image does not clearly show an identifiable incident type. Add a short description and file it again.",
      elapsed_ms: Date.now() - started,
    };
  }

  const classification = await classifyIncident(composeReportText(assessment, note));

  // The classifier answers with a district name; normalise it so the map and
  // every location filter match on the same string the seed data uses.
  const district = resolveDistrict(classification.location);

  const incident = addReportedIncident({
    type: classification.type,
    severity: classification.severity,
    location: district?.name ?? "Unknown",
    description: reportDescription(assessment, note, classification),
    photo: image ?? undefined,
    photo_assessment: assessment ?? undefined,
  });

  return {
    incident,
    assessment,
    classification,
    rejected: null,
    elapsed_ms: Date.now() - started,
  };
}

/**
 * The description that lands in the incident log, and therefore in front of the
 * agent when it searches incidents later. Seed descriptions are one or two
 * factual sentences, so this matches that register rather than dumping the
 * whole assessment in.
 */
function reportDescription(
  assessment: ImageAssessment | null,
  note: string | null,
  classification: IncidentClassification
): string {
  if (note && assessment?.identifiable) {
    return `${note} Photo confirms: ${assessment.visible}`;
  }
  if (note && assessment) {
    return `${note} A photo was submitted but could not be classified from the image alone.`;
  }
  if (note) return note;
  if (assessment) return `Reported by photo. ${assessment.visible}`;
  return classification.reasoning;
}
