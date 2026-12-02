import { createCanvas } from "canvas";
import { processImage } from "../src/processor.js";
import { GRAYSCALE16, SPECTRA6 } from "../src/palettes.js";

// Error diffusion carries each pixel's error forward. Without a warm-up the
// first row and column start with none, so a flat, muted area collapsed into
// one palette color along the whole top and left edge.

const W = 240;
const H = 120;

// The longest run of one output color along row (or column) i
function longestRun(data, i, horizontal) {
  const n = horizontal ? W : H;
  let best = 1;
  let run = 1;
  let prev = null;
  for (let j = 0; j < n; j++) {
    const [x, y] = horizontal ? [j, i] : [i, j];
    const k = (y * W + x) * 4;
    const color = `${data[k]},${data[k + 1]},${data[k + 2]}`;
    run = color === prev ? run + 1 : 1;
    best = Math.max(best, run);
    prev = color;
  }
  return best;
}

const range = (from, to) =>
  Array.from({ length: to - from }, (_, i) => from + i);

// Flat colors whose interior dithers without solid rows or columns, so a
// solid edge stands out
describe.each([
  ["Spectra 6", SPECTRA6, "rgb(150, 170, 200)", "floyd-steinberg"],
  ["Spectra 6", SPECTRA6, "rgb(150, 170, 200)", "stucki"],
  ["Spectra 6", SPECTRA6, "rgb(120, 150, 185)", "sierra"],
  ["16-level gray", GRAYSCALE16, "rgb(170, 170, 170)", "floyd-steinberg"],
])(
  "dithering a flat %s area (%s, %s)",
  (_label, palette, color, ditherAlgorithm) => {
    const source = createCanvas(W, H);
    const ctx = source.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
    const { canvas } = processImage(source, {
      displayWidth: W,
      displayHeight: H,
      palette,
      params: {
        exposure: 1,
        saturation: 1,
        toneMode: "contrast",
        contrast: 1,
        compressDynamicRange: false,
        colorMethod: "rgb",
        ditherAlgorithm,
      },
      skipRotation: true,
      createCanvas,
    });
    const { data } = canvas.getContext("2d").getImageData(0, 0, W, H);

    it("breaks up the first row like the interior", () => {
      const interior = Math.max(
        ...range(H / 3, H).map((y) => longestRun(data, y, true)),
      );
      expect(longestRun(data, 0, true)).toBeLessThanOrEqual(interior);
    });

    it("breaks up the first column like the interior", () => {
      const interior = Math.max(
        ...range(W / 3, W).map((x) => longestRun(data, x, false)),
      );
      expect(longestRun(data, 0, false)).toBeLessThanOrEqual(interior);
    });
  },
);

// The border is 32 pixels; images narrower or shorter than that mirror
// within themselves rather than reading neighbouring rows or past the end
describe("dithering images smaller than the warm-up border", () => {
  const params = {
    exposure: 1,
    saturation: 1,
    toneMode: "contrast",
    contrast: 1,
    compressDynamicRange: false,
    colorMethod: "rgb",
    ditherAlgorithm: "stucki",
  };

  function dither(source) {
    const { canvas } = processImage(source, {
      displayWidth: source.width,
      displayHeight: source.height,
      palette: SPECTRA6,
      params,
      skipRotation: true,
      createCanvas,
    });
    return canvas
      .getContext("2d")
      .getImageData(0, 0, source.width, source.height).data;
  }

  it("dithers a narrow image's rows the same however many follow", () => {
    // Error flows down and right, so an extra row can't change those above
    const flat = (h) => {
      const canvas = createCanvas(4, h);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgb(150, 170, 200)";
      ctx.fillRect(0, 0, 4, h);
      return canvas;
    };
    const shorter = dither(flat(40));
    const longer = dither(flat(41));
    expect(Array.from(longer.subarray(0, shorter.length))).toEqual(
      Array.from(shorter),
    );
  });

  it("puts a short image's own first row next to its top edge", () => {
    // A 20-row image and its mirrored 40-row double reflect the same border
    // above their top edge, so their first 20 rows dither alike
    const rowColor = (y) =>
      `rgb(${100 + 6 * y}, ${180 - 3 * y}, ${120 + 4 * y})`;
    const stripes = (h, rowOf) => {
      const canvas = createCanvas(48, h);
      const ctx = canvas.getContext("2d");
      for (let y = 0; y < h; y++) {
        ctx.fillStyle = rowColor(rowOf(y));
        ctx.fillRect(0, y, 48, 1);
      }
      return canvas;
    };
    const short = dither(stripes(20, (y) => y));
    const doubled = dither(stripes(40, (y) => (y < 20 ? y : 39 - y)));
    expect(Array.from(doubled.subarray(0, short.length))).toEqual(
      Array.from(short),
    );
  });
});
