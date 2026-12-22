import { requireOptionalNativeModule } from "expo";
import { getMessages, msg } from "gt-react-native";
import { Platform } from "react-native";

import { resolvePushServiceConfig } from "../cloud/publicConfig";

interface NotificationActionsModule {
  readonly register: (titles: {
    readonly reply: string;
    readonly replyPlaceholder: string;
    readonly send: string;
    readonly snooze: string;
    readonly approve: string;
    readonly decline: string;
    readonly failed: string;
  }) => Promise<void>;
}

/**
 * Titles the buttons on push service notifications in the app's language. iOS keeps them, and
 * T3NotificationActions sends what they do without this app's JavaScript.
 */
export async function registerNotificationActions(): Promise<void> {
  if (Platform.OS !== "ios" || resolvePushServiceConfig() === null) return;
  const native = requireOptionalNativeModule<NotificationActionsModule>("T3NotificationActions");
  if (!native) return;
  const m = await getMessages();
  await native.register({
    reply: m(msg({ context: "button on a notification, answers the agent" })`Reply`),
    replyPlaceholder: m(msg("Message the agent")),
    send: m(msg({ context: "button, sends a message" })`Send`),
    snooze: m(msg("Snooze for 1 hour")),
    approve: m(msg({ context: "button on a notification, allows the agent's action" })`Approve`),
    decline: m(msg({ context: "button on a notification, refuses the agent's action" })`Decline`),
    failed: m(msg("Your answer was not sent")),
  });
}
