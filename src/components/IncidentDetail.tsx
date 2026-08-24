"use client";

import type { Incident, Resource } from "@/lib/types";

interface Props {
  incident: Incident;
  allIncidents: Incident[];
  resources: Resource[];
  onSelect: (id: string) => void;
  onAsk: (question: string) => void;
  busy: boolean;
}

function age(minutes: number): string {
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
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
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            onAsk(
              `What does procedure say I should do about ${incident.id} — ${incident.description}`
            )
          }
        >
          Ask: what does procedure say?
        </button>
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            onAsk(
              `What resources are available near ${incident.location} for ${incident.id}?`
            )
          }
        >
          Ask: what&apos;s available nearby?
        </button>
      </div>
    </div>
  );
}
