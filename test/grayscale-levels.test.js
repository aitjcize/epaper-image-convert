import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createCanvas, loadImage } from "canvas";
import { gunzipSync } from "zlib";
import {
  GRAYSCALE4,
  GRAYSCALE16,
  makeGrayscale,
  makeGrayscale16,
  getPalette,
} from "../src/palettes.js";
import {
  parseDeviceConfig,
  paletteFromDeviceConfig,
  grayLevelsOf,
} from "../src/device-config.js";
import { processImage, createEPDGZ } from "../src/processor.js";

// 4-gray panels (UC8179, reTerminal E1001, display_type "gc4") next to the
// 16-level GC16 ones.
describe("gray levels", () => {
  it("builds a 4-level ramp on the nibbles 0, 5, 10, 15", () => {
    expect(GRAYSCALE4.levels).toBe(4);
    expect(GRAYSCALE4.theoretical.grays).toEqual([
      [0, 0, 0],
      [85, 85, 85],
      [170, 170, 170],
      [255, 255, 255],
    ]);
    expect(GRAYSCALE4.perceived.grays).toHaveLength(4);
    expect(getPalette("grayscale4")).toEqual(GRAYSCALE4);
  });

  it("derives the 4-level perceived ramp from the same calibration as GC16", () => {
    // Same endpoints and gamma: the four levels are every fifth GC16 level
    const opts = { blackY: 0.02, whiteY: 0.6, gamma: 1.3 };
    const g4 = makeGrayscale({ levels: 4, ...opts });
    const g16 = makeGrayscale16(opts);
    expect(g4.perceived.grays).toEqual(
      g16.perceived.grays.filter((_, i) => i % 5 === 0),
    );
    expect(g4.perceived.black).toEqual(g16.perceived.black);
    expect(g4.perceived.white).toEqual(g16.perceived.white);
  });

  it("keeps makeGrayscale16 and GRAYSCALE16 at 16 levels", () => {
    expect(makeGrayscale16().theoretical.grays).toHaveLength(16);
    expect(GRAYSCALE16.levels).toBe(16);
  });

  it("refuses a level count that doesn't land on 4-bit values", () => {
    expect(() => makeGrayscale({ levels: 8 })).toThrow(/gray levels/);
    expect(() => makeGrayscale({ levels: 1 })).toThrow(/gray levels/);
  });

  it("reads the level count from display_type", () => {
    expect(grayLevelsOf("gc4")).toBe(4);
    expect(grayLevelsOf("gc16")).toBe(16);
    expect(grayLevelsOf("bw")).toBe(2);
    expect(grayLevelsOf("gc8")).toBe(16); // not representable: GC16
    expect(grayLevelsOf(undefined)).toBe(16);
  });

  it("gives a gc4 device a 4-level palette", () => {
    const base = {
      system_info: { width: 800, height: 480, display_type: "gc4" },
      palette: { black_y: 0.02, white_y: 0.6, gamma: 1.3 },
    };
    const cfg = parseDeviceConfig(base);
    expect(cfg.grayscale).toBe(true);
    expect(cfg.grayLevels).toBe(4);
    const pal = paletteFromDeviceConfig(cfg);
    expect(pal.theoretical.grays).toHaveLength(4);
    expect(pal.perceived.grays).toEqual(
      makeGrayscale({ levels: 4, blackY: 0.02, whiteY: 0.6, gamma: 1.3 })
        .perceived.grays,
    );

    const noCal = parseDeviceConfig({
      config: {},
      system_info: base.system_info,
    });
    expect(paletteFromDeviceConfig(noCal)).toBe(GRAYSCALE4);
  });

  it("gives a black and white device a 2-level palette", () => {
    const cfg = parseDeviceConfig({
      config: {},
      system_info: { width: 800, height: 480, display_type: "bw" },
    });
    expect(cfg.grayscale).toBe(true);
    expect(cfg.grayLevels).toBe(2);
    const pal = paletteFromDeviceConfig(cfg);
    expect(pal.theoretical.grays).toEqual([
      [0, 0, 0],
      [255, 255, 255],
    ]);
  });

  it("leaves a colour panel without gray levels", () => {
    const cfg = parseDeviceConfig({
      config: {},
      system_info: { width: 800, height: 480, display_type: "spectra6" },
    });
    expect(cfg.grayscale).toBe(false);
    expect(cfg.grayLevels).toBeNull();
  });

  it("dithers to the four levels and packs them as nibbles 0, 5, 10, 15", async () => {
    const source = createCanvas(64, 32);
    const ctx = source.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 64, 0);
    grad.addColorStop(0, "black");
    grad.addColorStop(1, "white");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 32);

    const { canvas } = processImage(source, {
      displayWidth: 64,
      displayHeight: 32,
      palette: GRAYSCALE4,
      skipRotation: true,
      createCanvas,
    });
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) {
      seen.add(data[i]);
    }
    expect([...seen].every((v) => [0, 85, 170, 255].includes(v))).toBe(true);
    expect(seen.size).toBeGreaterThan(2);

    const raw = gunzipSync(await createEPDGZ(canvas, { grayscale: true }));
    const nibbles = new Set();
    for (const b of raw) {
      nibbles.add(b >> 4);
      nibbles.add(b & 0x0f);
    }
    expect([...nibbles].every((n) => [0, 5, 10, 15].includes(n))).toBe(true);
  });
});

describe("epaper-image-convert gray levels on the command line", () => {
  const CLI = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "src",
    "cli.js",
  );
  let tmpDir;
  let inputPng;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "epaper-gray-"));
    const canvas = createCanvas(160, 100);
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 160, 0);
    grad.addColorStop(0, "black");
    grad.addColorStop(1, "white");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 160, 100);
    inputPng = path.join(tmpDir, "input.png");
    fs.writeFileSync(inputPng, canvas.toBuffer("image/png"));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const levelsIn = async (file) => {
    const img = await loadImage(file);
    const c = createCanvas(img.width, img.height);
    c.getContext("2d").drawImage(img, 0, 0);
    const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) seen.add(data[i]);
    return seen;
  };

  it.each([
    [["--palette-preset", "grayscale4", "--gray-gamma", "1"]],
    [["--gray-levels", "4", "--gray-white-y", "0.6"]],
  ])("keeps four levels with %j", async (flags) => {
    const out = path.join(tmpDir, "out.png");
    const r = spawnSync(
      process.execPath,
      [CLI, inputPng, out, "-d", "160x100", "-f", "png", ...flags],
      { cwd: tmpDir, encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    const seen = await levelsIn(out);
    expect([...seen].every((v) => [0, 85, 170, 255].includes(v))).toBe(true);
  });
});

describe("matching a 16-level gray ramp", () => {
  // Slot 4 is reserved only in a color palette; on a gray ramp it is level 4
  it.each(["rgb", "lab"])("can pick level 4 (%s)", (colorMethod) => {
    const level4 = GRAYSCALE16.perceived.grays[4];
    const source = createCanvas(8, 8);
    const ctx = source.getContext("2d");
    ctx.fillStyle = `rgb(${level4.join(",")})`;
    ctx.fillRect(0, 0, 8, 8);
    const { canvas } = processImage(source, {
      displayWidth: 8,
      displayHeight: 8,
      palette: GRAYSCALE16,
      params: {
        exposure: 1,
        saturation: 1,
        toneMode: "contrast",
        contrast: 1,
        compressDynamicRange: false,
        colorMethod,
        ditherAlgorithm: "floyd-steinberg",
      },
      skipRotation: true,
      createCanvas,
    });
    const { data } = canvas.getContext("2d").getImageData(0, 0, 8, 8);
    const want = GRAYSCALE16.theoretical.grays[4];
    for (let i = 0; i < data.length; i += 4) {
      expect([data[i], data[i + 1], data[i + 2]]).toEqual(want);
    }
  });
});
