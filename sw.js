/* بورد الحصص — service worker */
const CACHE='eng-board-v42';
const ASSETS=['./','index.html','manifest.webmanifest','icon-192.png','icon-512.png','icon-maskable-512.png','apple-touch-icon.png'];

self.addEventListener('install',e=>{
  e.waitUntil(
    caches.open(CACHE)
      .then(c=>Promise.all(ASSETS.map(a=>c.add(new Request(a,{cache:'reload'})))))
      .then(()=>self.skipWaiting())
  );
});

self.addEventListener('activate',e=>{
  e.waitUntil(
    caches.keys()
      .then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  const url=new URL(e.request.url);
  if(url.origin!==self.location.origin)return; // supabase + cdn: always network
  if(e.request.mode==='navigate'){
    const isApp=url.pathname.endsWith('/')||url.pathname.endsWith('index.html');
    e.respondWith(
      fetch(new Request(e.request,{cache:'no-cache'}))
        .then(r=>{if(isApp){const cp=r.clone();caches.open(CACHE).then(c=>c.put('index.html',cp)).catch(()=>{});}return r;})
        .catch(()=>caches.match('index.html'))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(hit=>hit||fetch(e.request).then(r=>{
      const cp=r.clone();caches.open(CACHE).then(c=>c.put(e.request,cp)).catch(()=>{});return r;
    }))
  );
});

self.addEventListener('push',e=>{
  let d={};try{d=e.data?e.data.json():{};}catch(_){d={title:'بورد الحصص',body:e.data&&e.data.text()};}
  e.waitUntil(self.registration.showNotification(d.title||'بورد الحصص',{body:d.body||'',tag:d.tag||undefined,icon:'icon-192.png',badge:'icon-192.png',dir:'rtl',lang:'ar',data:{url:d.url||'./'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||'./';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const c of list){if('focus' in c)return c.focus();}
    return clients.openWindow(url);
  }));
});
