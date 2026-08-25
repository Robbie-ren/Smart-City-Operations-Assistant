"use client";

import { useEffect, useMemo, useState } from "react";
import {
  MapContainer,
  TileLayer,
  CircleMarker,
  Polyline,
  Popup,
  useMap,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import type { District, Incident } from "@/lib/types";
import { findDetour, type DetourScenario } from "@/lib/detours";

/**
 * A static incident map: OpenStreetMap tiles with one pin per incident.
 *
 * Deliberately not interactive beyond click-to-view — no routing, no
 * pathfinding, no drawing. Colour encodes severity, radius encodes whether the
 * incident is still active, and clustered incidents are fanned out around their
 * district centre so overlapping reports stay individually clickable.
 */

/** A glyph per incident type, so a popup is identifiable before it is read. */
const TYPE_ICON: Record<string, string> = {
  traffic_accident: "🚗",
  road_blockage: "🚧",
  water_issue: "💧",
  power_outage: "⚡",
  complaint: "💬",
  waste: "🗑",
  weather: "🌧",
};

/*
 * Pin appearance is driven by CSS classes rather than inline colours, so the
 * map shares one palette with the rest of the dashboard. A CSS fill property
 * overrides Leaflet's SVG presentation attribute, which is what makes this work.
 */
const severityClass = (incident: Incident, selected: boolean): string =>
  [
    "pin",
    `pin-${incident.severity}`,
    incident.status === "active" ? "pin-active" : "pin-resolved",
    incident.severity === "high" && incident.status === "active"
      ? "pin-critical"
      : "",
    selected ? "pin-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

interface Props {
  districts: District[];
  incidents: Incident[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * Frames the viewport on the districts, and keeps Leaflet's idea of its own
 * size in sync with the container.
 *
 * Without the resize observer, Leaflet only ever requests tiles for the size it
 * had at mount. The panel is inside a responsive grid, so any layout change —
 * a window resize, the detail panel opening — leaves grey gaps where tiles were
 * never fetched.
 */
function MapViewportSync({ districts }: { districts: District[] }) {
  const map = useMap();

  useEffect(() => {
    if (districts.length === 0) return;
    const bounds = districts.map((d) => [d.lat, d.lng] as [number, number]);
    map.fitBounds(bounds, { padding: [42, 42] });
  }, [districts, map]);

  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  return null;
}

export default function CityMap({
  districts,
  incidents,
  selectedId,
  onSelect,
}: Props) {
  const centre: [number, number] = districts.length
    ? [
        districts.reduce((s, d) => s + d.lat, 0) / districts.length,
        districts.reduce((s, d) => s + d.lng, 0) / districts.length,
      ]
    : [40.73, -73.99];

  /**
   * The closure scenario currently drawn, if any.
   *
   * Nothing is computed: the line is the fixed `path` from the lookup table.
   * One at a time, because two overlapping fake routes would read as a network.
   */
  const [detour, setDetour] = useState<DetourScenario | null>(null);

  // Fan incidents out around their district centre. The offset is derived from
  // the incident's index within its district, so a pin never moves between
  // renders and two incidents never land on the same pixel.
  //
  // An incident whose district could not be resolved gets no pin at all. Every
  // seed incident has a real district, but a report filed from a photo with no
  // legible street sign and no operator note is honestly located "Unknown", and
  // dropping that at the city centre would draw a confident pin on a place the
  // incident is not. It is counted below the map instead.
  const { pins, unplaced } = useMemo(() => {
    const seen = new Map<string, number>();
    const placed: Array<{ incident: Incident; lat: number; lng: number }> = [];
    let missing = 0;

    for (const incident of incidents) {
      const district = districts.find((d) => d.name === incident.location);
      if (!district) {
        missing++;
        continue;
      }

      const n = seen.get(incident.location) ?? 0;
      seen.set(incident.location, n + 1);

      const angle = n * 2.399;
      const radius = 0.0016 + Math.sqrt(n) * 0.0014;

      placed.push({
        incident,
        lat: district.lat + Math.sin(angle) * radius,
        lng: district.lng + Math.cos(angle) * radius * 1.3,
      });
    }

    return { pins: placed, unplaced: missing };
  }, [incidents, districts]);

  return (
    <div className="map-shell">
      <MapContainer
        center={centre}
        zoom={12}
        scrollWheelZoom={false}
        style={{ height: "100%", width: "100%" }}
        attributionControl
      >
        <TileLayer
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={19}
        />
        <MapViewportSync districts={districts} />

        {detour && (
          <Polyline
            positions={detour.path}
            pathOptions={{ className: "detour-line" }}
          />
        )}

        {pins.map(({ incident, lat, lng }) => {
          const selected = incident.id === selectedId;
          // Matched from the incident's own text, so a blockage on a road with
          // a pre-authored scenario offers it and nothing else does.
          const scenario = findDetour(
            `${incident.description} ${incident.location}`
          );
          return (
            <CircleMarker
              key={incident.id}
              center={[lat, lng]}
              radius={selected ? 11 : incident.status === "active" ? 7 : 5}
              pathOptions={{ className: severityClass(incident, selected) }}
              eventHandlers={{ click: () => onSelect(incident.id) }}
            >
              <Popup closeButton={false} maxWidth={280}>
                <div className={`pin-card sev-${incident.severity}`}>
                  <div className="pin-card-bar" />
                  <div className="pin-card-body">
                    <div className="pin-card-head">
                      <span className="pin-card-icon" aria-hidden>
                        {TYPE_ICON[incident.type] ?? "•"}
                      </span>
                      <span className="pin-card-id">{incident.id}</span>
                      <span className={`pin-card-sev sev-${incident.severity}`}>
                        {incident.severity}
                      </span>
                    </div>

                    <div className="pin-card-meta">
                      {incident.type.replace(/_/g, " ")} · {incident.location} ·{" "}
                      {incident.status}
                    </div>

                    {/* One line only: a map popup is a glance, not a document. */}
                    <p className="pin-card-summary">{incident.description}</p>

                    {scenario && (
                      <button
                        type="button"
                        className="detour-btn"
                        onClick={() =>
                          setDetour((current) =>
                            current?.id === scenario.id ? null : scenario
                          )
                        }
                      >
                        {detour?.id === scenario.id
                          ? "Hide alternate route"
                          : "Suggest alternate route"}
                      </button>
                    )}

                    <button type="button" onClick={() => onSelect(incident.id)}>
                      Open detail →
                    </button>
                  </div>
                </div>
              </Popup>
            </CircleMarker>
          );
        })}
      </MapContainer>

      {detour && (
        <div className="detour-card">
          <div className="detour-head">
            Alternate route
            <button
              type="button"
              className="detour-close"
              onClick={() => setDetour(null)}
              aria-label="Hide alternate route"
            >
              ×
            </button>
          </div>
          <div className="detour-closed">Closed: {detour.closed_segment}</div>
          <div className="detour-route">{detour.alternate_route}</div>
          <div className="detour-impact">{detour.estimated_impact}</div>
          <div className="detour-caveat">{detour.caveats}</div>
          <div className="detour-note">
            Pre-authored scenario. The line is drawn from fixed points, not computed —
            there is no routing engine here.
          </div>
        </div>
      )}

      <div className="legend">
        <span>
          <i className="dot sev-high" /> high
        </span>
        <span>
          <i className="dot sev-medium" /> medium
        </span>
        <span>
          <i className="dot sev-low" /> low
        </span>
        <span className="muted">faded = resolved</span>
        {unplaced > 0 && (
          <span className="muted">
            {unplaced} not mapped (location unknown)
          </span>
        )}
        <span className="muted">
          basemap is real geography; the incidents on it are simulated
        </span>
      </div>
    </div>
  );
}
