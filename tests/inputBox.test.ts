import { afterEach, expect, it, vi } from "vitest";
import { translateFocusedInput, undoInput } from "@features/translate/content/inputBox";
import { translateText } from "@shared/translateText";
import { DEFAULT_SETTINGS } from "@shared/constants";

vi.mock("@shared/pageClient", () => ({ getPageSettings: async () => ({ ...DEFAULT_SETTINGS, writingLang: "French" }) }));
vi.mock("@shared/translateText", () => ({ translateText: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); document.body.replaceChildren(); });

function draft(value: string) {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus(); field.value = value;
  return field;
}

it("preserves edits made while an input translation is in flight", async () => {
  let finish!: (text: string) => void;
  vi.mocked(translateText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const field = draft("Original draft");
  const work = translateFocusedInput();
  field.value += " with edits";
  finish("ancienne traduction"); await work;
  expect(field.value).toBe("Original draft with edits");
  expect(undoInput()).toBe(false);
});

it("uses the independent writing target and restores the exact draft", async () => {
  const field = draft("  Hello there!  ");
  vi.mocked(translateText).mockResolvedValueOnce("Bonjour !");
  await translateFocusedInput();
  expect(translateText).toHaveBeenCalledWith("Hello there!", expect.objectContaining({ targetLang: "French" }));
  expect(field.value).toBe("Bonjour !");
  expect(undoInput()).toBe(true);
  expect(field.value).toBe("  Hello there!  ");
});

it("uses a one-shot language override without overwriting subsequent typing", async () => {
  const field = draft("/ja See you tomorrow");
  vi.mocked(translateText).mockResolvedValueOnce("また明日");
  await translateFocusedInput();
  expect(translateText).toHaveBeenCalledWith("See you tomorrow", expect.objectContaining({ targetLang: "ja" }));
  field.value += "!";
  expect(undoInput()).toBe(false);
});

it.each(["disabled", "readonly", 'autocomplete="one-time-code"', 'autocomplete="cc-number"', 'type="password"', 'aria-readonly="true"'])(
  "never translates an ineligible control (%s)", async attr => {
    document.body.innerHTML = "<input " + attr + " value='untouched'>";
    document.querySelector("input")!.focus();
    await translateFocusedInput();
    expect(translateText).not.toHaveBeenCalled();
  });

it("aborts early on typing even when the draft subsequently has its original value", async () => {
  let finish!: (value: string) => void;
  vi.mocked(translateText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const field = draft("Email text");
  const work = translateFocusedInput();
  await Promise.resolve();
  field.dispatchEvent(new Event("input"));
  expect(vi.mocked(translateText).mock.calls[0][1]?.signal?.aborted).toBe(true);
  finish("Stale translation"); await work;
  expect(field.value).toBe("Email text");
  expect(undoInput()).toBe(false);
});

it("lets undo cancel a pending translation and ignores its result", async () => {
  let finish!: (value: string) => void;
  vi.mocked(translateText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const field = draft("Never overwrite this.");
  const work = translateFocusedInput();
  await Promise.resolve();
  expect(undoInput()).toBe(true);
  finish("Late result"); await work;
  expect(field.value).toBe("Never overwrite this.");
});

it("does not replace a control after focus moves or the editor becomes readonly", async () => {
  const field = draft("Original");
  vi.mocked(translateText).mockImplementationOnce(async () => { field.readOnly = true; return "new value"; });
  await translateFocusedInput();
  expect(field.value).toBe("Original");
  field.readOnly = false;
  vi.mocked(translateText).mockImplementationOnce(async () => { draft("Other control"); return "new value"; });
  await translateFocusedInput();
  expect(field.value).toBe("Original");
});

it("restores the selected range and notifies controlled fields", async () => {
  const field = draft("A draft.");
  field.setSelectionRange(2, 5);
  const handler = vi.fn();
  field.addEventListener("input", handler);
  vi.mocked(translateText).mockResolvedValueOnce("Un brouillon.");
  await translateFocusedInput();
  expect(undoInput()).toBe(true);
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
  expect(handler).toHaveBeenCalledTimes(2);
});

it("does not undo an unrelated draft supplied by the website", async () => {
  const field = draft("Before submit");
  field.addEventListener("input", () => { field.value = "New message"; }, { once: true });
  vi.mocked(translateText).mockResolvedValueOnce("Avant envoi");
  await translateFocusedInput();
  expect(undoInput()).toBe(false);
  expect(field.value).toBe("New message");
});
