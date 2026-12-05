import Foundation
import UIKit
import BackgroundTasks
import ExpoModulesCore
import UserNotifications

private let refreshID = "com.lingyiplayer.mobile.daily-report"
private let prefs = UserDefaults.standard
private let ownerKey = "shadow.report.owner"
private let originKey = "shadow.report.origin"
private let seenKey = "shadow.report.seen"
private let dayKey = "shadow.report.day"
private let backgroundKey = "shadow.report.background"
private let noticeKey = "shadow.report.notifications"

private func scheduleRefresh() throws {
  let request = BGAppRefreshTaskRequest(identifier: refreshID)
  request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
  try BGTaskScheduler.shared.submit(request)
}

private struct Report: Decodable {
  struct Card: Decodable { let id: String }
  struct Message: Decodable { let body: String; let readAt: String? }
  let owner: String
  let day: String
  let background: Bool
  let notifications: Bool
  let cards: [Card]
  let message: Message?
}

private final class SameOriginSession: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

public final class ShadowRefreshSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshID, using: .main) { task in
      let work = Task { @MainActor in
        do {
          try await Self.refresh()
          task.setTaskCompleted(success: true)
        } catch { task.setTaskCompleted(success: false) }
      }
      task.expirationHandler = { work.cancel() }
    }
    return true
  }

  @MainActor private static func refresh() async throws {
    guard prefs.bool(forKey: backgroundKey), let owner = prefs.string(forKey: ownerKey), let origin = prefs.string(forKey: originKey),
      let url = URL(string: origin + "/api/player/v1/daily-report") else { return }
    try scheduleRefresh()
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
    request.setValue(owner, forHTTPHeaderField: "X-Player-Identity")
    request.setValue(TimeZone.current.identifier, forHTTPHeaderField: "X-Player-Timezone")
    // The shell's sharedCookiesEnabled WebView mirrors its session into the native cookie store.
    let session = URLSession(configuration: .default, delegate: SameOriginSession(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    let (data, response) = try await session.data(for: request)
    try Task.checkCancellation()
    guard prefs.bool(forKey: backgroundKey), prefs.string(forKey: ownerKey) == owner else { return }
    let status = (response as? HTTPURLResponse)?.statusCode
    if status == 401 {
      prefs.removeObject(forKey: ownerKey)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
      return
    }
    guard status == 200 else { throw URLError(.badServerResponse) }
    let report = try JSONDecoder().decode(Report.self, from: data)
    guard report.owner == owner else { return }
    guard report.background else {
      prefs.removeObject(forKey: ownerKey)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
      return
    }
    guard report.notifications, prefs.bool(forKey: noticeKey), report.message?.readAt == nil else { return }
    let seen = Set(prefs.string(forKey: dayKey) == report.day ? prefs.stringArray(forKey: seenKey) ?? [] : [])
    let ids = Set(report.cards.map { $0.id })
    guard !ids.subtracting(seen).isEmpty else { return }
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard [.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus),
      prefs.bool(forKey: backgroundKey), prefs.string(forKey: ownerKey) == owner, prefs.bool(forKey: noticeKey) else { return }
    let message = UNMutableNotificationContent()
    message.title = "Shadow 日报"
    message.body = report.message?.body ?? "日报有新内容，打开首页查看。"
    try await center.add(UNNotificationRequest(identifier: refreshID, content: message, trigger: nil))
    guard prefs.bool(forKey: backgroundKey), prefs.string(forKey: ownerKey) == owner else { return }
    prefs.set(Array(seen.union(ids)), forKey: seenKey)
    prefs.set(report.day, forKey: dayKey)
  }
}

public final class ShadowDeliveryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ShadowDelivery")
    AsyncFunction("permission") { (ask: Bool) async throws -> String in
      let center = UNUserNotificationCenter.current()
      if ask { _ = try await center.requestAuthorization(options: [.alert,.sound]) }
      switch await center.notificationSettings().authorizationStatus {
      case .authorized, .provisional, .ephemeral: return "granted"
      case .denied: return "denied"
      default: return "default"
      }
    }
    AsyncFunction("configure") { (origin: String, owner: String, background: Bool, notifications: Bool) in
      let previous = prefs.string(forKey: ownerKey)
      if owner != previous || !notifications {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [refreshID])
      }
      if owner != previous {
        prefs.removeObject(forKey: seenKey)
        prefs.removeObject(forKey: dayKey)
      }
      prefs.set(notifications, forKey: noticeKey)
      prefs.set(owner, forKey: ownerKey)
      prefs.set(background, forKey: backgroundKey)
      guard background, !owner.isEmpty else {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
        return
      }
      prefs.set(origin, forKey: originKey)
      try scheduleRefresh()
    }.runOnQueue(.main)
  }
}
