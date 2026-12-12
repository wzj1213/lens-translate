import { t } from "@shared/i18n";
import { SETTINGS_KEY } from "@shared/constants";
import { setSelectionModeFor } from "@shared/selectionRules";
import { editSettings, normalizeSettings } from "@shared/settings";
import { normalizeHost, removeSiteRule, upsertSiteRule } from "@shared/siteRules";
import type { SelectionToolbarMode, Settings, SiteRuleMode } from "@shared/types";

type Sites = Pick<Settings, "siteRules" | "selectionToolbarRules">;
type Kind = "auto" | "toolbar";
type Status = (message: string, tone: "success" | "error") => void;

export function setupSites(settings: Sites, setStatus: Status): (next: Sites) => void {
  let current = settings;
  const search = document.getElementById("siteFilter") as HTMLInputElement;
  const input = document.getElementById("ruleHost") as HTMLInputElement;
  const mode = document.getElementById("ruleMode") as HTMLSelectElement;
  const hostList = document.getElementById("siteRules")!;
  const toolbarList = document.getElementById("toolbarRules")!;
  const autoOptions = [["auto", t("ruleAuto")], ["always", t("ruleAlways")], ["never", t("ruleNever")]];
  const toolbarOptions = [["manual", t("selectionToolbarManual")], ["off", t("selectionToolbarOff")]];

  function row(kind: Kind, address: string, value: string): HTMLElement {
    const container = document.createElement("div");
    container.className = "site-rule";
    const label = document.createElement("span");
    label.className = "host";
    label.textContent = address;
    const select = document.createElement("select");
    const section = t(kind === "auto" ? "sectionSites" : "sectionToolbar");
    select.setAttribute("aria-label", section + " · " + address);
    for (const [key, title] of kind === "auto" ? autoOptions : toolbarOptions) {
      select.append(new Option(title, key, false, key === value));
    }
    select.addEventListener("change", () => void change(kind, address, select.value));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn secondary small";
    remove.textContent = t("ruleRemove");
    remove.setAttribute("aria-label", t("ruleRemove") + " · " + section + " · " + address);
    remove.addEventListener("click", () => void change(kind, address, null));
    container.append(label, select, remove);
    return container;
  }

  function render(next = current): void {
    current = next;
    const query = search.value.trim().toLowerCase();
    const host = normalizeHost(query);
    const match = (address: string) => address.includes(query) || (host && address.includes(host));
    hostList.replaceChildren();
    toolbarList.replaceChildren();
    for (const rule of next.siteRules) {
      if (match(rule.host)) hostList.append(row("auto", rule.host, rule.mode));
    }
    for (const rule of next.selectionToolbarRules) {
      if (match(rule.origin) && rule.mode !== "auto") toolbarList.append(row("toolbar", rule.origin, rule.mode));
    }
    for (const list of [hostList, toolbarList]) {
      if (list.childElementCount) continue;
      const empty = document.createElement("p");
      empty.className = "site-empty";
      empty.textContent = t(query ? "sitesNotFound" : list === hostList ? "sitesEmpty" : "toolbarEmpty");
      list.append(empty);
    }
  }

  async function change(kind: Kind, address: string, value: string | null, added?: string): Promise<void> {
    try {
      const updated = await editSettings(latest => {
        if (kind === "toolbar") {
          const mode = (value || "auto") as SelectionToolbarMode;
          return { selectionToolbarRules: setSelectionModeFor(latest, address, mode) };
        }
        return { siteRules: value
          ? upsertSiteRule(latest.siteRules, address, value as SiteRuleMode)
          : removeSiteRule(latest.siteRules, address) };
      });
      if (added && input.value === added) {
        input.value = "";
        search.value = "";
        input.focus();
      }
      render(updated);
      setStatus(t("ruleSaved"), "success");
    } catch (error) {
      render();
      setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
    }
  }

  function add(): void {
    const host = normalizeHost(input.value);
    if (!host) {
      input.setAttribute("aria-invalid", "true");
      setStatus(t("siteInvalid"), "error");
      input.focus();
      return;
    }
    void change("auto", host, mode.value, input.value);
  }

  document.getElementById("addRule")!.addEventListener("click", add);
  input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  search.addEventListener("input", () => render());
  for (const el of [input, search]) {
    el.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      if (el === input) add();
    });
  }
  // Reflect changes made in a popup or another tab without reloading the form.
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[SETTINGS_KEY]) render(normalizeSettings(changes[SETTINGS_KEY].newValue));
  });
  render();
  return render;
}
