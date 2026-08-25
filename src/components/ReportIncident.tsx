"use client";

import { useRef, useState } from "react";
import type { Incident } from "@/lib/types";
import type { ImageAssessment } from "@/lib/types";
import type { IncidentClassification } from "@/lib/agent/schemas";

/**
 * Longest edge of the uploaded image, in pixels.
 *
 * Downscaling in the browser rather than on the server is what keeps this
 * feature inside the platform's request body limit and off the slow path: a
 * modern phone photo is 3-6MB, and the vision model gains nothing from the
 * extra resolution. It also means the base64 held in server memory per report
 * is tens of kilobytes rather than megabytes.
 */
const MAX_EDGE = 1280;
const JPEG_QUALITY = 0.82;

/** Guard before we even try to read the file, so a mistake fails fast. */
const MAX_INPUT_BYTES = 12 * 1024 * 1024;

interface ReportResponse {
  incident: Incident | null;
  assessment: ImageAssessment | null;
  classification: IncidentClassification | null;
  rejected: string | null;
  elapsed_ms: number;
}

/**
 * Reads a File, draws it to a canvas at a bounded size, and returns a JPEG data
 * URL. Canvas also strips EXIF, which is a small privacy win for a photo taken
 * in the field.
 */
async function toScaledDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not process the image.");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

interface Props {
  disabled: boolean;
  /** Hands the filed incident up so the dashboard can show it immediately. */
  onFiled: (incident: Incident) => void;
}

export default function ReportIncident({ disabled, onFiled }: Props) {
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReportResponse | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    setError(null);

    if (!file.type.startsWith("image/")) {
      setError("That file is not an image.");
      return;
    }
    if (file.size > MAX_INPUT_BYTES) {
      setError("That image is too large. Please choose one under 12MB.");
      return;
    }

    try {
      setPhoto(await toScaledDataUrl(file));
      setPhotoName(file.name);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function clearPhoto() {
    setPhoto(null);
    setPhotoName(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function submit() {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    setResult(null);

    try {
      const response = await fetch("/api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: note.trim() || null, image: photo }),
      });

      let data: ReportResponse & { error?: string };
      try {
        data = await response.json();
      } catch {
        throw new Error(
          `The server returned an unexpected response (HTTP ${response.status}).`
        );
      }
      if (!response.ok) throw new Error(data.error ?? "The report could not be filed.");

      setResult(data);

      // A rejected submission is a normal outcome, not an error — the form
      // keeps what was typed so the operator can add a description and retry.
      if (data.incident) {
        onFiled(data.incident);
        setNote("");
        clearPhoto();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = !busy && !disabled && (note.trim().length > 0 || !!photo);

  return (
    <>
      <p className="muted small">
        File a new incident from a description, a photo, or both. A photo is read by
        the vision model first; its assessment is then passed to the same classifier
        that handles typed reports, so the incident that comes out is an ordinary one —
        it appears on the map, in the list, and in priority and cascade analysis.
      </p>

      <textarea
        className="free"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="What is happening, and where? Optional if you attach a photo."
      />

      <div className="photo-row">
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          id="incident-photo"
          className="photo-input"
          onChange={(e) => void pickPhoto(e.target.files?.[0])}
          disabled={busy || disabled}
        />
        <label className="btn ghost" htmlFor="incident-photo">
          {photo ? "Change photo" : "Upload photo"}
        </label>
        {photo && (
          <button className="chip" onClick={clearPhoto} disabled={busy}>
            remove
          </button>
        )}
        {photoName && <span className="muted small photo-name">{photoName}</span>}
      </div>

      {photo && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="photo-preview" src={photo} alt="Incident photo to be filed" />
      )}

      <button className="btn" style={{ marginTop: 10 }} disabled={!canSubmit} onClick={submit}>
        {busy ? <span className="spinner" /> : "File incident"}
      </button>

      {busy && (
        <p className="muted small" style={{ marginTop: 8 }}>
          {photo ? "Reading the photo, then classifying…" : "Classifying…"}
        </p>
      )}

      {error && (
        <p className="small" style={{ color: "var(--high)", marginTop: 10 }}>
          {error}
        </p>
      )}

      {result?.rejected && (
        <div className="report-rejected">
          <strong>Not filed.</strong> {result.rejected}
          {result.assessment && (
            <p className="factor" style={{ marginTop: 6 }}>
              What the model saw: {result.assessment.visible}
            </p>
          )}
        </div>
      )}

      {result?.incident && result.classification && (
        <div className="report-filed">
          <div className="report-filed-head">
            Filed as <span className="mono">{result.incident.id}</span>
            <span className="muted small"> · {result.elapsed_ms}ms</span>
          </div>

          {result.assessment && (
            <div className="assessment">
              <div className="assessment-label">From the photo</div>
              <p style={{ margin: "4px 0" }}>{result.assessment.visible}</p>
              {result.assessment.safety_concerns.length > 0 && (
                <p className="hazards">
                  Visible hazards: {result.assessment.safety_concerns.join("; ")}
                </p>
              )}
            </div>
          )}

          <dl className="kv">
            <dt>Type</dt>
            <dd>{result.classification.type.replace(/_/g, " ")}</dd>
            <dt>Severity</dt>
            <dd
              style={{
                color: `var(--${result.classification.severity})`,
                fontWeight: 600,
              }}
            >
              {result.classification.severity}
            </dd>
            <dt>Location</dt>
            <dd>{result.incident.location}</dd>
            <dt>Owner</dt>
            <dd>{result.classification.suggested_department}</dd>
            <dt>Confidence</dt>
            <dd>{(result.classification.confidence * 100).toFixed(0)}%</dd>
          </dl>

          <p className="factor" style={{ marginTop: 8 }}>
            {result.classification.reasoning}
          </p>
        </div>
      )}
    </>
  );
}
