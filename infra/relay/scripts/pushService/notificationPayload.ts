import { truncateText } from "../../src/agentActivity/agentActivityPayloads.ts";
import type { ApnsNotificationPayload } from "../../src/agentActivity/apnsDeliveryJobs.ts";
import type { NotificationContent } from "./notificationContent.ts";

const MAX_PAYLOAD_BYTES = 4096;
const MIN_BODY_LENGTH = 40;
const MAX_SUBTITLE_LENGTH = 100;

const categoryOf = (target: NonNullable<NotificationContent["target"]>) => {
  if (target.type === "approval") return "t3.approval";
  return target.type === "question" && target.choices.length > 0 ? "t3.choice" : "t3.reply";
};

/**
 * The APNs payload of the fork's iOS app. Its service extension reads `t3`: the images to fetch
 * from this service, the choice buttons, and the action id the buttons send back.
 * The category names match apps/mobile's notificationActions.ts and T3NotificationService.
 */
export function richNotificationPayload(input: {
  readonly notification: ApnsNotificationPayload;
  readonly projectTitle: string | null;
  readonly content: NotificationContent;
  readonly timeSensitive: boolean;
  readonly actionId: string | null;
  readonly imageId: string | null;
  readonly iconId: string | null;
}) {
  const { notification, content } = input;
  const build = (body: string, target: NotificationContent["target"]) => ({
    aps: {
      alert: {
        title: notification.title,
        ...(input.projectTitle
          ? { subtitle: truncateText(input.projectTitle, MAX_SUBTITLE_LENGTH) }
          : {}),
        body,
      },
      sound: "default",
      ...(input.timeSensitive ? { "interruption-level": "time-sensitive" as const } : {}),
      "thread-id": `${notification.environmentId}/${notification.threadId}`,
      "mutable-content": 1,
      ...(target ? { category: categoryOf(target) } : {}),
    },
    // Expo iOS exposes userInfo.body as notification.content.data for remote pushes.
    body: {
      environmentId: notification.environmentId,
      threadId: notification.threadId,
      deepLink: notification.deepLink,
    },
    t3: {
      ...(target ? { actionId: input.actionId } : {}),
      ...(target?.type === "question" && target.choices.length > 0
        ? { choices: content.choiceLabels, allowsReply: target.allowsReply }
        : {}),
      ...(input.imageId ? { imageId: input.imageId } : {}),
      ...(input.iconId ? { iconId: input.iconId } : {}),
    },
  });
  let length = content.body.length;
  let payload = build(content.body, input.actionId === null ? null : content.target);
  while (
    length > MIN_BODY_LENGTH &&
    new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_PAYLOAD_BYTES
  ) {
    length = Math.floor(length * 0.8);
    // Nothing is answered or approved from a text that lost its end.
    payload = build(
      truncateText(content.body, length),
      input.actionId !== null && content.target?.type === "thread" ? content.target : null,
    );
  }
  return payload;
}
