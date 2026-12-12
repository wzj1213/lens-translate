import { beforeEach, describe, expect, it } from "vitest";
import { Renderer } from "@features/translate/content/render";
import type { ParaUnit } from "@features/translate/content/paragraphGrouper";

function unitOf(block: HTMLElement, text: string, renderMode: ParaUnit["renderMode"] = "block"): ParaUnit {
  const nodes: Text[] = [];
  for (const node of block.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").trim()) nodes.push(node as Text);
  }
  return { block, nodes, text, renderMode };
}

function setBody(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.getElementById("b") as HTMLElement;
}

describe("Renderer placement", () => {
  beforeEach(() => setBody(""));

  it("inserts the translation right after the source text, not after later content", () => {
    const block = setBody("<div id='b'>Intro sentence.<ul><li>item</li></ul></div>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Intro sentence."));
    r.applyTranslation("a", "介绍句。");

    const kids = [...block.childNodes];
    const trIndex = kids.findIndex((n) => (n as HTMLElement).dataset?.lensUi === "tr");
    const ulIndex = kids.findIndex((n) => (n as HTMLElement).tagName === "UL");
    expect(trIndex).toBeGreaterThan(-1);
    // The translation must sit between the source text and the nested list.
    expect(trIndex).toBeLessThan(ulIndex);
    expect(kids[trIndex].textContent).toBe("介绍句。");
  });

  it("appends when the source text is the last child", () => {
    const block = setBody("<p id='b'><em>Hi</em> there friend.</p>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Hi there friend."));
    r.applyTranslation("a", "你好朋友。");
    expect((block.lastElementChild as HTMLElement).textContent).toBe("你好朋友。");
  });

  it("drops the injected line when the model returned the source unchanged", () => {
    const block = setBody("<p id='b'>Anthropic</p>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Anthropic"));
    r.applyTranslation("a", "anthropic ");
    expect(block.querySelector("[data-lens-ui]")).toBeNull();
  });
});

describe("Renderer display mode", () => {
  it("switches bilingual <-> translation-only in place, without re-translating", () => {
    const block = setBody("<p id='b'>Original text.</p>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Original text."));
    r.applyTranslation("a", "原文。");

    const tr = block.querySelector<HTMLElement>("[data-lens-ui='tr']")!;
    expect(tr.className).toBe("lens-block");
    expect(block.firstChild?.nodeValue).toBe("Original text.");

    r.setDisplayMode("replace");
    expect(tr.className).toBe("lens-replace");
    expect(block.firstChild?.nodeValue).toBe("");
    expect(tr.textContent).toBe("原文。");

    r.setDisplayMode("bilingual");
    expect(tr.className).toBe("lens-block");
    expect(block.firstChild?.nodeValue).toBe("Original text.");
  });

  it("renders straight into translation-only mode when that is the active mode", () => {
    const block = setBody("<p id='b'>Original text.</p>");
    const r = new Renderer();
    r.setDisplayMode("replace");
    r.register("a", unitOf(block, "Original text."));
    r.applyTranslation("a", "原文。");
    expect(block.firstChild?.nodeValue).toBe("");
    expect(block.textContent).toBe("原文。");
  });
});

describe("Renderer unresolved items", () => {
  it("reports pending segments and can clear their placeholders", () => {
    const block = setBody("<p id='b'>One.</p><p id='c'>Two.</p>");
    const second = document.getElementById("c") as HTMLElement;
    const r = new Renderer();
    r.register("a", unitOf(block, "One."));
    r.register("b", unitOf(second, "Two."));
    r.applyTranslation("a", "一。");

    expect(r.unresolvedSegments()).toEqual([{ id: "b", text: "Two." }]);

    r.dropUnresolved();
    expect(second.querySelector("[data-lens-ui]")).toBeNull();
    expect(second.dataset.lens).toBeUndefined();
    expect(r.unresolvedSegments()).toEqual([]);
    // The resolved one is untouched.
    expect(block.querySelector("[data-lens-ui]")?.textContent).toBe("一。");
  });

  it("counts an errored item as resolved so it is not re-submitted forever", () => {
    const block = setBody("<p id='b'>One.</p>");
    const r = new Renderer();
    r.register("a", unitOf(block, "One."));
    r.markError("a", "boom");
    expect(r.unresolvedSegments()).toEqual([]);
  });
});

describe("Renderer restore", () => {
  it("removes every injected node and restores hidden source text", () => {
    const block = setBody("<p id='b'>Original text.</p>");
    const html = block.outerHTML;
    const r = new Renderer();
    r.setDisplayMode("replace");
    r.register("a", unitOf(block, "Original text."));
    r.applyTranslation("a", "原文。");
    r.restoreAll();
    expect(block.outerHTML).toBe(html);
    expect(r.size).toBe(0);
  });
});

describe("Renderer regressions", () => {
  it("does not blank a paragraph whose translation matched the source", () => {
    const block = setBody("<p id='b'>Anthropic</p>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Anthropic"));
    r.applyTranslation("a", "Anthropic"); // no-op translation -> the line is dropped
    r.setDisplayMode("replace");
    expect(block.textContent).toBe("Anthropic");
  });
});

describe("Renderer swap mode (page chrome)", () => {
  it("replaces the label in place and keeps the original in a tooltip", () => {
    const block = setBody("<a id='b' href='#'>Models overview</a>");
    const r = new Renderer();
    r.register("a", { ...unitOf(block, "Models overview"), renderMode: "swap" });

    // No placeholder while in flight — a nav row must not jitter.
    expect(block.querySelector("[data-lens-ui]")).toBeNull();

    r.applyTranslation("a", "模型概览");
    expect(block.textContent).toBe("模型概览");
    expect(block.title).toBe("Models overview");
    // Nothing is injected at all — the element's own box is left untouched.
    expect(block.querySelector("[data-lens-ui]")).toBeNull();
  });

  it("keeps the label INSIDE its button when the block is a wrapper", () => {
    // The real failure: <div><a class="btn">Console</a></div> put the
    // translation after the <a>, leaving an empty button with text beside it.
    const wrapper = setBody("<div id='b'><a class='btn' href='#'><span>Console</span></a></div>");
    const link = wrapper.querySelector("a") as HTMLElement;
    const textNode = link.querySelector("span")!.firstChild as Text;
    const r = new Renderer();
    r.register("a", { block: wrapper, nodes: [textNode], text: "Console", renderMode: "swap" });
    r.applyTranslation("a", "控制台");

    expect(link.textContent).toBe("控制台");
    // The wrapper must contain nothing but the link — no escaped text node.
    expect(wrapper.childElementCount).toBe(1);
    expect(normalizeSpace(wrapper.textContent)).toBe("控制台");
  });

  it("ignores the bilingual/translation-only switch", () => {
    const block = setBody("<a id='b' href='#'>Pricing</a>");
    const r = new Renderer();
    r.register("a", { ...unitOf(block, "Pricing"), renderMode: "swap" });
    r.applyTranslation("a", "定价");
    r.setDisplayMode("replace");
    r.setDisplayMode("bilingual");
    // Still swapped: chrome never gets a second line.
    expect(block.textContent).toBe("定价");
  });

  it("restores the original text and removes the tooltip it added", () => {
    const block = setBody("<a id='b' href='#'>Model cards</a>");
    const html = block.outerHTML;
    const r = new Renderer();
    r.register("a", { ...unitOf(block, "Model cards"), renderMode: "swap" });
    r.applyTranslation("a", "模型卡片");
    r.restoreAll();
    expect(block.outerHTML).toBe(html);
  });

  it("does not clobber a tooltip the page already had", () => {
    const block = setBody("<a id='b' href='#' title='Go to pricing'>Pricing</a>");
    const r = new Renderer();
    r.register("a", { ...unitOf(block, "Pricing"), renderMode: "swap" });
    r.applyTranslation("a", "定价");
    expect(block.title).toBe("Go to pricing");
  });
});

function normalizeSpace(text: string | null): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

describe("Renderer on live pages", () => {
  it.each(["block", "inline", "swap", "attribute"] as const)("discards a late %s response for a reused row", mode => {
    const block = setBody("<div id='b'>Old status.</div>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Old status.", mode));
    block.firstChild!.nodeValue = "New status.";
    r.applyTranslation("a", "旧状态。");
    r.markError("a", "unrelated error");
    expect(block.outerHTML).toBe('<div id="b">New status.</div>');
    expect(r.size).toBe(0);
  });

  it("restores untouched values in a partially edited multi-node paragraph", () => {
    const block = setBody("<p id='b'>Hello <strong>world</strong>!</p>");
    const strong = block.querySelector("strong")!;
    const r = new Renderer();
    r.setDisplayMode("replace");
    r.register("a", { block, text: "Hello world!", nodes: [block.firstChild, strong.firstChild, block.lastChild] as Text[], renderMode: "block" });
    r.applyTranslation("a", "你好世界！");
    strong.firstChild!.nodeValue = "Pat";
    r.restoreAll();
    expect(block.innerHTML).toBe("Hello <strong>Pat</strong>!");
  });

  it.each(["attribute", "swap"] as const)("respects newer page titles and accessibility labels for %s", mode => {
    const block = setBody("<div id='b'>Old status.</div>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Old status.", mode));
    r.applyTranslation("a", "旧状态。");
    block.title = "New title";
    block.setAttribute("aria-label", "New accessible name");
    r.restoreAll();
    expect(block.title).toBe("New title");
    expect(block.getAttribute("aria-label")).toBe("New accessible name");
    expect(block.textContent).toBe("Old status.");
  });

  it("cleans up removed rows even with auto-translate off and even in replace mode", async () => {
    const block = setBody("<p id='b'>Old status.</p>");
    const r = new Renderer();
    r.setDisplayMode("replace");
    r.register("a", unitOf(block, "Old status."));
    r.applyTranslation("a", "旧状态。");
    await Promise.resolve();
    expect(r.appliedCount).toBe(1);
    block.remove();
    await Promise.resolve();
    expect(r.size).toBe(0);
    expect(r.appliedCount).toBe(0);
    expect(block.outerHTML).toBe('<p id="b">Old status.</p>');
  });

  it("recovers the source when a framework deletes only the translation", async () => {
    const block = setBody("<p id='b'>Old status.</p>");
    const changed: HTMLElement[] = [];
    const r = new Renderer(el => changed.push(el));
    r.setDisplayMode("replace");
    r.register("a", unitOf(block, "Old status."));
    r.applyTranslation("a", "旧状态。");
    block.querySelector("[data-lens-ui]")!.remove();
    await Promise.resolve();
    expect(changed).toEqual([block]);
    expect(block.textContent).toBe("Old status.");
    expect(r.size).toBe(0);
  });

  it("distinguishes new inline prose from independently translated child paragraphs", async () => {
    const block = setBody("<div id='b'>Live status.</div>");
    const r = new Renderer();
    r.register("a", unitOf(block, "Live status."));
    r.applyTranslation("a", "状态");
    const nested = document.createElement("p");
    nested.textContent = "Separate text.";
    block.append(nested);
    await Promise.resolve();
    expect(r.size).toBe(1);
    const emphasis = document.createElement("em");
    emphasis.textContent = " More details.";
    block.append(emphasis);
    await Promise.resolve();
    expect(r.size).toBe(0);
    expect(block.textContent).toBe("Live status.Separate text. More details.");
  });

  it("removes only errors for a retry and leaves successful rows intact", () => {
    const block = setBody("<p id='b'>First row.</p><p>Second row.</p>");
    const second = block.nextElementSibling as HTMLElement;
    const r = new Renderer();
    r.register("a", unitOf(block, "First row."));
    r.register("b", unitOf(second, "Second row."));
    r.markError("a", "network error");
    r.applyTranslation("b", "第二行");
    r.markError("b", "late error");
    expect(r.failedCount).toBe(1);
    expect(r.takeFailed().map(item => item.text)).toEqual(["First row."]);
    expect(r.failedCount).toBe(0);
    expect(r.appliedCount).toBe(1);
    expect(second.textContent).toContain("第二行");
  });
});

it("releases detached components beneath wrappers, including nested shadow roots", async () => {
  const wrapper = setBody("<section id='b' lang='fr'><div></div></section>");
  const first = wrapper.firstElementChild!.attachShadow({ mode: "open" });
  first.innerHTML = "<div></div>";
  const second = first.firstElementChild!.attachShadow({ mode: "open" });
  second.innerHTML = "<p>Merci bien.</p>";
  const p = second.querySelector("p")!;
  const r = new Renderer();
  r.register("fr", unitOf(p, "Merci bien."));
  expect(r.unresolvedSegments()[0].sourceHint).toBe("fr");
  r.setDisplayMode("replace");
  r.applyTranslation("fr", "Thank you.");
  wrapper.remove();
  await Promise.resolve();
  expect(r.size).toBe(0);
  expect(second.innerHTML).toBe("<p>Merci bien.</p>");
});
