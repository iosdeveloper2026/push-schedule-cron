// node scripts/test.mjs — checks the slot math and message shape. No network.
import assert from "node:assert/strict";
import { currentSlot, buildMessage, targetOf } from "./send-push-schedule.mjs";

const start = "2026-12-06T09:00:00.000Z";
const t = (iso) => Date.parse(iso);
assert.equal(currentSlot(t("2026-12-06T08:59:59Z"), start, 20), -1);
assert.equal(currentSlot(t("2026-12-06T09:00:00Z"), start, 20), 0);
assert.equal(currentSlot(t("2026-12-06T09:19:59Z"), start, 20), 0);
assert.equal(currentSlot(t("2026-12-06T09:20:00Z"), start, 20), 1);
// 5 days × 72 slots: slot 360 is the first slot of day 6 and wraps to message 1 with 360 messages
const s = currentSlot(t("2026-12-11T09:00:00Z"), start, 20);
assert.equal(s, 360);
assert.equal(s % 360, 0);
assert.equal(currentSlot(Date.now(), "nonsense", 20), -1);

const m = buildMessage("all", { title: "Hi", body: "There", screen: "home" }, 7);
assert.deepEqual(m.data, { source: "push_schedule", slot: "7", screen: "home" });
assert.equal(m.topic, "all");
assert.equal(m.apns.payload.aps["mutable-content"], undefined);
assert.equal(buildMessage("all", { title: "a", image: "https://x/y.jpg" }, 0).apns.payload.aps["mutable-content"], 1);
// test mode: a token target never carries a topic, and a bad token throws instead of falling back to the topic
const tok = "a".repeat(30) + ":" + "b".repeat(110);
assert.deepEqual(targetOf({ topic: "all" }), { topic: "all" });
assert.deepEqual(targetOf({ topic: "all", testToken: "" }), { topic: "all" });
assert.deepEqual(targetOf({ topic: "all", testToken: tok }), { token: tok });
assert.throws(() => targetOf({ topic: "all", testToken: "all" }));
const tm = buildMessage(targetOf({ topic: "all", testToken: tok }), { title: "t" }, 1);
assert.equal(tm.token, tok);
assert.equal("topic" in tm, false);
console.log("ok");
