import Intents
import UIKit
import UserNotifications

/// Completes a push before iOS shows it: the agent's image, the project's icon as the sender and
/// one button per answer. Whatever the push service cannot provide in time is left out.
final class T3NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var deliver: ((UNNotificationContent) -> Void)?
  private var content = UNMutableNotificationContent()
  private var work: Task<Void, Never>?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
      let t3 = content.userInfo["t3"] as? [String: Any]
    else {
      contentHandler(request.content)
      return
    }
    deliver = contentHandler
    self.content = content
    work = Task { @MainActor in
      async let image = Self.fetch(t3["imageId"])
      async let icon = Self.fetch(t3["iconId"])
      if let choices = t3["choices"] as? [String], let actionId = t3["actionId"] as? String {
        content.categoryIdentifier = await Self.registerChoices(
          choices, actionId: actionId, allowsReply: t3["allowsReply"] as? Bool ?? false)
      }
      if let attachment = Self.attachment(await image) { content.attachments = [attachment] }
      finish(Self.sent(content, by: await icon))
    }
  }

  // iOS shows the original push once this returns, so it hands over at once.
  override func serviceExtensionTimeWillExpire() {
    finish(content)
    work?.cancel()
  }

  private func finish(_ content: UNNotificationContent) {
    let deliver = lock.withLock {
      defer { self.deliver = nil }
      return self.deliver
    }
    deliver?(content)
  }

  private static func fetch(_ id: Any?) async -> Data? {
    let info = Bundle.main.infoDictionary
    guard let id = id as? String,
      let base = info?["T3PushServiceURL"] as? String,
      let token = info?["T3PushServiceToken"] as? String,
      let url = URL(string: base)?.appendingPathComponent("v1/mobile/notification-images/\(id)")
    else { return nil }
    // Off the tailnet the service never answers; the text must not wait long for it.
    var request = URLRequest(url: url, timeoutInterval: 6)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    guard let (data, response) = try? await URLSession.shared.data(for: request),
      (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    return data
  }

  private static func attachment(_ data: Data?) -> UNNotificationAttachment? {
    guard let data, let type = imageType(data) else { return nil }
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent(UUID().uuidString).appendingPathExtension(type)
    guard (try? data.write(to: url)) != nil else { return nil }
    return try? UNNotificationAttachment(identifier: "image", url: url)
  }

  private static func imageType(_ data: Data) -> String? {
    if data.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "png" }
    if data.starts(with: [0xFF, 0xD8, 0xFF]) { return "jpg" }
    if data.starts(with: [0x47, 0x49, 0x46, 0x38]) { return "gif" }
    return nil
  }

  /// iOS draws a sender's avatar in place of the app icon. It drops the subtitle but shows the name
  /// of a group conversation there, so the project is that group. A group needs two recipients.
  private static func sent(_ content: UNMutableNotificationContent, by icon: Data?) -> UNNotificationContent {
    guard let icon, UIImage(data: icon) != nil else { return content }
    let image = INImage(imageData: icon)
    let sender = INPerson(
      personHandle: INPersonHandle(value: content.threadIdentifier, type: .unknown),
      nameComponents: nil,
      displayName: content.title,
      image: image,
      contactIdentifier: nil,
      customIdentifier: content.threadIdentifier
    )
    let reader = INPerson(
      personHandle: INPersonHandle(value: "me", type: .unknown),
      nameComponents: nil,
      displayName: nil,
      image: nil,
      contactIdentifier: nil,
      customIdentifier: nil,
      isMe: true,
      suggestionType: .none
    )
    let intent = INSendMessageIntent(
      recipients: [sender, reader],
      outgoingMessageType: .outgoingMessageText,
      content: nil,
      speakableGroupName: content.subtitle.isEmpty
        ? nil : INSpeakableString(spokenPhrase: content.subtitle),
      conversationIdentifier: content.threadIdentifier,
      serviceName: nil,
      sender: sender,
      attachments: nil
    )
    intent.setImage(image, forParameterNamed: \.speakableGroupName)
    return (try? content.updating(from: intent)) ?? content
  }

  private static let choicePrefix = "t3.choice."
  // The push service answers for a notification that long.
  private static let choiceLifetime: TimeInterval = 7 * 24 * 60 * 60
  @MainActor private static var registration: Task<Void, Never>?

  /// iOS only shows buttons of a registered category, so each question gets its own. Its name
  /// carries its date: a question still being prepared is not listed anywhere, so only age tells
  /// which categories to drop.
  @MainActor private static func registerChoices(
    _ choices: [String], actionId: String, allowsReply: Bool
  ) async -> String {
    let now = Date().timeIntervalSince1970
    let identifier = "\(choicePrefix)\(Int(now)).\(actionId)"
    let previous = registration
    // iOS only replaces the whole set, so two questions at once must take turns.
    let current = Task {
      await previous?.value
      let center = UNUserNotificationCenter.current()
      var categories = await center.notificationCategories().filter {
        guard $0.identifier.hasPrefix(choicePrefix) else { return true }
        let date = $0.identifier.dropFirst(choicePrefix.count).prefix { $0 != "." }
        return now - (TimeInterval(date) ?? 0) < choiceLifetime
      }
      var actions = choices.enumerated().map { index, title in
        UNNotificationAction(
          identifier: "t3.choose.\(index)", title: title, options: .authenticationRequired)
      }
      // The app registered the reply action with its translated titles.
      if allowsReply,
        let reply = categories.first(where: { $0.identifier == "t3.reply" })?.actions
          .first(where: { $0.identifier == "t3.reply" })
      {
        actions.append(reply)
      }
      categories.insert(
        UNNotificationCategory(identifier: identifier, actions: actions, intentIdentifiers: []))
      center.setNotificationCategories(categories)
      // Registration is asynchronous; reading it back waits for it.
      _ = await center.notificationCategories()
    }
    registration = current
    await current.value
    return identifier
  }
}
