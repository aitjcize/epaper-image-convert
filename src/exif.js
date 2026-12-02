import ExifReader from "exifreader";

/**
 * The EXIF orientation (1-8) of an encoded image, 1 when it has none.
 *
 * Read from the EXIF block itself: a file that also carries XMP's
 * tiff:Orientation gets that one, as a string, in ExifReader's flattened
 * tags, so the EXIF value is taken from the expanded ones, and XMP is the
 * fallback.
 *
 * @param {Uint8Array} buffer - The encoded image (JPEG, PNG eXIf, WebP...)
 * @returns {number}
 */
export function readExifOrientation(buffer) {
  try {
    const tags = ExifReader.load(buffer, { expanded: true });
    const value = tags.exif?.Orientation?.value ?? tags.xmp?.Orientation?.value;
    const orientation = Number(value);
    return Number.isInteger(orientation) && orientation >= 1 && orientation <= 8
      ? orientation
      : 1;
  } catch (_e) {
    return 1;
  }
}

/**
 * A JPEG with its EXIF (APP1 "Exif") segments removed, so a decoder can't
 * apply the orientation itself; any other buffer is returned as is.
 *
 * node-canvas's loadImage() applies a JPEG's EXIF orientation only for some
 * metadata layouts (it gives up when, say, an APP2 ICC profile comes first)
 * and never for PNG's eXIf or WebP. Decoding without the tag and applying
 * the orientation read with ExifReader keeps it applied exactly once.
 *
 * @param {Uint8Array} buffer - The encoded image
 * @returns {Uint8Array}
 */
export function withoutJpegExif(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return buffer;
  }
  const kept = [buffer.subarray(0, 2)];
  let pos = 2;
  while (pos + 4 <= buffer.length && buffer[pos] === 0xff) {
    const marker = buffer[pos + 1];
    // Start of scan: the entropy-coded data follows; keep the rest as is
    if (marker === 0xda) break;
    const length = (buffer[pos + 2] << 8) | buffer[pos + 3];
    const end = pos + 2 + length;
    if (length < 2 || end > buffer.length) break;
    const isExif =
      marker === 0xe1 &&
      length >= 8 &&
      String.fromCharCode(...buffer.subarray(pos + 4, pos + 8)) === "Exif";
    if (!isExif) kept.push(buffer.subarray(pos, end));
    pos = end;
  }
  kept.push(buffer.subarray(pos));
  return Buffer.concat(kept);
}
