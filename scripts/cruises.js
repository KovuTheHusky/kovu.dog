import fs from "fs";
import * as yaml from "js-yaml";
import { loadWpiPorts, matchWpiPort } from "./wpi.js";

const FORCE_REFRESH = process.argv.includes("--refresh");
const DIRECT_ONLY = process.argv.includes("--direct");
const WARN_SHIFT_KM = 3;
const MAX_SHIFT_KM = 15;

const roundCoords = ([lon, lat]) => [
  Math.round(lon * 1e5) / 1e5,
  Math.round(lat * 1e5) / 1e5,
];

function unwrapAntimeridian(coords) {
  if (coords.length === 0) return coords;
  const out = [coords[0].slice()];
  for (let i = 1; i < coords.length; i++) {
    let [lon, lat] = coords[i];
    const prevLon = out[i - 1][0];
    while (lon - prevLon > 180) lon -= 360;
    while (lon - prevLon < -180) lon += 360;
    out.push([lon, lat]);
  }
  return out;
}

async function loadSeaRouter() {
  if (DIRECT_ONLY) return null;
  try {
    const [{ seaRoute }, { DEFAULT_MARNET }] = await Promise.all([
      import("searoute-ts"),
      import("searoute-ts/marnet-20km"),
    ]);
    return (startCoords, endCoords, label) => {
      try {
        const routed = seaRoute(startCoords, endCoords, {
          network: DEFAULT_MARNET,
        });
        const coords = routed.geometry.coordinates.map(roundCoords);

        const start = roundCoords(startCoords);
        const end = roundCoords(endCoords);
        if (coords[0][0] !== start[0] || coords[0][1] !== start[1])
          coords.unshift(start);
        const last = coords[coords.length - 1];
        if (last[0] !== end[0] || last[1] !== end[1]) coords.push(end);

        return { coords, lengthNm: Math.round(routed.properties.length) };
      } catch (err) {
        console.warn(`   ⚠️ Direct fallback for ${label} (${err.message})`);
        return {
          coords: [roundCoords(startCoords), roundCoords(endCoords)],
          lengthNm: null,
        };
      }
    };
  } catch {
    return null;
  }
}

function resolvePortCatalog(portEntries, wpiPorts) {
  const portByCode = new Map();

  for (const entry of portEntries) {
    const country = (entry.country || "").toUpperCase();
    const state = (entry.state || "").toLowerCase();
    const flagId =
      entry.flagId ||
      (country === "US" && state ? `us-${state}` : country.toLowerCase());

    let coordinates = entry.coordinates;

    if (!coordinates) {
      const { match } = matchWpiPort(entry, wpiPorts, { maxShiftKm: Infinity });
      if (!match) {
        throw new Error(
          `Port "${entry.code}" (${entry.name}) has no coordinates and no WPI match — add coordinates manually in _data/cruises.yml`,
        );
      }
      coordinates = match.coords;
      console.log(
        `   🧭 Auto-filled ${entry.code} (${entry.name}) from WPI ${match.name} (${match.locode || "no locode"}): ${JSON.stringify(coordinates)}`,
      );
    } else if (!entry.skip_wpi_check) {
      const { match, shiftKm } = matchWpiPort(entry, wpiPorts, {
        maxShiftKm: MAX_SHIFT_KM,
      });
      if (match && shiftKm !== null && shiftKm > WARN_SHIFT_KM) {
        console.warn(
          `   ⚠️ ${entry.code} (${entry.name}) is ${shiftKm.toFixed(1)} km from WPI ${match.name} (${JSON.stringify(match.coords)})`,
        );
      }
    }

    portByCode.set(entry.code, {
      code: entry.code,
      name: entry.name,
      state: entry.state || "",
      country: entry.country || "",
      flagId,
      coordinates,
    });
  }

  return portByCode;
}

function routeLeg(startPort, endPort, waypoints, routeHop) {
  const points = [
    startPort.coordinates,
    ...(waypoints || []),
    endPort.coordinates,
  ];

  if (!routeHop) {
    return {
      coords: unwrapAntimeridian(points.map(roundCoords)),
      lengthNm: null,
    };
  }

  const combinedCoords = [];
  let totalNm = 0;
  let hasDistance = true;

  for (let i = 0; i < points.length - 1; i++) {
    const hop = routeHop(
      points[i],
      points[i + 1],
      `${startPort.name} → ${endPort.name}`,
    );
    if (hop.lengthNm === null) hasDistance = false;
    else totalNm += hop.lengthNm;
    combinedCoords.push(...(i === 0 ? hop.coords : hop.coords.slice(1)));
  }

  return {
    coords: unwrapAntimeridian(combinedCoords),
    lengthNm: hasDistance ? totalNm : null,
  };
}

async function build() {
  const config = yaml.load(fs.readFileSync("_data/cruises.yml", "utf-8")) || {};
  const portEntries = config.ports || [];
  const cruises = config.cruises || [];

  const wpiPorts = await loadWpiPorts({ forceRefresh: FORCE_REFRESH });
  const portByCode = resolvePortCatalog(portEntries, wpiPorts);
  const routeHop = await loadSeaRouter();

  const features = [];
  let portCount = 0;
  let legCount = 0;

  for (const cruise of cruises) {
    if (!cruise.route || cruise.route.length === 0) continue;
    console.log(`🚢 Processing ${cruise.vessel} (${cruise.departure_date})...`);

    const resolvedStops = cruise.route.map((stop) => {
      const port = portByCode.get(stop.port);
      if (!port)
        throw new Error(`Unknown port code "${stop.port}" on ${cruise.vessel}`);
      return { ...stop, portData: port };
    });

    // 1. Port points
    for (const stop of resolvedStops) {
      const p = stop.portData;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: p.coordinates },
        properties: {
          code: p.code,
          port: p.name,
          state: p.state,
          country: p.country,
          date: stop.date,
          vessel: cruise.vessel,
          flagId: p.flagId,
        },
      });
      portCount++;
    }

    // 2. Voyage legs
    for (let i = 0; i < resolvedStops.length - 1; i++) {
      const start = resolvedStops[i];
      const end = resolvedStops[i + 1];
      const { coords, lengthNm } = routeLeg(
        start.portData,
        end.portData,
        end.waypoints,
        routeHop,
      );

      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: coords },
        properties: {
          vessel: cruise.vessel,
          operator: cruise.operator,
          date: end.date,
          origin_port: start.portData.name,
          destination_port: end.portData.name,
          length_nm: lengthNm,
        },
      });
      legCount++;
    }
  }

  fs.mkdirSync("assets/data", { recursive: true });
  fs.writeFileSync(
    "assets/data/cruises.geojson",
    JSON.stringify({ type: "FeatureCollection", features }),
  );
  console.log(
    `✅ Wrote ${portCount} port visits and ${legCount} legs (${routeHop ? "sea-routed" : "direct"}) to assets/data/cruises.geojson.`,
  );
}

build();
