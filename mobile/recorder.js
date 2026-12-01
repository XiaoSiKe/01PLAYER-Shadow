import * as SQLite from 'expo-sqlite';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Crypto from 'expo-crypto';
import { requireNativeModule, requireOptionalNativeModule } from 'expo';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import * as store from './run-store.mjs';

const task = 'lingyi.running.location.v1';
const gnss = Platform.OS === 'android' ? requireOptionalNativeModule('RunGnss') : null;
const processId = Platform.OS === 'ios' ? requireNativeModule('RunProcess').id : null;
export const usbPreview = Boolean(gnss?.usbPreview);
let db;
const database = () => (db ??= store.initialize(SQLite.openDatabaseSync('lingyi-runs.sqlite')));
let queue = Promise.resolve();
function serial(fn) {
  const next = queue.then(fn);
  queue = next.catch(() => {});
  return next;
}
export function lastOwner() {
  return store.offlineOwner(database());
}

async function permissionProblem() {
  const precise =
    Platform.OS === 'android'
      ? await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION)
      : (await Location.getForegroundPermissionsAsync()).granted;
  if (!precise) return '定位权限已关闭，已在最后有效定位处暂停。请恢复权限后继续。';
  const enabled =
    Platform.OS === 'android' ? gnss.enabled() : await Location.hasServicesEnabledAsync();
  return enabled ? '' : '系统定位已关闭，已在最后有效定位处暂停。请开启定位后继续。';
}
if (Platform.OS === 'ios')
  TaskManager.defineTask(task, async ({ data, error }) => {
    if (error) {
      const problem = await permissionProblem();
      if (problem) {
        store.interrupted(database(), lastOwner(), problem);
        await stop();
      }
    } else if (Array.isArray(data?.locations)) {
      store.appendPoints(database(), data.locations, Date.now(), processId);
    }
  });
async function drain(id) {
  if (Platform.OS !== 'android' || !id) return;
  for (;;) {
    const rows = await gnss.batch(id);
    if (!rows.length) return;
    const fixes = rows.map(([timestamp, latitude, longitude, accuracy]) => ({
      timestamp,
      coords: { latitude, longitude, accuracy },
    }));
    store.appendPoints(database(), fixes);
    await gnss.prune(id, rows[rows.length - 1][0]);
  }
}
async function stop() {
  if (Platform.OS === 'android') {
    gnss.stop();
    return;
  }
  if (await Location.hasStartedLocationUpdatesAsync(task))
    await Location.stopLocationUpdatesAsync(task);
}
async function askPermission() {
  if (Platform.OS === 'android') {
    if (!gnss) throw Error('此安装包缺少定位组件，请重新安装零一玩家原生版。');
    const fine = PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
    const result = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
      fine,
    ]);
    if (result[fine] !== PermissionsAndroid.RESULTS.GRANTED)
      throw Error('开始跑步需要精确位置，请在系统设置中允许。');
    if (!gnss.enabled()) throw Error('请开启手机定位后再开始跑步。');
    if (Platform.Version >= 33)
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    return;
  }
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw Error('请在系统设置中允许零一玩家使用定位。');
  if (!(await Location.hasServicesEnabledAsync())) throw Error('请先开启手机定位服务。');
}
async function start(id) {
  if (Platform.OS === 'android') {
    gnss.start(id);
    return;
  }
  await Location.startLocationUpdatesAsync(task, {
    accuracy: Location.Accuracy.BestForNavigation,
    distanceInterval: 2,
    activityType: Location.ActivityType.Fitness,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    deferredUpdatesInterval: 0,
  });
}
async function bindOwner(owner) {
  const previous = lastOwner();
  if (previous === owner) return;
  const old = previous && store.status(database(), previous, Date.now()).active;
  if (old?.status === 'running') {
    await stop();
    await drain(old.id);
  }
  store.bind(database(), owner, Date.now());
}
async function checkProcess() {
  const d = database(),
    owner = lastOwner();
  if (
    owner &&
    processId &&
    AppState.currentState === 'active' &&
    store.needsForegroundRecovery(d, owner, processId)
  ) {
    store.interrupted(d, owner, '手机应用曾被终止，已按有效定位分段保存。请点继续恢复记录。');
    await stop();
  }
}
export function restoreForeground() {
  return serial(checkProcess);
}
async function dispatch(action, owner, extra) {
  await checkProcess();
  if (action === 'forget') {
    await bindOwner(null);
    return {};
  }
  if (!owner || typeof owner !== 'string' || owner.length > 160)
    throw Error('请先登录，再记录跑步。');
  if (action === 'bind') await bindOwner(owner);
  if (lastOwner() !== owner) throw Error('账号已切换，请重新打开跑步记录。');
  const d = database();
  if (action === 'pending') return store.pending(d, owner);
  if (action === 'chunk') return store.chunk(d, owner, extra.id, extra.index);
  if (action === 'ack') {
    store.ack(d, owner, extra.id);
    return {};
  }
  const requestedAt = Date.now();
  const previous = store.status(d, owner, requestedAt).active;
  if (previous?.status === 'running') {
    const problem = await permissionProblem();
    const tracking =
      Platform.OS === 'android'
        ? gnss.active() === previous.id
        : await Location.hasStartedLocationUpdatesAsync(task);
    if (problem || !tracking || action === 'pause' || action === 'finish') await stop();
    await drain(previous.id);
    if (problem || !tracking) store.interrupted(d, owner, problem || undefined);
  }
  if ((action === 'start' && !previous) || (action === 'resume' && previous?.status === 'paused')) {
    await askPermission();
    const id = store.change(d, owner, action, Date.now(), {
      processId,
      id: Crypto.randomUUID(),
      targetMeters: extra.targetMeters,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    try {
      await start(id);
    } catch (error) {
      store.change(d, owner, 'pause', Date.now());
      throw error;
    }
  } else if (action === 'finish' || action === 'pause') {
    store.change(d, owner, action, requestedAt);
  } else if (!['bind', 'status', 'start', 'resume'].includes(action)) {
    throw Error('未知的跑步操作。');
  }
  return store.status(d, owner, Date.now());
}
export function command(action, owner, extra = {}) {
  return serial(() => dispatch(action, owner, extra));
}
