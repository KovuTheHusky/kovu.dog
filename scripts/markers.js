// generate-sprite.js
import Spritesmith from "spritesmith";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const inputDir = path.join(ROOT_DIR, "assets", "images", "markers");
const outputDir = path.join(ROOT_DIR, "assets", "sprites");
const outputFile = path.join(outputDir, "sprite");

async function buildSprite() {
  try {
    // 1. Find all .png files in the markers directory
    const files = (await fs.readdir(inputDir))
      .filter((f) => f.endsWith(".png"))
      .sort()
      .map((f) => path.join(inputDir, f));
    if (files.length === 0) {
      console.log(
        `No images found in '${inputDir}', skipping sprite generation.`,
      );
      return;
    }

    // 2. Run spritesmith
    const spritesmithRun = promisify(Spritesmith.run.bind(Spritesmith));
    const result = await spritesmithRun({ src: files });

    // 3. The result contains the image data and coordinates.
    // We need to format the coordinates to match the Mapbox sprite JSON format.
    const mapboxJson = {};
    const entries = Object.entries(result.coordinates).sort(([a], [b]) => {
      const idA = path.basename(a, ".png");
      const idB = path.basename(b, ".png");
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });
    for (const [filepath, coords] of entries) {
      const iconId = path.basename(filepath, ".png");
      mapboxJson[iconId] = {
        ...coords,
        pixelRatio: 1, // Add the required pixelRatio property
      };
    }

    // 4. Write the sprite image and the JSON file
    await fs.mkdir(outputDir, { recursive: true });
    await fs.writeFile(`${outputFile}.png`, result.image);
    await fs.writeFile(`${outputFile}@2x.png`, result.image);
    await fs.writeFile(
      `${outputFile}.json`,
      JSON.stringify(mapboxJson, null, 2),
    );
    await fs.writeFile(
      `${outputFile}@2x.json`,
      JSON.stringify(mapboxJson, null, 2),
    );

    console.log(
      `Sprite sheet generated successfully: ${outputFile}.png, ${outputFile}.json`,
    );
  } catch (err) {
    console.error("Error generating sprite sheet:", err);
    process.exit(1);
  }
}

buildSprite();
