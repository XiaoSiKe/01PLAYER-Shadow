import { createHash } from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { reportPreferences, validEditionId } from '../shared/daily-report.js';
import { localDay, problem } from './domain-common.mjs';
import { localTimestamp } from './health-input.mjs';
import { dailyReport, deliverReport } from './daily-report.mjs';
import { createEditionReports } from './report-editions.mjs';
import { seal, unseal } from './secrets.mjs';

function subscriptionId(subscription) {
  let url;
  try { url = new URL(subscription?.endpoint); } catch { /* Invalid device registration. */ }
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.href.length > 4096 ||
      !/^(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)*notify\.windows\.com)$/i.test(url.hostname))
    problem(400,'此浏览器的推送地址暂不支持。');
  for (const [field,size] of [['p256dh',65],['auth',16]]) {
    const value = subscription.keys?.[field];
    if (typeof value !== 'string' || !/^[\w-]+={0,2}$/.test(value) || Buffer.from(value,'base64url').length !== size)
      problem(400,'设备通知凭证无效，请重新开启通知。');
  }
  return createHash('sha256').update(url.href).digest('hex');
}

export function reportDelivery({db,key,accountRevision,send = sendNotification}) {
  let keys, stopped = false, running = false;
  function identity() {
    if (!keys) {
      const row = db.prepare('SELECT * FROM report_push_identity WHERE id=1').get();
      if (row) keys = {publicKey:row.public_key,privateKey:unseal(key,row.sealed_private_key,'report-vapid')};
      else {
        keys = generateVAPIDKeys();
        db.prepare('INSERT INTO report_push_identity VALUES(1,?,?)').run(keys.publicKey,seal(key,keys.privateKey,'report-vapid'));
      }
    }
    return keys;
  }
  function subscribe(owner, body) {
    const id = subscriptionId(body);
    const revision = accountRevision(owner);
    if (revision == null) problem(403,'当前账号不可接收通知。');
    const device = {endpoint:body.endpoint,keys:{p256dh:body.keys.p256dh,auth:body.keys.auth}};
    const prior = db.prepare('SELECT owner_id,account_revision,subscription FROM report_push_devices WHERE id=?').get(id);
    if (prior?.owner_id === owner && prior.account_revision === revision &&
        unseal(key,prior.subscription,owner+':'+id) === JSON.stringify(device)) return {ok:true};
    if (db.prepare('SELECT count(*) AS n FROM report_push_devices WHERE owner_id=? AND id<>?').get(owner,id).n >= 24)
      problem(409,'此账号已登记的通知设备过多。');
    db.prepare('INSERT OR REPLACE INTO report_push_devices(id,owner_id,account_revision,subscription) VALUES(?,?,?,?)')
      .run(id,owner,revision,seal(key,JSON.stringify(device),owner+':'+id));
    return {ok:true};
  }
  const generated=createEditionReports({db,key,accountRevision});
  function current(player,stamp=Date.now(),summary,edition) {
    if (edition && !validEditionId(edition)) problem(400,'报别无效。');
    return player.preferences.reportEditions ? generated.current(player,stamp,edition) :
      deliverReport(db,dailyReport(db,player,stamp,summary),stamp);
  }
  async function sendToDevices(owner,day,edition,stamp) {
    const devices=edition ? db.prepare(`SELECT d.* FROM report_push_devices d
      LEFT JOIN report_edition_deliveries r ON r.owner_id=d.owner_id AND r.device_id=d.id AND r.day=? AND r.edition=?
      WHERE d.owner_id=? AND r.delivered_at IS NOT ? AND coalesce(r.retry_at,0)<=?`).all(day,edition,owner,day,stamp) :
      db.prepare('SELECT * FROM report_push_devices WHERE owner_id=? AND sent_day IS NOT ? AND retry_at<=?').all(owner,day,stamp);
    for (const device of devices) {
      if (stopped) return;
      if (accountRevision(owner) !== device.account_revision) continue;
      try {
        const subscription = JSON.parse(unseal(key,device.subscription,owner+':'+device.id));
        await send(subscription,JSON.stringify({owner,day,...(edition && {edition})}),{
          vapidDetails:{subject:'https://club.01aiedu.com/',...identity()},TTL:3600,timeout:7000,urgency:'normal',
        });
        if (stopped) return;
        if (edition) db.prepare(`INSERT INTO report_edition_deliveries(owner_id,device_id,day,edition,delivered_at,retry_at)
          SELECT ?,id,?,?,?,0 FROM report_push_devices WHERE id=? AND subscription=?
          ON CONFLICT(owner_id,device_id,day,edition) DO UPDATE SET delivered_at=excluded.delivered_at,retry_at=0`)
          .run(owner,day,edition,day,device.id,device.subscription);
        else db.prepare('UPDATE report_push_devices SET sent_day=?,retry_at=0 WHERE id=? AND subscription=?').run(day,device.id,device.subscription);
      } catch (error) {
        if (stopped) return;
        if ([404,410].includes(error.statusCode)) db.prepare('DELETE FROM report_push_devices WHERE id=? AND subscription=?').run(device.id,device.subscription);
        else if (edition) db.prepare(`INSERT INTO report_edition_deliveries(owner_id,device_id,day,edition,retry_at)
          SELECT ?,id,?,?,? FROM report_push_devices WHERE id=? AND subscription=?
          ON CONFLICT(owner_id,device_id,day,edition) DO UPDATE SET retry_at=excluded.retry_at`)
          .run(owner,day,edition,stamp+300000,device.id,device.subscription);
        else db.prepare('UPDATE report_push_devices SET retry_at=? WHERE id=? AND subscription=?').run(stamp+300000,device.id,device.subscription);
      }
    }
  }
  async function tick(stamp = Date.now()) {
    if (running || stopped) return;
    running = true;
    try {
      const players = db.prepare('SELECT p.id,p.timezone,s.preferences FROM players p LEFT JOIN player_settings s ON s.owner_id=p.id').all();
      for (const row of players) {
        if (stopped) return;
        const preferences=JSON.parse(row.preferences || '{}');
        if (preferences.notifications===false || preferences.background===false || accountRevision(row.id)==null) continue;
        const player={...row,preferences};
        if (preferences.reportEditions) {
          const report=current(player,stamp);
          for (const item of report.editions) {
            if (stopped) return;
            if (item.body && !item.readAt) await sendToDevices(row.id,report.day,item.id,stamp);
          }
          continue;
        }
        if (localTimestamp(stamp,row.timezone).slice(11,16)<reportPreferences(preferences).reportTime) continue;
        const day=localDay(stamp,row.timezone);
        const receipt=db.prepare('SELECT read_at FROM daily_report_messages WHERE owner_id=? AND day=?').get(row.id,day);
        if (receipt?.read_at) continue;
        if (receipt && !db.prepare('SELECT 1 FROM report_push_devices WHERE owner_id=? AND sent_day IS NOT ? AND retry_at<=? LIMIT 1').get(row.id,day,stamp)) continue;
        if (current(player,stamp).message) await sendToDevices(row.id,day,null,stamp);
      }
    } finally { running = false; }
  }
  const timer = setInterval(() => tick().catch(() => console.error('日报投递暂未完成，将在下轮重试。')),60000).unref();
  return {publicKey:() => identity().publicKey,subscribe,tick,current,close() { stopped = true; generated.close(); clearInterval(timer); }};
}
