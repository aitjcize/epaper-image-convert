import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createCanvas, loadImage } from "canvas";
import { gunzipSync } from "zlib";
import { SPECTRA6, makeGrayscale } from "../src/palettes.js";
import {
  gradientCanvas,
  splitCanvas,
  colorSet,
  paletteColorSet,
  unpackNibbles,
} from "./helpers/images.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, "..", "src", "cli.js");
const PKG = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
);

let tmpDir;
let inputPng;

const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: tmpDir,
    encoding: "utf8",
  });

const tmp = (...p) => path.join(tmpDir, ...p);

async function decode(file) {
  const img = await loadImage(fs.readFileSync(file));
  const c = createCanvas(img.width, img.height);
  c.getContext("2d").drawImage(img, 0, 0);
  return c;
}

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "epaper-cli-"));
  inputPng = tmp("input.png");
  fs.writeFileSync(inputPng, gradientCanvas(160, 100).toBuffer("image/png"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("epaper-image-convert CLI: info and argument errors", () => {
  it("prints the package version", () => {
    const r = run(["--version"]);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(PKG.version);
  });

  it("lists processing presets, palettes and dither algorithms", () => {
    const r = run(["--list-presets"]);
    expect(r.status).toBe(0);
    for (const s of [
      "Processing Presets:",
      "balanced",
      "Palette Presets:",
      "grayscale4",
      "Dithering Algorithms:",
      "stucki",
    ]) {
      expect(r.stdout).toContain(s);
    }
  });

  it.each([
    [[], "Input file or directory is required"],
    [["missing.png"], "Input not found"],
    [["input.png", "o.png", "-d", "800by480"], "Invalid dimension format"],
    [["input.png", "o.png", "-p", "nope"], "Unknown processing preset: nope"],
    [["input.png", "o.png", "--palette", "{bad"], "Error parsing palette JSON"],
    [
      ["input.png", "o.png", "--device-config", "missing.json"],
      "Cannot read device config",
    ],
  ])("exits 1 for %j", (args, message) => {
    const r = run(args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(message);
  });

  it("exits 1 for a directory with no images", () => {
    fs.mkdirSync(tmp("empty"), { recursive: true });
    fs.writeFileSync(tmp("empty", "notes.txt"), "x");
    const r = run(["empty"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("No image files found");
  });

  it("prints the stack of a failure with --verbose", () => {
    fs.writeFileSync(tmp("broken.png"), "not an image");
    const quiet = run(["broken.png", "b.png"]);
    const loud = run(["broken.png", "b.png", "-v"]);
    expect(quiet.status).toBe(1);
    expect(loud.status).toBe(1);
    expect(quiet.stderr).toMatch(/^Error: /m);
    expect(quiet.stderr).not.toMatch(/^\s+at /m);
    expect(loud.stderr).toMatch(/^\s+at /m);
  });
});

describe("epaper-image-convert CLI: outputs", () => {
  it.each([
    ["png", "out.png"],
    ["bmp", "out.bmp"],
  ])("-f %s writes an image of the panel size", async (format, name) => {
    const r = run(["input.png", name, "-f", format, "-d", "120x80"]);
    expect(r.status).toBe(0);
    const out = await decode(tmp(name));
    expect([out.width, out.height]).toEqual([120, 80]);
    const spectra = paletteColorSet(SPECTRA6.theoretical);
    for (const c of colorSet(out)) expect(spectra.has(c)).toBe(true);
  });

  it("defaults to EPDGZ next to the input with the extension swapped", () => {
    const r = run(["input.png", "-d", "40x24"]);
    expect(r.status).toBe(0);
    const raw = gunzipSync(fs.readFileSync(tmp("input.epdgz")));
    expect(raw.length).toBe((40 * 24) / 2);
    for (const n of new Set(unpackNibbles(raw, 40, 24))) {
      expect([0, 1, 2, 3, 5, 6]).toContain(n);
    }
  });

  it.each([
    ["png", "input.png"],
    ["bmp", "input.bmp"],
    ["epdgz", "input.epdgz"],
  ])("writes -f %s into an existing output directory as %s", (format, name) => {
    fs.mkdirSync(tmp("outdir", format), { recursive: true });
    const r = run(["input.png", path.join("outdir", format), "-f", format]);
    expect(r.status).toBe(0);
    expect(fs.existsSync(tmp("outdir", format, name))).toBe(true);
  });

  it.each([
    ["bmp", "src.bmp"],
    ["png", "src.png"],
  ])("derives the default -f %s output name", (format, expected) => {
    fs.mkdirSync(tmp("derive", format), { recursive: true });
    fs.copyFileSync(inputPng, tmp("derive", format, "src.jpeg"));
    const r = run([path.join("derive", format, "src.jpeg"), "-f", format]);
    expect(r.status).toBe(0);
    expect(fs.existsSync(tmp("derive", format, expected))).toBe(true);
  });

  it("creates missing parent directories for the output and thumbnail", async () => {
    const r = run([
      "input.png",
      path.join("deep", "a", "out.png"),
      "-f",
      "png",
      "-d",
      "120x80",
      "-t",
      path.join("deep", "b", "thumb.jpg"),
      "--thumbnail-max-dimension",
      "60",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Thumbnail:");
    const thumb = await decode(tmp("deep", "b", "thumb.jpg"));
    expect([thumb.width, thumb.height]).toEqual([60, 40]);
    // The thumbnail is pre-dither: smooth, not palette-only
    expect(colorSet(thumb).size).toBeGreaterThan(20);
  });

  it("converts every image in a directory with per-file thumbnails", async () => {
    fs.mkdirSync(tmp("batch"), { recursive: true });
    fs.copyFileSync(inputPng, tmp("batch", "one.png"));
    fs.writeFileSync(
      tmp("batch", "two.jpg"),
      gradientCanvas(80, 120).toBuffer("image/jpeg"),
    );
    fs.writeFileSync(tmp("batch", "skip.txt"), "x");
    const r = run([
      "batch",
      "batch-out",
      "-f",
      "png",
      "-d",
      "60x40",
      "-t",
      "x",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Processing 2 images...");
    expect(r.stdout).toContain("Done! Processed 2 images.");
    expect(fs.readdirSync(tmp("batch-out")).sort()).toEqual([
      "one.png",
      "one_thumb.jpg",
      "two.png",
      "two_thumb.jpg",
    ]);
    // Thumbnails scale the panel-sized layout to the 400px default
    const thumb = await decode(tmp("batch-out", "one_thumb.jpg"));
    expect([thumb.width, thumb.height]).toEqual([400, 267]);
  });

  it.each([
    ["bmp", "a.bmp"],
    ["epdgz", "a.epdgz"],
  ])(
    "writes a directory batch as %s into <dir>/converted by default",
    (format, name) => {
      const dir = tmp(`batch-${format}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(inputPng, path.join(dir, "a.png"));
      const r = run([`batch-${format}`, "-f", format, "-d", "40x24"]);
      expect(r.status).toBe(0);
      expect(fs.existsSync(path.join(dir, "converted", name))).toBe(true);
    },
  );
});

describe("epaper-image-convert CLI: processing flags", () => {
  const verbose = (extra) => {
    const r = run([
      "input.png",
      "v.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "-v",
      ...extra,
    ]);
    expect(r.status).toBe(0);
    return r.stdout;
  };

  it("passes individual tone flags through over the preset", () => {
    const out = verbose([
      "-p",
      "vivid",
      "--exposure",
      "1.3",
      "--saturation",
      "0.7",
      "--tone-mode",
      "scurve",
      "--scurve-strength",
      "0.4",
      "--scurve-shadow",
      "0.2",
      "--scurve-highlight",
      "2.5",
      "--scurve-midpoint",
      "0.45",
      "--color-method",
      "lab",
      "--dither-algorithm",
      "sierra",
      "--no-compress-dynamic-range",
    ]);
    for (const s of [
      "Using preset: vivid",
      "Exposure: 1.3",
      "Saturation: 0.7",
      "Tone mode: scurve",
      "S-curve strength: 0.4",
      "S-curve shadow boost: 0.2",
      "S-curve highlight compress: 2.5",
      "S-curve midpoint: 0.45",
      "Color method: lab",
      "Dither algorithm: sierra",
      "Compress dynamic range: false",
    ]) {
      expect(out).toContain(s);
    }
  });

  it("takes a negative --scurve-shadow as a value, not a flag", () => {
    const out = verbose(["--tone-mode", "scurve", "--scurve-shadow", "-0.5"]);
    expect(out).toContain("S-curve shadow boost: -0.5");
  });

  it("--exposure reaches the processing, not just the log", async () => {
    // Near-zero exposure with no range compression dithers to solid black
    const r = run([
      "input.png",
      "dark.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "--exposure",
      "0.01",
      "--no-compress-dynamic-range",
    ]);
    expect(r.status).toBe(0);
    expect(colorSet(await decode(tmp("dark.png")))).toEqual(new Set(["0,0,0"]));
  });

  it("applies --contrast and --compress-dynamic-range in contrast mode", () => {
    const out = verbose([
      "-p",
      "soft",
      "--tone-mode",
      "contrast",
      "--contrast",
      "1.6",
      "--compress-dynamic-range",
    ]);
    expect(out).toContain("Contrast: 1.6");
    expect(out).toContain("Compress dynamic range: true");
  });

  it("-p custom starts from the default parameters", () => {
    const out = verbose(["-p", "custom"]);
    expect(out).not.toContain("Using preset");
    expect(out).toContain("Tone mode: contrast");
    expect(out).toContain("Dither algorithm: floyd-steinberg");
  });

  it("--orientation portrait processes rotated and outputs the panel size", async () => {
    const out = verbose(["--orientation", "portrait"]);
    expect(out).toContain("processing at 24x40");
    const img = await decode(tmp("v.png"));
    expect([img.width, img.height]).toEqual([40, 24]);
  });

  it("--scale-mode fit letterboxes with --background-color", async () => {
    fs.writeFileSync(
      tmp("square.png"),
      splitCanvas(40, 40, "#ff0000", "#0000ff").toBuffer("image/png"),
    );
    const r = run([
      "square.png",
      "fit.png",
      "-f",
      "png",
      "-d",
      "120x40",
      "--scale-mode",
      "fit",
      "--background-color",
      "green",
    ]);
    expect(r.status).toBe(0);
    const img = await decode(tmp("fit.png"));
    const px = (x, y) =>
      Array.from(
        img.getContext("2d").getImageData(x, y, 1, 1).data.slice(0, 3),
      );
    expect(px(5, 20)).toEqual([0, 255, 0]);
    expect(px(115, 20)).toEqual([0, 255, 0]);
  });

  it("--skip-dithering keeps intermediate colors", async () => {
    const r = run([
      "input.png",
      "s.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "--skip-dithering",
    ]);
    expect(r.status).toBe(0);
    expect(colorSet(await decode(tmp("s.png"))).size).toBeGreaterThan(50);
  });

  it("--use-perceived-output writes perceived palette colors", async () => {
    const r = run([
      "input.png",
      "p.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "--use-perceived-output",
    ]);
    expect(r.status).toBe(0);
    const perceived = paletteColorSet(SPECTRA6.perceived);
    for (const c of colorSet(await decode(tmp("p.png")))) {
      expect(perceived.has(c)).toBe(true);
    }
  });

  it("--palette JSON replaces the palette preset", async () => {
    const pal = makeGrayscale({ levels: 2, blackY: 0, whiteY: 1 });
    const r = run([
      "input.png",
      "bw.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "--palette-preset",
      "spectra6",
      "--palette",
      JSON.stringify({
        theoretical: pal.theoretical,
        perceived: pal.perceived,
      }),
    ]);
    expect(r.status).toBe(0);
    expect(colorSet(await decode(tmp("bw.png")))).toEqual(
      new Set(["0,0,0", "255,255,255"]),
    );
  });

  it("an unknown --palette-preset falls back to Spectra 6", async () => {
    const r = run([
      "input.png",
      "fallback.png",
      "-f",
      "png",
      "-d",
      "40x24",
      "--palette-preset",
      "nope",
    ]);
    expect(r.status).toBe(0);
    const spectra = paletteColorSet(SPECTRA6.theoretical);
    for (const c of colorSet(await decode(tmp("fallback.png")))) {
      expect(spectra.has(c)).toBe(true);
    }
  });
});
