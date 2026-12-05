// Test one schedule message on ONE device: sends to an FCM registration token, never to a topic.
//
//   FIREBASE_SERVICE_ACCOUNT="$(cat key.json)" node scripts/send-test.mjs <fcm-token> [message-number]
//
// Without message-number it sends the message the cron would send right now. Reads the plan from
// Firestore pushSchedule/config; writes nothing, ignores the on/off switch and DRY_RUN.

import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { buildMessage, currentSlot } from "./send-push-schedule.mjs";

const [token, number] = process.argv.slice(2);
// FCM tokens are long and contain ':'; a topic name can't, so this can never reach a topic.
if (!token || token.length < 100 || !token.includes(":")) throw new Error("Pass the device's FCM registration token (from the app log: [FCM] token: ...)");

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT ?? "null");
if (!serviceAccount) throw new Error("FIREBASE_SERVICE_ACCOUNT is missing");
const app = initializeApp({ credential: cert(serviceAccount) });

const plan = JSON.parse((await getFirestore(app).doc("pushSchedule/config").get()).data()?.json ?? "null");
if (!plan?.messages?.length) throw new Error("No saved plan with messages");
const slot = Math.max(0, currentSlot(Date.now(), plan.startAt, plan.everyMinutes));
const index = number ? Number(number) - 1 : slot % plan.messages.length;
if (!plan.messages[index]) throw new Error(`No message #${index + 1} (plan has ${plan.messages.length})`);

const { topic, ...rest } = buildMessage({ token }, plan.messages[index], slot);
const message = { ...rest, token };
if ("topic" in message) throw new Error("refusing: message has a topic");
await getMessaging(app).send(message);
console.log(JSON.stringify({ result: "sent_to_one_device", message: index + 1, of: plan.messages.length }));
