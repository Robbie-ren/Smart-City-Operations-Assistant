"use client";

import type { Incident } from "@/lib/types";

const SEVERITY_COLOR: Record<string, string> = {
  high: "var(--high)",
  medium: "var(--medium)",
  low: "var(--low)",
};

function age(minutes: number): string {
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Where an incident came from, and how many people have called it in.
 *
 * The distinction that matters: an incident a citizen *opened* is not the same
 * as a seeded or operator incident a citizen later *reported*. INC-1001 was
 * detected by SCADA; a resident phoning it in does not make it citizen-
 * reported, so it gets the linked-reports count instead. Getting this wrong
 * would misattribute the origin of every incident the public calls in about.
 */
function OriginTag({ incident }: { incident: Incident }) {
  const linked = incident.citizen_report_count ?? 0;

  if (linked > 0) {
    const label =
      incident.source === "citizen_report" && linked === 1
        ? "Citizen-reported"
        : `${linked} citizen report${linked === 1 ? "" : "s"} linked`;
    return <span className="tag citizen">{label}</span>;
  }

  if (incident.source === "citizen_report") {
    return <span className="tag citizen">Citizen-reported</span>;
  }
  if (incident.source === "operator_report") {
    return <span className="tag operator">Operator-reported</span>;
  }
  return null;
}

interface Props {
  incidents: Incident[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export default function IncidentList({ incidents, selectedId, onSelect }: Props) {
  if (incidents.length === 0) {
    return (
      <div className="panel-body muted small">No incidents match this filter.</div>
    );
  }

  return (
    <div className="incident-list">
      {incidents.map((incident) => (
        <button
          key={incident.id}
          className="incident-row"
          aria-selected={incident.id === selectedId}
          onClick={() => onSelect(incident.id)}
        >
          <span
            className="sev-bar"
            style={{ background: SEVERITY_COLOR[incident.severity] }}
          />
          <span>
            <span className="id">{incident.id}</span>{" "}
            <span className="muted small">
              {incident.type.replace(/_/g, " ")} · {incident.location}
            </span>
            <OriginTag incident={incident} />
            <span className="desc">{incident.description}</span>
          </span>
          <span className="meta">
            <span className={`pill ${incident.status}`}>{incident.status}</span>
            <br />
            {age(incident.minutes_ago)}
          </span>
        </button>
      ))}
    </div>
  );
}
