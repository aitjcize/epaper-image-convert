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
