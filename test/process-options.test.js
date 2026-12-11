import { jest } from "@jest/globals";
import { createCanvas, loadImage } from "canvas";
import { gunzipSync } from "zlib";
import {
  processImage,
  getCanvasContext,
  createBMP,
  createPNG,
  createEPDGZ,
  generateThumbnail,
} from "../src/processor.js";
import { SPECTRA6, GRAYSCALE16, makeGrayscale } from "../src/palettes.js";
import { getDefaultParams, DITHER_ALGORITHMS } from "../src/presets.js";
import {
  solidCanvas,
  gradientCanvas,
  pixelAt,
  colorSet,
  paletteColorSet,
  unpackNibbles,
} from "./helpers/images.js";

// Identity processing: every adjustment off, so a test can switch on exactly
// the one it checks.
const IDENTITY = {
  ...getDefaultParams(),
  compressDynamicRange: false,
};

// Run processImage at the source's own size (no resize) and return the raw
// RGBA of the result.
function run(source, options = {}) {
  const { canvas, originalCanvas } = processImage(source, {
    displayWidth: source.width,
    displayHeight: source.height,
    palette: SPECTRA6,
    params: IDENTITY,
    createCanvas,
    ...options,
  });
  const data = canvas
    .getContext("2d")
    .getImageData(0, 0, canvas.width, canvas.height).data;
  return { canvas, originalCanvas, data };
}

const firstPixel = (source, params) =>
  Array.from(run(source, { params, skipDithering: true }).data.slice(0, 3));

const meanLuma = (data) => {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return sum / (data.length / 4);
};

describe("processImage tone adjustments (skipDithering)", () => {
  it("leaves pixels untouched with identity params", () => {
    expect(firstPixel(solidCanvas(4, 4, "rgb(10,120,250)"), IDENTITY)).toEqual([
      10, 120, 250,
    ]);
  });

  it.each([
    // [label, input rgb, params, expected rgb]
    [
      "exposure 2 doubles and clips",
      [60, 100, 200],
      { exposure: 2 },
      [120, 200, 255],
    ],
    ["exposure 0.5 halves", [60, 100, 200], { exposure: 0.5 }, [30, 50, 100]],
    ["exposure 0 is black", [60, 100, 200], { exposure: 0 }, [0, 0, 0]],
    [
      "contrast 2 stretches around 128",
      [100, 128, 200],
      { contrast: 2 },
      [72, 128, 255],
    ],
    [
      "contrast 0 is flat mid-gray",
      [0, 128, 255],
      { contrast: 0 },
      [128, 128, 128],
    ],
    [
      "contrast 0.5 pulls toward 128",
      [0, 128, 255],
      { contrast: 0.5 },
      [64, 128, 192],
    ],
    [
      "saturation 0 turns a color gray",
      [200, 100, 50],
      { saturation: 0 },
      [125, 125, 125],
    ],
    [
      "saturation leaves grays alone",
      [90, 90, 90],
      { saturation: 2 },
      [90, 90, 90],
    ],
  ])("%s", (_label, rgb, params, expected) => {
    const source = solidCanvas(2, 2, `rgb(${rgb.join(",")})`);
    expect(firstPixel(source, { ...IDENTITY, ...params })).toEqual(expected);
  });

  // One hue per sextant of the HSL wheel, so every branch of the hue
  // reconstruction runs. Halving saturation must keep the hue (channel
  // ordering) and lightness, and shrink the channel spread.
  it.each([
    ["red-orange", [230, 120, 40]],
    ["yellow-green", [150, 220, 30]],
    ["green-cyan", [30, 220, 140]],
    ["cyan-blue", [40, 120, 230]],
    ["blue-magenta", [140, 30, 220]],
    ["magenta-red", [220, 40, 120]],
    ["dark blue", [10, 20, 90]],
  ])("saturation 0.5 desaturates %s without shifting its hue", (_l, rgb) => {
    const source = solidCanvas(2, 2, `rgb(${rgb.join(",")})`);
    const out = firstPixel(source, { ...IDENTITY, saturation: 0.5 });
    const order = (c) => [0, 1, 2].sort((a, b) => c[b] - c[a]).join();
    expect(order(out)).toBe(order(rgb));
    const spread = (c) => Math.max(...c) - Math.min(...c);
    expect(spread(out)).toBeLessThan(spread(rgb));
    expect(spread(out)).toBeGreaterThan(0);
    const light = (c) => Math.max(...c) + Math.min(...c);
    expect(Math.abs(light(out) - light(rgb))).toBeLessThanOrEqual(2);
  });

  it("saturation 2 pushes a muted color further from gray", () => {
    const rgb = [150, 120, 100];
    const out = firstPixel(solidCanvas(2, 2, "rgb(150,120,100)"), {
      ...IDENTITY,
      saturation: 2,
    });
    expect(out[0] - out[2]).toBeGreaterThan(rgb[0] - rgb[2]);
  });

  // Reference S-curve, written independently of the implementation.
  const scurve = (v, s, shadow, highlight, mid) => {
    const n = v / 255;
    const r =
      n <= mid
        ? Math.pow(n / mid, 1 - s * shadow) * mid
        : mid + Math.pow((n - mid) / (1 - mid), 1 + s * highlight) * (1 - mid);
    return Math.round(Math.max(0, Math.min(1, r)) * 255);
  };

  it.each([
    [{ strength: 0.9, shadowBoost: 0, highlightCompress: 1.5, midpoint: 0.5 }],
    [{ strength: 0.5, shadowBoost: 0.6, highlightCompress: 2, midpoint: 0.4 }],
    [{ strength: 1, shadowBoost: 1, highlightCompress: 3, midpoint: 0.6 }],
    [
      {
        strength: 0.8,
        shadowBoost: -0.5,
        highlightCompress: 1.5,
        midpoint: 0.5,
      },
    ],
    [{ strength: 1, shadowBoost: -1, highlightCompress: 1.5, midpoint: 0.5 }],
  ])("scurve tone mode follows the S-curve for %j", (p) => {
    const rgb = [40, 128, 210];
    const out = firstPixel(solidCanvas(2, 2, `rgb(${rgb.join(",")})`), {
      ...IDENTITY,
      toneMode: "scurve",
      contrast: 2, // ignored in scurve mode
      ...p,
    });
    expect(out).toEqual(
      rgb.map((v) =>
        scurve(v, p.strength, p.shadowBoost, p.highlightCompress, p.midpoint),
      ),
    );
  });

  it("scurve with omitted parameters uses strength 0.9 / 0 / 1.5 / 0.5", () => {
    const params = { exposure: 1, saturation: 1, toneMode: "scurve" };
    const out = firstPixel(solidCanvas(2, 2, "rgb(200,200,200)"), params);
    expect(out).toEqual(
      [200, 200, 200].map((v) => scurve(v, 0.9, 0, 1.5, 0.5)),
    );
  });

  it("a negative shadowBoost darkens shadows and leaves highlights alone", () => {
    const rgb = [40, 90, 210];
    const source = solidCanvas(2, 2, `rgb(${rgb.join(",")})`);
    const tone = (shadowBoost) =>
      firstPixel(source, { ...IDENTITY, toneMode: "scurve", shadowBoost });
    const neutral = tone(0);
    const compressed = tone(-1);
    expect(compressed[0]).toBeLessThan(neutral[0]);
    expect(compressed[1]).toBeLessThan(neutral[1]);
    expect(compressed[2]).toBe(neutral[2]);
  });

  it("scurve with strength 0 is a no-op", () => {
    const out = firstPixel(solidCanvas(2, 2, "rgb(30,140,220)"), {
      ...IDENTITY,
      toneMode: "scurve",
      strength: 0,
    });
    expect(out).toEqual([30, 140, 220]);
  });

  it.each([
    ["white", "rgb(255,255,255)", "down"],
    ["black", "rgb(0,0,0)", "up"],
  ])(
    "compressDynamicRange maps %s into the perceived panel range",
    (_l, color, dir) => {
      const source = solidCanvas(2, 2, color);
      const off = firstPixel(source, IDENTITY);
      const on = firstPixel(source, {
        ...IDENTITY,
        compressDynamicRange: true,
      });
      for (let c = 0; c < 3; c++) {
        if (dir === "down") expect(on[c]).toBeLessThan(off[c]);
        else expect(on[c]).toBeGreaterThan(off[c]);
      }
      // Perceived white is (190,200,200): compressed white lands near it
      if (dir === "down") {
        expect(Math.max(...on)).toBeLessThanOrEqual(205);
        expect(Math.min(...on)).toBeGreaterThanOrEqual(185);
      }
    },
  );
});

describe("processImage dithering", () => {
  const source = gradientCanvas(48, 32);
  const spectra = paletteColorSet(SPECTRA6.theoretical);

  it.each(DITHER_ALGORITHMS.map((a) => a.value))(
    "%s outputs only theoretical palette colors",
    (algorithm) => {
      const { canvas } = run(source, {
        params: { ...IDENTITY, ditherAlgorithm: algorithm },
      });
      const colors = colorSet(canvas);
      for (const c of colors) expect(spectra.has(c)).toBe(true);
      expect(colors.size).toBeGreaterThan(2);
    },
  );

  it("each algorithm diffuses error differently", () => {
    const outputs = DITHER_ALGORITHMS.map((a) =>
      Buffer.from(
        run(source, { params: { ...IDENTITY, ditherAlgorithm: a.value } }).data,
      ).toString("base64"),
    );
    expect(new Set(outputs).size).toBe(DITHER_ALGORITHMS.length);
  });

  it("falls back to Floyd-Steinberg for an unknown algorithm", () => {
    const fs = run(source, {
      params: { ...IDENTITY, ditherAlgorithm: "floyd-steinberg" },
    }).data;
    const unknown = run(source, {
      params: { ...IDENTITY, ditherAlgorithm: "no-such-algorithm" },
    }).data;
    const missing = run(source, {
      params: { ...IDENTITY, ditherAlgorithm: undefined, colorMethod: "" },
    }).data;
    expect(Buffer.compare(Buffer.from(fs), Buffer.from(unknown))).toBe(0);
    expect(Buffer.compare(Buffer.from(fs), Buffer.from(missing))).toBe(0);
  });

  it("a 50% gray dithers to a black/white mix of about the same luminance", () => {
    const gray = solidCanvas(40, 40, "rgb(128,128,128)");
    const bw = makeGrayscale({ levels: 2, blackY: 0, whiteY: 1, gamma: 1 });
    const { data, canvas } = run(gray, {
      palette: bw,
      linearDither: false,
    });
    expect(colorSet(canvas)).toEqual(new Set(["0,0,0", "255,255,255"]));
    expect(Math.abs(meanLuma(data) - 128)).toBeLessThan(8);
  });

  it("linear-light dithering of 50% gray uses more white than sRGB dithering", () => {
    // sRGB 128 is ~21% linear luminance, so linear-light error diffusion
    // puts fewer white dots down than gamma-space diffusion does.
    const gray = solidCanvas(40, 40, "rgb(128,128,128)");
    const bw = makeGrayscale({ levels: 2, blackY: 0, whiteY: 1, gamma: 1 });
    const srgb = meanLuma(run(gray, { palette: bw, linearDither: false }).data);
    const linear = meanLuma(
      run(gray, { palette: bw, linearDither: true }).data,
    );
    expect(linear).toBeLessThan(srgb - 40);
    // A grayscale palette dithers in linear light by default
    const dflt = meanLuma(run(gray, { palette: bw }).data);
    expect(dflt).toBeCloseTo(linear, 5);
  });

  it("color palettes dither in sRGB by default", () => {
    const dflt = run(source).data;
    const srgb = run(source, { linearDither: false }).data;
    const linear = run(source, { linearDither: true }).data;
    expect(Buffer.compare(Buffer.from(dflt), Buffer.from(srgb))).toBe(0);
    expect(Buffer.compare(Buffer.from(dflt), Buffer.from(linear))).not.toBe(0);
  });

  it.each(["rgb", "lab"])(
    "colorMethod %s maps an exact palette color to itself",
    (colorMethod) => {
      // Perceived blue drives matching; theoretical blue is the output
      const p = SPECTRA6.perceived.blue;
      const blue = solidCanvas(6, 6, `rgb(${p.r},${p.g},${p.b})`);
      const { canvas } = run(blue, { params: { ...IDENTITY, colorMethod } });
      expect(colorSet(canvas)).toEqual(new Set(["0,0,255"]));
    },
  );

  it("lab and rgb matching pick different colors on a gradient", () => {
    const rgb = run(source, { params: { ...IDENTITY, colorMethod: "rgb" } });
    const lab = run(source, { params: { ...IDENTITY, colorMethod: "lab" } });
    expect(
      Buffer.compare(Buffer.from(rgb.data), Buffer.from(lab.data)),
    ).not.toBe(0);
    for (const c of colorSet(lab.canvas)) expect(spectra.has(c)).toBe(true);
  });

  it("usePerceivedOutput writes the perceived palette colors", () => {
    const { canvas } = run(source, { usePerceivedOutput: true });
    const perceived = paletteColorSet(SPECTRA6.perceived);
    for (const c of colorSet(canvas)) expect(perceived.has(c)).toBe(true);
  });

  it("grayscale palettes output only the gray ramp", () => {
    const { canvas } = run(source, { palette: GRAYSCALE16 });
    const ramp = paletteColorSet(GRAYSCALE16.theoretical);
    const colors = colorSet(canvas);
    for (const c of colors) expect(ramp.has(c)).toBe(true);
    expect(colors.size).toBeGreaterThan(4);
  });

  it("skipDithering keeps intermediate colors", () => {
    const { canvas } = run(source, { skipDithering: true });
    expect(colorSet(canvas).size).toBeGreaterThan(50);
  });
});

describe("processImage layout", () => {
  it.each([
    ["white", "255,255,255"],
    ["black", "0,0,0"],
    ["red", "255,0,0"],
    ["no-such-color", "0,0,0"], // unknown names fall back to black
  ])(
    "fit letterboxes with a clean %s background after dithering",
    (backgroundColor, expected) => {
      // A 20x20 square in a 60x20 panel: 20px bars on each side
      const square = solidCanvas(20, 20, "rgb(120,120,120)");
      const { canvas } = processImage(square, {
        displayWidth: 60,
        displayHeight: 20,
        palette: SPECTRA6,
        params: IDENTITY,
        scaleMode: "fit",
        backgroundColor,
        createCanvas,
      });
      for (const x of [0, 10, 19, 41, 50, 59]) {
        for (const y of [0, 10, 19]) {
          expect(pixelAt(canvas, x, y).slice(0, 3).join(",")).toBe(expected);
        }
      }
    },
  );

  it("fit background uses the perceived color with usePerceivedOutput", () => {
    const square = solidCanvas(20, 20, "rgb(120,120,120)");
    const { canvas } = processImage(square, {
      displayWidth: 60,
      displayHeight: 20,
      palette: SPECTRA6,
      params: IDENTITY,
      scaleMode: "fit",
      backgroundColor: "white",
      usePerceivedOutput: true,
      createCanvas,
    });
    const w = SPECTRA6.perceived.white;
    expect(pixelAt(canvas, 0, 0).slice(0, 3)).toEqual([w.r, w.g, w.b]);
  });

  it("custom mode places the zoomed source at the pan offset", () => {
    const red = solidCanvas(10, 10, "rgb(255,0,0)");
    const { originalCanvas, canvas } = processImage(red, {
      displayWidth: 40,
      displayHeight: 40,
      palette: SPECTRA6,
      params: IDENTITY,
      scaleMode: "custom",
      zoom: 2,
      panX: 5,
      panY: 15,
      backgroundColor: "blue",
      createCanvas,
    });
    // The 20x20 red block covers x 5..24, y 15..34
    expect(pixelAt(originalCanvas, 10, 20).slice(0, 3)).toEqual([255, 0, 0]);
    expect(pixelAt(canvas, 10, 20).slice(0, 3)).toEqual([255, 0, 0]);
    // Outside it the background is clean palette blue
    for (const [x, y] of [
      [2, 2],
      [30, 20],
      [10, 38],
    ]) {
      expect(pixelAt(canvas, x, y).slice(0, 3)).toEqual([0, 0, 255]);
    }
  });

  it.each([
    // [panel WxH, orientation, processed (original) WxH]
    [[60, 40], "portrait", [40, 60]],
    [[60, 40], "landscape", [60, 40]],
    [[40, 60], "landscape", [60, 40]],
    [[40, 60], "portrait", [40, 60]],
    [[40, 60], null, [40, 60]],
  ])(
    "panel %j in %s orientation processes at %j and outputs the panel size",
    (panel, orientation, processed) => {
      const { canvas, originalCanvas } = processImage(gradientCanvas(90, 70), {
        displayWidth: panel[0],
        displayHeight: panel[1],
        palette: SPECTRA6,
        params: IDENTITY,
        orientation,
        createCanvas,
      });
      expect([originalCanvas.width, originalCanvas.height]).toEqual(processed);
      expect([canvas.width, canvas.height]).toEqual(panel);
    },
  );

  it("accepts ImageData as the source", () => {
    const ctx = createCanvas(4, 4).getContext("2d");
    const img = ctx.createImageData(4, 4);
    for (let i = 0; i < img.data.length; i += 4) {
      img.data.set([255, 255, 0, 255], i);
    }
    const { canvas } = run(img, { params: IDENTITY });
    expect(colorSet(canvas)).toEqual(new Set(["255,255,0"]));
  });

  it("defaults to an 800x480 Spectra 6 cover layout", () => {
    const { canvas } = processImage(gradientCanvas(100, 60), { createCanvas });
    expect([canvas.width, canvas.height]).toEqual([800, 480]);
    const spectra = paletteColorSet(SPECTRA6.theoretical);
    for (const c of colorSet(canvas)) expect(spectra.has(c)).toBe(true);
  });
});

describe("processImage verbose logging", () => {
  let log;
  beforeEach(() => {
    log = jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  const logged = () => log.mock.calls.map((c) => c.join(" ")).join("\n");

  it("describes an S-curve, custom-layout, rotated run", () => {
    processImage(gradientCanvas(30, 30), {
      displayWidth: 40,
      displayHeight: 24,
      palette: SPECTRA6,
      params: {
        ...IDENTITY,
        toneMode: "scurve",
        compressDynamicRange: true,
        ditherAlgorithm: "stucki",
      },
      orientation: "portrait",
      scaleMode: "custom",
      zoom: 1.5,
      panX: 3,
      panY: 4,
      verbose: true,
      createCanvas,
    });
    const out = logged();
    expect(out).toContain(
      "portrait mode on landscape panel: processing at 24x40",
    );
    expect(out).toContain("S-curve strength: 0.9");
    expect(out).toContain("Orientation: portrait\n");
    expect(out).toContain("Background color: white");
    expect(out).toContain("Zoom: 1.5, Pan: (3, 4)");
    expect(out).toContain("Custom scale: zoom=1.5, pan=(3,4) → 24x40");
    expect(out).toMatch(/Compressing dynamic range to L\* \d+-\d+/);
    expect(out).toContain("Applying stucki dithering");
    expect(out).toContain("Rotated output 90° CW to native layout (40x24)");
  });

  it("describes a contrast, fit, grayscale run in linear light", () => {
    processImage(gradientCanvas(30, 30), {
      displayWidth: 40,
      displayHeight: 24,
      palette: GRAYSCALE16,
      params: { saturation: 1 },
      scaleMode: "fit",
      verbose: true,
      createCanvas,
    });
    const out = logged();
    expect(out).toContain("Exposure: 1");
    expect(out).toContain("Contrast: 1");
    expect(out).toContain("Color method: rgb");
    expect(out).toContain("Orientation: landscape (native)");
    expect(out).toContain("Resizing to fit 40x24 (letterbox)");
    expect(out).toContain("Applying floyd-steinberg dithering (linear light)");
  });

  it("logs a cover resize only when the size changes", () => {
    processImage(gradientCanvas(40, 24), {
      displayWidth: 40,
      displayHeight: 24,
      params: IDENTITY,
      verbose: true,
      createCanvas,
    });
    expect(logged()).not.toContain("Resizing to cover");
    log.mockClear();
    processImage(gradientCanvas(50, 24), {
      displayWidth: 40,
      displayHeight: 24,
      params: IDENTITY,
      verbose: true,
      createCanvas,
    });
    expect(logged()).toContain("Resizing to cover 40x24 (crop)");
  });

  it("stays silent unless verbose", () => {
    processImage(gradientCanvas(50, 24), {
      displayWidth: 40,
      displayHeight: 24,
      createCanvas,
    });
    expect(log).not.toHaveBeenCalled();
  });
});

describe("getCanvasContext", () => {
  it("sets every vendor smoothing flag a context exposes", () => {
    const ctx = {
      mozImageSmoothingEnabled: true,
      webkitImageSmoothingEnabled: true,
      msImageSmoothingEnabled: true,
    };
    const canvas = { getContext: () => ctx };
    getCanvasContext(canvas, "2d", false);
    expect(ctx).toMatchObject({
      imageSmoothingEnabled: false,
      mozImageSmoothingEnabled: false,
      webkitImageSmoothingEnabled: false,
      msImageSmoothingEnabled: false,
    });
    getCanvasContext(canvas, "2d", true);
    expect(ctx).toMatchObject({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      mozImageSmoothingEnabled: true,
      webkitImageSmoothingEnabled: true,
      msImageSmoothingEnabled: true,
    });
  });

  it("leaves non-2d contexts alone", () => {
    const ctx = {};
    expect(getCanvasContext({ getContext: () => ctx }, "webgl")).toBe(ctx);
    expect(ctx).toEqual({});
  });
});

describe("output encoders round trip", () => {
  it.each([
    [5, 3], // 15-byte rows pad to 16
    [4, 2], // 12-byte rows need no padding
  ])("createBMP of a %ix%i image decodes to the same pixels", async (w, h) => {
    const src = gradientCanvas(w, h);
    const bmp = createBMP(src);
    const rowSize = Math.ceil((w * 3) / 4) * 4;
    expect(bmp.toString("latin1", 0, 2)).toBe("BM");
    expect(bmp.readUInt32LE(2)).toBe(54 + rowSize * h);
    expect(bmp.readInt32LE(18)).toBe(w);
    expect(bmp.readInt32LE(22)).toBe(h);
    expect(bmp.readUInt16LE(28)).toBe(24);
    const img = await loadImage(bmp);
    const back = createCanvas(w, h);
    back.getContext("2d").drawImage(img, 0, 0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        expect(pixelAt(back, x, y).slice(0, 3)).toEqual(
          pixelAt(src, x, y).slice(0, 3),
        );
      }
    }
  });

  it("createPNG of a dithered result decodes to the same palette pixels", async () => {
    const { canvas } = run(gradientCanvas(20, 12));
    const img = await loadImage(await createPNG(canvas));
    const back = createCanvas(20, 12);
    back.getContext("2d").drawImage(img, 0, 0);
    expect(back.toBuffer("raw")).toEqual(canvas.toBuffer("raw"));
  });

  it("createEPDGZ of a dithered result round-trips to the same palette indices", async () => {
    const { canvas } = run(gradientCanvas(20, 12));
    const raw = gunzipSync(await createEPDGZ(canvas));
    const index = {
      "0,0,0": 0,
      "255,255,255": 1,
      "255,255,0": 2,
      "255,0,0": 3,
      "0,0,255": 5,
      "0,255,0": 6,
    };
    const expected = [];
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 20; x++) {
        expected.push(index[pixelAt(canvas, x, y).slice(0, 3).join(",")]);
      }
    }
    expect(unpackNibbles(raw, 20, 12)).toEqual(expected);
  });

  it("generateThumbnail keeps the aspect ratio within the max dimension", () => {
    for (const [w, h, max, tw, th] of [
      [800, 480, 400, 400, 240],
      [480, 800, 400, 240, 400],
      [100, 100, 40, 40, 40],
    ]) {
      const t = generateThumbnail(createCanvas(w, h), max, createCanvas);
      expect([t.width, t.height]).toEqual([tw, th]);
    }
    const d = generateThumbnail(
      createCanvas(1600, 800),
      undefined,
      createCanvas,
    );
    expect([d.width, d.height]).toEqual([400, 200]);
  });
});
