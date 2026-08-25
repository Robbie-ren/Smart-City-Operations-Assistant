"use client";

import { useMemo, useState } from "react";
import type { Incident } from "@/lib/types";

/**
 * A chronological feed of what has happened in the city.
 *
 * Built entirely from the timestamps already on each incident — an incident
 * that was resolved produces two events, not one row, because "reported" and
 * "resolved" happened at different times and an operator reading a log cares
 * about both.
 *
 * Where an incident belongs to a cascade, the entry shows what it followed and
 * how long after. That is the same `cluster` label the incident detail panel
 * uses; the agent is never shown it and has to infer cascades for itself.
 */

type EventKind = "reported" | "resolved";

interface TimelineEvent {
  key: string;
  kind: EventKind;
  minutesAgo: number;
  incident: Incident;
  /** The incident this one followed within its cascade, if any. */
  follows?: { id: string; gapMinutes: number };
}

function age(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

interface Props {
  incidents: Incident[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export default function ActivityTimeline({ incidents, selectedId, onSelect }: Props) {
  const [cascadesOnly, setCascadesOnly] = useState(false);

  const events = useMemo<TimelineEvent[]>(() => {
    // Within a cascade the root is the oldest report — the largest minutes_ago.
    const rootOf = new Map<string, Incident>();
    for (const incident of incidents) {
      if (!incident.cluster) continue;
      const current = rootOf.get(incident.cluster);
      if (!current || incident.minutes_ago > current.minutes_ago) {
        rootOf.set(incident.cluster, incident);
      }
    }

    const list: TimelineEvent[] = [];

    for (const incident of incidents) {
      const root = incident.cluster ? rootOf.get(incident.cluster) : undefined;
      const follows =
        root && root.id !== incident.id
          ? { id: root.id, gapMinutes: root.minutes_ago - incident.minutes_ago }
          : undefined;

      list.push({
        key: `${incident.id}-reported`,
        kind: "reported",
        minutesAgo: incident.minutes_ago,
        incident,
        follows,
      });

      if (incident.resolved_at && incident.response_minutes !== null) {
        list.push({
          key: `${incident.id}-resolved`,
          kind: "resolved",
          minutesAgo: incident.minutes_ago - incident.response_minutes,
          incident,
        });
      }
    }

    // Newest first, the way an operations log is read.
    return list.sort((a, b) => a.minutesAgo - b.minutesAgo);
  }, [incidents]);

  const shown = cascadesOnly ? events.filter((e) => e.follows) : events;
  const cascadeCount = events.filter((e) => e.follows).length;

  return (
    <div className="panel">
      <header>
        <h2>Activity timeline</h2>
        <div className="filters">
          <button
            className="chip"
            aria-pressed={!cascadesOnly}
            onClick={() => setCascadesOnly(false)}
          >
            all events ({events.length})
          </button>
          <button
            className="chip"
            aria-pressed={cascadesOnly}
            onClick={() => setCascadesOnly(true)}
          >
            cascade links ({cascadeCount})
          </button>
        </div>
      </header>

      <div className="timeline">
        {shown.length === 0 && (
          <div className="panel-body muted small">No events match this filter.</div>
        )}

        {shown.map((event) => (
          <button
            key={event.key}
            className={`tl-row ${event.kind}`}
            aria-selected={event.incident.id === selectedId}
            onClick={() => onSelect(event.incident.id)}
          >
            <span className="tl-time">{age(event.minutesAgo)}</span>

            <span
              className={`tl-marker ${event.kind}`}
              style={
                event.kind === "reported"
                  ? { background: `var(--${event.incident.severity})` }
                  : undefined
              }
            />

            <span className="tl-body">
              <span className="tl-head">
                <span className="tl-id">{event.incident.id}</span>
                <span className={`tl-kind ${event.kind}`}>{event.kind}</span>
                <span className="muted">
                  {event.incident.type.replace(/_/g, " ")} · {event.incident.location}
                </span>
              </span>

              {event.kind === "reported" ? (
                <span className="tl-desc">{event.incident.description}</span>
              ) : (
                <span className="tl-desc muted">
                  Closed after {event.incident.response_minutes} min.
                </span>
              )}

              {event.follows && (
                <span className="tl-link">
                  ↳ follows {event.follows.id}, {event.follows.gapMinutes} min later
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
