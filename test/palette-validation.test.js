import {
  SPECTRA6,
  GRAYSCALE16,
  getPalette,
  getPaletteNames,
  getPaletteOptions,
  parsePalette,
  validatePalette,
  isGrayscalePalette,
} from "../src/palettes.js";
import {
  PRESETS,
  DITHER_ALGORITHMS,
  getPresetOptions,
  getDitherOptions,
} from "../src/presets.js";

const gray2 = () => ({
  grays: [
    [0, 0, 0],
    [255, 255, 255],
  ],
});

describe("validatePalette rejects malformed palettes", () => {
  it.each([
    ["null", null, "Palette must be an object"],
    ["a string", "spectra6", "Palette must be an object"],
    [
      "a non-object theoretical",
      { theoretical: 5, perceived: SPECTRA6.perceived },
      "theoretical palette must be an object",
    ],
    [
      "a non-object perceived",
      { theoretical: SPECTRA6.theoretical, perceived: "x" },
      "perceived palette must be an object",
    ],
    [
      "a missing named color",
      {
        theoretical: { ...SPECTRA6.theoretical, green: undefined },
        perceived: SPECTRA6.perceived,
      },
      "Missing required color in theoretical palette: green",
    ],
    [
      "a non-numeric channel",
      {
        theoretical: SPECTRA6.theoretical,
        perceived: { ...SPECTRA6.perceived, red: { r: "1", g: 0, b: 0 } },
      },
      "Invalid RGB values for perceived.red",
    ],
    [
      "a negative channel",
      {
        theoretical: SPECTRA6.theoretical,
        perceived: { ...SPECTRA6.perceived, blue: { r: 0, g: -1, b: 0 } },
      },
      "RGB values must be 0-255 for perceived.blue",
    ],
    [
      "a one-level gray ramp",
      { theoretical: { grays: [[0, 0, 0]] }, perceived: gray2() },
      "theoretical grayscale palette must have at least 2 levels",
    ],
    [
      "a gray level that is not a triple",
      {
        theoretical: gray2(),
        perceived: {
          grays: [
            [0, 0],
            [255, 255, 255],
          ],
        },
      },
      "Invalid grayscale level in perceived palette",
    ],
    [
      "a gray level out of range",
      {
        theoretical: {
          grays: [
            [0, 0, 0],
            [256, 0, 0],
          ],
        },
        perceived: gray2(),
      },
      "Invalid grayscale level in theoretical palette",
    ],
    [
      "a gray level that is not an array",
      { theoretical: { grays: [[0, 0, 0], "white"] }, perceived: gray2() },
      "Invalid grayscale level in theoretical palette",
    ],
  ])("rejects %s", (_label, palette, message) => {
    expect(() => validatePalette(palette)).toThrow(message);
  });

  it("accepts a grayscale pair and the built-in palettes", () => {
    expect(validatePalette({ theoretical: gray2(), perceived: gray2() })).toBe(
      true,
    );
    for (const name of getPaletteNames()) {
      expect(validatePalette(getPalette(name))).toBe(true);
    }
  });
});

describe("parsePalette grayscale aliases", () => {
  it("derives black/white from the ends of a bare gray ramp", () => {
    const parsed = parsePalette(
      JSON.stringify({
        theoretical: {
          grays: [
            [0, 0, 0],
            [128, 128, 128],
            [255, 255, 255],
          ],
        },
        perceived: {
          grays: [
            [12, 12, 12],
            [90, 90, 90],
            [200, 200, 200],
          ],
        },
      }),
    );
    expect(isGrayscalePalette(parsed)).toBe(true);
    expect(parsed.theoretical.black).toEqual({ r: 0, g: 0, b: 0 });
    expect(parsed.theoretical.white).toEqual({ r: 255, g: 255, b: 255 });
    expect(parsed.perceived.black).toEqual({ r: 12, g: 12, b: 12 });
    expect(parsed.perceived.white).toEqual({ r: 200, g: 200, b: 200 });
  });

  it("keeps black/white aliases a grayscale palette already carries", () => {
    const parsed = parsePalette(JSON.stringify(GRAYSCALE16));
    expect(parsed.perceived.black).toEqual(GRAYSCALE16.perceived.black);
    expect(parsed.perceived.white).toEqual(GRAYSCALE16.perceived.white);
  });

  it("does not add gray aliases to a color palette", () => {
    const parsed = parsePalette(JSON.stringify(SPECTRA6));
    expect(isGrayscalePalette(parsed)).toBe(false);
    expect(parsed).toEqual(SPECTRA6);
  });
});

describe("UI option lists", () => {
  it("lists each palette option as a resolvable preset", () => {
    const options = getPaletteOptions();
    expect(options.map((o) => o.value)).toEqual([
      "spectra6",
      "grayscale16",
      "grayscale4",
    ]);
    for (const o of options) {
      expect(getPalette(o.value)).not.toBeNull();
      expect(o.title).toEqual(expect.any(String));
      expect(o.description).toEqual(expect.any(String));
    }
  });

  it("lists every processing preset with its title and description", () => {
    const values = getPresetOptions().map((o) => o.value);
    expect(values).toEqual([
      "balanced",
      "dynamic",
      "vivid",
      "soft",
      "grayscale",
    ]);
    for (const o of getPresetOptions()) {
      expect(o.title).toBe(PRESETS[o.value].title);
      expect(o.description).toBe(PRESETS[o.value].description);
    }
    // Every preset in the registry is offered
    expect(values).toEqual(Object.keys(PRESETS));
  });

  it("returns dither options as copies the caller may mutate", () => {
    const options = getDitherOptions();
    expect(options).toEqual(DITHER_ALGORITHMS);
    options[0].value = "mutated";
    expect(DITHER_ALGORITHMS[0].value).not.toBe("mutated");
  });
});
