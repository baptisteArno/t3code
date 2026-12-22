import ExpoModulesCore
import UserNotifications

struct T3NotificationActionTitles: Record {
  @Field var reply = ""
  @Field var replyPlaceholder = ""
  @Field var send = ""
  @Field var snooze = ""
  @Field var approve = ""
  @Field var decline = ""
  @Field var failed = ""
}

public final class T3NotificationActionsModule: Module {
  static let failedTitleKey = "t3.notificationActionFailed"

  public func definition() -> ModuleDefinition {
    Name("T3NotificationActions")

    // T3NotificationService adds a category per question, so this keeps the ones it did not write.
    AsyncFunction("register") { (titles: T3NotificationActionTitles) in
      UserDefaults.standard.set(titles.failed, forKey: Self.failedTitleKey)
      let center = UNUserNotificationCenter.current()
      let ours = Self.categories(titles)
      let identifiers = Set(ours.map(\.identifier))
      let others = await center.notificationCategories().filter {
        !identifiers.contains($0.identifier)
      }
      center.setNotificationCategories(others.union(ours))
    }
  }

  // Every action drives an agent on the user's machine, so none runs from a locked phone.
  private static func categories(_ titles: T3NotificationActionTitles) -> Set<UNNotificationCategory> {
    let reply = UNTextInputNotificationAction(
      identifier: "t3.reply",
      title: titles.reply,
      options: .authenticationRequired,
      icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
      textInputButtonTitle: titles.send,
      textInputPlaceholder: titles.replyPlaceholder
    )
    let snooze = UNNotificationAction(
      identifier: "t3.snooze",
      title: titles.snooze,
      options: .authenticationRequired,
      icon: UNNotificationActionIcon(systemImageName: "moon.zzz")
    )
    let approve = UNNotificationAction(
      identifier: "t3.approve",
      title: titles.approve,
      options: .authenticationRequired,
      icon: UNNotificationActionIcon(systemImageName: "checkmark")
    )
    let decline = UNNotificationAction(
      identifier: "t3.decline",
      title: titles.decline,
      options: [.authenticationRequired, .destructive],
      icon: UNNotificationActionIcon(systemImageName: "xmark")
    )
    return [
      UNNotificationCategory(
        identifier: "t3.reply", actions: [reply, snooze], intentIdentifiers: []),
      UNNotificationCategory(
        identifier: "t3.approval", actions: [approve, decline], intentIdentifiers: []),
    ]
  }
}
