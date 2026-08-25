"use client";

import { useEffect, useState } from "react";
import type { ImageAssessment, Incident, Resource } from "@/lib/types";

interface Props {
  incident: Incident;
  allIncidents: Incident[];
  resources: Resource[];
  onSelect: (id: string) => void;
  onAsk: (question: string, opts?: { focusChat?: boolean }) => void;
  busy: boolean;
}

function age(minutes: number): string {
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/**
 * The one-click explain query.
 *
 * It hands the agent this incident's own attributes so it does not waste a hop
 * looking them up, but says nothing about related incidents or cascades.
 * Finding those is the thing worth demonstrating, so the question must not
 * contain its own answer.
 */
function explainQuery(incident: Incident): string {
  return [
    `Explain incident ${incident.id} for me: ${incident.description}`,
    `It is logged as a ${incident.severity} severity`,
    `${incident.type.replace(/_/g, " ")} in ${incident.location},`,
    `reported ${age(incident.minutes_ago)}, currently ${incident.status}.`,
    "What is driving it, is anything else happening nearby connected to it,",
    "and what should I be watching over the next hour?",
  ].join(" ");
}

interface PhotoDetail {
  photo: string | null;
  assessment: ImageAssessment | null;
}

/**
 * Fetches the photo for a reported incident on demand.
 *
 * The image is not carried on the Incident object — incidents are handed to the
 * agent as tool observations, and a base64 data URL would end up inside a model
 * prompt. So the card asks for it by id only when there is one to ask for.
 */
function usePhotoDetail(incident: Incident): {
  detail: PhotoDetail | null;
  missing: boolean;
} {
  const [detail, setDetail] = useState<PhotoDetail | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!incident.has_photo) {
      setDetail(null);
      setMissing(false);
      return;
    }

    let live = true;
    setDetail(null);
    setMissing(false);

    fetch(`/api/report?id=${encodeURIComponent(incident.id)}`)
      .then(async (response) => {
        if (!live) return;
        // A 404 here is expected rather than broken: reports live in the server
        // process, so a restart or a different serverless instance loses the
        // image while the incident itself may still be listed.
        if (!response.ok) {
          setMissing(true);
          return;
        }
        setDetail((await response.json()) as PhotoDetail);
      })
      .catch(() => {
        if (live) setMissing(true);
      });

    return () => {
      live = false;
    };
  }, [incident.id, incident.has_photo]);

  return { detail, missing };
}

export default function IncidentDetail({
  incident,
  allIncidents,
  resources,
  onSelect,
  onAsk,
  busy,
}: Props) {
  const assigned = resources.filter((r) => r.assigned_incident === incident.id);
  const { detail: photoDetail, missing: photoMissing } = usePhotoDetail(incident);

  // Incidents seeded as part of the same cascade. Shown here for the operator's
  // benefit; the agent never sees this label and has to infer the link itself.
  const related = incident.cluster
    ? allIncidents
        .filter((i) => i.cluster === incident.cluster && i.id !== incident.id)
        .sort((a, b) => b.minutes_ago - a.minutes_ago)
    : [];

  return (
    <div className="panel-body">
      <dl className="kv">
        <dt>Incident</dt>
        <dd className="mono">{incident.id}</dd>

        <dt>Type</dt>
        <dd>{incident.type.replace(/_/g, " ")}</dd>

        <dt>Severity</dt>
        <dd style={{ color: `var(--${incident.severity})`, fontWeight: 600 }}>
          {incident.severity}
        </dd>

        <dt>Status</dt>
        <dd>{incident.status}</dd>

        <dt>Location</dt>
        <dd>{incident.location}</dd>

        <dt>Reported</dt>
        <dd>
          {new Date(incident.timestamp).toLocaleString()}{" "}
          <span className="muted">({age(incident.minutes_ago)})</span>
        </dd>

        {incident.resolved_at && (
          <>
            <dt>Resolved</dt>
            <dd>
              {new Date(incident.resolved_at).toLocaleString()}{" "}
              <span className="muted">
                (took {incident.response_minutes} min)
              </span>
            </dd>
          </>
        )}

        <dt>Assigned units</dt>
        <dd>
          {assigned.length > 0
            ? assigned
                .map((r) => `${r.callsign} (${r.type.replace(/_/g, " ")})`)
                .join(", ")
            : "none"}
        </dd>
      </dl>

      <p className="detail-desc">{incident.description}</p>

      {incident.has_photo && (
        <div className="photo-evidence">
          <div className="photo-evidence-head">
            Photo evidence
            <span className="muted small"> · filed by an operator with this report</span>
          </div>

          {photoMissing && (
            <p className="muted small">
              The photo is no longer held in this server process. The incident and its
              classification remain.
            </p>
          )}

          {!photoMissing && !photoDetail && (
            <p className="muted small">Loading photo…</p>
          )}

          {photoDetail?.photo && (
            // Photo and the model's read of it side by side, so the operator can
            // check one against the other rather than taking the label on trust.
            <div className="photo-evidence-grid">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="photo-evidence-img"
                src={photoDetail.photo}
                alt={`Photo filed with incident ${incident.id}`}
              />

              {photoDetail.assessment && (
                <div className="photo-evidence-read">
                  <div className="assessment-label">What the vision model saw</div>
                  <p style={{ margin: "4px 0 8px" }}>{photoDetail.assessment.visible}</p>

                  <dl className="kv tight">
                    <dt>Read as</dt>
                    <dd>
                      {photoDetail.assessment.identifiable
                        ? `${photoDetail.assessment.type?.replace(/_/g, " ")} · ${photoDetail.assessment.severity} apparent severity`
                        : "not identifiable from the image alone"}
                    </dd>
                    <dt>Confidence</dt>
                    <dd>{(photoDetail.assessment.confidence * 100).toFixed(0)}%</dd>
                    {photoDetail.assessment.location_hint && (
                      <>
                        <dt>Sign read</dt>
                        <dd>{photoDetail.assessment.location_hint}</dd>
                      </>
                    )}
                  </dl>

                  {photoDetail.assessment.safety_concerns.length > 0 && (
                    <p className="hazards">
                      Visible hazards:{" "}
                      {photoDetail.assessment.safety_concerns.join("; ")}
                    </p>
                  )}

                  <p className="muted small" style={{ marginTop: 8 }}>
                    This is the photo assessment only. The type, severity and district
                    above were decided by the same classifier that handles typed
                    reports.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {related.length > 0 && (
        <div className="related">
          <div className="related-head">
            Related incidents <span className="muted">({related.length})</span>
          </div>
          {related.map((r) => (
            <button
              key={r.id}
              className="related-row"
              onClick={() => onSelect(r.id)}
            >
              <span
                className="related-sev"
                style={{ background: `var(--${r.severity})` }}
              />
              <span className="mono">{r.id}</span>
              <span className="related-desc">
                {r.type.replace(/_/g, " ")} — {r.description}
              </span>
              <span className="muted mono">{age(r.minutes_ago)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="detail-actions">
        <button
          className="btn"
          disabled={busy}
          onClick={() => onAsk(explainQuery(incident), { focusChat: true })}
        >
          Explain this incident
        </button>
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            onAsk(
              `What does procedure say I should do about ${incident.id} — ${incident.description}`,
              { focusChat: true }
            )
          }
        >
          What does procedure say?
        </button>
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            onAsk(
              `What resources are available near ${incident.location} for ${incident.id}?`,
              { focusChat: true }
            )
          }
        >
          What&apos;s available nearby?
        </button>
      </div>
    </div>
  );
}
