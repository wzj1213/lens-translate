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
    const current = revision;
    pendingId = job.id;
    const response = await sendToRuntime<{ ok: boolean }>({ type: "CLAIM_IMAGE", key: slot, id: job.id });
    if (response?.ok && current === revision && pendingId === job.id) onImage(job.url);
  };
  const select = async () => {
    const current = ++revision;
    const tabId = explicitTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
    if (current !== revision || tabId == null) return;
    const key = "lensImage:" + tabId;
    if (key !== slot) {
      slot = key;
      pendingId = "";
      onTabChange();
    }
    const value = await chrome.storage.session.get(key);
    if (current === revision) void show(value[key]);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[slot]?.newValue) void show(changes[slot].newValue);
  });
  if (explicitTab == null) chrome.tabs.onActivated.addListener(() => { void select(); });
  void select();
}
