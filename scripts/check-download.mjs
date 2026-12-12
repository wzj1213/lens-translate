import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { unzipSync } from "fflate";

// Run before building. A fresh build would overwrite the archive that readers download.
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const path = "downloads/lens-translate-" + version + ".zip";
const bytes = await readFile(path);
const sha = createHash("sha256").update(bytes).digest("hex");
const files = unzipSync(bytes, { filter: file => file.name === "manifest.json" });
const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
assert.equal(manifest.version, version, "The downloadable extension has a different version");

for (const guide of ["README.md", "README.en.md"]) {
  const text = await readFile(guide, "utf8");
  const download = "https://raw.githubusercontent.com/wzj1213/lens-translate/main/" + path;
  assert.ok(text.includes("](" + download + ")"), guide + " has an outdated download link");
  assert.ok(text.includes(sha), guide + " is missing the current SHA-256");
  const links = [...text.matchAll(/\]\(([^)\s]+)\)|<img\b[^>]*\bsrc="([^"]+)"/g)];
  for (const [, markdown, html] of links) {
    const url = markdown || html;
    if (/^(?:https?:|#)/.test(url)) continue;
    const target = resolve(decodeURIComponent(url.split(/[?#]/)[0]));
    assert.ok(target.startsWith(process.cwd() + sep), "Invalid local link in " + guide);
    const asset = await stat(target);
    assert.ok(asset.isFile() && asset.size > 0, guide + " links to an empty file at " + url);
  }
  console.log("Checked", guide, "and local assets");
}
console.log("Download", path, "SHA-256", sha);
