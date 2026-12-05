# Scheduled push cron

GitHub Actions job that sends one Firebase Cloud Messaging (FCM) notification every N minutes to a
topic, in list order, and starts again from message 1 after the last one. Runs in the cloud, so it
keeps sending whether or not the Mac running the config dashboard is on.

The plan is edited in the config dashboard: **Notifications → Scheduled push**. It's saved in Firestore:

| Document | Written by | Fields |
|---|---|---|
| `pushSchedule/config` | dashboard | `enabled` (the on/off switch), `json` = `{ startAt, everyMinutes, topic, messages: [{ title, body, screen?, route?, image? }] }` |
| `pushSchedule/state` | this job | `lastSlot`, `lastSentAt`, `lastError` |

## What each run does

1. Reads `pushSchedule/config`. Stops when `enabled` is not `true`.
2. Works out the current slot: `floor((now − startAt) / everyMinutes)`. The message is `messages[slot mod count]`.
   Example: 360 messages every 20 min = 72 a day = a 5-day cycle, then message 1 again.
3. Claims the slot in a Firestore transaction (`lastSlot`). If another run already sent it, it stops.
   Missed slots are skipped, never sent in a burst.
4. Sends the notification to the topic (the app subscribes every device to `all`). The
   `screen` / `route` fields go in the data payload and open that screen on tap.
5. On a send error it gives the slot back, so the next run retries it.

The log prints only the result and slot numbers, for example `{"result":"sent","slot":41,"message":42,"of":360}`.

## Timing

GitHub's schedule runs about every 5 minutes, but runs are often late by several minutes and sometimes
skipped. For on-time sends, add a cron-job.org job every 5 minutes that calls the workflow's dispatch API:

- URL: `https://api.github.com/repos/<owner>/push-schedule-cron/actions/workflows/push-schedule.yml/dispatches`
- Method `POST`, body `{"ref":"main"}`
- Headers: `Authorization: Bearer <fine-grained token with Actions: read and write on this repo only>`,
  `Accept: application/vnd.github+json`

Each run only sends when a new slot has started, so extra runs are harmless.

## Setup

1. **Firestore.** Firebase console → Build → Firestore Database → Create database (production mode).
2. **Secret.** Firebase console → Project settings → Service accounts → Generate new private key.
   In this repo: Settings → Secrets and variables → Actions → New repository secret,
   name `FIREBASE_SERVICE_ACCOUNT`, value = the whole JSON file. Delete the downloaded file afterwards.
3. **Dry run first.** Settings → Secrets and variables → Actions → Variables → add `DRY_RUN` = `1`.
   Actions → Scheduled push → Run workflow. The log shows `would_send` with the slot and message number
   and nothing is sent. Delete the variable when you want real sends.
4. **Start.** In the dashboard, save the plan, then press **Start sending**. **Pause sending** stops it
   on the next run.

## Test

`npm test` checks the slot math and the message shape (no network).

`DRY_RUN=1 FIREBASE_SERVICE_ACCOUNT="$(cat key.json)" node scripts/send-push-schedule.mjs` reads the
live plan and prints what it would send. It never writes or sends.

## Test on one device

Paste a device's FCM token (the app logs `[FCM] token: …`) into **Test device token** in the dashboard,
save, and press **Start sending**. Every slot then goes only to that device; `DRY_RUN=1` still blocks
any send to the topic. The dashboard won't let you clear the token while sending is on.

`node scripts/send-test.mjs <fcm-token> [message-number]` sends one message to one device right away.
