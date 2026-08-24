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

const SEVERITY_COLOR: Record<string, string> = {
  high: "#f85149",
  medium: "#e3a008",
  low: "#3fb950",
};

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
  const pins = useMemo(() => {
    const seen = new Map<string, number>();
    return incidents.map((incident) => {
      const district = districts.find((d) => d.name === incident.location);
      const n = seen.get(incident.location) ?? 0;
      seen.set(incident.location, n + 1);

      const angle = n * 2.399;
      const radius = 0.0016 + Math.sqrt(n) * 0.0014;
      const lat = (district?.lat ?? centre[0]) + Math.sin(angle) * radius;
      const lng = (district?.lng ?? centre[1]) + Math.cos(angle) * radius * 1.3;

      return { incident, lat, lng };
    });
  }, [incidents, districts, centre]);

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
              pathOptions={{
                color: selected ? "#ffffff" : "#10151c",
                weight: selected ? 3 : 1.5,
                fillColor: SEVERITY_COLOR[incident.severity],
                fillOpacity: incident.status === "active" ? 0.92 : 0.35,
              }}
              eventHandlers={{ click: () => onSelect(incident.id) }}
            >
              <Popup>
                <div className="pin-popup">
                  <strong>{incident.id}</strong>
                  <span className="pin-type">
                    {incident.type.replace(/_/g, " ")} · {incident.severity} ·{" "}
                    {incident.status}
                  </span>
                  <span className="pin-loc">{incident.location}</span>
                  <p>{incident.description}</p>
                  <button type="button" onClick={() => onSelect(incident.id)}>
                    Open detail
                  </button>
                </div>
              </Popup>
            </CircleMarker>
          );
        })}
      </MapContainer>

      <div className="legend">
        <span>
          <i className="dot" style={{ background: SEVERITY_COLOR.high }} /> high
        </span>
        <span>
          <i className="dot" style={{ background: SEVERITY_COLOR.medium }} /> medium
        </span>
        <span>
          <i className="dot" style={{ background: SEVERITY_COLOR.low }} /> low
        </span>
        <span className="muted">faded = resolved</span>
        <span className="muted">
          basemap is real geography; the incidents on it are simulated
        </span>
      </div>
    </div>
  );
}
