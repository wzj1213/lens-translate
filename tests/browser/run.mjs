import assert from "node:assert/strict";
import { options, popup } from "./settings.mjs";
import { captions, images, reader } from "./media.mjs";
import { launch } from "./fixtures.mjs";
import { privacy } from "./privacy.mjs";
import { components, contrast, dynamic, floating, longPage, navigation, recovery, writing } from "./reading.mjs";

const fixture = await launch();
try {
  for (const check of [
    longPage, recovery, dynamic, navigation, contrast, components, writing, floating,
    options, popup, privacy, captions, images, reader,
  ]) {
    await fixture.reset();
    console.log("Running", check.name);
    await check(fixture);
    assert.deepEqual(fixture.errors, [], "Uncaught browser errors");
    console.log("PASS", check.name);
  }
} finally { await fixture.close(); }
