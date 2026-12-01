package com.lingyiplayer.gnss

import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationManager
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Kept in the sandbox while the React runtime sleeps. Removal follows the durable JS-side SQL commit.
internal class Fixes private constructor(context: Context) : SQLiteOpenHelper(context, "run-fixes.db", null, 1) {
  companion object {
    @Volatile private var instance: Fixes? = null
    fun get(c: Context): Fixes = instance ?: synchronized(this) {
      instance ?: Fixes(c.applicationContext).also { instance = it }
    }
  }
  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL("CREATE TABLE fixes(run TEXT NOT NULL,t INTEGER NOT NULL,lat REAL NOT NULL,lon REAL NOT NULL,accuracy REAL NOT NULL,PRIMARY KEY(run,t))")
  }
  override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
  fun record(id: String, location: Location) {
    if (!location.hasAccuracy()) return
    writableDatabase.execSQL("INSERT OR IGNORE INTO fixes VALUES(?,?,?,?,?)",
      arrayOf(id,location.time,location.latitude,location.longitude,location.accuracy))
  }
  fun read(id: String): List<List<Double>> = readableDatabase.rawQuery(
    "SELECT t,lat,lon,accuracy FROM fixes WHERE run=? ORDER BY t LIMIT 1000", arrayOf(id)
  ).use { rows ->
    buildList { while (rows.moveToNext()) add(listOf(rows.getDouble(0), rows.getDouble(1), rows.getDouble(2), rows.getDouble(3))) }
  }
  fun remove(id: String, through: Long) {
    writableDatabase.delete("fixes","run=? AND t<=?",arrayOf(id, through.toString()))
  }
}

class RunGnssModule : Module() {
  private val c: Context get() = requireNotNull(appContext.reactContext).applicationContext
  override fun definition() = ModuleDefinition {
    Name("RunGnss")
    Constant("usbPreview") {
      val resource = c.resources.getIdentifier("player_usb_preview","bool",c.packageName)
      resource != 0 && c.resources.getBoolean(resource)
    }
    Function("enabled") {
      (c.getSystemService(Context.LOCATION_SERVICE) as LocationManager).isProviderEnabled(LocationManager.GPS_PROVIDER)
    }
    Function("start") { id: String ->
      require(appContext.currentActivity != null) { "请在应用中开始跑步。" }
      val intent = Intent(c, RunGnssService::class.java).putExtra("run", id)
      RunGnssService.enable(c, id)
      try { if (android.os.Build.VERSION.SDK_INT >= 26) c.startForegroundService(intent) else c.startService(intent) }
      catch (error: Exception) {
        RunGnssService.disable(c)
        throw error
      }
      Unit
    }
    Function("stop") {
      RunGnssService.disable(c)
      c.stopService(Intent(c, RunGnssService::class.java))
      Unit
    }
    Function("active") { RunGnssService.active(c) }
    AsyncFunction("batch") { id: String -> Fixes.get(c).read(id) }
    AsyncFunction("prune") { id: String, through: Double -> Fixes.get(c).remove(id,through.toLong()) }
  }
}
