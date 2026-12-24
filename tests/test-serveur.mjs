// Le serveur du PC, de bout en bout.
//
// Ce test monte un vrai serveur et deux vrais navigateurs — un appareil
// qui a des données, un appareil neuf — et vérifie ce qui compte vraiment :
// que rien ne se perd dans l'échange, et que l'appli reste entière quand
// le PC n'est pas là.
//
// « RIEN NE SE PERD », ET DÉSORMAIS « UNE CORRECTION PASSE ». La première
// synchro gardait, jour par jour, la valeur la plus haute : rien ne se
// perdait, mais rien ne se corrigeait non plus. Chaque jour, chaque note et
// les réglages de chaque langue portent maintenant la date de leur dernière
// modification, et la plus récente l'emporte ; les données d'avant, sans
// date, se fusionnent encore à la plus haute. Ce fichier éprouve les deux,
// et aussi que l'appli servie par le PC s'y synchronise TOUTE SEULE, sans
// adresse à écrire.
//
//     node tests/test-serveur.mjs
//     BAVARD=1 node tests/test-serveur.mjs    (montre ce que chaque appareil
//                                            demande au PC, et ce qu'il répond)
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = resolve(ICI, '..');
const PORT = Number(process.env.INPUT_PORT_ESSAI || 8795);
const BASE = `http://127.0.0.1:${PORT}`;
let ok = 0, ko = 0;
const chk = (c, n, e = '') => { c ? ok++ : ko++;
  console.log(c ? '  ✓' : '  ✗ ÉCHEC', n, e === '' ? '' : JSON.stringify(e)); };
const dort = ms => new Promise(r => setTimeout(r, ms));

// Chromium : celui qui est déjà là, sinon celui de playwright.
let chromium = null;
for(const spec of ['playwright', '/opt/node22/lib/node_modules/playwright/index.mjs']){
  try{ ({ chromium } = await import(spec)); break; }catch(_){}
}
if(!chromium) throw new Error(
  'playwright est introuvable — « npm i -D playwright && npx playwright install chromium »');
const PRET = process.env.INPUT_CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const lancement = existsSync(PRET) ? { executablePath: PRET } : {};

const nid = mkdtempSync(join(tmpdir(), 'input-essai-'));
const DONNEES = join(nid, 'donnees.json');
let serveur = null, b = null;

const ETAT = langues => JSON.stringify({ languages: langues, activeIndex: 0 });
const KR = (sessions, base = 0) => ({
  id:'kr', name:'coréen', scale:'kr', theme:'coral', sessions,
  baseMinutes:base, totalMinutes:0, levelNotes:{}, dailyGoalMinutes:30 });

// Un appareil : son navigateur à lui, donc son stockage à lui. Son état
// est posé AVANT que l'appli démarre (un script d'ouverture, une seule
// fois) : servie par le PC, elle se synchronise dès qu'elle s'ouvre, et
// une première ouverture vide aurait déjà parlé au PC. `adresse` : rien
// pour la synchro automatique, une chaîne pour l'écrire dans les réglages.
async function appareil(etat, adresse = null){
  const ctx = await b.newContext({ viewport:{ width:412, height:915 },
    hasTouch:true, isMobile:true });
  await ctx.addInitScript(([e, a]) => {
    if(sessionStorage.getItem('pose')) return;
    sessionStorage.setItem('pose', '1');
    if(e) localStorage.setItem('inputTrackerV2', e);
    if(a) localStorage.setItem('inputServeur', a);
  }, [etat || '', adresse || '']);
  const p = await ctx.newPage();
  const fautes = [];
  p.on('pageerror', e => fautes.push(e.message));
  if(process.env.BAVARD) p.on('request', r => { if(/donnees|health/.test(r.url()))
    console.log('     ', etat ? 'avec' : 'neuf', r.method(), r.url().replace(BASE, ''),
      r.method() === 'PUT' ? (r.postData() || '').slice(0, 400) : ''); });
  if(process.env.BAVARD) p.on('response', r => { if(r.request().method() === 'PUT')
    r.text().then(t => console.log('      ←', r.status(), t)).catch(() => {}); });
  await p.goto(BASE + '/', { waitUntil:'domcontentloaded' });
  await p.waitForTimeout(2200);
  return { ctx, p, fautes };
}
// Ce que l'appareil montre, et ce qu'il a dans son stockage.
const etatDe = p => p.evaluate(() => JSON.parse(localStorage.getItem('inputTrackerV2') || '{}'));
const langueDe = async (p, nom) => ((await etatDe(p)).languages || []).find(l => l.name === nom);
// Saisir les minutes d'aujourd'hui sur le tableau de bord, comme au doigt.
async function saisitAujourdhui(p, rang, minutes){
  await p.locator('.dash-card [data-act="edit"]').nth(rang).click();
  const champ = p.locator('.dash-card .dash-input:not([hidden])');
  await champ.fill(String(minutes));
  await champ.press('Enter');
}
// Le coup d'œil au PC, sans attendre les vingt secondes : c'est ce que
// fait le retour de l'appli au premier plan.
const reveille = p => p.evaluate(() => window.dispatchEvent(new Event('focus')));
const attends = async (fn, ms = 12000) => {
  const fin = Date.now() + ms;
  for(;;){ const v = await fn(); if(v || Date.now() > fin) return v; await dort(250); }
};
const AUJ = (() => { const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; })();
const sessionsDe = p => p.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('inputTrackerV2') || '{}');
  return ((s.languages || [])[0] || {}).sessions || {};
});
const duPc = async () => (await fetch(BASE + '/donnees')).json();

try{
  serveur = spawn(process.execPath, [join(RACINE, 'input-sync.mjs')], {
    cwd: RACINE, stdio:['ignore','pipe','pipe'],
    env:{ ...process.env, INPUT_PORT:String(PORT), INPUT_DONNEES:DONNEES } });
  const journal = [];
  serveur.stdout.on('data', d => journal.push(d));
  serveur.stderr.on('data', d => journal.push(d));
  for(let i = 0; i < 60; i++){ await dort(250);
    try{ if((await fetch(BASE + '/health')).ok) break; }catch{} }

  console.log('── LE SERVEUR SERT L’APPLI, ET RIEN D’AUTRE ──');
  { const h = await (await fetch(BASE + '/health')).json();
    chk(h.ok && h.app === 'suivi-input', 'il se présente', h);
    for(const [chemin, attendu] of [['/', 200], ['/manifest.webmanifest', 200],
                                    ['/sw.js', 200], ['/icon-192.png', 200],
                                    ['/FICHE.md', 404], ['/input-sync.mjs', 404],
                                    ['/.git/config', 404]]){
      const r = await fetch(BASE + chemin);
      chk(r.status === attendu, `${chemin} → ${attendu}`, r.status);
    }
    // La liste est fermée : le serveur vit dans le dossier du dépôt, et ni
    // la fiche technique ni le .git n'ont à sortir sur le réseau.
  }

  b = await chromium.launch(lancement);

  console.log('── CE QU’UN APPAREIL A, LE PC L’A ──');
  { const a = await appareil(ETAT([KR({ '2026-10-30':45, '2026-10-31':60 }, 120)]), BASE);
    chk(a.fautes.length === 0, 'l’appli s’ouvre sans rien casser', a.fautes);
    const d = await duPc();
    chk(d.languages.length === 1, 'le PC a reçu la langue', d.languages.length);
    chk(d.languages[0].sessions['2026-10-31'] === 60, 'et ses jours', d.languages[0].sessions);
    chk(existsSync(DONNEES), 'dans un fichier qu’on peut ouvrir à la main');
    const sur = JSON.parse(readFileSync(DONNEES, 'utf8'));
    chk(sur.app === 'suivi-input' && sur.maj > 0, 'daté, et signé de l’appli', sur.maj > 0);
    await a.ctx.close(); }

  console.log('── ET UN APPAREIL NEUF REÇOIT TOUT, SANS RIEN RÉGLER ──');
  // Aucune adresse écrite : servie par le PC, l'appli le reconnaît.
  { const n = await appareil(null);
    const s = await sessionsDe(n.p);
    chk(s['2026-10-30'] === 45 && s['2026-10-31'] === 60,
      'le téléphone neuf repart avec l’historique', s);
    chk(/à jour/i.test(await n.p.evaluate(() =>
      (document.getElementById('srvLine') || {}).textContent || '')),
      'et l’appli le dit', await n.p.evaluate(() =>
        (document.getElementById('srvLine') || {}).textContent));
    const e = await etatDe(n.p);
    chk(e.languages.length === 1 && e.languages[0].dailyGoalMinutes === 30,
      'son coréen d’office a cédé devant le vrai, réglages compris', e.languages.map(l => [l.name, l.dailyGoalMinutes]));
    chk(/servie par le PC/i.test(await n.p.evaluate(() => document.getElementById('srvHint').textContent)),
      'et ses réglages disent qu’il n’y a rien à écrire');
    await n.ctx.close(); }

  console.log('── DEUX APPAREILS QUI ONT TRAVAILLÉ CHACUN DE SON CÔTÉ ──');
  // Le cas qui décide de tout : chacun a des jours que l'autre n'a pas, et
  // un jour en commun avec deux valeurs. Personne ne doit rien perdre, et
  // le jour partagé garde la plus haute — c'est la règle que l'appli
  // appliquait déjà en restaurant une sauvegarde.
  { const a = await appareil(ETAT([KR({ '2026-11-01':20, '2026-11-02':90 })]));
    await a.ctx.close();
    const c = await appareil(ETAT([KR({ '2026-11-01':50, '2026-11-03':15 })]));
    const s = await sessionsDe(c.p);
    chk(s['2026-11-02'] === 90, 'ce que l’autre avait est arrivé', s);
    chk(s['2026-11-03'] === 15, 'ce qu’on avait est resté', s);
    chk(s['2026-11-01'] === 50, 'et le jour partagé garde la valeur la plus haute', s);
    chk(s['2026-10-31'] === 60, 'sans rien perdre de l’histoire d’avant', s);
    await c.ctx.close();
    const d = await duPc();
    chk(d.languages[0].sessions['2026-11-02'] === 90
     && d.languages[0].sessions['2026-11-03'] === 15,
      'et le PC finit avec la somme des deux', d.languages[0].sessions); }

  console.log('── LES AUTRES PAGES PEUVENT LE LIRE ──');
  // Le hub sonde /health depuis sa propre adresse, et la copie de GitHub
  // Pages parle au PC depuis la sienne. Sans ces en-têtes, le navigateur
  // reçoit la réponse et refuse de la montrer : le hub accusait le
  // certificat.
  { const h = await fetch(BASE + '/health', { headers:{ origin:'http://localhost:8800' } });
    chk(h.headers.get('access-control-allow-origin') === '*', '/health se laisse lire d’ailleurs',
      h.headers.get('access-control-allow-origin'));
    const o = await fetch(BASE + '/donnees', { method:'OPTIONS', headers:{
      origin:'https://smacsmac.github.io', 'access-control-request-method':'PUT',
      'access-control-request-private-network':'true' } });
    chk(o.status === 204 && /PUT/.test(o.headers.get('access-control-allow-methods') || '')
        && o.headers.get('access-control-allow-private-network') === 'true',
      'et la question préalable de Chrome reçoit son oui', [o.status,
        o.headers.get('access-control-allow-methods'), o.headers.get('access-control-allow-private-network')]); }

  console.log('── CHACUN SON TOUR ──');
  // Un envoi fondé sur une version que quelqu'un a remplacée entre-temps
  // ne contient pas ce que l'autre vient d'apporter : il est refusé, et
  // l'appli relit.
  { const d = await duPc();
    const r = await fetch(BASE + '/donnees', { method:'PUT', headers:{ 'content-type':'application/json' },
      body: JSON.stringify({ base: d.maj - 1, languages: [] }) });
    chk(r.status === 409, 'un envoi en retard d’une version est refusé', r.status);
    chk((await duPc()).languages.length === d.languages.length, 'sans rien effacer'); }

  console.log('── UNE CORRECTION PASSE PARTOUT ──');
  // Le cas que la première synchro ne savait pas faire : 40 minutes, puis
  // corrigées à 15 sur un appareil. L'autre doit voir 15, pas garder 40.
  { const a = await appareil(null), c = await appareil(null);
    await saisitAujourdhui(a.p, 0, 40);
    const vu40 = await attends(async () => { await reveille(c.p);
      return ((await langueDe(c.p, 'coréen')) || { sessions:{} }).sessions[AUJ] === 40; });
    chk(vu40, 'ce qu’on note sur l’un arrive sur l’autre');
    await saisitAujourdhui(a.p, 0, 15);
    const vu15 = await attends(async () => { await reveille(c.p);
      return ((await langueDe(c.p, 'coréen')) || { sessions:{} }).sessions[AUJ] === 15; });
    chk(vu15, 'et la correction aussi : 15, pas 40',
      ((await langueDe(c.p, 'coréen')) || {}).sessions);
    chk((await c.p.locator('.dash-card .dash-today').first().textContent()).trim() === '15',
      'à l’écran, pas seulement dans le stockage');
    chk((await duPc()).languages.find(l => l.name === 'coréen').sessions[AUJ] === 15,
      'et le PC garde la correction');

    console.log('── SANS RIEN TOUCHER, L’AUTRE LE VOIT ARRIVER ──');
    // Pas de retour au premier plan cette fois : le coup d'œil régulier.
    await saisitAujourdhui(a.p, 0, 25);
    const seul = await attends(async () =>
      ((await langueDe(c.p, 'coréen')) || { sessions:{} }).sessions[AUJ] === 25, 30000);
    chk(seul, 'en moins d’une demi-minute, l’appli ouverte ailleurs suit');

    console.log('── UNE LANGUE SUPPRIMÉE NE REVIENT PAS ──');
    const ES = { id:'es', name:'espagnol', scale:'ds', theme:'ocean',
      sessions:{ '2026-11-05':10 }, baseMinutes:0, totalMinutes:10, levelNotes:{}, dailyGoalMinutes:0 };
    const t = await appareil(ETAT([KR({}), ES]));
    chk(!!(await duPc()).languages.find(l => l.id === 'es'), 'une deuxième langue arrive au PC');
    const deux = await attends(async () => { await reveille(a.p);
      return ((await etatDe(a.p)).languages || []).length === 2; });
    chk(deux, 'et sur l’autre appareil');
    // La supprimer sur celui-ci, comme au doigt : sa page, ses réglages.
    await a.p.locator('.dash-card[data-lang="1"] .dash-name').click();
    await a.p.waitForTimeout(700);
    await a.p.evaluate(() => {
      const page = [...document.querySelectorAll('.page')].find(x => !x.inert && x.querySelector('[data-el="settings"]'));
      page.querySelector('[data-el="settings"]').click();
    });
    await a.p.waitForTimeout(300);
    await a.p.click('#deleteLangBtn');
    await a.p.click('#confirmDelBtn');
    const partie = await attends(async () => !(await duPc()).languages.find(l => l.id === 'es'));
    chk(partie, 'supprimée sur l’un, elle quitte le PC');
    // L'appareil qui l'avait encore, intacte, la rendrait avec l'ancienne
    // synchro. Plus maintenant.
    const ailleurs = await attends(async () => { await reveille(t.p);
      return !((await etatDe(t.p)).languages || []).find(l => l.id === 'es'); });
    chk(ailleurs, 'et l’appareil qui l’avait encore la laisse partir');
    await dort(3500);
    chk(!(await duPc()).languages.find(l => l.id === 'es'), 'sans la renvoyer au PC');
    chk(a.fautes.length + c.fautes.length + t.fautes.length === 0, 'aucune erreur de page',
      [...a.fautes, ...c.fautes, ...t.fautes]);

    console.log('── DEUX ONGLETS DE LA MÊME ADRESSE ──');
    // Le hub et un onglet de Chrome sur la même adresse partagent un seul
    // stockage : ce que l'un écrit, l'autre le prend, sans passer par le PC.
    const deuxieme = await a.ctx.newPage();
    await deuxieme.goto(BASE + '/', { waitUntil:'domcontentloaded' });
    await deuxieme.waitForTimeout(1500);
    await saisitAujourdhui(deuxieme, 0, 33);
    await a.p.waitForTimeout(400);
    chk((await a.p.locator('.dash-card .dash-today').first().textContent()).trim() === '33',
      'le premier onglet montre ce que le second vient d’écrire');
    // Le premier enregistre à son tour (il change d'allure sur sa page) :
    // avant, il réécrivait le stockage avec SA mémoire, sans le 33.
    await a.p.evaluate(() => {
      const page = [...document.querySelectorAll('.page')].find(x => !x.inert && x.querySelector('.mini-seg'));
      [...page.querySelectorAll('.mini-seg button')].find(x => !x.classList.contains('active')).click();
    });
    await a.p.waitForTimeout(300);
    chk(((await langueDe(deuxieme, 'coréen')) || { sessions:{} }).sessions[AUJ] === 33,
      'et ne l’efface pas en enregistrant à son tour');
    await Promise.all([a.ctx.close(), c.ctx.close(), t.ctx.close()]); }

  console.log('── LE CORÉEN D’OFFICE NE S’IMPOSE PAS ──');
  // Un appareil neuf a un coréen vide, posé d'office. Face à un PC dont la
  // langue s'appelle autrement, il doit s'effacer — pas se répandre.
  { const vide = await fetch(BASE + '/donnees', { method:'PUT', headers:{ 'content-type':'application/json' },
      body: JSON.stringify({ languages:[{ id:'ko', name:'korean', scale:'kr', theme:'jade',
        sessions:{ '2026-11-06':20 }, baseMinutes:0, totalMinutes:20, levelNotes:{}, dailyGoalMinutes:45 }] }) });
    chk(vide.ok, 'le PC n’a plus qu’une langue, nommée autrement');
    const n = await appareil(null);
    const e = await etatDe(n.p);
    chk(e.languages.length === 1 && e.languages[0].name === 'korean',
      'l’appareil neuf n’a que la langue du PC', e.languages.map(l => l.name));
    await dort(3000);
    chk((await duPc()).languages.length === 1, 'et le PC n’a rien reçu de plus',
      (await duPc()).languages.map(l => l.name));
    chk(n.fautes.length === 0, 'sans erreur de page', n.fautes);
    await n.ctx.close(); }

  console.log('── SANS SERVEUR, L’APPLI RESTE ENTIÈRE ──');
  // La situation la plus fréquente : on est dans l'autobus. Le PC ne
  // répond pas, et ce n'est pas une panne — l'appli doit s'ouvrir, écrire
  // et compter comme si de rien n'était.
  { const ctx = await b.newContext({ viewport:{ width:412, height:915 },
      hasTouch:true, isMobile:true });
    const p = await ctx.newPage();
    const fautes = [];
    p.on('pageerror', e => fautes.push(e.message));
    await p.goto(BASE + '/', { waitUntil:'domcontentloaded' });
    await p.evaluate(e => {
      localStorage.setItem('inputTrackerV2', e);
      localStorage.setItem('inputServeur', 'http://127.0.0.1:9');   // personne
    }, ETAT([KR({ '2026-11-04':25 })]));
    await p.reload({ waitUntil:'domcontentloaded' });
    await p.waitForTimeout(2500);
    chk(fautes.length === 0, 'aucune erreur de page quand le PC manque', fautes);
    const s = await sessionsDe(p);
    chk(s['2026-11-04'] === 25, 'les données du téléphone sont intactes', s);
    chk((await p.evaluate(() =>
      (document.getElementById('srvLine') || {}).textContent || '')).trim() === '',
      'et l’appli ne crie pas : être dehors est normal');
    await ctx.close(); }

  console.log('── UN ENVOI ABÎMÉ NE CASSE RIEN ──');
  { const avant = await duPc();
    const r = await fetch(BASE + '/donnees', { method:'PUT',
      headers:{ 'content-type':'application/json' }, body:'{"pas":"ça"}' });
    chk(r.status === 400, 'un corps sans langues est refusé', r.status);
    const apres = await duPc();
    chk(JSON.stringify(avant.languages) === JSON.stringify(apres.languages),
      'et le fichier du PC n’a pas bougé'); }
}finally{
  if(b) await b.close().catch(() => {});
  if(serveur) serveur.kill();
  rmSync(nid, { recursive:true, force:true });
}

console.log(`\n${ok} réussites, ${ko} échecs`);
process.exit(ko ? 1 : 0);
