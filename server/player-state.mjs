import { taskSummary } from './planning.mjs';
import { focusSummary } from './focus.mjs';
import { attentionSignals, supplyReport } from './survival.mjs';
import { shadowPreferences } from './shadow-preferences.mjs';
import { domainView, liveDomainFields } from './domains.mjs';
import { healthView } from './health.mjs';
import { healthStates } from './health-evidence.mjs';
import { publicConfig, publicProfile } from './settings.mjs';
import { localDay } from './domain-common.mjs';
import { personalSummary } from './personal-modules.mjs';

// Only cache the player's private projections. Relationship permissions, peer
// names/avatars and sharing progress are read on every request.
const privateTables = [
  'activities',
  'activity_inputs',
  'activity_sources',
  'workout_exercises',
  'workout_sets',
  'activity_separations',
  'training_imports',
  'health_observations',
  'goals',
  'tasks',
  'courses',
  'trip_entries',
  'run_sessions',
  'books',
  'reading_entries',
  'excerpts',
  'skills',
  'practices',
  'practice_reviews',
  'reflections',
  'decisions',
  'journals',
];
const budgets = { owners: 24, bytes: 8 * 1024 * 1024, single: 1024 * 1024 };
const readers = new WeakMap();

function readerFor(db) {
  if (readers.has(db)) return readers.get(db);
  // This table and its triggers live only on this connection. Invalidation
  // participates in the writer's transaction, including rollback and cascades.
  db.exec('CREATE TEMP TABLE private_state_cache(owner TEXT PRIMARY KEY) WITHOUT ROWID');
  for (const table of privateTables) {
    for (const [event, predicate] of [
      ['INSERT', 'owner=NEW.owner_id'],
      ['DELETE', 'owner=OLD.owner_id'],
      ['UPDATE', 'owner IN (OLD.owner_id,NEW.owner_id)'],
    ]) {
      db.exec(`CREATE TEMP TRIGGER cache_${table}_${event} AFTER ${event} ON main.${table}
        BEGIN DELETE FROM private_state_cache WHERE ${predicate}; END`);
    }
  }
  const reader = {
    entries: new Map(),
    bytes: 0,
    version: null,
    external: db.prepare('PRAGMA main.data_version'),
    valid: db.prepare('SELECT 1 FROM private_state_cache WHERE owner=?'),
    remember: db.prepare('INSERT OR IGNORE INTO private_state_cache(owner) VALUES(?)'),
    forget: db.prepare('DELETE FROM private_state_cache WHERE owner=?'),
  };
  // Remove reachable private text from the JS cache as soon as a local change
  // invalidates its marker. An eventual rollback can harmlessly force a miss.
  db.function('discard_private_state', (owner) => {
    const entry = reader.entries.get(owner);
    if (entry) {
      reader.bytes -= entry.bytes;
      entry.bytes = 0;
      entry.serialized = null;
    }
    return null;
  });
  db.exec(`CREATE TEMP TRIGGER discard_private_state AFTER DELETE ON private_state_cache
    BEGIN SELECT discard_private_state(OLD.owner); END`);
  readers.set(db, reader);
  return reader;
}

function forget(reader, owner) {
  const entry = reader.entries.get(owner);
  if (!entry) return;
  reader.bytes -= entry.bytes;
  reader.entries.delete(owner);
  reader.forget.run(owner);
}

function localProjection(db, reader, player, stamp, compact) {
  const owner = player.id,
    zone = player.timezone;
  const day = localDay(stamp, zone);
  const old = reader.entries.get(owner);
  if (
    old?.serialized &&
    old.zone === zone &&
    old.day === day &&
    stamp >= old.stamp &&
    stamp <= old.until &&
    reader.valid.get(owner)
  ) {
    reader.entries.delete(owner);
    reader.entries.set(owner, old);
    const value = JSON.parse(old.serialized);
    if (!compact) {
      value.health.timeline = value.health.records;
      value.health.states = healthStates(db, owner);
    }
    return value;
  }
  forget(reader, owner);
  const domains = domainView(db, owner, {
    includeLive: false,
    zone,
    stamp: new Date(stamp).toISOString(),
  });
  const health = healthView(db, owner, { zone, stamp, summary: compact });
  if (compact) delete health.timeline;
  const { preview, ...counts } = taskSummary(db, owner, day, zone, 4, true);
  const summary = { ...counts, preview: preview.slice(0, 2), upNext: preview.slice(2) };
  const value = { domains, health, taskSummary: summary };
  if (!player.persisted) return value;
  // Both representations share one private cache. Keep a single timeline
  // and four score fields per metric; legacy evidence is rebuilt on demand.
  const { timeline, ...healthFields } = health;
  const states = compact
    ? health.states
    : health.states.map(({ metric, value, source, at }) => ({ metric, value, source, at }));
  const serialized = JSON.stringify({ domains, taskSummary: summary, health: { ...healthFields, states } });
  const bytes = Buffer.byteLength(serialized);
  if (bytes > budgets.single) return value;
  let until = Infinity;
  for (const course of domains.courses) {
    const end = Date.parse(course.endsAt);
    if (end >= stamp) until = Math.min(until, end);
  }
  while (reader.entries.size >= budgets.owners || reader.bytes + bytes > budgets.bytes)
    forget(reader, reader.entries.keys().next().value);
  reader.remember.run(owner);
  reader.entries.set(owner, { serialized, zone, day, stamp, until, bytes });
  reader.bytes += bytes;
  return value;
}

export function readPlayerState(
  db,
  user,
  deviceZone,
  demo,
  stamp = Date.now(),
  { compact = false } = {},
) {
  const reader = readerFor(db);
  db.exec('BEGIN');
  try {
    // A separate SQLite writer has no access to our temporary triggers.
    // Inspect data_version within the same read snapshot as the projections.
    const player = publicProfile(db, user, deviceZone);
    const version = reader.external.get().data_version;
    if (reader.version !== version) {
      reader.entries.clear();
      reader.bytes = 0;
      db.exec('DELETE FROM private_state_cache');
      reader.version = version;
    }
    const { domains, health, taskSummary: summary } = localProjection(db, reader, player, stamp, compact);
    const report = supplyReport(db, user.id);
    const result = {
      player,
      taskSummary: summary,
      focus: focusSummary(db, user.id, stamp),
      supplyReport: report,
      attention: attentionSignals(db, user.id, player.timezone, stamp, report),
      personal: personalSummary(db, user.id, player.timezone, stamp),
      membership: db.prepare('SELECT plan,expires_ms AS expiresAt FROM player_memberships WHERE owner_id=? AND expires_ms>?')
        .get(user.id, stamp) ?? null,
      domains: { ...domains, ...liveDomainFields(db, user.id, { sparseAchievements: true }) },
      health,
      shadow: shadowPreferences(db, user.id),
      config: publicConfig(db, user, demo),
    };
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    reader.version = null;
    throw error;
  }
}
