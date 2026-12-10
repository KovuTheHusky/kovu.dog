import fs from "fs";
import path from "path";

const CACHE_PATH = ".cache/wpi/ports.json";

const WPI_SOURCES = [
  {
    name: "ArcGIS WPI Mirror (Oct 2026)",
    type: "geojson",
    url: "https://services2.arcgis.com/jUpNdisbWqRpMo35/arcgis/rest/services/WPI_Ports2017/FeatureServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=geojson",
  },
  {
    name: "NGA MSI JSON API",
    type: "json",
    url: "https://msi.nga.mil/api/publications/world-port-index?output=json",
  },
  {
    name: "ArcGIS Hub WPI Mirror",
    type: "geojson",
    url: "https://services.arcgis.com/hRUr1F8lE8Jq2uJo/arcgis/rest/services/World_Port_Index/FeatureServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=geojson",
  },
  {
    name: "NGA MSI CSV",
    type: "csv",
    url: "https://msi.nga.mil/api/publications/download?type=view&key=16920959/SFH00000/UpdatedPub150.csv",
  },
];

export function distKm([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return 6371 * Math.hypot(x, y);
}

export function normalizeName(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(port of|port|harbor|harbour|terminal|pier)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function pickField(obj, targetKeys) {
  const byNorm = new Map();
  for (const [k, v] of Object.entries(obj || {})) {
    byNorm.set(k.toLowerCase().replace(/[^a-z0-9]/g, ""), v);
  }
  for (const key of targetKeys) {
    const val = byNorm.get(key);
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return val;
    }
  }
  return "";
}

function normalizePortRecord(props, geomCoords = null) {
  const lon = geomCoords
    ? Number(geomCoords[0])
    : parseFloat(pickField(props, ["longitude", "xcoord", "lon", "long"]));
  const lat = geomCoords
    ? Number(geomCoords[1])
    : parseFloat(pickField(props, ["latitude", "ycoord", "lat"]));

  if (Number.isNaN(lat) || Number.isNaN(lon)) return null;

  const name = String(
    pickField(props, ["mainportname", "mainport", "portname", "name"]),
  ).trim();
  if (!name) return null;

  const altName = String(
    pickField(props, ["alternateportname", "alternatename", "altname"]),
  ).trim();
  const locode = String(pickField(props, ["unlocode", "locode"]))
    .replace(/\s+/g, "")
    .toUpperCase();
  const rawCountry = String(pickField(props, ["countrycode", "country"]))
    .trim()
    .toUpperCase();

  const isoCountry =
    locode.length >= 2
      ? locode.slice(0, 2)
      : /^[A-Z]{2}$/.test(rawCountry)
        ? rawCountry
        : "";

  const normNames = [name, ...altName.split(/[,;/]/)]
    .map(normalizeName)
    .filter(Boolean);

  return {
    name,
    altName,
    locode,
    isoCountry,
    coords: [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5],
    normNames,
  };
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function fetchFromSource(source) {
  const res = await fetch(source.url, {
    headers: { "User-Agent": "KovuCruiseBuilder/2.0 (kovu.dog)" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  if (source.type === "geojson") {
    const data = await res.json();
    const features = data.features || [];
    if (features.length === 0) throw new Error("0 features returned");
    return features
      .map((f) => normalizePortRecord(f.properties, f.geometry?.coordinates))
      .filter(Boolean);
  }

  if (source.type === "json") {
    const data = await res.json();
    const rows = Array.isArray(data) ? data : data.ports || data.results || [];
    if (rows.length === 0) throw new Error("0 rows returned");
    return rows.map((r) => normalizePortRecord(r)).filter(Boolean);
  }

  const text = (await res.text()).replace(/^\uFEFF/, "").trim();
  const lines = text.split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const ports = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => (row[h] = cols[idx]));
    const rec = normalizePortRecord(row);
    if (rec) ports.push(rec);
  }
  if (ports.length === 0) throw new Error("0 CSV rows parsed");
  return ports;
}

export async function loadWpiPorts({ forceRefresh = false } = {}) {
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });

  if (!forceRefresh && fs.existsSync(CACHE_PATH)) {
    return JSON.parse(fs.readFileSync(CACHE_PATH, "utf-8"));
  }

  for (const source of WPI_SOURCES) {
    console.log(`⬇️  Trying ${source.name}...`);
    try {
      const ports = await fetchFromSource(source);
      fs.writeFileSync(CACHE_PATH, JSON.stringify(ports));
      console.log(`✅ Cached ${ports.length} ports from ${source.name}.`);
      return ports;
    } catch (err) {
      console.warn(`   ⚠️ ${source.name} failed: ${err.message}`);
    }
  }

  throw new Error("All World Port Index sources failed");
}

export function matchWpiPort(portEntry, wpiPorts, { maxShiftKm = 15 } = {}) {
  const stopCountry = (portEntry.country || "").toUpperCase();
  const stopNorm = normalizeName(portEntry.name || portEntry.port);
  const stopCompact = stopNorm.replace(/\s+/g, "");
  const stopLocode = (portEntry.locode || "").replace(/\s+/g, "").toUpperCase();

  // 1. Explicit UN/LOCODE match
  if (stopLocode) {
    const exact = wpiPorts.find((p) => p.locode === stopLocode);
    if (exact) {
      const shiftKm = portEntry.coordinates
        ? distKm(portEntry.coordinates, exact.coords)
        : null;
      if (shiftKm !== null && shiftKm > maxShiftKm) {
        return {
          match: null,
          shiftKm,
          reason: `rejected (${exact.name} is ${shiftKm.toFixed(1)} km away)`,
        };
      }
      return { match: exact, shiftKm, reason: "locode" };
    }
  }

  // 2. Country + normalized (or spaceless) name match
  const candidates = wpiPorts
    .filter((p) => {
      if (stopCountry && p.isoCountry && p.isoCountry !== stopCountry)
        return false;
      return (p.normNames || []).some(
        (n) => n === stopNorm || n.replace(/\s+/g, "") === stopCompact,
      );
    })
    .map((p) => ({
      port: p,
      shiftKm: portEntry.coordinates
        ? distKm(portEntry.coordinates, p.coords)
        : null,
    }))
    .sort((a, b) => (a.shiftKm ?? 0) - (b.shiftKm ?? 0));

  if (candidates.length === 0)
    return { match: null, shiftKm: null, reason: "no match" };

  const best = candidates[0];
  if (best.shiftKm !== null && best.shiftKm > maxShiftKm) {
    return {
      match: null,
      shiftKm: best.shiftKm,
      reason: `rejected (${best.port.name} is ${best.shiftKm.toFixed(1)} km away)`,
    };
  }
  return { match: best.port, shiftKm: best.shiftKm, reason: "name+country" };
}
