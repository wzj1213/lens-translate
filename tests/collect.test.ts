import { afterEach, expect, it, vi } from "vitest";
import { collectPrioritized } from "@features/translate/content/collect";
import { collectUnits, collectUnitsIn } from "@features/translate/content/paragraphGrouper";
import { shouldSkipTranslation } from "@shared/langDetect";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("filters target-language paragraphs before applying the wave limit", () => {
  document.body.innerHTML = "<p>已经是中文了。</p>".repeat(60) + "<p>The last paragraph needs translation.</p>";
  const result = collectPrioritized({ limit: 50, accept: unit => !shouldSkipTranslation(unit.text, "简体中文") });
  expect(result.map(unit => unit.text)).toEqual(["The last paragraph needs translation."]);
});

it("never submits offscreen text as a fallback when the viewport is empty", () => {
  document.body.innerHTML = "<p>Below a large hero image</p>";
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 4000, 200, 20));
  expect(collectPrioritized({ limit: 10, viewportOnly: true })).toEqual([]);
  expect(collectPrioritized({ limit: 10 })).toHaveLength(1);
});

it("keeps unprocessed descendants of a translated block eligible across waves", () => {
  document.body.innerHTML = '<div data-lens="1">First sentence.<span data-lens-ui="tr">译文</span><p>Nested paragraph.</p></div>';
  expect(collectUnits().map(unit => unit.text)).toEqual(["Nested paragraph."]);
});

it("preserves an isolated pronoun and punctuation in formatted prose", () => {
  document.body.innerHTML = "<p>I <em>read</em> a <strong>book</strong>!</p>";
  expect(collectUnits().map(unit => unit.text)).toEqual(["I read a book!"]);
  document.body.innerHTML = "<p><em>Winter</em> <b>reading</b> and pro<em>gram</em>ming.</p>";
  expect(collectUnits().map(unit => unit.text)).toEqual(["Winter reading and programming."]);
});

it("honors translation opt-outs and explicit opt-ins, including hidden shadow hosts", () => {
  document.body.innerHTML = '<div translate="no"><p>Brand names</p><p translate="yes">Translate this sentence.</p></div>' +
    '<p class="notranslate">Private widget</p><p contenteditable="plaintext-only">My draft</p><div hidden id="host"></div>';
  document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = "<p>Hidden element.</p>";
  expect(collectUnits().map(unit => unit.text)).toEqual(["Translate this sentence."]);
});

it("does not skip an English sentence containing a Chinese name", () => {
  expect(shouldSkipTranslation("You can now install the new release of 星图 from the app store.", "简体中文")).toBe(false);
  expect(shouldSkipTranslation("关于 Chrome 内置翻译的常见问题", "简体中文")).toBe(true);
});

it("honors explicit line breaks between nested inline runs without breaking words", () => {
  document.body.innerHTML = "<p>Build<br>tools<span><br>and</span><strong> pro<em>gram</em><br></strong>again</p>";
  expect(collectUnits().map(unit => unit.text)).toEqual(["Build tools and program again"]);
});

it("does not read collapsed sections, inactive dialogs, SVG labels or content-visibility hidden children", () => {
  document.body.innerHTML = '<details><summary>Summary</summary><p>Private details.</p></details>' +
    '<dialog>Hidden form</dialog><svg><text>Chart text</text></svg>' +
    '<p style="content-visibility:hidden">Other draft.</p>';
  expect(collectUnits().map(unit => unit.text)).toEqual(["Summary"]);
  document.querySelector("details")!.open = true;
  expect(collectUnits().map(unit => unit.text)).toEqual(["Summary", "Private details."]);
});

it("visits each open component once when a notification includes a whole card and its children", () => {
  document.body.innerHTML = "<article>Outer text.<div></div></article>";
  const host = document.querySelector("div")!;
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = "<p>Nested text.</p>";
  const visit = vi.fn();
  const units = collectUnitsIn([root.querySelector("p")!, host, host.parentElement!, host], visit);
  expect(units.map(unit => unit.text)).toEqual(["Outer text.", "Nested text."]);
  expect(visit).toHaveBeenCalledTimes(1);
});
