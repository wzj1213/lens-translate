import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoTranslator } from "@features/translate/content/observer";

let io: FakeObserver;
class FakeObserver {
  nodes = new Set<Element>();
  constructor(private cb: (entries: { target: Element; isIntersecting: boolean }[]) => void,
    public options: IntersectionObserverInit) { io = this; }
  observe(el: Element) { this.nodes.add(el); }
  unobserve(el: Element) { this.nodes.delete(el); }
  disconnect() { this.nodes.clear(); }
  enter(el: Element, isIntersecting = true) { this.cb([{ target: el, isIntersecting }]); }
}

const sent: string[][] = [];
let auto: AutoTranslator;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  sent.length = 0;
  document.body.innerHTML = "<article>Outer sentence.<p>Offscreen paragraph.</p></article>";
  auto = new AutoTranslator({ batchSize: 1, debounceMs: 40, prefetchScreens: 1,
    onPass: items => sent.push(items.map(item => item.text)) });
  auto.enable();
});
afterEach(() => {
  auto.disable();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Viewport translation", () => {
  it("does not collect a nested paragraph until it enters the window", async () => {
    const article = document.querySelector("article")!;
    io.enter(article);
    await vi.advanceTimersByTimeAsync(650);
    expect(sent).toEqual([["Outer sentence."]]);
    const p = document.querySelector("p")!;
    io.enter(p);
    io.enter(p, false);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toHaveLength(1);
    io.enter(p);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent.at(-1)).toEqual(["Offscreen paragraph."]);
  });

  it("can reobserve edited text and stop pending passes", async () => {
    const p = document.querySelector("p")!;
    io.enter(p);
    await vi.advanceTimersByTimeAsync(80);
    expect(io.nodes.has(p)).toBe(false);
    p.firstChild!.nodeValue = "New content.";
    await vi.advanceTimersByTimeAsync(520);
    expect(io.nodes.has(p)).toBe(true);
    io.enter(p);
    await vi.advanceTimersByTimeAsync(80);
    expect(sent.at(-1)).toEqual(["New content."]);
    io.enter(document.querySelector("article")!);
    auto.disable();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(2);
  });

  it("rebuilds the observation margin and ignores changes made inside Lens", async () => {
    const previous = io;
    auto.update({ prefetchScreens: 2 });
    expect(io).not.toBe(previous);
    expect(previous.nodes.size).toBe(0);
    expect(io.options.rootMargin).toContain(String(window.innerHeight * 2) + "px");
    const own = document.createElement("div");
    own.dataset.lensUi = "tr";
    document.body.append(own);
    own.textContent = "Offscreen paragraph.";
    await vi.advanceTimersByTimeAsync(500);
    expect(io.nodes.has(own)).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

it("starts watching paragraphs only when their container becomes readable", async () => {
  const details = document.createElement("details");
  details.innerHTML = "<summary>Heading</summary><p>Show after opening.</p>";
  document.body.append(details);
  const p = details.querySelector("p")!;
  await vi.advanceTimersByTimeAsync(550);
  expect(io.nodes.has(p)).toBe(false);
  details.open = true;
  await vi.advanceTimersByTimeAsync(550);
  expect(io.nodes.has(p)).toBe(true);
  io.enter(p);
  await vi.advanceTimersByTimeAsync(100);
  expect(sent).toEqual([["Show after opening."]]);
});

it("observes late text in empty, nested open components and unobserves removed descendants", async () => {
  const panel = document.createElement("section");
  const host = document.createElement("div");
  panel.append(host);
  const root = host.attachShadow({ mode: "open" });
  const child = document.createElement("div");
  root.append(child);
  const nested = child.attachShadow({ mode: "open" });
  document.body.append(panel);
  await vi.advanceTimersByTimeAsync(550);
  nested.innerHTML = "<span>Late arrival.</span><p>Next sentence.</p>";
  await vi.advanceTimersByTimeAsync(550);
  const p = nested.querySelector("p")!;
  const span = nested.querySelector("span")!;
  expect(io.nodes.has(p)).toBe(true);
  expect(io.nodes.has(span)).toBe(true);
  io.enter(span);
  await vi.advanceTimersByTimeAsync(80);
  expect(sent).toEqual([["Late arrival."]]);
  panel.remove();
  await vi.advanceTimersByTimeAsync(80);
  expect(io.nodes.has(p)).toBe(false);
});
