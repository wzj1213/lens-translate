import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { relative } from "node:path";
import { unzipSync } from "fflate";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const path = "downloads/lens-translate-" + pkg.version + ".zip";
const zip = await readFile(path);
const files = unzipSync(zip);

const bytes = name => {
  assert.ok(files[name]?.length, "Missing or empty package asset " + name);
  return files[name];
};
const read = name => new TextDecoder("utf-8", { fatal: true }).decode(bytes(name));
const manifest = JSON.parse(read("manifest.json"));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.background.type, "module");
assert.match(manifest.content_security_policy.extension_pages, /script-src 'self'/);
for (const path of [
  "LICENSE", "THIRD_PARTY_NOTICES.md", manifest.background.service_worker,
  ...manifest.content_scripts.flatMap(entry => entry.js), ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon), "_locales/" + manifest.default_locale + "/messages.json",
  "_locales/zh_CN/messages.json", "vendor/pdf/pdf.mjs", "vendor/pdf/pdf.worker.mjs", "vendor/pdf/LICENSE",
  "vendor/pdf/wasm/openjpeg.wasm", "vendor/ocr/LICENSE-core", "vendor/ocr/LICENSE-tesseract.md",
  "vendor/ocr/worker.min.js", "vendor/ocr/tesseract-core-lstm.wasm.js",
  ...["eng", "chi_sim", "jpn"].map(lang => "vendor/ocr/" + lang + ".traineddata.gz"),
]) bytes(path);
for (const page of [manifest.action.default_popup, manifest.options_page, manifest.side_panel.default_path, "reader.html"]) {
  for (const [, resource] of read(page).matchAll(/<(?:script|link|img)\b[^>]*\s(?:src|href)="([^"]+)"/g)) {
    bytes(resource);
  }
}

const disk = (await readdir("dist", { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile())
  .map(file => relative("dist", file.parentPath + "/" + file.name).replaceAll("\\", "/"));
assert.deepEqual(Object.keys(files).sort(), disk.sort(), "The ZIP and production build have different files");
for (const name of disk) {
  assert.doesNotMatch(name, /(^|\/)\.|\\|\.map$|\.pem$|\.key$|lens-settings\.json|node_modules|quickjs/i);
  assert.ok((await readFile("dist/" + name)).equals(bytes(name)), name + " differs from dist/");
}
console.log("Checked", disk.length, "files in", path);
console.log("SHA-256", createHash("sha256").update(zip).digest("hex"));
