import { sendToRuntime } from "@shared/messaging";

interface ImageJob { id: string; url: string }

/** Claim each right-click job once, even if both the side panel and a fallback tab are open. */
export function watchImages(
  explicitTab: number | undefined,
  onTabChange: () => void,
  onImage: (url: string) => void,
): void {
  let slot = "";
  let revision = 0;
  let pendingId = "";

  const show = async (job?: ImageJob) => {
    if (!job?.id || job.id === pendingId) return;
    const current = ++revision;
    pendingId = job.id;
    try {
      const response = await sendToRuntime<{ ok: boolean }>({ type: "CLAIM_IMAGE", key: slot, id: job.id });
      if (response?.ok && current === revision) onImage(job.url);
    } catch {
      if (current === revision) pendingId = "";
    }
  };

  const select = async (tabId: number) => {
    const key = "lensImage:" + tabId;
    if (key === slot) return;
    const current = ++revision;
    slot = key;
    pendingId = "";
    onTabChange();
    const value = await chrome.storage.session.get(key).catch(() => null);
    // A newer storage event may have arrived while this snapshot was loading.
    if (current === revision) void show(value?.[key]);
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[slot]?.newValue) void show(changes[slot].newValue);
  });
  if (explicitTab != null) { void select(explicitTab); return; }

  let windowId: number | undefined;
  let query = 0;
  const locate = async () => {
    const current = ++query;
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    const tab = tabs[0];
    if (current !== query || tab?.id == null) return;
    windowId = tab.windowId;
    void select(tab.id);
  };
  chrome.tabs.onActivated.addListener(info => {
    if (windowId == null) void locate();
    else if (windowId === info.windowId) void select(info.tabId);
  });
  void locate();
}
