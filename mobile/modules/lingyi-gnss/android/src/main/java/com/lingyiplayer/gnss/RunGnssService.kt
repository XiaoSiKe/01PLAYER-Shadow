package com.lingyiplayer.gnss

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper

// System GNSS works without an account, connectivity or Google Play Services.
class RunGnssService : Service(), LocationListener {
  companion object {
    @Volatile private var liveId = ""
    @Volatile private var startingAt = -10000L
    private const val CHANNEL = "lingyi-running"
    private fun prefs(c: Context) = c.getSharedPreferences("run-tracker", MODE_PRIVATE)
    @Synchronized fun wanted(c: Context): String = prefs(c).getString("active", "") ?: ""
    @Synchronized fun enable(c: Context, id: String) {
      startingAt = android.os.SystemClock.elapsedRealtime()
      prefs(c).edit().putString("active",id).commit()
    }
    @Synchronized fun active(c: Context): String {
      val id = wanted(c)
      return if (id == liveId || android.os.SystemClock.elapsedRealtime()-startingAt in 0L..5000L) id else ""
    }
    @Synchronized fun disable(c: Context) {
      startingAt = -10000L
      prefs(c).edit().remove("active").commit()
    }
    @Synchronized private fun saveIfActive(c: Context, id: String, location: Location) {
      if (id.isNotEmpty() && wanted(c)==id) Fixes.get(c).record(id,location)
    }
  }
  private lateinit var manager: LocationManager
  private var id = ""
  private fun notification(): Notification {
    val service = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      service.createNotificationChannel(NotificationChannel(CHANNEL,"跑步记录", NotificationManager.IMPORTANCE_LOW))
      Notification.Builder(this,CHANNEL)
    } else Notification.Builder(this)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this,0,it,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    return builder.setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setContentTitle("零一玩家 · 正在跑步").setContentText("正在本机保存运动轨迹，轻点返回。")
      .setOnlyAlertOnce(true).setOngoing(true).build()
  }
  @SuppressLint("MissingPermission")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startForeground(4071, notification())
    id = wanted(this)
    if (id.isEmpty()) { stopSelf(); return START_NOT_STICKY }
    manager = getSystemService(LOCATION_SERVICE) as LocationManager
    return try {
      manager.removeUpdates(this)
      manager.requestLocationUpdates(LocationManager.GPS_PROVIDER,2000L,1f,this,Looper.getMainLooper())
      liveId = id
      START_STICKY
    } catch (error: RuntimeException) {
      disable(this)
      stopSelf()
      START_NOT_STICKY
    }
  }
  override fun onLocationChanged(location: Location) { saveIfActive(this,id,location) }
  override fun onProviderEnabled(provider: String) = Unit
  override fun onProviderDisabled(provider: String) {
    if (provider == LocationManager.GPS_PROVIDER && !manager.isProviderEnabled(provider)) {
      disable(this)
      stopSelf()
    }
  }
  @Deprecated("Legacy Android callback")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
  override fun onDestroy() {
    if (liveId == id) liveId = ""
    if (::manager.isInitialized) {
      try { manager.removeUpdates(this) } catch (_: SecurityException) { /* Revoked during the run. */ }
    }
    super.onDestroy()
  }
  override fun onBind(intent: Intent?): IBinder? = null
}
