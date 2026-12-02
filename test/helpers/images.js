// Shared image builders for the test suites.
import { createCanvas } from "canvas";

export function solidCanvas(width, height, color) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

// Left half `left`, right half `right`: rotations and flips move the halves,
// so where each color lands tells which transform ran.
export function splitCanvas(width, height, left, right) {
  const canvas = solidCanvas(width, height, left);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = right;
  ctx.fillRect(Math.floor(width / 2), 0, width - Math.floor(width / 2), height);
  return canvas;
}

export function gradientCanvas(width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, width, height);
  g.addColorStop(0, "#ff4000");
  g.addColorStop(0.33, "#30c060");
  g.addColorStop(0.66, "#2050f0");
  g.addColorStop(1, "#f0f0a0");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

export function pixelAt(canvas, x, y) {
  const d = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}

// Every distinct "r,g,b" in the canvas.
export function colorSet(canvas) {
  const { data } = canvas
    .getContext("2d")
    .getImageData(0, 0, canvas.width, canvas.height);
  const set = new Set();
  for (let i = 0; i < data.length; i += 4) {
    set.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  }
  return set;
}

export function paletteColorSet(sub) {
  if (Array.isArray(sub.grays)) {
    return new Set(sub.grays.map((g) => g.join(",")));
  }
  return new Set(
    ["black", "white", "yellow", "red", "blue", "green"].map(
      (k) => `${sub[k].r},${sub[k].g},${sub[k].b}`,
    ),
  );
}

// Splice a minimal EXIF APP1 segment carrying only an Orientation tag right
// after the JPEG SOI marker (big-endian TIFF, one IFD entry).
export function withExifOrientation(jpeg, orientation) {
  // prettier-ignore
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // MM, 42, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, // 0x0112 SHORT x1
    0x00, orientation, 0x00, 0x00, // value
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    header,
    payload,
    jpeg.subarray(2),
  ]);
}

// Unpack an EPDGZ payload (already gunzipped) into one nibble per pixel.
export function unpackNibbles(raw, width, height) {
  const out = [];
  const bytesPerRow = Math.ceil(width / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = raw[y * bytesPerRow + (x >> 1)];
      out.push(x % 2 === 0 ? byte >> 4 : byte & 0x0f);
    }
  }
  return out;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Insert a PNG eXIf chunk carrying only an Orientation tag right after IHDR
// (the same big-endian TIFF block as withExifOrientation).
export function withPngExifOrientation(png, orientation) {
  // prettier-ignore
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01,
    0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const type = Buffer.from("eXIf", "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(tiff.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, tiff])));
  const ihdrEnd = 8 + 4 + 4 + 13 + 4; // signature, IHDR length, type, data, CRC
  return Buffer.concat([
    png.subarray(0, ihdrEnd),
    length,
    type,
    tiff,
    crc,
    png.subarray(ihdrEnd),
  ]);
}

// Insert an APP2 segment (an ICC-profile-like block) right after the JPEG SOI
// marker, so it comes before any EXIF APP1 segment.
export function withApp2First(jpeg) {
  const payload = Buffer.from("ICC_PROFILE\0\x01\x01fake", "latin1");
  const header = Buffer.from([0xff, 0xe2, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    header,
    payload,
    jpeg.subarray(2),
  ]);
}

// Insert an XMP APP1 segment carrying tiff:Orientation right after the JPEG
// SOI marker, as cameras and editors write it alongside the EXIF tag.
export function withXmpOrientation(jpeg, orientation) {
  const xmp =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    `<rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="${orientation}"/>` +
    "</rdf:RDF></x:xmpmeta>";
  const payload = Buffer.concat([
    Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1"),
    Buffer.from(xmp),
  ]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    header,
    payload,
    jpeg.subarray(2),
  ]);
}
