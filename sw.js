/* Service worker : l'appli s'ouvre tout de suite, et se met à jour derrière. */
// v3 : la v2 gardait aussi les réponses du serveur du PC (voir plus bas) ;
// changer de nom purge ces vieilles copies à l'activation.
const CACHE = 'suivi-input-v3';
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Prévient les pages ouvertes qu'une version plus récente vient d'arriver.
async function previenirLesPages(){
  const pages = await self.clients.matchAll({ type: 'window' });
  pages.forEach(p => p.postMessage({ type: 'maj' }));
}

// Va chercher la page, range la copie, et signale si elle a changé.
async function rafraichir(req){
  let res;
  try{
    res = await fetch(req);
  }catch(err){
    return null;                       // hors ligne ou réseau qui a lâché
  }
  if(!res || !res.ok) return res || null;
  try{
    const pourLeCache = res.clone();
    const pourComparer = res.clone();
    const cache = await caches.open(CACHE);
    const avant = await cache.match('./index.html');
    const ancien = avant ? await avant.text() : '';
    const nouveau = await pourComparer.text();
    await cache.put('./index.html', pourLeCache);
    if(ancien && ancien !== nouveau) await previenirLesPages();
  }catch(err){ /* le cache peut refuser : ça ne doit pas casser la page */ }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if(req.method !== 'GET') return;

  // La page elle-même : le cache d'abord, le réseau derrière.
  //
  // Elle attendait le réseau avant de s'afficher. Avec une connexion qui
  // décroche, l'ouverture durait aussi longtemps que le réseau mettait à
  // répondre — 20 s mesurées — alors qu'une copie parfaitement bonne dormait
  // dans le cache. On rend donc cette copie tout de suite et on va chercher la
  // nouvelle version en parallèle : elle est rangée pour la prochaine fois, et
  // si elle a changé, la page en est avertie et se recharge quand c'est sûr.
  if(req.mode === 'navigate'){
    const reseau = rafraichir(req);
    e.waitUntil(reseau);
    e.respondWith(
      caches.match('./index.html')
        .then(hit => hit || reseau.then(r => r || caches.match('./index.html')))
    );
    return;
  }

  // LES FICHIERS DE L'APPLI, ET EUX SEULS. Ce qui n'est pas dans ASSETS
  // passe tout droit au réseau, sans copie : les questions au serveur du
  // PC surtout — `donnees` et `health`. Le cache les gardait, et l'appli
  // relisait sans fin la première réponse : elle ne voyait jamais ce que
  // l'autre appareil venait d'envoyer, et ses propres envois étaient
  // refusés comme fondés sur une vieille version.
  const u = new URL(req.url);
  const fichiers = ASSETS.map(a => new URL(a, self.registration.scope));
  if(!fichiers.some(f => f.origin === u.origin && f.pathname === u.pathname)) return;

  // Le reste : le cache d'abord, le réseau ensuite.
  e.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if(res && res.ok && new URL(req.url).origin === self.location.origin){
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => hit))
  );
});
