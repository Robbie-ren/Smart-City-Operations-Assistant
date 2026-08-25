"use client";

import { useEffect, useState } from "react";
import type {
  CitizenReport,
  ImageAssessment,
  Incident,
  Resource,
} from "@/lib/types";
// The pure rules module — importing the server-side capability here would pull
// node:fs into the client bundle and break the production build.
import {
  qualifiesForCoordination,
  departmentsInvolved,
} from "@/lib/coordinationRules";
import type { CoordinationPlan } from "@/lib/agent/schemas";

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

/** The citizen complaints linked to this incident, fetched when there are any. */
function useCitizenReports(incident: Incident): CitizenReport[] {
  const [reports, setReports] = useState<CitizenReport[]>([]);

  useEffect(() => {
    if ((incident.citizen_report_count ?? 0) === 0) {
      setReports([]);
      return;
    }

    let live = true;
    fetch(`/api/citizen?incident_id=${encodeURIComponent(incident.id)}`)
      .then(async (response) => {
        if (!live || !response.ok) return;
        const data = (await response.json()) as { reports: CitizenReport[] };
        setReports(data.reports ?? []);
      })
      .catch(() => {
        // A failed fetch leaves the count visible without the detail, which is
        // the honest state: we know complaints exist, we just cannot list them.
      });

    return () => {
      live = false;
    };
  }, [incident.id, incident.citizen_report_count]);

  return reports;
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
  const citizenReports = useCitizenReports(incident);
  const citizenCount = incident.citizen_report_count ?? 0;

  const [plan, setPlan] = useState<CoordinationPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  // Only high-severity incidents that genuinely span departments get the
  // button. A plan naming one department is just a task.
  const needsCoordination = qualifiesForCoordination(incident);

  async function buildPlan() {
    if (planBusy) return;
    setPlanBusy(true);
    setPlanError(null);
    setPlan(null);
    try {
      const response = await fetch("/api/capabilities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "coordinate", incident_id: incident.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Request failed");
      setPlan(data.plan);
    } catch (err) {
      setPlanError((err as Error).message);
    } finally {
      setPlanBusy(false);
    }
  }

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

        {incident.department && (
          <>
            <dt>Department</dt>
            <dd>{incident.department}</dd>
          </>
        )}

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

      {citizenCount > 0 && (
        <div className="citizen-reports">
          <div className="citizen-reports-head">
            {citizenCount} citizen report{citizenCount === 1 ? "" : "s"} linked
            <span className="muted small">
              {" "}
              · names are self-declared and unverified
            </span>
          </div>

          {citizenReports.length === 0 && (
            <p className="muted small">Loading reports…</p>
          )}

          {citizenReports.map((report) => (
            <div className="citizen-report-row" key={report.id}>
              <div className="citizen-report-meta">
                <span className="mono">{report.id}</span>
                <span className="muted"> · {report.reported_by}</span>
                <span className="muted"> · {age(report.minutes_ago)}</span>
                {report.merged && (
                  <span className="tag citizen" title="Linked to an existing incident">
                    merged
                  </span>
                )}
                {report.has_photo && <span className="tag operator">photo</span>}
              </div>
              <div className="citizen-report-text">{report.description}</div>
              {report.location_text && (
                <div className="muted small">
                  Reporter gave the location as: {report.location_text}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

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

      {needsCoordination && (
        <div className="coordination">
          <div className="coordination-head">
            Multi-department incident
            <span className="muted small">
              {" "}
              · {departmentsInvolved(incident.type, incident.severity).join(", ")}
            </span>
          </div>

          <button className="btn ghost" disabled={planBusy} onClick={buildPlan}>
            {planBusy ? (
              <span className="spinner" />
            ) : plan ? (
              "Regenerate coordination plan"
            ) : (
              "Generate coordination plan"
            )}
          </button>

          {planError && (
            <p className="small" style={{ color: "var(--high)", marginTop: 8 }}>
              {planError}
            </p>
          )}

          {plan && (
            <div style={{ marginTop: 12 }}>
              <div className="small">
                <b>Lead:</b> {plan.lead_department}
              </div>
              <p style={{ margin: "6px 0 10px" }}>{plan.summary}</p>

              {[...plan.steps]
                .sort((a, b) => a.order - b.order)
                .map((step) => (
                  <div className="plan-step" key={`${step.order}-${step.department}`}>
                    <div className="plan-n">{step.order}</div>
                    <div>
                      <div className="plan-dept">{step.department}</div>
                      <div className="plan-action">{step.action}</div>
                      {step.depends_on && (
                        <div className="muted small">after: {step.depends_on}</div>
                      )}
                    </div>
                  </div>
                ))}

              {plan.constraints.length > 0 && (
                <div className="plan-constraints">
                  <b>Constraints</b>
                  <ul>
                    {plan.constraints.map((constraint, i) => (
                      <li key={i}>{constraint}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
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
