#!/usr/bin/env node
/**
 * epaper-image-convert CLI
 *
 * Convert images for e-paper displays from the command line.
 */

import { program } from "commander";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
let createCanvas, loadImage;
try {
  ({ createCanvas, loadImage } = await import("canvas"));
} catch {
  console.error(
    "Error: the 'canvas' package is not installed. It is an optional dependency that " +
      "needs native build tools; see https://www.npmjs.com/package/canvas#compiling",
  );
  process.exit(1);
}
import ExifReader from "exifreader";
import { withoutJpegExif } from "./exif.js";

import {
  processImage,
  applyExifOrientation,
  generateThumbnail,
  createPNG,
  createBMP,
  createEPDGZ,
  DEFAULT_DISPLAY_WIDTH,
  DEFAULT_DISPLAY_HEIGHT,
} from "./processor.js";

import {
  getPalette,
  getPaletteNames,
  getPaletteOptions,
  isGrayscalePalette,
  makeGrayscale,
  parsePalette,
  SPECTRA6,
} from "./palettes.js";

import {
  getPreset,
  getPresetNames,
  getDefaultParams,
  getPresetOptions,
  getDitherOptions,
} from "./presets.js";

import {
  parseDeviceConfig,
  paletteFromDeviceConfig,
  paramsFromDeviceConfig,
} from "./device-config.js";

// Read the version from package.json so --version stays in sync with releases.
const PKG_VERSION = JSON.parse(
  fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "package.json",
    ),
    "utf8",
  ),
).version;

const DEFAULT_PARAMS = getDefaultParams();

/**
 * Parse dimension string (e.g., "800x480") into width and height
 */
function parseDimension(value) {
  const match = value.match(/^(\d+)x(\d+)$/);
  if (!match) {
    throw new Error(
      `Invalid dimension format: ${value}. Expected format: WIDTHxHEIGHT (e.g., 800x480)`,
    );
  }
  return {
    width: parseInt(match[1], 10),
    height: parseInt(match[2], 10),
  };
}

/**
 * Load and process a single image
 */
async function processImageFile(inputPath, outputPath, options) {
  console.log(`Processing: ${inputPath}`);

  // Load image
  const imageBuffer = fs.readFileSync(inputPath);
  // Decode without the JPEG EXIF orientation; it is applied below, once
  const image = await loadImage(withoutJpegExif(imageBuffer));

  // Create canvas from image
  const sourceCanvas = createCanvas(image.width, image.height);
  const ctx = sourceCanvas.getContext("2d");
  ctx.drawImage(image, 0, 0);

  // Read EXIF orientation
  let orientation = 1;
  try {
    const tags = ExifReader.load(imageBuffer);
    if (tags.Orientation) {
      orientation = tags.Orientation.value;
    }
  } catch (_e) {
    // Ignore EXIF errors
  }

  // Apply EXIF orientation
  const correctedCanvas = applyExifOrientation(
    sourceCanvas,
    orientation,
    createCanvas,
  );

  // Get palette. An explicit --palette or --palette-preset wins; the device
  // config's calibration comes next, with --gray-* overriding its endpoints.
  const deviceConfig = options.deviceConfigData || null;
  const fromCli = (name) => program.getOptionValueSource(name) === "cli";
  const grayRequested =
    options.grayLevels !== undefined ||
    options.grayBlackY !== undefined ||
    options.grayWhiteY !== undefined ||
    options.grayGamma !== undefined;
  let palette;
  if (options.palette) {
    try {
      palette = parsePalette(options.palette);
    } catch (e) {
      console.error(`Error parsing palette JSON: ${e.message}`);
      process.exit(1);
    }
  } else if (
    deviceConfig &&
    !fromCli("palettePreset") &&
    // --gray-* on a colour export means "grayscale anyway", as without a file
    (deviceConfig.grayscale || !grayRequested)
  ) {
    palette = paletteFromDeviceConfig(
      options.grayLevels !== undefined
        ? { ...deviceConfig, grayscale: true, grayLevels: options.grayLevels }
        : deviceConfig,
      {
        blackY: options.grayBlackY,
        whiteY: options.grayWhiteY,
        gamma: options.grayGamma,
      },
    );
  } else if (grayRequested) {
    // Panel-calibrated grayscale: derive the perceived ramp from the two
    // measured luminance endpoints + a mid-level gamma (theoretical stays the
    // full output ramp). The level count is --gray-levels, else that of a
    // grayscale --palette-preset (grayscale4), else 16.
    palette = makeGrayscale({
      levels:
        options.grayLevels ?? getPalette(options.palettePreset)?.levels ?? 16,
      blackY: options.grayBlackY,
      whiteY: options.grayWhiteY,
      gamma: options.grayGamma,
    });
  } else {
    palette = getPalette(options.palettePreset) || SPECTRA6;
  }

  // Get processing parameters: the device config's settings stand in for the
  // preset (an explicit -p still wins), and individual flags override either.
  const presetExplicit =
    program.getOptionValueSource("processingPreset") === "cli";
  let processingParams;
  if (deviceConfig && deviceConfig.processing && !presetExplicit) {
    processingParams = {
      ...DEFAULT_PARAMS,
      ...paramsFromDeviceConfig(deviceConfig),
    };
    if (options.verbose) {
      console.log(`  Using processing settings from device config`);
    }
  } else if (
    options.processingPreset &&
    options.processingPreset !== "custom"
  ) {
    const preset = getPreset(options.processingPreset);
    if (!preset) {
      console.error(`Unknown processing preset: ${options.processingPreset}`);
      console.error(`Available presets: ${getPresetNames().join(", ")}`);
      process.exit(1);
    }
    processingParams = { ...preset };
    if (options.verbose) {
      console.log(`  Using preset: ${options.processingPreset}`);
    }
  } else {
    processingParams = { ...DEFAULT_PARAMS };
  }

  // Override with individual options
  if (options.exposure !== undefined)
    processingParams.exposure = options.exposure;
  if (options.saturation !== undefined)
    processingParams.saturation = options.saturation;
  if (options.contrast !== undefined)
    processingParams.contrast = options.contrast;
  if (options.toneMode !== undefined)
    processingParams.toneMode = options.toneMode;
  if (options.scurveStrength !== undefined)
    processingParams.strength = options.scurveStrength;
  if (options.scurveShadow !== undefined)
    processingParams.shadowBoost = options.scurveShadow;
  if (options.scurveHighlight !== undefined)
    processingParams.highlightCompress = options.scurveHighlight;
  if (options.scurveMidpoint !== undefined)
    processingParams.midpoint = options.scurveMidpoint;
  if (options.colorMethod !== undefined)
    processingParams.colorMethod = options.colorMethod;
  if (options.ditherAlgorithm !== undefined)
    processingParams.ditherAlgorithm = options.ditherAlgorithm;
  if (options.compressDynamicRange !== undefined)
    processingParams.compressDynamicRange = options.compressDynamicRange;

  // Panel size, orientation and layout: explicit flags, else the device
  // config, else the option defaults.
  let { width: displayWidth, height: displayHeight } = parseDimension(
    options.dimension,
  );
  if (deviceConfig && deviceConfig.width && !fromCli("dimension")) {
    displayWidth = deviceConfig.width;
    displayHeight = deviceConfig.height;
  }
  const displayOrientation =
    options.orientation ?? (deviceConfig ? deviceConfig.orientation : null);
  const layout = (deviceConfig && deviceConfig.processing) || {};
  const scaleMode = fromCli("scaleMode")
    ? options.scaleMode
    : (layout.scaleMode ?? options.scaleMode);
  const backgroundColor = fromCli("backgroundColor")
    ? options.backgroundColor
    : (layout.backgroundColor ?? options.backgroundColor);

  // Process image
  const { canvas, originalCanvas } = processImage(correctedCanvas, {
    displayWidth,
    displayHeight,
    palette,
    params: processingParams,
    orientation: displayOrientation,
    scaleMode,
    backgroundColor,
    skipDithering: options.skipDithering,
    usePerceivedOutput: options.usePerceivedOutput,
    verbose: options.verbose,
    createCanvas,
  });

  // Create output directory if needed
  const outputDir = path.dirname(outputPath);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  // Save output in requested format
  const format = options.format || "epdgz";
  let outputBuffer;
  if (format === "bmp") {
    outputBuffer = createBMP(canvas);
  } else if (format === "png") {
    outputBuffer = await createPNG(canvas);
  } else {
    outputBuffer = await createEPDGZ(canvas, {
      grayscale: isGrayscalePalette(palette),
    });
  }
  fs.writeFileSync(outputPath, outputBuffer);
  console.log(`  Output: ${outputPath}`);

  // Generate thumbnail from the post-layout, pre-dither canvas so the
  // gallery preview matches what the device displays (cover / fit /
  // custom all respected) while avoiding dither artifacts at thumb size.
  if (options.thumbnail) {
    const maxDim = parseInt(options.thumbnailMaxDimension, 10) || 400;
    const thumbnailCanvas = generateThumbnail(
      originalCanvas,
      maxDim,
      createCanvas,
    );

    // Convert thumbnail to JPEG
    const thumbnailBuffer = thumbnailCanvas.toBuffer("image/jpeg", {
      quality: 0.85,
    });

    const thumbPath = options.thumbnail;
    const thumbDir = path.dirname(thumbPath);
    if (!fs.existsSync(thumbDir)) {
      fs.mkdirSync(thumbDir, { recursive: true });
    }
    fs.writeFileSync(thumbPath, thumbnailBuffer);
    console.log(`  Thumbnail: ${thumbPath}`);
  }

  return { canvas, originalCanvas };
}

/**
 * Display available presets and exit
 */
function listPresets() {
  console.log("\nProcessing Presets:");
  console.log("===================");
  for (const preset of getPresetOptions()) {
    console.log(`  ${preset.value.padEnd(12)} - ${preset.title}`);
    console.log(`                 ${preset.description}`);
  }

  console.log("\nPalette Presets:");
  console.log("================");
  for (const palette of getPaletteOptions()) {
    console.log(`  ${palette.value.padEnd(12)} - ${palette.title}`);
    console.log(`                 ${palette.description}`);
  }

  console.log("\nDithering Algorithms:");
  console.log("=====================");
  for (const dither of getDitherOptions()) {
    console.log(`  ${dither.value.padEnd(16)} - ${dither.title}`);
  }

  console.log("");
}

// CLI setup
program
  .name("epaper-image-convert")
  .description(
    "Convert images for e-paper displays with advanced tone mapping and dithering",
  )
  .version(PKG_VERSION)
  .argument("[input]", "Input image file or directory")
  .argument("[output]", "Output file or directory")
  .option("-l, --list-presets", "List available presets and exit")
  .option(
    "-d, --dimension <WxH>",
    "Display dimension (e.g., 800x480)",
    `${DEFAULT_DISPLAY_WIDTH}x${DEFAULT_DISPLAY_HEIGHT}`,
  )
  .option("-f, --format <format>", "Output format: epdgz, png, or bmp", "epdgz")
  .option(
    "--palette-preset <name>",
    `Palette preset: ${getPaletteNames().join(", ")}`,
    "spectra6",
  )
  .option(
    "--palette <json>",
    "Custom palette JSON (overrides --palette-preset)",
  )
  .option(
    "--device-config <file>",
    "Config exported from an ESP32 PhotoFrame's web UI (Maintenance > Config Backup > Export Config): " +
      "its palette, processing settings, orientation and panel size become the defaults; " +
      "explicit flags (-d, -p, --exposure, --gray-*, ...) still win, and --palette or " +
      "--palette-preset replaces its palette",
  )
  .option(
    "--gray-levels <n>",
    "Grayscale: number of gray levels the panel shows (16 for GC16, 4 for a 4-gray panel)",
    (v) => parseInt(v, 10),
  )
  .option(
    "--gray-black-y <Y>",
    "Grayscale: measured relative luminance (0..1) of full black",
    parseFloat,
  )
  .option(
    "--gray-white-y <Y>",
    "Grayscale: measured relative luminance (0..1) of full white",
    parseFloat,
  )
  .option(
    "--gray-gamma <g>",
    "Grayscale: mid-level gamma (1 = linear in L*, >1 darkens mids)",
    parseFloat,
  )
  .option(
    "-p, --processing-preset <name>",
    `Processing preset: ${getPresetNames().join(", ")}`,
    "balanced",
  )
  .option("--exposure <value>", "Exposure multiplier (0.5-2.0)", parseFloat)
  .option("--saturation <value>", "Saturation multiplier (0.5-2.0)", parseFloat)
  .option("--contrast <value>", "Contrast multiplier (0.5-2.0)", parseFloat)
  .option("--tone-mode <mode>", "Tone mapping mode: scurve or contrast")
  .option(
    "--scurve-strength <value>",
    "S-curve overall strength (0.0-1.0)",
    parseFloat,
  )
  .option(
    "--scurve-shadow <value>",
    "S-curve shadow boost (0.0-1.0)",
    parseFloat,
  )
  .option(
    "--scurve-highlight <value>",
    "S-curve highlight compress (0.5-5.0)",
    parseFloat,
  )
  .option("--scurve-midpoint <value>", "S-curve midpoint (0.3-0.7)", parseFloat)
  .option("--color-method <method>", "Color matching: rgb or lab")
  .option(
    "--dither-algorithm <algorithm>",
    "Dithering algorithm: floyd-steinberg, stucki, burkes, or sierra",
  )
  .option("--compress-dynamic-range", "Compress dynamic range to display range")
  .option("--no-compress-dynamic-range", "Disable dynamic range compression")
  .option(
    "--orientation <mode>",
    "Display orientation: landscape or portrait (default: native)",
  )
  .option(
    "--scale-mode <mode>",
    "Scale mode: cover (crop to fill) or fit (letterbox)",
    "cover",
  )
  .option(
    "--background-color <name>",
    "Background palette color for fit mode (black, white, etc.)",
    "white",
  )
  .option("--skip-dithering", "Skip dithering step")
  .option(
    "--use-perceived-output",
    "Use perceived palette for output (for preview)",
  )
  .option("-t, --thumbnail <path>", "Generate thumbnail and save to path")
  .option(
    "--thumbnail-max-dimension <pixels>",
    "Maximum thumbnail dimension (longest side)",
    "400",
  )
  .option("-v, --verbose", "Enable verbose output")
  .action(async (input, output, options) => {
    // Handle --list-presets option
    if (options.listPresets) {
      listPresets();
      process.exit(0);
    }

    // Require input if not listing presets
    if (!input) {
      console.error("Error: Input file or directory is required");
      console.error("Use --help for usage information");
      process.exit(1);
    }

    try {
      const inputPath = path.resolve(input);

      if (!fs.existsSync(inputPath)) {
        console.error(`Error: Input not found: ${inputPath}`);
        process.exit(1);
      }

      // Read the device config once; every file converts with the same one.
      if (options.deviceConfig) {
        const configPath = path.resolve(options.deviceConfig);
        let text;
        try {
          text = fs.readFileSync(configPath, "utf8");
        } catch (e) {
          console.error(
            `Error: Cannot read device config ${configPath}: ${e.message}`,
          );
          process.exit(1);
        }
        try {
          options.deviceConfigData = parseDeviceConfig(text);
        } catch (e) {
          console.error(
            `Error: Invalid device config ${configPath}: ${e.message}`,
          );
          process.exit(1);
        }
        const cfg = options.deviceConfigData;
        if (!cfg.width && program.getOptionValueSource("dimension") !== "cli") {
          console.error(
            `Error: ${configPath} has no system_info (exported by older firmware), ` +
              "so the panel size is unknown. Pass -d WxH (e.g. -d 800x480) or " +
              "re-export the config from current firmware.",
          );
          process.exit(1);
        }
        if (options.verbose) {
          console.log(
            `Device config: ${configPath} (board=${cfg.boardName || "unknown"}` +
              (cfg.width ? `, ${cfg.width}x${cfg.height}` : "") +
              (cfg.grayscale ? ", grayscale" : "") +
              (cfg.orientation ? `, ${cfg.orientation}` : "") +
              ")",
          );
        }
      }

      const stats = fs.statSync(inputPath);

      if (stats.isDirectory()) {
        // Process directory
        const files = fs
          .readdirSync(inputPath)
          .filter((f) => /\.(jpe?g|png)$/i.test(f));

        if (files.length === 0) {
          console.error("No image files found in directory");
          process.exit(1);
        }

        const outputDir = output
          ? path.resolve(output)
          : path.join(inputPath, "converted");

        if (!fs.existsSync(outputDir)) {
          fs.mkdirSync(outputDir, { recursive: true });
        }

        console.log(`Processing ${files.length} images...`);

        for (const file of files) {
          const inputFile = path.join(inputPath, file);
          const baseName = path.basename(file, path.extname(file));
          const ext =
            options.format === "bmp"
              ? "bmp"
              : options.format === "png"
                ? "png"
                : "epdgz";
          const outputFile = path.join(outputDir, `${baseName}.${ext}`);

          const fileOptions = { ...options };
          if (options.thumbnail) {
            fileOptions.thumbnail = path.join(
              outputDir,
              `${baseName}_thumb.jpg`,
            );
          }

          await processImageFile(inputFile, outputFile, fileOptions);
        }

        console.log(`\nDone! Processed ${files.length} images.`);
      } else {
        // Process single file
        let outputPath;
        if (output) {
          const resolvedOutput = path.resolve(output);
          // Check if output is a directory
          if (
            fs.existsSync(resolvedOutput) &&
            fs.statSync(resolvedOutput).isDirectory()
          ) {
            const baseName = path.basename(inputPath, path.extname(inputPath));
            const ext =
              options.format === "bmp"
                ? "bmp"
                : options.format === "png"
                  ? "png"
                  : "epdgz";
            outputPath = path.join(resolvedOutput, `${baseName}.${ext}`);
          } else {
            outputPath = resolvedOutput;
          }
        } else {
          const ext =
            options.format === "bmp"
              ? "bmp"
              : options.format === "png"
                ? "png"
                : "epdgz";
          outputPath = inputPath.replace(/\.[^.]+$/, `.${ext}`);
        }

        await processImageFile(inputPath, outputPath, options);
      }
    } catch (error) {
      console.error(`Error: ${error.message}`);
      if (options.verbose) {
        console.error(error.stack);
      }
      process.exit(1);
    }
  });

// Parse and execute
program.parse();
