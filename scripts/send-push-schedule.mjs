// Scheduled push cron: runs on GitHub Actions, sends one FCM notification per time slot to a topic.
//
// Reads:  Firestore pushSchedule/config  { enabled: bool, json: string }  (written by the config dashboard)
//         json = { startAt: ISO time, everyMinutes: int, topic: "all", messages: [{ title, body, screen?, route?, image? }] }
// Writes: Firestore pushSchedule/state   { lastSlot, lastSentAt, lastError }
//
// Slot n goes out at startAt + n·everyMinutes and carries messages[n mod count], so the list repeats
// from message 1 after the last one. A run sends only the current slot (missed slots are skipped, never
// sent in a burst), and claims it in a transaction first, so overlapping or late runs can't send twice.
//
// Test mode: when json.testToken is set, every slot goes to that one device token instead of the topic.
//
// DRY_RUN=1: never sends to the topic (logs what it would send, writes nothing). Test-token sends
// still go out, so the schedule can be tried on one device while live users stay protected.
// Logs no message text or tokens (the repo may be public).

import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

const DRY_RUN = process.env.DRY_RUN === "1";

/** Slot due at `now`, or -1 before the start. Same math as the dashboard page (push-schedule.html). */
export function currentSlot(now, startAt, everyMinutes) {
  const start = Date.parse(startAt);
  const every = everyMinutes * 60_000;
  if (!(every > 0) || isNaN(start) || now < start) return -1;
  return Math.floor((now - start) / every);
}

/** An FCM registration token: long and contains ':', which a topic name never does. */
export const isDeviceToken = (t) => typeof t === "string" && t.length >= 100 && t.includes(":");

/** Where a plan sends: { token } in test mode, else { topic }. Throws on a bad test token, never falls back to the topic. */
export function targetOf(plan) {
  if (plan.testToken !== undefined && plan.testToken !== null && plan.testToken !== "") {
    if (!isDeviceToken(plan.testToken)) throw new Error("testToken is not a device token");
    return { token: plan.testToken };
  }
  return { topic: plan.topic || "all" };
}

/** FCM v1 message for one schedule entry; target is { topic } or { token }. */
export function buildMessage(target, m, slot) {
  const data = { source: "push_schedule", slot: String(slot) };
  if (m.screen) data.screen = m.screen;
  if (m.route) data.route = m.route;
  return {
    ...(typeof target === "string" ? { topic: target } : target),
    notification: { title: m.title || undefined, body: m.body || undefined, imageUrl: m.image || undefined },
    data,
    apns: { payload: { aps: { sound: "default", ...(m.image ? { "mutable-content": 1 } : {}) } } },
    android: { priority: "high", notification: { sound: "default" } },
  };
}

async function main() {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT ?? "null");
  if (!serviceAccount) throw new Error("FIREBASE_SERVICE_ACCOUNT secret is missing");
  const app = initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore(app);
  const configRef = db.doc("pushSchedule/config");
  const stateRef = db.doc("pushSchedule/state");
  const log = (o) => console.log(JSON.stringify({ dryRun: DRY_RUN, ...o }));

  const configSnap = await configRef.get();
  const config = configSnap.data();
  if (!config?.json) return log({ result: "no_plan" });
  const plan = JSON.parse(config.json);
  const count = plan.messages?.length ?? 0;
  const slot = currentSlot(Date.now(), plan.startAt, plan.everyMinutes);
  const target = targetOf(plan);
  const mode = target.token ? "test_device" : "topic";
  const dryTopic = DRY_RUN && mode === "topic";
  if (config.enabled !== true && !dryTopic) return log({ result: "paused", mode });
  if (!count) return log({ result: "no_messages" });
  if (slot < 0) return log({ result: "not_started", mode });
  const index = slot % count;

  if (dryTopic) {
    const last = (await stateRef.get()).data()?.lastSlot ?? -1;
    return log({ result: slot > last ? "would_send" : "already_sent", enabled: config.enabled === true, slot, message: index + 1, of: count, topic: plan.topic });
  }

  // Claim the slot; a second run for the same slot finds lastSlot >= slot and stops.
  const previous = await db.runTransaction(async (tx) => {
    const last = (await tx.get(stateRef)).data()?.lastSlot ?? -1;
    if (last >= slot) return null;
    // Re-check the switch inside the transaction, so a pause just before this run still wins.
    if ((await tx.get(configRef)).data()?.enabled !== true) return null;
    tx.set(stateRef, { lastSlot: slot, lastClaimedAt: new Date().toISOString() }, { merge: true });
    return { last };
  });
  if (!previous) return log({ result: "skipped", slot });

  try {
    await getMessaging(app).send(buildMessage(target, plan.messages[index], slot));
    await stateRef.set({ lastSentAt: new Date().toISOString(), lastError: null, lastTarget: mode }, { merge: true });
    log({ result: "sent", mode, slot, message: index + 1, of: count });
  } catch (e) {
    // Give the slot back so the next run retries it (only while it's still the current slot).
    await stateRef.set({ lastSlot: previous.last, lastError: String(e.message || e).slice(0, 300) }, { merge: true });
    log({ result: "failed", slot, error: e.code || "error" });
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
