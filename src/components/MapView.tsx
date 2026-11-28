import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { CLINIC_COLOR, facilityTier, TIER_COLORS, URGENT_CARE_COLOR, type FacilityWithDistance } from "../lib/geo";
import type { InsuranceType } from "../lib/intake";
import type { InternationalFacility } from "../lib/international";
import type { Facility } from "../lib/types";
import type { MapFlyTo } from "../hooks/useCareMap";
import type { Beacon, BeaconLayer } from "./beaconLayer";

// OpenFreeMap's "fiord" layout in a deeper, richer navy than its stock
// slate: water darker than land, parks a muted teal, labels a cool off-white,
// so green, orange and gray tier dots stay the strongest color on screen.
const STYLE_URL = "https://tiles.openfreemap.org/styles/fiord";
const LABEL_HALO = "rgba(14,20,34,0.85)";
const NAVY: Record<string, Record<string, string>> = {
  background: { "background-color": "#283348" },
  water: { "fill-color": "#172033" },
  landcover_ice_shelf: { "fill-color": "#2f3a52" },
  landuse_residential: { "fill-color": "#2d3850" },
  landcover_wood: { "fill-color": "rgba(62,92,98,0.35)" },
  park: { "fill-color": "#2f454b" },
  park_outline: { "line-color": "#36505a" },
  waterway: { "line-color": "#1c2639" },
  building: { "fill-color": "rgba(24,32,50,0.6)" },
  tunnel_motorway_casing: { "line-color": "#3e4a68" },
  tunnel_motorway_inner: { "line-color": "#323d58" },
  "aeroway-taxiway": { "line-color": "#3c4764" },
  "aeroway-runway-casing": { "line-color": "#3c4764" },
  "aeroway-area": { "fill-color": "#313c56" },
  "aeroway-runway": { "line-color": "#313c56" },
  road_area_pier: { "fill-color": "#283348" },
  road_pier: { "line-color": "#283348" },
  highway_path: { "line-color": "#36425e" },
  highway_minor: { "line-color": "#3a4662" },
  highway_major_casing: { "line-color": "#4a5675" },
  highway_major_inner: { "line-color": "#3c4866" },
  highway_major_subtle: { "line-color": "#3a4562" },
  highway_motorway_casing: { "line-color": "#596788" },
  highway_motorway_inner: { "line-color": "#4a577a" },
  highway_motorway_subtle: { "line-color": "rgba(170,190,235,0.16)" },
  railway_transit: { "line-color": "#323d57" },
  railway_transit_dashline: { "line-color": "#46526f" },
  railway_service: { "line-color": "#323d57" },
  railway_service_dashline: { "line-color": "#46526f" },
  railway: { "line-color": "#323d57" },
  railway_dashline: { "line-color": "#46526f" },
  water_name: { "text-color": "#7486ab", "text-halo-color": "#172033" },
  highway_name_other: { "text-color": "#97a3bd", "text-halo-color": "#283348" },
  highway_ref: { "text-color": "#b3c0dc", "text-halo-color": "#283348" },
  boundary_state: { "line-color": "rgba(160,182,228,0.28)" },
  "boundary_country_z0-4": { "line-color": "rgba(180,200,240,0.45)" },
  "boundary_country_z5-": { "line-color": "rgba(180,200,240,0.45)" },
  place_other: { "text-color": "#9ea9c1", "text-halo-color": LABEL_HALO },
  place_suburb: { "text-color": "#9ea9c1", "text-halo-color": LABEL_HALO },
  place_village: { "text-color": "#9ea9c1", "text-halo-color": LABEL_HALO },
  place_town: { "text-color": "#c4cddf", "text-halo-color": LABEL_HALO },
  place_city: { "text-color": "#e2e8f3", "text-halo-color": LABEL_HALO },
  place_city_large: { "text-color": "#eef2f9", "text-halo-color": LABEL_HALO },
  place_state: { "text-color": "#8592ae", "text-halo-color": LABEL_HALO },
  place_country_other: { "text-color": "#9ea9c1", "text-halo-color": LABEL_HALO },
  place_country_minor: { "text-color": "#9ea9c1", "text-halo-color": LABEL_HALO },
  place_country_major: { "text-color": "#c4cddf", "text-halo-color": LABEL_HALO },
  place_continent: { "text-color": "#c4cddf", "text-halo-color": LABEL_HALO },
};

// Buildings rise out of the map once you're close enough to see a block,
// in the basemap's own navy, so a tilted city reads in depth. Beams from the
// beacon layer pass behind them correctly because they share the depth buffer.
function add3dBuildings(map: maplibregl.Map) {
  if (map.getLayer("building-3d") || !map.getSource("openmaptiles")) return;
  const before = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
  map.addLayer(
    {
      id: "building-3d",
      type: "fill-extrusion",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 14,
      paint: {
        "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 0], 0, "#26314a", 60, "#34415f"],
        "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 14, 0, 15, ["coalesce", ["get", "render_height"], 6]],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.85,
      },
    },
    before
  );
}

function beaconColor(f: FacilityWithDistance, fplPct: number | null, insuranceType: InsuranceType | null) {
  if (f.type === "urgent_care") return URGENT_CARE_COLOR;
  if (f.type === "fqhc") return CLINIC_COLOR;
  return TIER_COLORS[facilityTier(f, fplPct, insuranceType)];
}

function applyNavy(map: maplibregl.Map) {
  for (const [id, paint] of Object.entries(NAVY)) {
    if (!map.getLayer(id)) continue;
    for (const [prop, value] of Object.entries(paint)) map.setPaintProperty(id, prop as Parameters<typeof map.setPaintProperty>[1], value);
  }
}

// Neutral -- deliberately not one of TIER_COLORS, since international
// facilities never have a cost tier (see src/lib/international.ts).
const INTERNATIONAL_MARKER_COLOR = "#aeaeb2";

interface MapViewProps {
  facilities: FacilityWithDistance[];
  internationalFacilities: InternationalFacility[];
  previewFacilities: Facility[];
  fplPct: number | null;
  insuranceType: InsuranceType | null;
  flyTo: MapFlyTo | null;
  activeCcn: string | null;
  onSelectFacility: (ccn: string) => void;
  onSelectPreviewFacility: (facility: Facility) => void;
  /** "intro": the globe intro is playing over the map; start high and wait for `handoff`. */
  opening?: "intro" | "normal";
  /** The intro has finished: carry its motion on down to the opening view. */
  handoff?: boolean;
}

const OPENING = { center: [-74.4, 40.1] as [number, number], zoom: 6.6, pitch: 30 };

export function MapView({
  facilities,
  internationalFacilities,
  previewFacilities,
  fplPct,
  insuranceType,
  flyTo,
  activeCcn,
  onSelectFacility,
  onSelectPreviewFacility,
  opening = "normal",
  handoff = false,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const readyRef = useRef(false);
  const beaconsRef = useRef<BeaconLayer | null>(null);
  const [beaconsReady, setBeaconsReady] = useState(false);

  // Tracks whether ambient idle rotation should still be running -- checked
  // before queuing each next step, so it stops cleanly without needing to
  // cancel anything mid-flight (see below for why a raw rAF/setBearing loop
  // couldn't do this safely).
  const idleActiveRef = useRef(true);
  const startIdleRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE_URL,
      center: OPENING.center,
      // Under the intro the map starts where the globe's fall ends.
      zoom: opening === "intro" ? 4.9 : OPENING.zoom,
      pitch: opening === "intro" ? 0 : OPENING.pitch,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.on("style.load", () => applyNavy(map));
    map.once("load", () => {
      readyRef.current = true;
      add3dBuildings(map);
      // three.js loads after the map is up, never in its way.
      void import("./beaconLayer").then(({ BeaconLayer }) => {
        if (!mapRef.current) return;
        const beacons = new BeaconLayer();
        map.addLayer(beacons);
        beaconsRef.current = beacons;
        setBeaconsReady(true);
      });
    });
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__caremap_debug_map = map;

    // Ambient idle drift: the map has nothing to look at before a first
    // search (no markers yet), so a static frame reads as broken rather
    // than calm. A slow bearing creep gives it life without drawing
    // attention to itself -- stops permanently the moment the user does
    // anything, so it never fights real navigation. Respects reduced
    // motion by not starting at all.
    //
    // Built with map.rotateTo() chained on 'moveend', not a raw per-frame
    // setBearing() in a rAF loop -- that was the first attempt, and it
    // silently broke flyTo(): setBearing() mutates the camera directly
    // outside MapLibre's own animation/easing system, so a flyTo() call
    // arriving while that loop was still mid-flight didn't cleanly
    // interrupt it the way two of MapLibre's own animations interrupt each
    // other -- it just got dropped. rotateTo() runs through that same
    // internal animation system flyTo() does, so flyTo() now correctly
    // cancels and replaces it like any other in-progress camera animation.
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion) {
      const stopIdle = () => {
        idleActiveRef.current = false;
      };
      const step = () => {
        if (!idleActiveRef.current) return;
        map.rotateTo((map.getBearing() + 12) % 360, { duration: 13000, easing: (t) => t });
      };
      map.on("moveend", () => {
        if (idleActiveRef.current) step();
      });
      const container = containerRef.current;
      container.addEventListener("pointerdown", stopIdle, { once: true });
      container.addEventListener("wheel", stopIdle, { once: true });
      startIdleRef.current = step;
      if (opening !== "intro") map.once("load", step);
    }

    return () => map.remove();
  }, []);

  // Globe intro handed over: finish the descent, then let the idle drift begin.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !handoff) return;
    const run = () => {
      if (!idleActiveRef.current) return; // the user already searched
      map.flyTo({ ...OPENING, bearing: 0, duration: 2200, curve: 1.1, essential: true });
      map.once("moveend", () => startIdleRef.current());
    };
    if (readyRef.current) run();
    else map.once("load", run);
  }, [handoff]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyTo) return;
    idleActiveRef.current = false; // a real destination beats ambient drift, permanently
    // Center the place in the part of the map the panel doesn't cover:
    // right of the sidebar on desktop, above the half-height sheet on phones.
    const phone = window.innerWidth < 640;
    const padding = phone ? { top: 0, left: 0, right: 0, bottom: Math.round(window.innerHeight * 0.5) } : { top: 0, bottom: 0, right: 0, left: 420 };
    const run = () => map.flyTo({ center: flyTo.center, zoom: flyTo.zoom, pitch: flyTo.pitch, bearing: 0, duration: 1400, padding });
    // map.loaded() is false whenever tiles are still streaming in, long
    // after the one-time "load" event has fired, so waiting on "load" then
    // meant the map never moved. Only wait if the first load hasn't happened.
    if (readyRef.current) run();
    else map.once("load", run);
  }, [flyTo]);

  // Rebuilt only when the list of places changes. Typing an income or
  // changing insurance recolors the existing dots instead (below), so the
  // map doesn't replay its pop-in animation on every keystroke.
  const dotsRef = useRef<Map<string, { dot: HTMLDivElement; facility: FacilityWithDistance }>>(new Map());
  const tierInputs = useRef({ fplPct, insuranceType });
  tierInputs.current = { fplPct, insuranceType };

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const marker of markersRef.current.values()) marker.remove();
    markersRef.current.clear();
    dotsRef.current.clear();

    facilities.forEach((f, i) => {
      if (f.lat == null || f.lon == null) return;
      // MapLibre sets a positioning `transform` directly on this outer element;
      // the pop-in animation must live on a child instead, or it clobbers that
      // transform and every marker collapses to (0,0).
      const el = document.createElement("div");
      el.className = "caremap-marker-wrap";
      el.title = f.name;
      const dot = document.createElement("div");
      dot.className = "caremap-marker";
      dot.style.animationDelay = `${Math.min(i, 30) * 40}ms`;
      // VA hospitals get a distinct double ring regardless of cost tier --
      // facility category and cost tier are separate pieces of information.
      if (f.type === "va_hospital") dot.style.boxShadow = "0 0 0 3px rgba(0,0,0,0.5), 0 0 0 5px rgba(255,255,255,0.7)";
      // Sliding-fee clinics are a rounded square, so they read as a different
      // kind of place by shape, not just color. One fixed color at every
      // income: a clinic sets its own fees, so a tier color (green
      // especially) would imply a price CareMap can't know.
      // Urgent care: a diamond (clip-path, since the dot's pop-in animation
      // owns its transform).
      if (f.type === "urgent_care") {
        dot.style.backgroundColor = URGENT_CARE_COLOR;
        dot.style.clipPath = "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)";
      } else if (f.type === "fqhc") {
        dot.style.backgroundColor = CLINIC_COLOR;
        dot.style.borderRadius = "4px";
      } else {
        dot.style.backgroundColor = TIER_COLORS[facilityTier(f, tierInputs.current.fplPct, tierInputs.current.insuranceType)];
        dotsRef.current.set(f.ccn, { dot, facility: f });
      }
      el.appendChild(dot);
      el.addEventListener("click", () => onSelectFacility(f.ccn));

      const marker = new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat([f.lon, f.lat])
        .addTo(map);
      markersRef.current.set(f.ccn, marker);
    });

    internationalFacilities.forEach((f, i) => {
      const el = document.createElement("div");
      el.className = "caremap-marker-wrap";
      const label = f.localName ? `${f.name} (${f.localName})` : f.name;
      el.title = f.address ? `${label}, ${f.address}` : label;
      const dot = document.createElement("div");
      dot.className = "caremap-marker";
      dot.style.backgroundColor = INTERNATIONAL_MARKER_COLOR;
      dot.style.animationDelay = `${Math.min(i, 30) * 40}ms`;
      el.appendChild(dot);

      const marker = new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat([f.lon, f.lat])
        .addTo(map);
      markersRef.current.set(`intl-${i}`, marker);
    });

  }, [facilities, internationalFacilities, onSelectFacility]);

  // Every hospital as a faint dot before a search, drawn by the map itself
  // (one layer, not thousands of DOM markers), so the map isn't empty and
  // any dot can start a search.
  const previewRef = useRef(previewFacilities);
  previewRef.current = previewFacilities;
  const onPreviewRef = useRef(onSelectPreviewFacility);
  onPreviewRef.current = onSelectPreviewFacility;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const data = {
      type: "FeatureCollection" as const,
      features: previewFacilities
        .filter((f) => f.lat != null && f.lon != null)
        .map((f) => ({ type: "Feature" as const, properties: { ccn: f.ccn, name: f.name }, geometry: { type: "Point" as const, coordinates: [f.lon!, f.lat!] } })),
    };
    const apply = () => {
      const src = map.getSource("all-sites") as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(data);
        return;
      }
      map.addSource("all-sites", { type: "geojson", data });
      map.addLayer({
        id: "all-sites",
        type: "circle",
        source: "all-sites",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.6, 7, 3, 11, 5],
          "circle-color": "#d6e0f5",
          "circle-opacity": 0.6,
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 3, 0, 8, 1],
          "circle-stroke-color": "rgba(15,20,35,0.6)",
        },
      });
      map.on("click", "all-sites", (e) => {
        const ccn = e.features?.[0]?.properties?.ccn;
        const f = previewRef.current.find((x) => x.ccn === ccn);
        if (f) onPreviewRef.current(f);
      });
      map.on("mouseenter", "all-sites", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "all-sites", () => (map.getCanvas().style.cursor = ""));
    };
    if (readyRef.current) apply();
    else map.once("load", apply);
  }, [previewFacilities]);

  // Light beams under the results (three.js, drawn inside the map).
  useEffect(() => {
    const layer = beaconsRef.current;
    if (!beaconsReady || !layer) return;
    {
      const list: Beacon[] = facilities
        .filter((f) => f.lat != null && f.lon != null)
        .map((f) => ({ id: f.ccn, lng: f.lon!, lat: f.lat!, color: beaconColor(f, fplPct, insuranceType) }));
      for (const [i, f] of internationalFacilities.entries()) list.push({ id: `intl-${i}`, lng: f.lon, lat: f.lat, color: INTERNATIONAL_MARKER_COLOR });
      layer.setBeacons(list);
      layer.setActive(activeCcn);
    }
  }, [beaconsReady, facilities, internationalFacilities, fplPct, insuranceType, activeCcn]);

  useEffect(() => {
    for (const { dot, facility } of dotsRef.current.values()) {
      dot.style.backgroundColor = TIER_COLORS[facilityTier(facility, fplPct, insuranceType)];
    }
  }, [fplPct, insuranceType]);

  useEffect(() => {
    for (const [ccn, marker] of markersRef.current.entries()) {
      marker.getElement().classList.toggle("caremap-marker-active", ccn === activeCcn);
    }
  }, [activeCcn]);

  return (
    <>
      <div ref={containerRef} className="absolute inset-0" />
      {/* Vignette: draws the eye inward and adds depth without touching the
          map itself -- a plain overlay, so it never interferes with tile
          loading, markers or interaction. */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{ boxShadow: "inset 0 0 160px 30px rgba(8,13,26,0.45)" }}
      />
    </>
  );
}
