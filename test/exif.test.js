import { readExifOrientation, withoutJpegExif } from "../src/exif.js";
import {
  withApp2First,
  withExifOrientation,
  withXmpOrientation,
} from "./helpers/images.js";

// SOI, an APP0, then a fake scan: enough markers to walk
const jpeg = () =>
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xda, 0x00, 0x02,
    0x12, 0x34, 0xff, 0xd9,
  ]);

describe("withoutJpegExif", () => {
  it("removes the EXIF APP1 segment and keeps every other byte", () => {
    const tagged = withExifOrientation(jpeg(), 6);
    expect(tagged.length).toBeGreaterThan(jpeg().length);
    expect(withoutJpegExif(tagged)).toEqual(jpeg());
  });

  it("keeps segments before and after it, such as an APP2 profile", () => {
    const withProfile = withApp2First(jpeg());
    expect(
      withoutJpegExif(withApp2First(withExifOrientation(jpeg(), 3))),
    ).toEqual(withProfile);
  });

  it("leaves a JPEG without EXIF and any other format as they are", () => {
    expect(withoutJpegExif(jpeg())).toEqual(jpeg());
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(withoutJpegExif(png)).toBe(png);
  });

  it("stops at a truncated segment and keeps the rest", () => {
    const broken = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x40, 0x45]);
    expect(withoutJpegExif(broken)).toEqual(broken);
  });
});

describe("readExifOrientation", () => {
  it.each([3, 6, 8])("reads EXIF orientation %i", (o) => {
    expect(readExifOrientation(withExifOrientation(jpeg(), o))).toBe(o);
  });

  it("prefers the EXIF number when XMP repeats it as a string", () => {
    expect(
      readExifOrientation(
        withXmpOrientation(withExifOrientation(jpeg(), 6), 6),
      ),
    ).toBe(6);
  });

  it("falls back to XMP alone", () => {
    expect(readExifOrientation(withXmpOrientation(jpeg(), 8))).toBe(8);
  });

  it("is 1 without a tag, for an invalid one, and for unreadable data", () => {
    expect(readExifOrientation(jpeg())).toBe(1);
    expect(readExifOrientation(withExifOrientation(jpeg(), 9))).toBe(1);
    expect(readExifOrientation(Buffer.from("not an image"))).toBe(1);
  });
});
