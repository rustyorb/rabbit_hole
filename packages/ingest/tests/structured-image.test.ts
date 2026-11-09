import { describe, expect, it } from "vitest";
import { imageMetadata, imageRecordText, isImageFile } from "../src/image.js";
import { extractStructured, looksStructured } from "../src/structured.js";

describe("structured records", () => {
  it("flattens JSON into path-anchored lines and claims", () => {
    const raw = JSON.stringify({
      vendor: "Northline Instruments",
      units: [{ model: "Kite-4", withdrawn: 1981 }, { model: "Kite-5", withdrawn: null }],
      "odd key": true,
    });
    const result = extractStructured(raw);
    expect(result.leaves).toBe(6);
    expect(result.text.split("\n")[0]).toBe("$.vendor = Northline Instruments");
    expect(result.text).toContain('$["odd key"] = true');
    const claimTexts = result.extraction.claims.map((claim) => claim.text);
    expect(claimTexts).toContain("$.units[0].model = Kite-4");
    expect(claimTexts).not.toContain('$["odd key"] = true');
    expect(claimTexts).not.toContain("$.units[1].withdrawn = null");
    for (const claim of result.extraction.claims) expect(result.text.slice(claim.start, claim.end)).toBe(claim.text);
    expect(result.extraction.entities.map((entity) => entity.text)).toEqual(expect.arrayContaining(["Northline Instruments", "Kite-4"]));
    expect(result.extraction.mentions.length).toBeGreaterThan(0);
  });

  it("falls back to prose when the bytes are not JSON", () => {
    const result = extractStructured("not json at all. Northline Instruments shipped the relay.");
    expect(result.leaves).toBe(0);
    expect(result.extraction.claims.length).toBeGreaterThan(0);
    expect(looksStructured("records.json", "")).toBe(true);
    expect(looksStructured("notes.txt", "application/json")).toBe(true);
    expect(looksStructured("notes.txt", "text/plain")).toBe(false);
  });
});

describe("image intake", () => {
  it("reads PNG dimensions from the header", () => {
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    png.set([0, 0, 0x04, 0x00], 16);
    png.set([0, 0, 0x03, 0x00], 20);
    expect(imageMetadata(png)).toEqual({ format: "png", width: 1024, height: 768 });
  });

  it("reads JPEG dimensions from the SOF0 segment", () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x01, 0x22, 0x00,
      0xff, 0xd9,
    ]);
    expect(imageMetadata(jpeg)).toEqual({ format: "jpeg", width: 640, height: 480 });
  });

  it("reads GIF dimensions and refuses unknown containers", () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x08, 0x00]);
    expect(imageMetadata(gif)).toEqual({ format: "gif", width: 16, height: 8 });
    expect(imageMetadata(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(isImageFile("scan.PNG", "")).toBe(true);
    expect(isImageFile("scan.bin", "image/webp")).toBe(true);
    expect(isImageFile("scan.bin", "application/octet-stream")).toBe(false);
    expect(imageRecordText("scan.png", { format: "png", width: 2, height: 3 }, 99)).toBe(
      "Image scan.png: png 2×3, 99 bytes. Preserved as bytes; no text was read from it.",
    );
  });
});
