import fs from "fs";
import * as yaml from "js-yaml";
import { loadWpiPorts, matchWpiPort } from "./wpi.js";

const FORCE_REFRESH = process.argv.includes("--refresh");

async function run() {
  const wpiPorts = await loadWpiPorts({ forceRefresh: FORCE_REFRESH });
  const config = yaml.load(fs.readFileSync("_data/cruises.yml", "utf-8")) || {};
  const ports = config.ports || [];

  const rows = ports.map((p) => {
    const { match, shiftKm, reason } = matchWpiPort(p, wpiPorts);
    return {
      Code: p.code,
      Port: p.name,
      Country: p.country || "",
      Status: match ? "MATCH" : "PASS",
      "WPI Match": match
        ? `${match.name} (${match.locode || "no locode"})`
        : "—",
      "Shift (km)": match && shiftKm !== null ? shiftKm.toFixed(2) : "—",
      "WPI Coords": match ? JSON.stringify(match.coords) : "kept YAML",
      Note: reason,
    };
  });

  console.table(rows);
}

run();
