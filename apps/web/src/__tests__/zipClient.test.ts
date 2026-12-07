import { describe, expect, it } from "vitest";
import { resolvePartSrcToImageUrl } from "../zipClient";

describe("resolvePartSrcToImageUrl", () => {
  it("keeps data:image/svg+xml;base64,... as-is", () => {
    const src = "  data:image/svg+xml;base64,PHN2Zy8+  ";
    expect(resolvePartSrcToImageUrl(src)).toBe(
      "data:image/svg+xml;base64,PHN2Zy8+",
    );
  });

  it("keeps data:image/svg+xml;utf8,... as-is", () => {
    const src = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(resolvePartSrcToImageUrl(src)).toBe(src);
  });

  it("encodes raw <svg> markup as a UTF-8 SVG data URI", () => {
    const svg = '  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>  ';
    const trimmed = svg.trim();
    expect(resolvePartSrcToImageUrl(svg)).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`,
    );
  });

  it("encodes raw <?xml ...?><svg ...> markup as a UTF-8 SVG data URI", () => {
    const svg = '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
    expect(resolvePartSrcToImageUrl(svg)).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    );
  });

  it("keeps http/https URLs as-is", () => {
    const url = "  https://example.com/parts/sword.png  ";
    expect(resolvePartSrcToImageUrl(url)).toBe(
      "https://example.com/parts/sword.png",
    );
  });

  it("returns null for relative paths and empty strings", () => {
    expect(resolvePartSrcToImageUrl("parts/foo.svg")).toBeNull();
    expect(resolvePartSrcToImageUrl("   ")).toBeNull();
  });
});
