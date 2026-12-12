import { afterEach, expect, it, vi } from "vitest";
import { watchImages } from "../src/reader/imageQueue";

afterEach(() => vi.unstubAllGlobals());

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function panel() {
  let activate!: (info: { tabId: number; windowId: number }) => void;
  let change!: (entries: object, area: string) => void;
  const query = vi.fn(async () => [{ id: 11, windowId: 1 }]);
  const get = vi.fn().mockResolvedValue({});
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", {
    tabs: { query, onActivated: { addListener: (fn: typeof activate) => { activate = fn; } } },
    storage: { session: { get }, onChanged: { addListener: (fn: typeof change) => { change = fn; } } },
    runtime: { sendMessage: send },
  });
  const reset = vi.fn(), open = vi.fn();
  return {
    query, get, send, reset, open,
    start: (tab?: number) => watchImages(tab, reset, open),
    change: (tabId: number, id: string) => change({ ["lensImage:" + tabId]: { newValue: { id, url: id + ".png" } } }, "session"),
    activate: (tabId: number, windowId = 1) => activate({ tabId, windowId }),
  };
}

it("keeps the current claim alive when another window activates a tab", async () => {
  const p = panel();
  let confirm!: () => void;
  p.send.mockImplementationOnce(() => new Promise(resolve => { confirm = () => resolve({ ok: true }); }));
  p.start();
  await tick();
  p.change(11, "first");
  p.activate(22, 2);
  p.activate(11);
  await tick();
  confirm();
  await tick();
  expect(p.open).toHaveBeenCalledWith("first.png");
  expect(p.reset).toHaveBeenCalledOnce();
});

it("ignores a stale initial read after the menu publishes a newer image", async () => {
  const p = panel();
  let finish!: () => void;
  p.get.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ "lensImage:11": { id: "stale", url: "stale.png" } });
  }));
  p.start(11);
  p.change(11, "latest");
  finish();
  await tick();
  expect(p.query).not.toHaveBeenCalled();
  expect(p.send).toHaveBeenCalledOnce();
  expect(p.open.mock.calls).toEqual([["latest.png"]]);
});

it("never opens the old tab's image in the new tab, even after a delayed claim", async () => {
  const p = panel();
  let finish!: () => void;
  p.send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true }); }));
  p.start();
  await tick();
  p.change(11, "old");
  p.activate(22);
  p.change(11, "ignored");
  p.change(22, "next");
  finish();
  await tick();
  expect(p.open.mock.calls).toEqual([["next.png"]]);
  expect(p.reset).toHaveBeenCalledTimes(2);
});

it("keeps the most recent activation when the initial tab lookup arrives late", async () => {
  const p = panel();
  let finish!: () => void;
  p.query.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve([{ id: 10, windowId: 1 }]);
  }));
  p.start();
  p.activate(11);
  await tick();
  finish();
  await tick();
  p.change(11, "latest");
  await tick();
  expect(p.open.mock.calls).toEqual([["latest.png"]]);
  expect(p.reset).toHaveBeenCalledOnce();
});
