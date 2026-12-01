import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const { default: worker } = await import(moduleUrl);

test("developer plan catalog exposes only the published FREE and PLUS tiers", async () => {
  const response = await worker.fetch(
    new Request("https://horus.example/v1/developer/plans"),
    {}
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.plans.map(plan => plan.planId), ["free", "plus"]);
  assert.equal(body.plans[0].requestLimit, 10000);
  assert.equal(body.plans[0].projectLimit, 1);
  assert.equal(body.plans[1].price, "$35 / month");
  assert.equal(body.plans[1].requestLimit, 100000);
  assert.equal(body.plans[1].projectLimit, 3);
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
