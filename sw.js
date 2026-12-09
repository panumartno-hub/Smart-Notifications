importScripts('config.js');
const C='nadngan-v5';const FILES=['./','index.html','manifest.json','config.js','icon-180.png','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);if(u.origin!==location.origin)return;e.respondWith(fetch(e.request).then(r=>{if(r.ok){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('index.html'))))});
// a push carries no text; fetch the due reminders from the push server and show them
self.addEventListener('push',e=>{e.waitUntil((async()=>{let items=[];
  try{const sub=await self.registration.pushManager.getSubscription();const api=String(self.PUSH_API||'').replace(/\/$/,'');
    const r=await fetch(api+'/due',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:sub.endpoint})});items=(await r.json()).due||[]}catch(err){}
  if(!items.length)items=[{title:'นัดงาน',body:'มีนัดใกล้ถึงเวลาแล้ว เปิดแอปเพื่อดู',tag:'generic'}];
  await Promise.all(items.map(x=>self.registration.showNotification(x.title,{body:x.body,tag:x.tag||undefined,icon:'icon-192.png',badge:'icon-192.png'})))})())});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>l[0]?l[0].focus():self.clients.openWindow('./')))});
