import fs from "fs";
import * as yaml from "js-yaml";
import { buildStopStatuses, resolveOsmRoute } from "./route.js";

const CACHE_DIR = ".cache/ferries";
const FORCE_REFRESH = process.argv.includes("--refresh");

async function build() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const config = yaml.load(fs.readFileSync("_data/ferries.yml", "utf-8"));
  const terminals = config.terminals || [];
  const routes = config.routes || [];

  const terminalByCode = new Map(terminals.map((t) => [t.code, t]));
  const derivedStatuses = buildStopStatuses(routes);

  const terminalFeatures = terminals.map((t) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: t.coordinates },
    properties: {
      code: t.code,
      name: t.name,
      flagId: t.flagId,
      status: t.status || derivedStatuses.get(t.code) || "completed",
    },
  }));

  const routeFeatures = [];
  for (const route of routes) {
    console.log(`⛴️  Processing ${route.id}...`);
    try {
      const stopCodes = [route.from, ...(route.via || []), route.to].filter(
        Boolean,
      );
      const waypoints = stopCodes.map((code) => {
        const term = terminalByCode.get(code);
        if (!term) throw new Error(`Unknown terminal code "${code}"`);
        return term.coordinates;
      });

      const fc = await resolveOsmRoute({
        route,
        waypoints,
        properties: {
          id: route.id,
          operator: route.operator,
          route: route.route,
          status: route.status || "completed",
        },
        cacheDir: CACHE_DIR,
        userAgent: "KovuFerryBuilder/2.0 (kovu.dog)",
        forceRefresh: FORCE_REFRESH,
      });

      routeFeatures.push(...fc.features);
    } catch (err) {
      console.error(`❌ Failed ${route.id}: ${err.message}`);
    }
  }

  fs.mkdirSync("assets/data", { recursive: true });
  fs.writeFileSync(
    "assets/data/ferries.geojson",
    JSON.stringify({
      type: "FeatureCollection",
      features: [...terminalFeatures, ...routeFeatures],
    }),
  );
  console.log(
    `✅ Wrote ${terminalFeatures.length} terminals and ${routeFeatures.length} routes to assets/data/ferries.geojson.`,
  );
}

build();
