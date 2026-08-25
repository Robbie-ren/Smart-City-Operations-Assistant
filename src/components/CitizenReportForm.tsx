"use client";

import { useRef, useState } from "react";
import { readImageFile } from "@/lib/scaleImage";
import type { CitizenReport, ImageAssessment, Incident } from "@/lib/types";
import type { IncidentClassification } from "@/lib/agent/schemas";

interface IntakeResponse {
  incident: Incident | null;
  report: CitizenReport | null;
  classification: IncidentClassification | null;
  assessment: ImageAssessment | null;
  merged: boolean;
  linked_count: number;
  department: string | null;
  rejected: string | null;
  elapsed_ms: number;
  error?: string;
}

interface Props {
  disabled: boolean;
}

export default function CitizenReportForm({ disabled }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IntakeResponse | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    setError(null);

    const { dataUrl, error: readError } = await readImageFile(file);
    if (readError) {
      setError(readError);
      return;
    }
    setPhoto(dataUrl);
    setPhotoName(file.name);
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
      const response = await fetch("/api/citizen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reported_by: name.trim() || null,
          description: description.trim() || null,
          location: location.trim() || null,
          image: photo,
        }),
      });

      let data: IntakeResponse;
      try {
        data = await response.json();
      } catch {
        throw new Error(
          `The service returned an unexpected response (HTTP ${response.status}).`
        );
      }
      if (!response.ok) throw new Error(data.error ?? "Your report could not be sent.");

      setResult(data);

      // Clear the description and photo on success but keep the name, since one
      // person reporting two things should not have to type it twice.
      if (data.incident) {
        setDescription("");
        setLocation("");
        clearPhoto();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canSubmit =
    !busy && !disabled && (description.trim().length > 0 || !!photo);

  return (
    <div className="citizen-card">
      <label className="field">
        <span className="field-label">Reported by</span>
        <input
          className="text-input"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name or a reference — optional"
          maxLength={80}
          disabled={busy || disabled}
        />
        <span className="field-hint">
          There is no account and no sign-in. Leave it blank to report anonymously.
        </span>
      </label>

      <label className="field">
        <span className="field-label">
          What is the problem? <span className="req">required</span>
        </span>
        <textarea
          className="free"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe what you have seen. For example: water coming up through the road outside the library, the whole street is flooding."
          disabled={busy || disabled}
        />
      </label>

      <label className="field">
        <span className="field-label">Where is it?</span>
        <input
          className="text-input"
          type="text"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="Street, landmark or area — optional"
          maxLength={120}
          disabled={busy || disabled}
        />
      </label>

      <div className="field">
        <span className="field-label">Photo</span>
        <div className="photo-row">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            id="citizen-photo"
            className="photo-input"
            onChange={(e) => void pickPhoto(e.target.files?.[0])}
            disabled={busy || disabled}
          />
          <label className="btn ghost" htmlFor="citizen-photo">
            {photo ? "Change photo" : "Add a photo"}
          </label>
          {photo && (
            <button className="chip" onClick={clearPhoto} disabled={busy}>
              remove
            </button>
          )}
          {photoName && <span className="muted small photo-name">{photoName}</span>}
        </div>
        <span className="field-hint">
          Optional. Photos are resized in your browser before sending, and location
          data attached by your camera is removed.
        </span>
      </div>

      {photo && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="photo-preview" src={photo} alt="The photo you attached" />
      )}

      <button className="btn big" disabled={!canSubmit} onClick={submit}>
        {busy ? <span className="spinner" /> : "Submit report"}
      </button>

      {busy && (
        <p className="muted small" style={{ marginTop: 10 }}>
          {photo ? "Reading your photo and checking the report…" : "Checking your report…"}
        </p>
      )}

      {disabled && (
        <p className="small" style={{ color: "var(--medium)", marginTop: 10 }}>
          The reporting service is not configured on this server, so reports cannot be
          submitted right now.
        </p>
      )}

      {error && (
        <p className="small" style={{ color: "var(--high)", marginTop: 12 }}>
          {error}
        </p>
      )}

      {result?.rejected && (
        <div className="report-rejected" role="status">
          <strong>Not submitted.</strong> {result.rejected}
        </div>
      )}

      {result?.incident && (
        <div className="citizen-receipt" role="status">
          <div className="receipt-head">
            {result.merged ? "Thank you — already reported" : "Thank you — report received"}
          </div>

          <p className="receipt-lede">
            {result.merged ? (
              <>
                We already have a case open for this, so your report has been added
                to it rather than logged a second time.
                {result.linked_count > 1 && (
                  <>
                    {" "}
                    <strong>{result.linked_count}</strong> people have now reported
                    it.
                  </>
                )}
              </>
            ) : (
              <>
                Nothing like this was open in your area, so a new case has been
                opened for it.
              </>
            )}
          </p>

          <dl className="kv">
            <dt>Reference</dt>
            <dd className="mono">{result.report?.id}</dd>
            <dt>Case</dt>
            <dd className="mono">{result.incident.id}</dd>
            <dt>Recorded as</dt>
            <dd>{result.incident.type.replace(/_/g, " ")}</dd>
            <dt>Area</dt>
            <dd>{result.incident.location}</dd>
            <dt>Passed to</dt>
            <dd>{result.department}</dd>
          </dl>

          <p className="field-hint" style={{ marginTop: 10 }}>
            Keep your reference number. This service does not send updates — there is
            no account behind it and nowhere to send them.
          </p>
        </div>
      )}
    </div>
  );
}
