import { useEffect, useRef, useState } from 'react';
import { isCurrentPlayer, playerPath, request } from './api';
import { deviceRequest } from './run-native';

const nativeDelivery = () => Boolean(window.__shadowDelivery);
export function notificationPermission(ask = false) {
  if (nativeDelivery()) return deviceRequest('shadow-delivery', ask ? 'authorize' : 'permission');
  if (!('Notification' in window)) return Promise.resolve('unsupported');
  return ask ? Notification.requestPermission() : Promise.resolve(Notification.permission);
}

// The OS owns permission on this device. Recheck it when returning from system settings.
export function useDelivery(player, sessionReady, applyReport, generating) {
  const [permission, setPermission] = useState('default');
  const [error, setError] = useState('');
  const owner = player?.id;
  const background = player?.preferences?.background !== false;
  const notifications = player?.preferences?.notifications !== false;
  const pushOwner = useRef(null);
  useEffect(() => {
    let active = true;
    const check = () => {
      notificationPermission().then(value => { if (active) setPermission(value); }).catch(() => {});
      if (!nativeDelivery() || !sessionReady) return;
      deviceRequest('shadow-delivery','configure',owner || '',{background,notifications})
        .then(() => { if (active) setError(''); })
        .catch(e => { if (active) setError(e.message); });
    };
    check();
    for (const name of ['focus','lingyi-run-ready','lingyi-run-foreground']) window.addEventListener(name,check);
    return () => {
      active = false;
      for (const name of ['focus','lingyi-run-ready','lingyi-run-foreground']) window.removeEventListener(name,check);
    };
  }, [owner, background, notifications, sessionReady]);
  useEffect(() => {
    if (!sessionReady || nativeDelivery() || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    let active = true;
    async function configure() {
      const enabled = owner && background && notifications;
      const prior = await navigator.serviceWorker.getRegistration('/player/');
      if (!active) return;
      for (const notice of await prior?.getNotifications() || []) {
        if (notice.tag.startsWith('shadow-report-') && (!enabled || notice.data?.owner !== owner)) notice.close();
      }
      if (!active) return;
      if (!enabled || permission === 'denied') {
        const subscription = await prior?.pushManager.getSubscription();
        if (active) await subscription?.unsubscribe();
        return;
      }
      if (permission !== 'granted') return;
      const {publicKey} = await request(playerPath+'daily-report/push-key',undefined,undefined,{expectedIdentity:owner});
      await navigator.serviceWorker.register('/player/report-worker.js',{scope:'/player/'});
      const registration = await navigator.serviceWorker.ready;
      if (!active || !isCurrentPlayer(owner)) return;
      const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
        userVisibleOnly:true,applicationServerKey:Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)),
      });
      if (!active || !isCurrentPlayer(owner)) return;
      await request(playerPath+'daily-report/subscribe',subscription.toJSON(),undefined,{expectedIdentity:owner});
      if (active) { pushOwner.current = owner; setError(''); }
    }
    const connect = () => configure().catch(() => { if (active) setError('浏览器后台推送暂未连接，应用内仍会收到日报。'); });
    connect();
    window.addEventListener('online',connect);
    return () => { active = false; pushOwner.current = null; window.removeEventListener('online',connect); };
  }, [owner,background,notifications,permission,sessionReady]);
  useEffect(() => {
    if (!sessionReady || !owner) return;
    let busy = false, live = true;
    const controller = new AbortController();
    async function poll() {
      if (busy || (document.hidden && (!background || nativeDelivery() || pushOwner.current === owner))) return;
      busy = true;
      try {
        const report = await request(playerPath+'daily-report',undefined,undefined,{signal:controller.signal,expectedIdentity:owner});
        if (!live || !isCurrentPlayer(owner) || report.owner !== owner) return;
        applyReport(report);
        if (!document.hidden || !notifications || !report.background || !report.message || report.message.readAt ||
            window.Notification?.permission !== 'granted') return;
        const key = 'shadow-report-delivered:' + owner;
        const previous = JSON.parse(localStorage.getItem(key) || 'null');
        const ids = new Set(previous?.day === report.day ? previous.ids : []);
        // A legacy message covers all its cards. Each custom edition has its own read and delivery state.
        const notices = report.editions
          ? report.editions.filter(item => item.body && !item.readAt).map(item => ({
              ids:[item.id], edition:item.id, title:item.name, body:item.body.slice(0,240),
            }))
          : [{ids:report.cards.map(card => card.id), edition:report.edition, ...report.message}];
        for (const notice of notices) {
          if (!live || !document.hidden || !isCurrentPlayer(owner)) return;
          if (notice.ids.every(id => ids.has(id))) continue;
          try { await showReportNotice(owner,report.day,notice.body,notice.edition,notice.title); }
          catch { continue; } // Retry this edition on a later poll without blocking the others.
          if (!live || !isCurrentPlayer(owner)) return;
          for (const id of notice.ids) ids.add(id);
          localStorage.setItem(key,JSON.stringify({day:report.day,ids:[...ids]}));
        }
      } catch { /* Offline or suspended pages reconnect on the next tick or on return. */ }
      finally { busy = false; }
    }
    const timer = setInterval(poll,generating ? 4000 : 60000);
    document.addEventListener('visibilitychange',poll);
    window.addEventListener('online',poll);
    window.addEventListener('focus',poll);
    return () => { live = false; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange',poll);
      window.removeEventListener('online',poll); window.removeEventListener('focus',poll); };
  }, [owner,background,notifications,sessionReady,applyReport,generating]);
  return { permission, setPermission, error };
}

async function showReportNotice(owner, day, body, edition, name) {
  const title='Shadow '+(name || (edition==='morning'?'早报':edition==='evening'?'晚报':'日报'));
  const options = {body,tag:'shadow-report-' + owner + '-' + day+(edition?'-'+edition:''),data:{owner,day}};
  if ('serviceWorker' in navigator) {
    await navigator.serviceWorker.register('/player/report-worker.js', {scope:'/player/'});
    const worker = await navigator.serviceWorker.ready;
    if (isCurrentPlayer(owner)) await worker.showNotification(title,options);
  } else {
    const notice = new Notification(title,options);
    notice.onclick = () => { window.focus(); location.hash = 'today?tab=report'; notice.close(); };
  }
}
