import { randomUUID } from 'node:crypto';
import { constants, closeSync, fchmodSync, fstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function openPrivateDatabase(dir, name) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('设备数据路径须指向普通文件。');
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
  return new DatabaseSync(path);
}

// A separate SQLite write lock is released by the OS even after SIGKILL.
// The knob can keep writing to the actuator database while the runner owns this lock.
export function claimRunner(dir) {
  const lock = openPrivateDatabase(dir, 'runner.sqlite');
  try {
    lock.exec('BEGIN IMMEDIATE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5) throw new Error('该设备目录已有灯进程运行。');
    throw error;
  }
}

export function validLight(brightness, kelvin) {
  return Number.isInteger(brightness) && brightness >= 0 && brightness <= 100 &&
    Number.isInteger(kelvin) && kelvin >= 2700 && kelvin <= 6500;
}

export function openActuator(dir) {
  const db = openPrivateDatabase(dir, 'lamp.sqlite');
  const journalSchema = `CREATE TABLE IF NOT EXISTS actuations (
    kind TEXT NOT NULL, id TEXT NOT NULL, device_id TEXT, brightness INTEGER NOT NULL,
    kelvin INTEGER NOT NULL, local_applied_at TEXT, server_upper_at TEXT, receipt TEXT NOT NULL,
    PRIMARY KEY(kind,id)
  )`;
  db.exec(`PRAGMA busy_timeout=3000;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS actuator (
      slot INTEGER PRIMARY KEY CHECK(slot=1), server TEXT, device_id TEXT, token TEXT,
      revision INTEGER NOT NULL DEFAULT 0, brightness INTEGER NOT NULL DEFAULT 0,
      kelvin INTEGER NOT NULL DEFAULT 2700, manual_id TEXT,
      manual_sent INTEGER NOT NULL DEFAULT 0, resume_requested INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO actuator(slot) VALUES(1);
    ${journalSchema};`);
  const state = () => db.prepare('SELECT * FROM actuator WHERE slot=1').get();
  function transaction(fn, readOnly = false) {
    db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const output = fn();
      db.exec('COMMIT');
      return output;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('actuations') WHERE name='applied_at'").get()) return;
    // Old automatic entries stored the check-response time. It cannot prove when the output changed.
    db.exec(`ALTER TABLE actuations RENAME TO old_actuations;
      ${journalSchema};
      INSERT INTO actuations(rowid,kind,id,device_id,brightness,kelvin,local_applied_at,receipt)
      SELECT rowid,kind,id,device_id,brightness,kelvin,CASE WHEN kind='manual' THEN applied_at END,
        CASE WHEN receipt='pending' THEN 'unconfirmed' ELSE receipt END FROM old_actuations;
      DROP TABLE old_actuations;`);
  });
  function record(kind, id, actor, brightness, kelvin, localAppliedAt, receipt) {
    db.prepare('INSERT INTO actuations(kind,id,device_id,brightness,kelvin,local_applied_at,receipt) VALUES(?,?,?,?,?,?,?)')
      .run(kind, id, actor, brightness, kelvin, localAppliedAt, receipt);
  }
  return {
    close: () => db.close(), state,
    pair(server, deviceId, token) {
      transaction(() => {
        // A new credential cannot confirm an application checked under its predecessor.
        db.prepare("UPDATE actuations SET receipt='unconfirmed' WHERE receipt='pending'").run();
        db.prepare(`UPDATE actuator SET server=?,device_id=?,token=?,revision=revision+1,
          manual_sent=0,resume_requested=0 WHERE slot=1`).run(server, deviceId, token);
      });
    },
    manual(brightness, kelvin) {
      if (!validLight(brightness, kelvin)) throw new Error('亮度应为 0–100 的整数，色温应为 2700–6500 K 的整数。');
      transaction(() => {
        const id = randomUUID();
        record('manual', id, state().device_id, brightness, kelvin, new Date().toISOString(), 'local');
        db.prepare(`UPDATE actuator SET revision=revision+1,brightness=?,kelvin=?,manual_id=?,
          manual_sent=0,resume_requested=0 WHERE slot=1`).run(brightness, kelvin, id);
      });
    },
    markManualSent(id) {
      db.prepare('UPDATE actuator SET manual_sent=1 WHERE slot=1 AND manual_id=?').run(id);
    },
    requestResume() {
      db.prepare('UPDATE actuator SET resume_requested=1,revision=revision+1 WHERE slot=1 AND manual_id IS NOT NULL AND resume_requested=0').run();
    },
    finishResume(id) {
      db.prepare(`UPDATE actuator SET manual_id=NULL,resume_requested=0,manual_sent=0,revision=revision+1
        WHERE slot=1 AND manual_id=? AND resume_requested=1 AND manual_sent=1`).run(id);
    },
    apply(command, revision, verifiedTime) {
      const result = transaction(() => {
        const device = state();
        if (device.manual_id || device.revision !== revision || device.device_id !== command.deviceId) return null;
        const previous = db.prepare("SELECT * FROM actuations WHERE kind='command' AND id=?").get(command.id);
        if (previous) {
          if (previous.device_id !== command.deviceId || previous.brightness !== command.brightness ||
              previous.kelvin !== command.colorTemperatureK) throw new Error('同一命令编号的调光值发生变化。');
          return previous.receipt !== 'unconfirmed' && previous.server_upper_at
            ? { fresh: false, appliedAt:previous.server_upper_at } : null;
        }
        if (!verifiedTime()) return null;
        db.prepare('UPDATE actuator SET brightness=?,kelvin=? WHERE slot=1').run(command.brightness, command.colorTemperatureK);
        record('command', command.id, device.device_id, command.brightness, command.colorTemperatureK, new Date().toISOString(), 'unconfirmed');
        return { fresh: true };
      });
      if (!result?.fresh) return result;
      // Sample after COMMIT: its fsync/lock time is part of the latest possible write.
      // A crash between the two commits leaves one actuation with an unknown upper bound.
      const appliedAt = verifiedTime();
      if (appliedAt) {
        db.prepare("UPDATE actuations SET server_upper_at=?,receipt='pending' WHERE kind='command' AND id=?")
          .run(appliedAt,command.id);
      }
      return {fresh:true,appliedAt};
    },
    pendingReport() {
      return db.prepare(`SELECT id,server_upper_at AS appliedAt FROM actuations
        WHERE kind='command' AND receipt='pending' AND device_id=(SELECT device_id FROM actuator WHERE slot=1)
        ORDER BY rowid LIMIT 1`).get();
    },
    receipt(id, value) {
      db.prepare("UPDATE actuations SET receipt=? WHERE kind='command' AND id=? AND receipt='pending'").run(value,id);
    },
    status() {
      return transaction(() => {
        const s = state();
        const counts = db.prepare(`SELECT count(*) FILTER (WHERE kind='command') AS autoApplyCount,
          count(*) FILTER (WHERE kind='manual') AS manualApplyCount,
          count(*) FILTER (WHERE receipt='pending') AS pendingReports,
          count(*) FILTER (WHERE receipt='unconfirmed') AS unconfirmedReports FROM actuations`).get();
        const lastActuation = db.prepare(`SELECT kind,id,brightness,kelvin AS colorTemperatureK,local_applied_at AS localAppliedAt,
          CASE WHEN kind='manual' THEN local_applied_at ELSE server_upper_at END AS appliedAt,receipt
          FROM actuations ORDER BY rowid DESC LIMIT 1`).get() ?? null;
        return { deviceId:s.device_id, brightness:s.brightness, colorTemperatureK:s.kelvin,
          manualOverride:!!s.manual_id, manualPending:!!s.manual_id && !s.manual_sent,
          resumePending:!!s.resume_requested, ...counts, lastActuation };
      }, true);
    },
  };
}
