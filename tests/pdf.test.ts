import { describe, expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import { headingText, paragraphs, renderPdf } from "../src/reader/pdf";

function fakePage(strings: unknown[], failText = false) {
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  return {
    render,
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale, height: 900 * scale,
      convertToViewportPoint: (x: number, y: number) => [x, 900 - y],
    }),
    getTextContent: async () => {
      if (failText) throw new Error("missing text layer");
      return { items: strings };
    },
  } as unknown as PDFPageProxy;
}

describe("PDF text and scan preview", () => {
  it("avoids extra spaces in CJK, punctuation and hyphenated line wraps", () => {
    const line = (text: string, y: number) => ({ text, x: 40, y, w: 65, h: 10 });
    const groups = paragraphs([line("春天", 10), line("来了", 22), line("。", 34), line("inter-", 80), line("national", 92)]);
    expect(groups.map(row => row.text)).toEqual(["春天来了。", "international"]);
  });

  it("repairs tracked capital-letter headings while preserving ordinary text and numbers", () => {
    expect(headingText("F I E L D")).toBe("FIELD");
    expect(headingText("Normal body text")).toBe("Normal body text");
    expect(headingText("1 2 3")).toBe("1 2 3");
  });

  it("keeps individually positioned glyphs within their words", () => {
    const boxes = [..."SKYMAP"].map((text, index) => ({
      text, x: 25 + index * 8 + (index >= 3 ? 5 : 0), y: 12, w: 6, h: 11,
    }));
    expect(paragraphs(boxes)[0].text).toBe("SKY MAP");
  });

  it("honors rotated text geometry and drops regions outside the crop", async () => {
    const item = { str: "Sidebar", transform: [0, 10, -10, 0, 20, 40], height: 10, width: 90 };
    const page = fakePage([item, { ...item, transform: [10, 0, 0, 10, 800, 100] }]);
    const select = vi.fn();
    const result = await renderPdf(page, new AbortController().signal, select);
    expect(result.regions.childElementCount).toBe(1);
    expect(result.text).toBe("Sidebar");
    const button = result.regions.querySelector("button")!;
    expect(parseFloat(button.style.width)).toBeCloseTo(1.75);
    expect(parseFloat(button.style.height)).toBeCloseTo(10);
    button.click();
    expect(select).toHaveBeenCalledWith("Sidebar");
  });

  it("keeps a usable canvas on extraction failure and avoids cancelled renders", async () => {
    const page = fakePage([], true);
    const controller = new AbortController();
    const preview = await renderPdf(page, controller.signal, vi.fn());
    expect(preview.hasText).toBe(false);
    expect(preview.canvas.height).toBeLessThanOrEqual(2600);
    controller.abort();
    await expect(renderPdf(page, controller.signal, vi.fn())).rejects.toMatchObject({ name: "AbortError" });
    expect(page.render).toHaveBeenCalledTimes(1);
  });
});
