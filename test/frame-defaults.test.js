import { getDefaultParams, getPreset } from "../src/presets.js";

// ESP32 PhotoFrame frames default to these two presets: balanced on a color
// panel, grayscale on a grayscale one. The firmware copies the values
// (processing_settings_get_defaults, checked against
// esp32-photoframe/host_tests/fixtures/processing_presets.json), so changing
// either preset or the default parameters needs the same change there.
const FRAME_DEFAULTS = {
  balanced: {
    exposure: 1.0,
    saturation: 1.0,
    toneMode: "contrast",
    contrast: 1.0,
    strength: 0.9,
    shadowBoost: 0.0,
    highlightCompress: 1.5,
    midpoint: 0.5,
    colorMethod: "rgb",
    ditherAlgorithm: "floyd-steinberg",
    compressDynamicRange: true,
  },
  grayscale: {
    exposure: 1.0,
    saturation: 0.0,
    toneMode: "contrast",
    contrast: 1.1,
    strength: 0.9,
    shadowBoost: 0.0,
    highlightCompress: 1.5,
    midpoint: 0.5,
    colorMethod: "lab",
    ditherAlgorithm: "floyd-steinberg",
    compressDynamicRange: true,
  },
};

// A preset over the default parameters: what applying it leaves
function presetParams(name) {
  // eslint-disable-next-line no-unused-vars
  const { name: _n, title, description, ...params } = getPreset(name);
  return { ...getDefaultParams(), ...params };
}

describe("the presets ESP32 PhotoFrame frames default to", () => {
  it.each(["balanced", "grayscale"])("%s is unchanged", (name) => {
    expect(presetParams(name)).toEqual(FRAME_DEFAULTS[name]);
  });

  it("balanced is the default", () => {
    expect(getDefaultParams()).toEqual(FRAME_DEFAULTS.balanced);
  });
});
