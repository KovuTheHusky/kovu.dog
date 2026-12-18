import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import Spritesmith from "spritesmith";
import sharp from "sharp";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

// --- CONFIG ---
const REPO_URL = "https://github.com/PokeAPI/sprites.git";
const GO_LIST_URL = "https://pogoapi.net/api/v1/released_pokemon.json";
const PVPOKE_LIST_URL =
  "https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/gamemaster/pokemon.json";
const SPRITE_SUBDIR = "sprites/pokemon";

const TEMP_REPO = path.join(ROOT_DIR, "temp_repo");
const TEMP_RAW = path.join(ROOT_DIR, "temp_raw");
const TEMP_PROCESSED = path.join(ROOT_DIR, "temp_processed");
const SPRITE_DIR = path.join(ROOT_DIR, "assets", "sprites");
const STYLE_DIR = path.join(ROOT_DIR, "assets", "styles");
const DATA_FILE = path.join(ROOT_DIR, "_data", "pokemon.json");

// UPDATED: Native grid size
const TARGET_SIZE = 64;

function fetchRawImages() {
  if (fs.existsSync(TEMP_REPO))
    fs.rmSync(TEMP_REPO, { recursive: true, force: true });
  if (fs.existsSync(TEMP_RAW))
    fs.rmSync(TEMP_RAW, { recursive: true, force: true });
  fs.mkdirSync(TEMP_RAW, { recursive: true });

  console.log(`⬇️  Fetching PokeAPI (${SPRITE_SUBDIR}/*.png only)...`);
  try {
    execFileSync(
      "git",
      [
        "clone",
        "--depth=1",
        "--filter=blob:none",
        "--no-checkout",
        "--progress",
        REPO_URL,
        TEMP_REPO,
      ],
      { stdio: "inherit" },
    );
    execFileSync(
      "git",
      [
        "-C",
        TEMP_REPO,
        "sparse-checkout",
        "set",
        "--no-cone",
        `/${SPRITE_SUBDIR}/*.png`,
      ],
      { stdio: "inherit" },
    );
    execFileSync("git", ["-C", TEMP_REPO, "checkout", "--progress"], {
      stdio: "inherit",
    });

    const srcDir = path.join(TEMP_REPO, SPRITE_SUBDIR);
    const files = fs
      .readdirSync(srcDir)
      .filter((f) => /^\d+\.png$/.test(f))
      .sort();

    for (const f of files) {
      fs.renameSync(path.join(srcDir, f), path.join(TEMP_RAW, f));
    }
    console.log(`📦 Collected ${files.length} raw sprites.`);
  } finally {
    fs.rmSync(TEMP_REPO, { recursive: true, force: true });
  }
}

async function getReleasedIds() {
  console.log("📡 Fetching Pokemon GO release list...");
  const ids = new Set();

  try {
    const response = await fetch(GO_LIST_URL);
    if (response.ok) {
      const data = await response.json();
      Object.keys(data).forEach((id) => ids.add(parseInt(id)));
    }
  } catch (e) {}

  try {
    const response = await fetch(PVPOKE_LIST_URL);
    if (response.ok) {
      const data = await response.json();
      data.filter((p) => p.released && p.dex).forEach((p) => ids.add(p.dex));
    }
  } catch (e) {}

  return ids.size > 0 ? ids : null;
}

async function normalizeImages() {
  console.log(`✨ Normalizing images (Trim & Fit to ${TARGET_SIZE}px)...`);
  if (fs.existsSync(TEMP_PROCESSED))
    fs.rmSync(TEMP_PROCESSED, { recursive: true, force: true });
  fs.mkdirSync(TEMP_PROCESSED, { recursive: true });

  const files = fs
    .readdirSync(TEMP_RAW)
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((f) => path.join(TEMP_RAW, f));

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const name = path.basename(file);
    try {
      const image = sharp(file);
      await image
        .trim()
        .resize({
          width: TARGET_SIZE,
          height: TARGET_SIZE,
          fit: "contain",
          background: { r: 0, g: 0, b: 0, alpha: 0 },
          kernel: sharp.kernel.nearest,
        })
        .toFile(path.join(TEMP_PROCESSED, name));
      if ((i + 1) % 25 === 0 || i + 1 === files.length) {
        process.stdout.write(
          `\r   Normalized ${i + 1}/${files.length} sprites...`,
        );
      }
    } catch (err) {
      console.error(`\nError processing ${name}:`, err);
    }
  }
  process.stdout.write("\n");
}

async function generateSheet() {
  console.log(`🎨 Generating Sprite Sheet...`);
  const sprites = fs
    .readdirSync(TEMP_PROCESSED)
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((f) => path.join(TEMP_PROCESSED, f));

  return new Promise((resolve, reject) => {
    Spritesmith.run({ src: sprites, padding: 1 }, function (err, result) {
      if (err) return reject(err);

      fs.mkdirSync(SPRITE_DIR, { recursive: true });
      fs.mkdirSync(STYLE_DIR, { recursive: true });
      fs.writeFileSync(path.join(SPRITE_DIR, `pokemon.png`), result.image);

      // CSS now sets explicit 64px dimensions
      let css = `.pokemon-icon { display: inline-block; background-image: url('/assets/sprites/pokemon.png'); background-repeat: no-repeat; }\n`;
      const foundIds = [];

      Object.keys(result.coordinates).forEach((filePath) => {
        const id = parseInt(path.basename(filePath, ".png"));
        foundIds.push(id);
        const { x, y, width, height } = result.coordinates[filePath];
        css += `.pokemon-${id} { background-position: -${x}px -${y}px; width: ${width}px; height: ${height}px; }\n`;
      });

      fs.writeFileSync(path.join(STYLE_DIR, `pokemon.css`), css);
      resolve(foundIds);
    });
  });
}

async function updateJson(foundIds, releasedGoIds) {
  console.log(`💾 Updating ${DATA_FILE}...`);

  let nameMap = {};
  try {
    const response = await fetch(
      "https://pokeapi.co/api/v2/pokemon?limit=2000",
    );
    if (response.ok) {
      const data = await response.json();
      data.results.forEach(
        (p) => (nameMap[p.url.split("/").filter(Boolean).pop()] = p.name),
      );
    }
  } catch (e) {}

  let existingData = [];
  if (fs.existsSync(DATA_FILE))
    existingData = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  const entryMap = new Map(existingData.map((entry) => [entry.id, entry]));

  let uniqueIds = [...new Set(foundIds)].sort((a, b) => a - b);

  if (releasedGoIds) {
    uniqueIds = uniqueIds.filter((id) => releasedGoIds.has(id));
  }

  const finalJson = uniqueIds.map((id) => {
    const existing = entryMap.get(id);
    let officialName = nameMap[id]
      ? nameMap[id].charAt(0).toUpperCase() + nameMap[id].slice(1)
      : `Pokemon ${id}`;

    officialName = officialName
      .replace(/-female$/i, "♀")
      .replace(/-male$/i, "♂");

    if (id === 29) officialName = "Nidoran♀";
    if (id === 32) officialName = "Nidoran♂";
    if (id === 122) officialName = "Mr. Mime";

    return {
      id: id,
      name: officialName,
      caught: existing ? existing.caught : false,
    };
  });

  fs.writeFileSync(DATA_FILE, JSON.stringify(finalJson, null, 2));
}

// --- RUN ---
(async () => {
  // 1. Fetch only sprites/pokemon/*.png via git sparse-checkout
  fetchRawImages();
  const releasedGoIds = await getReleasedIds();

  // 2. Process (Trim & Resize to 64px)
  await normalizeImages();

  // 3. Build Sheet
  const ids = await generateSheet();

  // 4. Update JSON
  await updateJson(ids, releasedGoIds);

  // Cleanup
  fs.rmSync(TEMP_RAW, { recursive: true, force: true });
  fs.rmSync(TEMP_PROCESSED, { recursive: true, force: true });

  console.log("✅ Done! 64px normalized sprites generated.");
})();
