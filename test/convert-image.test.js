import fs from "fs";
import os from "os";
import path from "path";
import { gunzipSync } from "zlib";
import { convertImage } from "../src/index.js";
import { SPECTRA6, GRAYSCALE4, makeGrayscale } from "../src/palettes.js";
import { createBMP } from "../src/processor.js";
import {
  splitCanvas,
  gradientCanvas,
  pixelAt,
  colorSet,
  paletteColorSet,
  withExifOrientation,
  withPngExifOrientation,
  withApp2First,
  withXmpOrientation,
  unpackNibbles,
} from "./helpers/images.js";

// convertImage reads from disk, so each case writes its input into a temp dir.
let tmpDir;
beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "epaper-convert-"));
});
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const writeInput = (name, buffer) => {
  const file = path.join(tmpDir, name);
  fs.writeFileSync(file, buffer);
  return file;
};

const isRed = ([r, g, b]) => r > 180 && g < 80 && b < 80;
const isBlue = ([r, g, b]) => b > 180 && r < 80 && g < 80;

describe("convertImage", () => {
  // Left half red, right half blue, landscape. The EXIF tag decides where the
  // halves land; cover-cropping a 120x80 (or 80x120) source to 80x48 keeps
  // both halves visible.
  const splitJpeg = () =>
    splitCanvas(120, 80, "#ff0000", "#0000ff").toBuffer("image/jpeg", {
      quality: 0.95,
    });

  const splitPng = () =>
    splitCanvas(120, 80, "#ff0000", "#0000ff").toBuffer("image/png");

  const orientationCase = async (
    orientation,
    topLeft,
    bottomRight,
    topRight,
    format = "jpg",
  ) => {
    const encoded = {
      png: () => withPngExifOrientation(splitPng(), orientation),
      jpg: () => withExifOrientation(splitJpeg(), orientation),
      // node-canvas leaves this layout unrotated on its own
      "app2-first.jpg": () =>
        withApp2First(withExifOrientation(splitJpeg(), orientation)),
      // EXIF and XMP both carry it; ExifReader's flattened tags give XMP's
      "xmp.jpg": () =>
        withXmpOrientation(
          withExifOrientation(splitJpeg(), orientation),
          orientation,
        ),
    }[format]();
    const file = writeInput(`split-${orientation}.${format}`, encoded);
    // Square panel so rotated (portrait) and unrotated (landscape) sources
    // both still show both halves after cover-cropping.
    const { originalCanvas } = await convertImage(file, {
      width: 60,
      height: 60,
    });
    const check = { red: isRed, blue: isBlue };
    expect(check[topLeft](pixelAt(originalCanvas, 2, 2))).toBe(true);
    expect(check[bottomRight](pixelAt(originalCanvas, 57, 57))).toBe(true);
    expect(check[topRight](pixelAt(originalCanvas, 57, 2))).toBe(true);
  };

  it("leaves an EXIF orientation 1 JPEG as stored", () =>
    orientationCase(1, "red", "blue", "blue"));

  // node-canvas 3.x loadImage() applies the JPEG EXIF orientation; convertImage
  // must not apply it a second time.
  it.each([
    // [orientation, top-left is, bottom-right is, top-right is]
    [3, "blue", "red", "red"], // 180 degrees: halves swap sides
    [6, "red", "blue", "red"], // 90 CW: left half becomes the top half
    [8, "blue", "red", "blue"], // 90 CCW: left half becomes the bottom half
  ])(
    "applies EXIF orientation %i exactly once",
    (orientation, topLeft, bottomRight, topRight) =>
      orientationCase(orientation, topLeft, bottomRight, topRight),
  );

  it.each([
    [3, "blue", "red", "red"],
    [6, "red", "blue", "red"],
  ])(
    "applies orientation %i once when an APP2 segment precedes the EXIF",
    (orientation, topLeft, bottomRight, topRight) =>
      orientationCase(
        orientation,
        topLeft,
        bottomRight,
        topRight,
        "app2-first.jpg",
      ),
  );

  it.each([
    [3, "blue", "red", "red"],
    [6, "red", "blue", "red"],
  ])(
    "applies orientation %i once when XMP repeats the EXIF tag",
    (orientation, topLeft, bottomRight, topRight) =>
      orientationCase(orientation, topLeft, bottomRight, topRight, "xmp.jpg"),
  );

  // A PNG's eXIf orientation is not applied by the decoder, so convertImage
  // applies it
  it.each([
    [3, "blue", "red", "red"],
    [6, "red", "blue", "red"],
    [8, "blue", "red", "blue"],
  ])(
    "applies a PNG's eXIf orientation %i",
    (orientation, topLeft, bottomRight, topRight) =>
      orientationCase(orientation, topLeft, bottomRight, topRight, "png"),
  );

  it("treats an image without EXIF as orientation 1", async () => {
    const file = writeInput(
      "split.png",
      splitCanvas(120, 80, "#ff0000", "#0000ff").toBuffer("image/png"),
    );
    const { originalCanvas } = await convertImage(file, {
      width: 60,
      height: 60,
    });
    expect(isRed(pixelAt(originalCanvas, 2, 57))).toBe(true);
    expect(isBlue(pixelAt(originalCanvas, 57, 2))).toBe(true);
  });

  it("converts a format without EXIF (BMP) without rotating it", async () => {
    const file = writeInput(
      "split.bmp",
      createBMP(splitCanvas(120, 80, "#ff0000", "#0000ff")),
    );
    const { originalCanvas } = await convertImage(file, {
      width: 60,
      height: 60,
    });
    expect(isRed(pixelAt(originalCanvas, 2, 57))).toBe(true);
    expect(isBlue(pixelAt(originalCanvas, 57, 2))).toBe(true);
  });

  it("defaults to an 800x480 Spectra 6 EPDGZ with only palette indices", async () => {
    const file = writeInput(
      "gradient.png",
      gradientCanvas(160, 96).toBuffer("image/png"),
    );
    const { canvas, buffer } = await convertImage(file);
    expect([canvas.width, canvas.height]).toEqual([800, 480]);

    const raw = gunzipSync(buffer);
    expect(raw.length).toBe((800 * 480) / 2);
    const nibbles = new Set(unpackNibbles(raw, 800, 480));
    for (const n of nibbles) expect([0, 1, 2, 3, 5, 6]).toContain(n);
    // A colorful gradient uses more than black and white
    expect(nibbles.size).toBeGreaterThan(2);
    for (const c of colorSet(canvas)) {
      expect(paletteColorSet(SPECTRA6.theoretical).has(c)).toBe(true);
    }
  });

  it("packs a grayscale palette preset as 4-bit gray levels", async () => {
    const file = writeInput(
      "gray.png",
      gradientCanvas(64, 40).toBuffer("image/png"),
    );
    const { buffer, canvas } = await convertImage(file, {
      width: 64,
      height: 40,
      palettePreset: "grayscale4",
      processingPreset: "grayscale",
    });
    const nibbles = new Set(unpackNibbles(gunzipSync(buffer), 64, 40));
    // The four gray levels sit on nibbles 0, 5, 10 and 15
    for (const n of nibbles) expect([0, 5, 10, 15]).toContain(n);
    expect(nibbles.size).toBeGreaterThan(1);
    for (const c of colorSet(canvas)) {
      expect(paletteColorSet(GRAYSCALE4.theoretical).has(c)).toBe(true);
    }
  });

  it("uses an explicit palette over the palette preset", async () => {
    const file = writeInput(
      "custom-pal.png",
      gradientCanvas(40, 24).toBuffer("image/png"),
    );
    const palette = makeGrayscale({ levels: 2 });
    const { canvas, buffer } = await convertImage(file, {
      width: 40,
      height: 24,
      palettePreset: "spectra6",
      palette,
    });
    expect(colorSet(canvas)).toEqual(new Set(["0,0,0", "255,255,255"]));
    const nibbles = new Set(unpackNibbles(gunzipSync(buffer), 40, 24));
    expect(nibbles).toEqual(new Set([0, 15]));
  });

  it("merges custom params over the defaults instead of using a preset", async () => {
    const file = writeInput(
      "params.png",
      gradientCanvas(40, 24).toBuffer("image/png"),
    );
    // Near-zero exposure blacks out the image; defaults fill in the rest
    const { canvas } = await convertImage(file, {
      width: 40,
      height: 24,
      params: { exposure: 0.01, compressDynamicRange: false },
    });
    expect(colorSet(canvas)).toEqual(new Set(["0,0,0"]));
  });

  it("applies the named processing preset", async () => {
    const file = writeInput(
      "preset.png",
      gradientCanvas(40, 24).toBuffer("image/png"),
    );
    const a = await convertImage(file, {
      width: 40,
      height: 24,
      processingPreset: "vivid",
    });
    const b = await convertImage(file, {
      width: 40,
      height: 24,
      processingPreset: "soft",
    });
    expect(
      Buffer.compare(a.canvas.toBuffer("raw"), b.canvas.toBuffer("raw")),
    ).not.toBe(0);
  });

  it("lays out a portrait panel at its native size", async () => {
    const file = writeInput(
      "portrait.png",
      gradientCanvas(48, 80).toBuffer("image/png"),
    );
    const { canvas } = await convertImage(file, {
      width: 48,
      height: 80,
    });
    expect([canvas.width, canvas.height]).toEqual([48, 80]);
  });

  it.each([
    [{ palettePreset: "nope" }, "Unknown palette preset: nope"],
    [{ processingPreset: "nope" }, "Unknown processing preset: nope"],
  ])("rejects %j", async (options, message) => {
    const file = writeInput(
      "err.png",
      gradientCanvas(8, 8).toBuffer("image/png"),
    );
    await expect(convertImage(file, options)).rejects.toThrow(message);
  });

  it("rejects a missing input file", async () => {
    await expect(
      convertImage(path.join(tmpDir, "does-not-exist.png")),
    ).rejects.toThrow(/ENOENT/);
  });
});
