package com.lingyiplayer.gnss

import android.app.*
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.webkit.CookieManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private fun preferences(c: Context) = c.getSharedPreferences("shadow-delivery", Context.MODE_PRIVATE)
private val Context.noticeManager get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
private const val connectionChannel = "shadow-connection"
private const val reportChannel = "shadow-reports"
private const val reportId = 4082
private val deliveryLock = Any()

private fun NotificationManager.reportsEnabled() = areNotificationsEnabled() &&
  (Build.VERSION.SDK_INT < 26 || getNotificationChannel(reportChannel)?.importance != NotificationManager.IMPORTANCE_NONE)

private fun NotificationManager.clearReports() {
  cancel(reportId)
  for (notice in activeNotifications) {
    if (notice.id == reportId && notice.tag?.startsWith("$reportChannel:") == true) cancel(notice.tag,reportId)
  }
}

class ShadowDeliveryModule : Module() {
  private val c get() = requireNotNull(appContext.reactContext).applicationContext
  override fun definition() = ModuleDefinition {
    Name("ShadowDelivery")
    Function("wasAsked") { preferences(c).getBoolean("asked", false) }
    Function("markAsked") { preferences(c).edit().putBoolean("asked", true).apply() }
    Function("allowed") { c.noticeManager.reportsEnabled() }
    Function("configure") { origin: String, owner: String, background: Boolean, notifications: Boolean ->
      synchronized(deliveryLock) {
        val prefs = preferences(c)
        val changed = prefs.getString("owner","") != owner || prefs.getString("origin","") != origin
        val edit = prefs.edit().putString("owner",owner).putString("origin",origin)
          .putBoolean("background",background).putBoolean("notifications",notifications)
        if (changed) edit.remove("seen").remove("day")
        edit.apply()
        if (changed || !notifications || !background) c.noticeManager.clearReports()
      }
      val intent = Intent(c,ShadowDeliveryService::class.java)
      if (owner.isEmpty() || !background) c.stopService(intent)
      else if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(intent) else c.startService(intent)
      Unit
    }
  }
}

class ShadowDeliveryService : Service() {
  private val worker = Executors.newSingleThreadScheduledExecutor()
  private val manager get() = noticeManager
  private fun notification(channel: String, title: String, text: String): Notification.Builder {
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this,channel) else Notification.Builder(this)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this,0,it,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    return builder.setSmallIcon(android.R.drawable.ic_popup_sync).setContentTitle(title).setContentText(text)
  }
  override fun onCreate() {
    super.onCreate()
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(connectionChannel,"后台连接",NotificationManager.IMPORTANCE_LOW))
      manager.createNotificationChannel(NotificationChannel(reportChannel,"Shadow 日报",NotificationManager.IMPORTANCE_DEFAULT))
    }
    startForeground(4081,notification(connectionChannel,"Shadow 后台服务","正在保持连接并同步日报。").setOngoing(true).build())
    worker.scheduleWithFixedDelay({ try { refresh() } catch (_: Exception) { /* Retry transient network failures. */ } },0,60,TimeUnit.SECONDS)
  }
  private fun refresh() {
    val prefs = preferences(this)
    val owner = prefs.getString("owner","").orEmpty()
    if (owner.isEmpty() || !prefs.getBoolean("background",true)) { stopSelf(); return }
    val origin = prefs.getString("origin","").orEmpty()
    val url = URL(origin + "/api/player/v1/daily-report")
    val connection = url.openConnection() as HttpURLConnection
    try {
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.connectTimeout = 8000
      connection.readTimeout = 8000
      connection.setRequestProperty("Cookie", CookieManager.getInstance().getCookie(url.toString()) ?: "")
      connection.setRequestProperty("X-Player-Identity",owner)
      connection.setRequestProperty("X-Player-Timezone",java.util.TimeZone.getDefault().id)
      val status = connection.responseCode
      val report = if (status == 200) JSONObject(connection.inputStream.bufferedReader().use { it.readText() }) else null
      // Serialize publication with account changes, never the network read.
      synchronized(deliveryLock) {
        if (prefs.getString("owner","") != owner || prefs.getString("origin","") != origin || !prefs.getBoolean("background",true)) return
        if (status == 401) { manager.clearReports(); stopSelf(); return }
        if (report == null) return
        if (report.getString("owner") != owner || !report.getBoolean("background")) {
          manager.clearReports(); stopSelf(); return
        }
        if (!report.getBoolean("notifications") || !prefs.getBoolean("notifications",true) || !manager.reportsEnabled()) {
          manager.clearReports(); return
        }
        deliver(report)
      }
    } finally { connection.disconnect() }
  }
  private fun deliver(report: JSONObject) {
    val prefs = preferences(this)
    val day = report.getString("day")
    var seen = if (day == prefs.getString("day","")) prefs.getStringSet("seen",emptySet()).orEmpty() else emptySet()
    fun post(ids: List<String>, tag: String?, title: String, body: String) {
      if (ids.all { it in seen }) return
      try {
        manager.notify(tag,reportId,notification(reportChannel,"Shadow $title",body).setAutoCancel(true).build())
      } catch (_: RuntimeException) { return } // Retry only failed editions on the next poll.
      seen = seen + ids
      prefs.edit().putString("day",day).putStringSet("seen",seen).apply()
    }
    val editions = report.optJSONArray("editions")
    if (editions == null) {
      val message = report.optJSONObject("message")
      if (message != null && !message.isNull("readAt")) return
      val cards = report.getJSONArray("cards")
      val ids = (0 until cards.length()).map { cards.getJSONObject(it).getString("id") }
      post(ids,null,"日报",message?.optString("body") ?: "日报有新内容，打开首页查看。")
      return
    }
    for (index in 0 until editions.length()) {
      val item = editions.getJSONObject(index)
      if (!item.isNull("readAt") || item.isNull("body")) continue
      val body = item.getString("body")
      if (body.isBlank()) continue
      val id = item.getString("id")
      post(listOf(id),"$reportChannel:$id",item.optString("name","日报"),body.take(240))
    }
  }
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_NOT_STICKY
  override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }
  override fun onDestroy() { worker.shutdownNow(); super.onDestroy() }
  override fun onBind(intent: Intent?): IBinder? = null
}
