import ExpoModulesCore
import ExpoNotifications
import UIKit
import UserNotifications

/// Sends a notification button's action to the push service. iOS can launch the app in the
/// background for it and expo-notifications tells iOS it is done at once, so this neither waits
/// for JavaScript nor relies on that completion: it holds its own background time.
public final class T3NotificationActionsSubscriber: ExpoAppDelegateSubscriber, NotificationDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    NotificationCenterManager.shared.addDelegate(self)
    return true
  }

  public func didReceive(
    _ response: UNNotificationResponse, completionHandler: @escaping () -> Void
  ) -> Bool {
    guard let action = Self.action(response) else { return false }
    let t3 = response.notification.request.content.userInfo["t3"] as? [String: Any]
    let application = UIApplication.shared
    var task = UIBackgroundTaskIdentifier.invalid
    var finished = false
    // Runs on the main thread, from the request or from iOS when it takes back the background time.
    let finish = { (outcome: Outcome) in
      guard !finished else { return }
      finished = true
      let end = { DispatchQueue.main.async { application.endBackgroundTask(task) } }
      if outcome == .sent { return end() }
      Self.reportFailure(response, canRetry: outcome == .unreachable, completion: end)
    }
    task = application.beginBackgroundTask(withName: "T3 notification action") {
      finish(.unreachable)
    }
    Task { @MainActor in
      finish(await Self.send(actionId: t3?["actionId"] as? String, action: action))
    }
    return true
  }

  private enum Outcome { case sent, refused, unreachable }

  private static func action(_ response: UNNotificationResponse) -> [String: Any]? {
    switch response.actionIdentifier {
    case "t3.reply":
      let text = (response as? UNTextInputNotificationResponse)?.userText ?? ""
      return ["type": "reply", "text": text]
    case "t3.snooze": return ["type": "snooze"]
    case "t3.approve": return ["type": "approve"]
    case "t3.decline": return ["type": "decline"]
    case let identifier where identifier.hasPrefix("t3.choose."):
      guard let option = Int(identifier.dropFirst("t3.choose.".count)) else { return nil }
      return ["type": "choose", "option": option]
    default: return nil
    }
  }

  private static func send(actionId: String?, action: [String: Any]) async -> Outcome {
    let info = Bundle.main.infoDictionary
    guard let actionId,
      let base = info?["T3PushServiceURL"] as? String,
      let token = info?["T3PushServiceToken"] as? String,
      let url = URL(string: base)?.appendingPathComponent("v1/mobile/notification-actions"),
      let body = try? JSONSerialization.data(withJSONObject: ["actionId": actionId, "action": action])
    else { return .refused }
    // Two attempts have to end before iOS takes back its 30 seconds of background time.
    var request = URLRequest(url: url, timeoutInterval: 11)
    request.httpMethod = "POST"
    request.httpBody = body
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    // The service turns the same action into the same command, so a lost answer is safe to retry.
    for _ in 0..<2 {
      if let (_, response) = try? await URLSession.shared.data(for: request) {
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200: return .sent
        case 400..<500: return .refused
        default: return .unreachable
        }
      }
    }
    return .unreachable
  }

  /// iOS removed the notification when its button was pressed, so this gives it back with the
  /// text that was not sent, and its buttons when trying again can work.
  private static func reportFailure(
    _ response: UNNotificationResponse, canRetry: Bool, completion: @escaping () -> Void
  ) {
    let original = response.notification.request.content
    let content = UNMutableNotificationContent()
    content.title =
      UserDefaults.standard.string(forKey: T3NotificationActionsModule.failedTitleKey) ?? "Not sent"
    content.subtitle = original.title
    content.body = (response as? UNTextInputNotificationResponse)?.userText ?? original.body
    // expo-notifications reads a push's data from its body, but a local alert's from the top.
    let data = original.userInfo["body"] as? [AnyHashable: Any] ?? [:]
    content.userInfo = original.userInfo.merging(data) { own, _ in own }
    if canRetry { content.categoryIdentifier = original.categoryIdentifier }
    content.threadIdentifier = original.threadIdentifier
    content.sound = .default
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
    ) { _ in completion() }
  }
}
