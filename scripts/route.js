import crypto from "crypto";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import osmtogeojson from "osmtogeojson";

const OVERPASS_MIRRORS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.osm.jp/api/interpreter",
];

const PIPELINE_VERSION = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escapeSingle = (str) =>
  String(str ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'");
const roundCoord = ([lon, lat]) => [
  Math.round(lon * 1e5) / 1e5,
  Math.round(lat * 1e5) / 1e5,
];

function hashConfig(obj) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(obj))
    .digest("hex")
    .slice(0, 12);
}

function distKm([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return 6371 * Math.hypot(x, y);
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  push(item) {
    this.items.push(item);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p][0] <= this.items[i][0]) break;
      [this.items[p], this.items[i]] = [this.items[i], this.items[p]];
      i = p;
    }
  }
  pop() {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let s = i;
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        if (l < n && this.items[l][0] < this.items[s][0]) s = l;
        if (r < n && this.items[r][0] < this.items[s][0]) s = r;
        if (s === i) break;
        [this.items[i], this.items[s]] = [this.items[s], this.items[i]];
        i = s;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

export async function fetchOverpass(
  query,
  userAgent = "KovuRouteBuilder/2.0 (kovu.dog)",
) {
  for (let i = 0; i < OVERPASS_MIRRORS.length; i++) {
    const url = OVERPASS_MIRRORS[0];
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": userAgent,
        },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.remark && (!data.elements || data.elements.length === 0)) {
          console.warn(
            `   ⚠️ ${new URL(url).host} returned remark: ${data.remark}`,
          );
        } else {
          return data;
        }
      }
    } catch (err) {
      console.warn(`   ⚠️ ${new URL(url).host} failed: ${err.message}`);
    }
    OVERPASS_MIRRORS.push(OVERPASS_MIRRORS.shift());
    await sleep(1500);
  }
  throw new Error("All Overpass mirrors failed");
}

function buildOverpassQuery(source) {
  if (source.type === "osm_relation") {
    const ids = source.relation_ids ?? [source.relation_id];
    return `
      [out:json][timeout:60];
      relation(id:${ids.join(",")});
      (._; rel(r););
      way(r);
      out geom;
    `;
  }
  if (source.type === "osm_way") {
    const ids = source.way_ids ?? [source.way_id];
    return `
      [out:json][timeout:60];
      way(id:${ids.join(",")});
      out geom;
    `;
  }
  if (source.type === "overpass_query") {
    return source.query;
  }
  throw new Error(`Unsupported source type: ${source.type}`);
}

function dijkstra(adj, start, target) {
  const dist = new Map([[start, 0]]);
  const prev = new Map();
  const heap = new MinHeap();
  heap.push([0, start]);

  while (heap.size > 0) {
    const [d, u] = heap.pop();
    if (u === target) break;
    if (d > dist.get(u)) continue;

    for (const edge of adj[u]) {
      const nd = d + edge.weight;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        prev.set(edge.to, u);
        heap.push([nd, edge.to]);
      }
    }
  }

  if (start !== target && !prev.has(target)) return null;

  const pathNodes = [];
  for (let cur = target; cur !== undefined; cur = prev.get(cur)) {
    pathNodes.push(cur);
  }
  pathNodes.reverse();
  return pathNodes;
}

/**
 * Slices a GeoJSON network strictly along waypoints (from -> ...via -> to),
 * collapsing parallel tracks, yards, and overshoot tails into one LineString.
 * Returns null if any waypoint is > maxSnapKm from the network or unreachable.
 */
export function routeThroughWaypoints(
  geojson,
  waypoints,
  { snapMeters = 250, maxSnapKm = 5 } = {},
) {
  if (!waypoints || waypoints.length < 2) return null;

  const nodeIds = new Map();
  const nodes = [];
  const adj = [];

  const getNodeId = (coord) => {
    const key = `${coord[0].toFixed(5)},${coord[1].toFixed(5)}`;
    let id = nodeIds.get(key);
    if (id === undefined) {
      id = nodes.length;
      nodeIds.set(key, id);
      nodes.push(coord);
      adj.push([]);
    }
    return id;
  };

  for (const f of geojson.features) {
    if (!f.geometry) continue;
    const lines =
      f.geometry.type === "LineString"
        ? [f.geometry.coordinates]
        : f.geometry.type === "MultiLineString"
          ? f.geometry.coordinates
          : [];

    for (const line of lines) {
      for (let i = 0; i < line.length - 1; i++) {
        const u = getNodeId(line[i]);
        const v = getNodeId(line[i + 1]);
        if (u === v) continue;
        const w = distKm(nodes[u], nodes[v]);
        adj[u].push({ to: v, weight: w });
        adj[v].push({ to: u, weight: w });
      }
    }
  }

  const realCount = nodes.length;
  if (realCount < 2) return null;

  // 1. Union-Find on existing edges, then bridge disconnected components within snapMeters
  const parent = Int32Array.from({ length: realCount }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    parent[ra] = rb;
    return true;
  };

  for (let u = 0; u < realCount; u++) {
    for (const edge of adj[u]) union(u, edge.to);
  }

  const origComp = Int32Array.from({ length: realCount }, (_, u) => find(u));

  const snapKm = snapMeters / 1000;
  const latCell = Math.max(snapKm / 111, 0.0005);
  const lonCell = latCell / 0.35; // Safe up to ~70° latitude (Alaska / Scandinavia)
  const grid = new Map();

  for (let u = 0; u < realCount; u++) {
    const [lon, lat] = nodes[u];
    const gx = Math.floor(lon / lonCell);
    const gy = Math.floor(lat / latCell);
    const key = `${gx},${gy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(u);
  }

  const bridges = [];
  for (let u = 0; u < realCount; u++) {
    const [lon, lat] = nodes[u];
    const gx = Math.floor(lon / lonCell);
    const gy = Math.floor(lat / latCell);
    const ru = find(u);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const v of bucket) {
          if (v <= u || find(v) === ru) continue;
          const d = distKm(nodes[u], nodes[v]);
          if (d <= snapKm) bridges.push([d, u, v]);
        }
      }
    }
  }

  bridges.sort((a, b) => a[0] - b[0]);
  for (const [d, u, v] of bridges) {
    if (union(u, v)) {
      adj[u].push({ to: v, weight: d + 0.05 });
      adj[v].push({ to: u, weight: d + 0.05 });
    }
  }

  // 2. Attach a virtual hub node at each listed waypoint, linking ONLY to the closest vertex per component
  const virtualIds = [];
  for (const wp of waypoints) {
    let closest = -1;
    let closestDist = Infinity;
    for (let u = 0; u < realCount; u++) {
      const d = distKm(nodes[u], wp);
      if (d < closestDist) {
        closestDist = d;
        closest = u;
      }
    }

    if (closest === -1 || closestDist > maxSnapKm) {
      return null;
    }

    const vId = nodes.length;
    nodes.push(null); // Virtual marker (excluded from final coordinates)
    adj.push([]);
    virtualIds.push(vId);

    const anchorCoord = nodes[closest];
    const bestPerComp = new Map([
      [origComp[closest], { u: closest, d: closestDist }],
    ]);

    for (let u = 0; u < realCount; u++) {
      const dWp = distKm(nodes[u], wp);
      const dAnchor = distKm(nodes[u], anchorCoord);
      if (dWp <= snapKm || dAnchor <= snapKm) {
        const comp = origComp[u];
        const prev = bestPerComp.get(comp);
        if (!prev || dWp < prev.d) {
          bestPerComp.set(comp, { u, d: dWp });
        }
      }
    }

    for (const { u, d } of bestPerComp.values()) {
      const w = d * 20 + 0.5;
      adj[vId].push({ to: u, weight: w });
      adj[u].push({ to: vId, weight: w });
    }
  }

  // 3. Route leg-by-leg across consecutive waypoints and stitch coordinates
  const coords = [];
  for (let i = 0; i < virtualIds.length - 1; i++) {
    const legNodes = dijkstra(adj, virtualIds[i], virtualIds[i + 1]);
    if (!legNodes) return null;

    for (const id of legNodes) {
      if (id >= realCount) continue; // Skip virtual hub nodes
      const pt = roundCoord(nodes[id]);
      const prev = coords[coords.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
        coords.push(pt);
      }
    }
  }

  if (coords.length < 2) return null;

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: coords },
        properties: {},
      },
    ],
  };
}

/**
 * End-to-end cached route resolver shared by rail.js and ferries.js.
 */
export async function resolveOsmRoute({
  route,
  waypoints,
  properties,
  cacheDir,
  userAgent,
  forceRefresh = false,
}) {
  const singleTrack = route.source.single_track !== false;
  const snapMeters = route.source.snap_meters ?? 250;

  const cacheKey = `${route.id}-${hashConfig({
    v: PIPELINE_VERSION,
    waypoints,
    source: route.source,
    properties,
    singleTrack,
    snapMeters,
  })}.geojson`;
  const cachePath = path.join(cacheDir, cacheKey);

  if (!forceRefresh && fs.existsSync(cachePath)) {
    console.log(`   ⚡ Cache hit: ${route.id}`);
    return JSON.parse(fs.readFileSync(cachePath, "utf-8"));
  }

  const query = buildOverpassQuery(route.source);
  const osm = await fetchOverpass(query, userAgent);
  let geojson = osmtogeojson(osm);
  await sleep(1500);

  geojson.features = geojson.features.filter(
    (f) =>
      f.geometry &&
      (f.geometry.type === "LineString" ||
        f.geometry.type === "MultiLineString"),
  );
  if (geojson.features.length === 0) {
    throw new Error(
      "Source returned 0 line features (check relation/way ID or query)",
    );
  }

  let collapsed = false;
  if (singleTrack && waypoints.length >= 2) {
    const routed = routeThroughWaypoints(geojson, waypoints, { snapMeters });
    if (routed) {
      geojson = routed;
      collapsed = true;
    } else {
      console.warn(
        `   ⚠️ Could not route through waypoints for ${route.id}; falling back to raw OSM geometry.`,
      );
    }
  }

  const needsMapshaper =
    !collapsed ||
    Boolean(route.source.clip_bbox) ||
    Boolean(route.source.simplify);

  let result;
  if (!needsMapshaper) {
    result = {
      type: "FeatureCollection",
      features: geojson.features.map((f) => ({
        ...f,
        properties: { ...properties },
      })),
    };
  } else {
    const tmpIn = path.join(cacheDir, "_tmp_in.geojson");
    const tmpOut = path.join(cacheDir, "_tmp_out.geojson");
    fs.writeFileSync(tmpIn, JSON.stringify(geojson));

    const clipFlag = route.source.clip_bbox
      ? `-clip bbox=${route.source.clip_bbox.join(",")}`
      : "";
    const simplifyFlag = route.source.simplify
      ? `-simplify ${route.source.simplify}`
      : "";
    const eachExpr = Object.entries(properties)
      .map(([k, v]) => `${k}='${escapeSingle(v)}'`)
      .join(", ");
    const fields = Object.keys(properties).join(",");

    execSync(
      `npx mapshaper "${tmpIn}" ${clipFlag} -dissolve ${simplifyFlag} ` +
        `-each "${eachExpr}" -filter-fields ${fields} -o format=geojson "${tmpOut}"`,
      { stdio: "pipe" },
    );

    result = JSON.parse(fs.readFileSync(tmpOut, "utf-8"));
    fs.rmSync(tmpIn, { force: true });
    fs.rmSync(tmpOut, { force: true });
  }

  fs.writeFileSync(cachePath, JSON.stringify(result));
  return result;
}

/**
 * Computes per-stop statuses from routes (keeping any explicit status on a stop,
 * otherwise marking a stop "future" only if every touching route is future).
 */
export function buildStopStatuses(routes) {
  const map = new Map();
  for (const r of routes) {
    const status = r.status || "completed";
    const codes = [r.from, ...(r.via || []), r.to].filter(Boolean);
    for (const code of codes) {
      if (!map.has(code) || status === "completed") {
        map.set(code, status);
      }
    }
  }
  return map;
}
