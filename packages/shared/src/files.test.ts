import { describe, expect, it } from "vitest";
import { extensionOf, localFileName, localRelativePath, parseLinkFile, sanitizeFilename } from "./files.ts";

const ID = "3f1c2a4e-1b2c-4d5e-8f90-123456789abc";

describe("file naming", () => {
  it("extracts lower-case extensions", () => {
    expect(extensionOf("Deck.PPTX")).toBe("pptx");
    expect(extensionOf("noext")).toBe("");
    expect(extensionOf("archive.tar.gz")).toBe("gz");
  });

  it("sanitizes uploaded names", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\Users\\me\\Intro Video.mp4")).toBe("Intro Video.mp4");
    expect(sanitizeFilename("bad\u0000name\n.pdf")).toBe("badname.pdf");
    expect(sanitizeFilename("...hidden")).toBe("hidden");
    expect(sanitizeFilename("")).toBe("file");
  });

  it("builds safe deterministic local paths", () => {
    expect(localFileName(ID, 2, "Opening Keynote (final).pptx")).toBe(`${ID}_v2_Opening_Keynote_final.pptx`);
    expect(localFileName(ID, 1, "../../evil.sh")).toBe(`${ID}_v1_evil`);
    expect(localFileName(ID, 1, "Café.mp4")).toBe(`${ID}_v1_Cafe.mp4`);
    expect(localRelativePath({ fileId: ID, version: 3, originalName: "a.mp4", category: "video" })).toBe(
      `videos/${ID}_v3_a.mp4`,
    );
  });
});

describe("link files", () => {
  it("accepts bare URLs and Windows shortcuts, rejects other schemes", () => {
    expect(parseLinkFile("https://example.com/live")).toBe("https://example.com/live");
    expect(parseLinkFile("[InternetShortcut]\r\nURL=http://intranet/poll\r\n")).toBe("http://intranet/poll");
    expect(parseLinkFile("javascript:alert(1)")).toBeNull();
    expect(parseLinkFile("file:///etc/passwd")).toBeNull();
    expect(parseLinkFile("not a url")).toBeNull();
  });
});
