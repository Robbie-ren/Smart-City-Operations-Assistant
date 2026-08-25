"use client";

import { useEffect, useMemo } from "react";
import { MapContainer, TileLayer, CircleMarker, Popup, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import type { District, Incident } from "@/lib/types";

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

        {pins.map(({ incident, lat, lng }) => {
          const selected = incident.id === selectedId;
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
