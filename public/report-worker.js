self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const {owner,day,edition} = event.data?.json() || {};
    if (typeof owner !== 'string' || typeof day !== 'string') return;
    const response = await fetch('/api/player/v1/daily-report'+(edition?'?edition='+encodeURIComponent(edition):''),{credentials:'same-origin',cache:'no-store',headers:{'X-Player-Identity':owner}});
    if (!response.ok) return;
    const report = await response.json();
    if (report.owner !== owner || report.day !== day || !report.background || !report.notifications || !report.message || report.message.readAt) return;
    await self.registration.showNotification('Shadow '+(report.message.title || (edition==='morning'?'早报':edition==='evening'?'晚报':'日报')),{body:report.message.body,tag:'shadow-report-'+owner+'-'+day+(edition?'-'+edition:''),data:{owner,day}});
  })());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL('./#today?tab=report',self.registration.scope).href;
    const clients = await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const page = clients.find(client => client.url.split('#')[0] === url.split('#')[0]);
    if (page) { await page.navigate(url); await page.focus(); }
    else await self.clients.openWindow(url);
  })());
});
