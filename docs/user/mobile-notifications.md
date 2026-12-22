# Mobile notifications

Get push alerts, Live Activities, and home-screen widgets on iOS and Android when agents finish, fail, or need your approval or input.

## Prerequisites

- Sign in to **T3 Connect** on both your phone and host machine (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

## Ask for a notification during a run

In the personal fork, ask the agent to notify you at a milestone, for example “Let me know when the preview is ready, then keep running the tests.” The agent can use `send_notification` without pausing its work. Tap the alert to open the thread. Keep sensitive details out of the message because it can appear on your lock screen.

On iPhone builds connected to the fork’s push service, open **Settings → Notifications** and enable **Device Notifications**. Under **Alert me about**, tap **Use focused preset** to receive just these alerts:

- Messages an agent sends with `send_notification`.
- Questions that ask for your input in any thread.
- All alerts from pinned threads, including approvals, failures and completed tasks.

Change any category independently. Unpin a thread to apply the usual filters to it. **Quick replies and plans** includes proposed plans even when the quick reply window is zero. Your previous filters stay in effect until you change them.

On web and desktop, enable system or in-app notifications under **Settings → General → Notifications**. Choose **Only notifications sent by agents** to silence automatic alerts, or **Only when a thread needs you** to silence agent messages.

Alerts are live only. Snoozing a thread can silence alerts. While you are active in the desktop app, the iPhone stays quiet. Live Activities still update silently.

## Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open T3; marks unfinished work stale after 10 minutes).

## Notes

- On iPhone, opening a thread removes its notifications from Notification Center. Those of other threads stay.
- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.
