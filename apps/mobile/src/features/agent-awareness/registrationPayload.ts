import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import { DEFAULT_INBOX_QUICK_REPLY_MINUTES } from "@t3tools/contracts/settings";

import type { NotificationCategories, Preferences } from "../../persistence/mobile-preferences";
import { supportsAgentAwarenessPush } from "./capabilities";

export const focusedNotifications: NotificationCategories = {
  notifyOnAgentMessage: true,
  notifyOnInput: true,
  notifyOnPinned: true,
  notifyOnApproval: false,
  notifyOnCompletion: false,
  notifyOnFailure: false,
  quickReplies: false,
};

export function notificationCategories(preferences: Preferences): NotificationCategories {
  if (preferences.notificationCategories) return preferences.notificationCategories;
  // Preserve the previous filters until the device picks categories or applies the preset.
  const agentOnly = preferences.agentNotificationsOnly === true;
  const needsYou = !agentOnly && preferences.notificationsOnlyWhenNeeded === true;
  return {
    notifyOnAgentMessage: !needsYou,
    notifyOnInput: !agentOnly,
    notifyOnPinned: false,
    notifyOnApproval: !agentOnly,
    notifyOnCompletion: !agentOnly && !needsYou,
    notifyOnFailure: !agentOnly && !needsYou,
    quickReplies: needsYou,
  };
}

// Development builds use sandbox APNs; distribution builds use production APNs.
export function resolveApsEnvironment(appVariant: unknown): "sandbox" | "production" {
  return appVariant === "development" ? "sandbox" : "production";
}

export function makeRelayDeviceRegistrationRequest(
  input: {
    readonly deviceId: string;
    readonly label: string;
    readonly appVersion?: string;
    readonly bundleId?: string;
    readonly apsEnvironment?: "sandbox" | "production";
    readonly pushToken?: string;
    readonly pushToStartToken?: string;
    readonly notificationsEnabled: boolean;
    readonly preferences: Preferences;
    readonly liveActivityEnvironmentId?: EnvironmentId | null;
  } & (
    | {
        readonly platform?: "ios";
        readonly usesPushService?: boolean;
        readonly iosMajorVersion: number;
      }
    | {
        readonly platform: "android";
        readonly androidApiLevel: number;
        readonly notificationPermissionGranted: boolean;
      }
  ),
): RelayDeviceRegistrationRequest {
  const pushAvailable = supportsAgentAwarenessPush();
  const usesPushService = input.platform !== "android" && input.usesPushService === true;
  const { quickReplies, ...alerts } = usesPushService
    ? notificationCategories(input.preferences)
    : {
        ...resolveThreadAlertKinds(input.preferences.notificationsOnlyWhenNeeded === true),
        quickReplies: false,
      };
  const liveActivitiesEnabled =
    pushAvailable &&
    input.preferences.liveActivitiesEnabled !== false &&
    (input.platform !== "android" ||
      (input.notificationPermissionGranted && Boolean(input.pushToken)));
  return {
    deviceId: input.deviceId,
    label: input.label,
    platform: input.platform ?? "ios",
    ...(input.platform === "android"
      ? { androidApiLevel: input.androidApiLevel }
      : { iosMajorVersion: input.iosMajorVersion }),
    appVersion: input.appVersion,
    ...(input.bundleId ? { bundleId: input.bundleId } : {}),
    ...(input.apsEnvironment ? { apsEnvironment: input.apsEnvironment } : {}),
    ...(input.pushToken ? { pushToken: input.pushToken } : {}),
    ...(input.pushToStartToken ? { pushToStartToken: input.pushToStartToken } : {}),
    preferences: {
      liveActivitiesEnabled,
      ...(input.platform !== "android" && input.liveActivityEnvironmentId
        ? { liveActivityEnvironmentId: input.liveActivityEnvironmentId }
        : {}),
      notificationsEnabled: pushAvailable && input.notificationsEnabled,
      ...alerts,
      ...(quickReplies
        ? {
            needsYouQuickReplyMinutes:
              input.preferences.inboxQuickReplyMinutes ?? DEFAULT_INBOX_QUICK_REPLY_MINUTES,
          }
        : {}),
    },
  };
}
