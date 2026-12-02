// The library also runs in browsers: with no createCanvas it makes canvases
// through document.createElement, and with a `window` it encodes PNG via
// toBlob and gzips via CompressionStream. Stand in for the DOM with
// node-canvas so those paths run under Node.
import { createCanvas, loadImage } from "canvas";
import { gunzipSync } from "zlib";
import {
  processImage,
  resizeImageCover,
  resizeImageFit,
  resizeImageCustom,
  generateThumbnail,
  rotateImage,
  applyExifOrientation,
  createPNG,
  createEPDGZ,
} from "../src/processor.js";
import { SPECTRA6 } from "../src/palettes.js";
import { getDefaultParams } from "../src/presets.js";
import {
  solidCanvas,
  splitCanvas,
  gradientCanvas,
  pixelAt,
  colorSet,
  paletteColorSet,
  unpackNibbles,
} from "./helpers/images.js";

let created;
beforeEach(() => {
  created = 0;
  globalThis.document = {
    createElement: (tag) => {
      expect(tag).toBe("canvas");
      created++;
      return createCanvas(1, 1);
    },
  };
});
afterEach(() => {
  delete globalThis.document;
  delete globalThis.window;
});

describe("canvas helpers without createCanvas", () => {
  it("resizeImageCover halves repeatedly for a >2x downscale, then crops", () => {
    const src = splitCanvas(400, 200, "#ff0000", "#0000ff");
    const out = resizeImageCover(src, 40, 40);
    expect([out.width, out.height]).toEqual([40, 40]);
    // 400x200 -> 80x40 target: two halving steps, final scale, crop
    expect(created).toBe(4);
    expect(pixelAt(out, 1, 20).slice(0, 3)).toEqual([255, 0, 0]);
    expect(pixelAt(out, 38, 20).slice(0, 3)).toEqual([0, 0, 255]);
  });

  it("resizeImageCover scales in one step for a small reduction", () => {
    const out = resizeImageCover(solidCanvas(60, 40, "#00ff00"), 40, 30);
    expect([out.width, out.height]).toEqual([40, 30]);
    expect(created).toBe(2);
    expect(pixelAt(out, 20, 15).slice(0, 3)).toEqual([0, 255, 0]);
  });

  it("resizeImageFit, resizeImageCustom and generateThumbnail size their output", () => {
    const src = solidCanvas(100, 50, "#ff0000");
    const fit = resizeImageFit(src, 40, 40, "#0000ff");
    expect([fit.width, fit.height]).toEqual([40, 40]);
    expect(pixelAt(fit, 20, 2).slice(0, 3)).toEqual([0, 0, 255]);
    expect(pixelAt(fit, 20, 20).slice(0, 3)).toEqual([255, 0, 0]);

    const custom = resizeImageCustom(src, 30, 30, 0.1, 10, 10, "#00ff00");
    expect([custom.width, custom.height]).toEqual([30, 30]);
    expect(pixelAt(custom, 12, 11).slice(0, 3)).toEqual([255, 0, 0]);
    expect(pixelAt(custom, 25, 25).slice(0, 3)).toEqual([0, 255, 0]);

    const thumb = generateThumbnail(src, 20);
    expect([thumb.width, thumb.height]).toEqual([20, 10]);
  });

  it("rotateImage and applyExifOrientation swap dimensions for quarter turns", () => {
    const src = solidCanvas(30, 10, "#ffffff");
    const r = rotateImage(src, 90);
    expect([r.width, r.height]).toEqual([10, 30]);
    expect(applyExifOrientation(src, 6).width).toBe(10);
    expect(applyExifOrientation(src, 3).width).toBe(30);
  });

  it("processImage runs the whole pipeline on DOM canvases", () => {
    const { canvas, originalCanvas } = processImage(gradientCanvas(90, 50), {
      displayWidth: 40,
      displayHeight: 24,
      palette: SPECTRA6,
      params: getDefaultParams(),
      orientation: "portrait",
    });
    expect([canvas.width, canvas.height]).toEqual([40, 24]);
    expect([originalCanvas.width, originalCanvas.height]).toEqual([24, 40]);
    const spectra = paletteColorSet(SPECTRA6.theoretical);
    for (const c of colorSet(canvas)) expect(spectra.has(c)).toBe(true);
  });

  it.each(["fit", "custom"])(
    "processImage %s mode works on DOM canvases",
    (scaleMode) => {
      const { canvas } = processImage(solidCanvas(20, 20, "#808080"), {
        displayWidth: 40,
        displayHeight: 20,
        scaleMode,
        backgroundColor: "black",
      });
      expect(pixelAt(canvas, 39, 0).slice(0, 3)).toEqual([0, 0, 0]);
    },
  );
});

describe("applyExifOrientation", () => {
  // 6x4 source: red at the top-left pixel, green at the top-right, blue
  // elsewhere. Each EXIF orientation puts those two markers somewhere else.
  const marked = () => {
    const c = solidCanvas(6, 4, "#0000ff");
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = "#00ff00";
    ctx.fillRect(5, 0, 1, 1);
    return c;
  };
  const corner = (c, name) => {
    const x = name.endsWith("right") ? c.width - 1 : 0;
    const y = name.startsWith("bottom") ? c.height - 1 : 0;
    return pixelAt(c, x, y).slice(0, 3).join(",");
  };

  describe.each([
    ["with createCanvas", createCanvas],
    ["with document.createElement", null],
  ])("%s", (_mode, factory) => {
    it.each([
      // [orientation, output WxH, red lands at, green lands at]
      [2, [6, 4], "top-right", "top-left"],
      [3, [6, 4], "bottom-right", "bottom-left"],
      [4, [6, 4], "bottom-left", "bottom-right"],
      [5, [4, 6], "top-left", "bottom-left"],
      [6, [4, 6], "top-right", "bottom-right"],
      [7, [4, 6], "bottom-right", "top-right"],
      [8, [4, 6], "bottom-left", "top-left"],
    ])("orientation %i -> %j, red %s, green %s", (o, size, red, green) => {
      const out = applyExifOrientation(marked(), o, factory);
      expect([out.width, out.height]).toEqual(size);
      expect(corner(out, red)).toBe("255,0,0");
      expect(corner(out, green)).toBe("0,255,0");
    });
  });

  it("returns the same canvas for orientation 1", () => {
    const c = marked();
    expect(applyExifOrientation(c, 1)).toBe(c);
    expect(created).toBe(0);
  });
});

describe("browser encoders", () => {
  it("createPNG resolves the toBlob result in a browser", async () => {
    globalThis.window = {};
    const blob = { type: "image/png" };
    let mime;
    const canvas = {
      toBlob: (cb, type) => {
        mime = type;
        cb(blob);
      },
    };
    await expect(createPNG(canvas)).resolves.toBe(blob);
    expect(mime).toBe("image/png");
  });

  it("createPNG rejects when toBlob yields nothing", async () => {
    globalThis.window = {};
    const canvas = { toBlob: (cb) => cb(null) };
    await expect(createPNG(canvas)).rejects.toThrow(
      "Failed to create PNG blob",
    );
  });

  it("createEPDGZ gzips with CompressionStream in a browser", async () => {
    const canvas = createCanvas(2, 3);
    const ctx = canvas.getContext("2d");
    const colors = [
      "#000000",
      "#ffffff",
      "#ffff00",
      "#ff0000",
      "#0000ff",
      "#00ff00",
    ];
    colors.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(i % 2, Math.floor(i / 2), 1, 1);
    });
    const nodeOut = await createEPDGZ(canvas);
    globalThis.window = {};
    const browserOut = await createEPDGZ(canvas);
    expect(browserOut).toBeInstanceOf(Uint8Array);
    expect(Buffer.isBuffer(browserOut)).toBe(false);
    // Different gzip encoders, same payload
    const raw = gunzipSync(Buffer.from(browserOut));
    expect(raw).toEqual(gunzipSync(nodeOut));
    expect(unpackNibbles(raw, 2, 3)).toEqual([0, 1, 2, 3, 5, 6]);
  });

  // KNOWN BUG: createEPDGZ sizes its buffer as ceil(w*h/2) but packs each row
  // to ceil(w/2) bytes, so with an odd width the trailing pixels of the last
  // rows are dropped. Panels have even widths, so this only bites odd custom
  // sizes. Drop `.failing` once the buffer is sized per row.
  it.failing("createEPDGZ keeps every row of an odd-width image", async () => {
    const canvas = solidCanvas(3, 2, "#00ff00");
    const raw = gunzipSync(await createEPDGZ(canvas));
    expect(raw.length).toBe(4);
    expect(unpackNibbles(raw, 3, 2)).toEqual([6, 6, 6, 6, 6, 6]);
  });

  it("createEPDGZ encodes an off-palette color as white", async () => {
    const raw = gunzipSync(
      await createEPDGZ(solidCanvas(2, 1, "rgb(12,200,90)")),
    );
    expect(unpackNibbles(raw, 2, 1)).toEqual([1, 1]);
  });

  it("Node createPNG still returns a decodable PNG buffer", async () => {
    const buf = await createPNG(solidCanvas(7, 5, "#ff0000"));
    const img = await loadImage(buf);
    expect([img.width, img.height]).toEqual([7, 5]);
  });
});
