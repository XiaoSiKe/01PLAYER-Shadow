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

private func clearReports() {
  let center = UNUserNotificationCenter.current()
  center.removePendingNotificationRequests(withIdentifiers: [refreshID])
  center.removeDeliveredNotifications(withIdentifiers: [refreshID])
  guard let owner = prefs.string(forKey: ownerKey), !owner.isEmpty else { return }
  let prefix = refreshID + "/" + owner + "/"
  center.getPendingNotificationRequests { requests in
    center.removePendingNotificationRequests(withIdentifiers: requests.map { $0.identifier }.filter { $0.hasPrefix(prefix) })
  }
  center.getDeliveredNotifications { notices in
    center.removeDeliveredNotifications(withIdentifiers: notices.map { $0.request.identifier }.filter { $0.hasPrefix(prefix) })
  }
}

private func scheduleRefresh() throws {
  let request = BGAppRefreshTaskRequest(identifier: refreshID)
  request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
  try BGTaskScheduler.shared.submit(request)
}

private struct Report: Decodable {
  struct Card: Decodable { let id: String }
  struct Message: Decodable { let body: String; let readAt: String? }
  struct Edition: Decodable { let id: String; let name: String?; let body: String?; let readAt: String? }
  struct Notice { let ids: Set<String>; let identifier: String; let title: String; let body: String }
  let owner: String
  let day: String
  let background: Bool
  let notifications: Bool
  let cards: [Card]
  let message: Message?
  let editions: [Edition]?

  var notices: [Notice] {
    guard let editions else {
      guard message?.readAt == nil else { return [] }
      return [Notice(ids: Set(cards.map { $0.id }), identifier: refreshID, title: "Shadow 日报",
                     body: message?.body ?? "日报有新内容，打开首页查看。")]
    }
    return editions.compactMap { item in
      guard item.readAt == nil, let body = item.body, !body.isEmpty else { return nil }
      return Notice(ids: [item.id], identifier: refreshID + "/" + owner + "/" + item.id,
                    title: "Shadow " + (item.name ?? "日报"), body: String(body.prefix(240)))
    }
  }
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
    guard prefs.bool(forKey: backgroundKey), let owner = prefs.string(forKey: ownerKey), !owner.isEmpty, let origin = prefs.string(forKey: originKey),
      let url = URL(string: origin + "/api/player/v1/daily-report") else { return }
    func current() -> Bool {
      prefs.bool(forKey: backgroundKey) && prefs.string(forKey: ownerKey) == owner && prefs.string(forKey: originKey) == origin
    }
    try scheduleRefresh()
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
    request.setValue(owner, forHTTPHeaderField: "X-Player-Identity")
    request.setValue(TimeZone.current.identifier, forHTTPHeaderField: "X-Player-Timezone")
    // The shell's sharedCookiesEnabled WebView mirrors its session into the native cookie store.
    let session = URLSession(configuration: .default, delegate: SameOriginSession(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    let (data, response) = try await session.data(for: request)
    try Task.checkCancellation()
    guard current() else { return }
    let status = (response as? HTTPURLResponse)?.statusCode
    if status == 401 {
      clearReports()
      prefs.removeObject(forKey: ownerKey)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
      return
    }
    guard status == 200 else { throw URLError(.badServerResponse) }
    let report = try JSONDecoder().decode(Report.self, from: data)
    guard report.owner == owner else { return }
    guard report.background else {
      clearReports()
      prefs.removeObject(forKey: ownerKey)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
      return
    }
    guard report.notifications, prefs.bool(forKey: noticeKey) else { clearReports(); return }
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard current(), prefs.bool(forKey: noticeKey) else { return }
    guard [.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus) else { clearReports(); return }
    var seen = Set(prefs.string(forKey: dayKey) == report.day ? prefs.stringArray(forKey: seenKey) ?? [] : [])
    var failure: Error?
    for notice in report.notices where !notice.ids.isSubset(of: seen) {
      try Task.checkCancellation()
      guard current(), prefs.bool(forKey: noticeKey) else { return }
      let message = UNMutableNotificationContent()
      message.title = notice.title
      message.body = notice.body
      do {
        try await center.add(UNNotificationRequest(identifier: notice.identifier, content: message, trigger: nil))
      } catch { failure = error; continue }
      guard current(), prefs.bool(forKey: noticeKey) else {
        center.removePendingNotificationRequests(withIdentifiers: [notice.identifier])
        center.removeDeliveredNotifications(withIdentifiers: [notice.identifier])
        return
      }
      seen.formUnion(notice.ids)
      prefs.set(Array(seen), forKey: seenKey)
      prefs.set(report.day, forKey: dayKey)
    }
    if let failure { throw failure }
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
      let changed = owner != prefs.string(forKey: ownerKey) || origin != prefs.string(forKey: originKey)
      if changed || !notifications || !background { clearReports() }
      if changed {
        prefs.removeObject(forKey: seenKey)
        prefs.removeObject(forKey: dayKey)
      }
      prefs.set(notifications, forKey: noticeKey)
      prefs.set(owner, forKey: ownerKey)
      prefs.set(origin, forKey: originKey)
      prefs.set(background, forKey: backgroundKey)
      guard background, !owner.isEmpty else {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshID)
        return
      }
      try scheduleRefresh()
    }.runOnQueue(.main)
  }
}
