import assert from "node:assert/strict";
import { launch } from "./fixtures.mjs";
import { dynamic, longPage, recovery, writing } from "./reading.mjs";

const fixture = await launch();
try {
  for (const check of [longPage, recovery, dynamic, writing]) {
    await fixture.reset();
    console.log("Running", check.name);
    await check(fixture);
    assert.deepEqual(fixture.errors, [], "Uncaught browser errors");
    console.log("PASS", check.name);
  }
} finally { await fixture.close(); }
