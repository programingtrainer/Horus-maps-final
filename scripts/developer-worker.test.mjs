import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const { default: worker } = await import(moduleUrl);

test("developer plan catalog exposes all published tiers and enforceable limits", async () => {
  const response = await worker.fetch(
    new Request("https://horus.example/v1/developer/plans"),
    {}
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.currency, "USD");
  assert.equal(body.billingPeriod, "monthly");
  assert.deepEqual(body.plans.map(plan => plan.planId), [
    "free", "starter", "plus", "pro", "business", "enterprise"
  ]);
  assert.deepEqual(body.plans.map(plan => plan.requestLimit), [
    10000, 50000, 100000, 500000, 2000000, 10000000
  ]);
  assert.deepEqual(body.plans.map(plan => plan.projectLimit), [
    1, 2, 3, 10, 25, 100
  ]);
  assert.deepEqual(body.plans.map(plan => plan.apiKeyLimit), [
    3, 10, 20, 100, 500, 2000
  ]);
  assert.equal(body.plans[1].price, "$15 / month");
  assert.equal(body.plans[2].price, "$35 / month");
  assert.equal(body.plans[3].price, "$99 / month");
  assert.equal(body.plans[4].price, "$249 / month");
  assert.equal(body.plans[5].price, "Custom pricing");
});

test("developer account endpoints require an authenticated session", async () => {
  const response = await worker.fetch(
    new Request("https://horus.example/v1/developer/overview"),
    { HORUS_USERS: {} }
  );
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.ok, false);
});

test("developer API ping cannot be accessed as a user-session endpoint", async () => {
  const response = await worker.fetch(
    new Request("https://horus.example/v1/developer/ping"),
    { HORUS_USERS: {} }
  );
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.error, "مفتاح API غير صالح.");
});
