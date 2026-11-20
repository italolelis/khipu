import assert from "node:assert/strict";
import { test } from "node:test";
import { hiddenAccountTabs } from "@/components/account/security-applies";

/* A tab that cannot open should not show (khipu-private#413 follow-up, khipu-private#415). The Security
   route redirects to Profile where Khipu does not hold the credentials, so the
   strip must not offer it there: a tab that bounces is a link that looks broken. */

test("the Security tab shows only where Khipu holds the credentials", () => {
  assert.deepEqual(hiddenAccountTabs({ mode: "auth0" }), []);
  assert.deepEqual(hiddenAccountTabs({ mode: "single-user" }), ["security"]);
  assert.deepEqual(
    hiddenAccountTabs({ mode: "oidc" }),
    ["security"],
  );
});
