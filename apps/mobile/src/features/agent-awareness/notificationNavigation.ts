import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { setAndroidThreadOnScreen } from "./androidNotifications";
import { foregroundNotificationBehavior } from "./foregroundNotificationBehavior";
import {
  extractAgentNotificationDeepLink,
  routeAgentNotificationResponseOnce,
  threadDeepLinkOnScreen,
} from "./notificationPayload";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

let deepLinkOnScreen: string | null = null;

/** Called with the workspace pathname on every root navigation state change. */
export function setAgentNotificationPathname(pathname: string): void {
  const previous = deepLinkOnScreen;
  deepLinkOnScreen = threadDeepLinkOnScreen(pathname);
  setAndroidThreadOnScreen(deepLinkOnScreen);
  if (deepLinkOnScreen !== previous) void dismissNotificationsOfThreadOnScreen();
}

async function dismissNotificationsOfThreadOnScreen(): Promise<void> {
  const opened = deepLinkOnScreen;
  // iOS can launch the app in the background, where a restored thread has not been seen.
  if (Platform.OS !== "ios" || opened === null || AppState.currentState !== "active") return;
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      presented
        .filter((notification) => extractAgentNotificationDeepLink({ notification }) === opened)
        .map(({ request }) => Notifications.dismissNotificationAsync(request.identifier)),
    );
  } catch (error) {
    console.warn("[notifications] failed to dismiss the opened thread's notifications", error);
  }
}

/**
 * App-lifetime notification routing: foreground presentation suppresses the
 * thread already on screen, returning to it dismisses what arrived meanwhile,
 * and taps (including the cold-start tap) open the notification's deep link
 * through `navigate`.
 */
export function installAgentNotificationNavigation(navigate: (href: string) => void): () => void {
  let disposed = false;
  const handledResponseIds = new Set<string>();
  Notifications.setNotificationHandler({
    handleNotification: (notification) =>
      Promise.resolve(foregroundNotificationBehavior(notification, deepLinkOnScreen)),
  });

  const handleResponse = (response: Notifications.NotificationResponse): void => {
    routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate });
  };
  const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") void dismissNotificationsOfThreadOnScreen();
  });
  void consumeLastAgentNotificationResponse({
    getLastResponse: () => Notifications.getLastNotificationResponseAsync(),
    clearLastResponse: async () => {
      await Notifications.clearLastNotificationResponseAsync();
      if (disposed) return;
      // Wait for root navigation readiness so Android's ReactContext has an attached currentActivity.
      whenRootNavigationReady(() => {
        if (disposed) return;
        void consumeAndroidLaunchIntent("notification").catch((error: unknown) => {
          console.warn("[notifications] failed to consume launch notification intent", error);
        });
      });
    },
    handleResponse,
  });

  return () => {
    disposed = true;
    subscription.remove();
    appStateSubscription.remove();
    Notifications.setNotificationHandler(null);
  };
}
