import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import sharp from "sharp";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const FOURSQUARE_SECRET = process.env.FOURSQUARE_SECRET;
const API_VERSION = "20200303";
const BASE_MARKER_PATH = path.join(ROOT_DIR, "assets", "images", "marker.png");
const OUTPUT_DIR = path.join(ROOT_DIR, "assets", "images", "markers");
const CONCURRENCY = 12;

function getIconName(foursquareIcon) {
  let name = foursquareIcon.prefix.replace(
    /^https:\/\/ss3\.4sqi\.net\/img\/categories_v2\//,
    "",
  );
  name = name.replace(/\//g, "-").replace(/[_-]+$/, "");
  return name;
}

function collectCategories(categories, seen, list) {
  for (const category of categories) {
    if (category.icon) {
      const iconName = getIconName(category.icon);
      if (!seen.has(iconName)) {
        seen.add(iconName);
        list.push({
          iconName,
          prefix: category.icon.prefix,
          suffix: category.icon.suffix,
        });
      }
    }
    if (Array.isArray(category.categories) && category.categories.length > 0) {
      collectCategories(category.categories, seen, list);
    }
  }
}

async function createMarkerImage(
  baseBuffer,
  iconSize,
  { iconName, prefix, suffix },
) {
  const iconUrl = `${prefix}64${suffix}`;
  const response = await fetch(iconUrl);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${iconUrl}`);
  }
  const iconBuffer = Buffer.from(await response.arrayBuffer());
  const resizedIcon = await sharp(iconBuffer)
    .resize(iconSize, iconSize, { fit: "inside" })
    .toBuffer();

  await sharp(baseBuffer)
    .composite([{ input: resizedIcon, gravity: "center" }])
    .png()
    .toFile(path.join(OUTPUT_DIR, `${iconName}.png`));
}

async function run() {
  console.log("Starting process to build all Foursquare markers.");

  if (!FOURSQUARE_SECRET) {
    console.error("Error: FOURSQUARE_SECRET environment variable not set.");
    process.exit(1);
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  if (!fs.existsSync(BASE_MARKER_PATH)) {
    console.error(
      `Error: Could not find ${BASE_MARKER_PATH}. Please ensure this file exists.`,
    );
    process.exit(1);
  }

  const baseBuffer = fs.readFileSync(BASE_MARKER_PATH);
  const { width: baseWidth } = await sharp(baseBuffer).metadata();
  const iconSize = Math.floor(baseWidth * 0.8);

  console.log("Fetching Foursquare category tree...");
  const apiUrl = `https://api.foursquare.com/v2/venues/categories?oauth_token=${encodeURIComponent(FOURSQUARE_SECRET)}&v=${API_VERSION}`;
  const response = await fetch(apiUrl);
  if (!response.ok) {
    throw new Error(
      `Error fetching categories from Foursquare API: HTTP ${response.status}`,
    );
  }
  const data = await response.json();

  const tasks = [];
  collectCategories(data.response.categories, new Set(), tasks);
  tasks.push({
    iconName: "default",
    prefix: "https://ss3.4sqi.net/img/categories_v2/none_",
    suffix: ".png",
  });

  console.log(`Generating ${tasks.length} marker images...`);
  let completed = 0;
  let failed = 0;
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tasks.length) {
      const task = tasks[nextIndex++];
      try {
        await createMarkerImage(baseBuffer, iconSize, task);
      } catch (err) {
        failed++;
        console.error(`\n  -> FAILED ${task.iconName}: ${err.message}`);
      } finally {
        completed++;
        if (completed % 20 === 0 || completed === tasks.length) {
          process.stdout.write(
            `\r   Generated ${completed}/${tasks.length} markers...`,
          );
        }
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  process.stdout.write(
    `\r   Generated ${completed - failed}/${tasks.length} markers${failed ? ` (${failed} failed)` : ""}.\n`,
  );

  console.log("Generating the final sprite sheet...");
  execFileSync(process.execPath, [path.join(__dirname, "markers.js")], {
    cwd: ROOT_DIR,
    stdio: "inherit",
  });

  console.log("Build complete.");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
