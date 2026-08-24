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
