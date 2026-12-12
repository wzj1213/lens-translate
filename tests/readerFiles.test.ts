import { afterEach, expect, it, vi } from "vitest";
import { byteLimit, fetchFile, validateFile } from "../src/reader/files";

afterEach(() => vi.unstubAllGlobals());
const signal = new AbortController().signal;

it("rejects empty, unsupported or oversized files before replacing the open document", () => {
  expect(() => validateFile(new File([], "blank.pdf"), false)).toThrow("readerEmptyFile");
  expect(() => validateFile(new File(["content"], "text.txt"), false)).toThrow("readerBadType");
  expect(() => validateFile(new File(["content"], "sample.pdf"), true)).toThrow("readerImageOnly");
  expect(() => validateFile({ name: "sample.jpg", type: "image/jpeg", size: byteLimit(false) + 1 } as File, false)).toThrow("readerTooLarge");
});

it("rejects unsupported URL types and embedded credentials before any fetch", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const url of ["file:///test.pdf", "https://user:secret@example.org/book.pdf", "data:image/png;base64,AAAA", "about:blank"]) {
    await expect(fetchFile(url, true, signal)).rejects.toThrow("readerUseFile");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("uses no credentials or referrer and rejects login pages and size hints early", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response("<html>", { headers: { "Content-Type": "text/html" } }))
    .mockResolvedValueOnce(new Response("image", { headers: { "Content-Length": "999999999" } }))
    .mockResolvedValueOnce(new Response("example", { headers: { "Content-Type": "application/pdf" } }));
  vi.stubGlobal("fetch", fetch);
  const url = "https://example.org/book.pdf";
  await expect(fetchFile(url, true, signal)).rejects.toThrow("readerUseFile");
  await expect(fetchFile(url, true, signal)).rejects.toThrow("readerTooLarge");
  const pdf = await fetchFile(url, true, signal);
  expect(pdf.type).toBe("application/pdf");
  expect(pdf.size).toBe(7);
  expect(fetch).toHaveBeenCalledWith(new URL(url), { credentials: "omit", referrerPolicy: "no-referrer", signal });
});
