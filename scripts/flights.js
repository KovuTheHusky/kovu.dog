import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const FLIGHTS_PATH = path.join(ROOT_DIR, "assets", "data", "flights.csv");
const AIRPORTS_PATH = path.join(ROOT_DIR, "assets", "data", "airports.json");
const OURAIRPORTS_URL =
  "https://davidmegginson.github.io/ourairports-data/airports.csv";
const FORCE_REFRESH = process.argv.includes("--refresh");

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function stringifyCsv(rows) {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            const s = String(cell ?? "");
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

async function refreshAirports(neededCodes) {
  console.log("⬇️  Downloading OurAirports CSV data...");
  const response = await fetch(OURAIRPORTS_URL);
  if (!response.ok) {
    throw new Error(`Failed to download OurAirports CSV: ${response.status}`);
  }
  const csvText = await response.text();
  const rows = parseCsv(csvText);
  if (rows.length === 0) throw new Error("OurAirports CSV was empty");

  const header = rows[0];
  const idx = {
    name: header.indexOf("name"),
    lat: header.indexOf("latitude_deg"),
    lon: header.indexOf("longitude_deg"),
    country: header.indexOf("iso_country"),
    region: header.indexOf("iso_region"),
    iata: header.indexOf("iata_code"),
  };

  const airports = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const code = (r[idx.iata] || "").trim();
    if (!code) continue;
    if (neededCodes.size > 0 && !neededCodes.has(code)) continue;

    airports.push({
      name: r[idx.name],
      latitude_deg: parseFloat(r[idx.lat]),
      longitude_deg: parseFloat(r[idx.lon]),
      iso_country: r[idx.country],
      iso_region: r[idx.region],
      iata_code: code,
    });
  }

  airports.sort((a, b) => a.iata_code.localeCompare(b.iata_code));
  fs.writeFileSync(AIRPORTS_PATH, JSON.stringify(airports));
  console.log(`✅ Saved ${airports.length} airports to airports.json.`);
}

async function run() {
  if (!fs.existsSync(FLIGHTS_PATH)) {
    throw new Error(`Could not find ${FLIGHTS_PATH}`);
  }

  const rows = parseCsv(fs.readFileSync(FLIGHTS_PATH, "utf8"));
  if (rows.length === 0) return;

  const header = rows[0];
  const pnrIndex = header.indexOf("PNR");
  if (pnrIndex !== -1) {
    for (const row of rows) {
      row.splice(pnrIndex, 1);
    }
    fs.writeFileSync(FLIGHTS_PATH, stringifyCsv(rows));
    console.log("🧹 Stripped PNR column from flights.csv.");
  }

  const neededCodes = new Set();
  const codeCols = ["From", "To", "Diverted To"]
    .map((col) => header.indexOf(col))
    .filter((i) => i !== -1);

  for (let i = 1; i < rows.length; i++) {
    for (const colIdx of codeCols) {
      const code = (rows[i][colIdx] || "").trim();
      if (code) neededCodes.add(code);
    }
  }

  let knownCodes = new Set();
  if (fs.existsSync(AIRPORTS_PATH)) {
    const existing = JSON.parse(fs.readFileSync(AIRPORTS_PATH, "utf8"));
    knownCodes = new Set(existing.map((a) => a.iata_code));
  }

  const missing = [...neededCodes].filter((c) => !knownCodes.has(c)).sort();
  const extra = [...knownCodes].filter((c) => !neededCodes.has(c));

  if (
    FORCE_REFRESH ||
    !fs.existsSync(AIRPORTS_PATH) ||
    missing.length > 0 ||
    extra.length > 0
  ) {
    if (missing.length > 0) {
      console.log(`🛫 New airport code(s) found: ${missing.join(", ")}`);
    }
    await refreshAirports(neededCodes);
  } else {
    console.log(
      `✅ flights.csv clean & airports.json up to date (${knownCodes.size} airports).`,
    );
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
