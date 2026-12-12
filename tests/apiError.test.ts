import { expect, it } from "vitest";
import { embeddedFailure, pageFailure, toApiError } from "@features/translate/background/apiError";

it("keeps provider diagnostics out of the document and provides status-specific recovery", async () => {
  const endpoint = "https://service.test?secret=our-secret";
  const reason = await toApiError(Response.json({ error: { message: "Account jane@test.org, our-secret, key123" } },
    { status: 401 }), endpoint, "key123");
  expect(reason.message).toBe("HTTP 401 — Account jane@test.org, [redacted], [redacted]");
  expect(pageFailure(reason)).toBe("HTTP 401 — errAuth");
  expect(pageFailure(embeddedFailure("billing_error", "account balance 0", ""))).toBe("HTTP 402 — errBalance");
  expect(pageFailure(new TypeError("Failed to fetch private.test"))).toBe("errNetwork");
  expect(pageFailure(new Error("User jane@test.org"))).toBe("errServer");
  expect(pageFailure(new Error("errTimeout"))).toBe("errTimeout");
});

it("bounds diagnostics and removes URL tokens and partial keys before clipping", async () => {
  const endpoint = "https://service.test?api_key=test%2Fsecret";
  const detail = await toApiError(new Response("URL test%2Fsecret and test/secret and " + "a".repeat(190) +
    " something-secret-abcd-service-secret" + "b".repeat(300), { status: 400 }), endpoint, "something-secret-abcd-service-secret");
  expect(detail.message).not.toMatch(/secret|something|test|abcd/);
  expect(detail.message.length).toBeLessThan(260);
  for (const input of ["a".repeat(33000), "<html>private error</html>"]) {
    expect((await toApiError(new Response(input, { status: 400 }), endpoint)).message).toBe("HTTP 400");
  }
});
