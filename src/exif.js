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
