import fs from "fs";
import * as yaml from "js-yaml";
import { buildStopStatuses, resolveOsmRoute } from "./route.js";

const CACHE_DIR = ".cache/rail";
const FORCE_REFRESH = process.argv.includes("--refresh");

async function build() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const config = yaml.load(fs.readFileSync("_data/rail.yml", "utf-8"));
  const stations = config.stations || [];
  const routes = config.routes || [];

  const stationByCode = new Map(stations.map((s) => [s.code, s]));
  const derivedStatuses = buildStopStatuses(routes);

  const stationFeatures = stations.map((s) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: s.coordinates },
    properties: {
      code: s.code,
      name: s.name,
      flagId: s.flagId,
      status: s.status || derivedStatuses.get(s.code) || "completed",
    },
  }));

  fs.mkdirSync("assets/data", { recursive: true });
  fs.writeFileSync(
    "assets/data/stations.geojson",
    JSON.stringify({ type: "FeatureCollection", features: stationFeatures }),
  );
  console.log(`📍 Wrote ${stationFeatures.length} stations.`);

  const routeFeatures = [];
  for (const route of routes) {
    console.log(`🚂 Processing ${route.id}...`);
    try {
      const stopCodes = [route.from, ...(route.via || []), route.to].filter(
        Boolean,
      );
      const waypoints = stopCodes.map((code) => {
        const st = stationByCode.get(code);
        if (!st) throw new Error(`Unknown station code "${code}"`);
        return st.coordinates;
      });

      const fc = await resolveOsmRoute({
        route,
        waypoints,
        properties: {
          id: route.id,
          operator: route.operator,
          route: route.route,
          status: route.status || "completed",
          tier: route.tier || "intercity",
        },
        cacheDir: CACHE_DIR,
        userAgent: "KovuRailBuilder/2.0 (kovu.dog)",
        forceRefresh: FORCE_REFRESH,
      });

      routeFeatures.push(...fc.features);
    } catch (err) {
      console.error(`❌ Failed ${route.id}: ${err.message}`);
    }
  }

  fs.writeFileSync(
    "assets/data/rail.geojson",
    JSON.stringify({ type: "FeatureCollection", features: routeFeatures }),
  );
  console.log(
    `✅ Wrote ${routeFeatures.length} routes to assets/data/rail.geojson.`,
  );
}

build();
