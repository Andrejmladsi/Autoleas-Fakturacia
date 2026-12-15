// Autoleas Fakturácia – lokálny server.
// Spustenie: npm start  -> otvorte http://localhost:3000
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const KOREN = path.join(__dirname, '..');
const ENV_SUBOR = path.join(KOREN, '.env');
if (fs.existsSync(ENV_SUBOR)) process.loadEnvFile(ENV_SUBOR);

const { db, konfiguracia, ChybaDb, kontext } = require('./supabase');
const registre = require('./registre');

const PORT = Number(process.env.PORT) || 3000;
const VEREJNE = path.join(KOREN, 'public');

// ---------------------------------------------------------------------
// Pomocné funkcie
// ---------------------------------------------------------------------
const POLIA_ODBERATEL = ['typ', 'nazov', 'meno', 'priezvisko', 'ico', 'dic', 'ic_dph', 'ulica', 'mesto', 'psc', 'krajina',
  'email', 'telefon', 'register', 'peppol_id', 'efaktura', 'zdroj_udajov'];
const POLIA_AUTO = ['vin', 'ecv', 'znacka', 'model', 'rok', 'palivo', 'denna_sadzba', 'stav'];
const POLIA_PRENAJOM = ['auto_id', 'odberatel_id', 'datum_od', 'datum_do', 'denna_sadzba', 'poznamka'];

function vyber(data, polia) {
  const v = {};
  for (const p of polia) {
    if (data[p] === undefined) continue;
    v[p] = typeof data[p] === 'string' ? data[p].trim() || null : data[p];
  }
  return v;
}

function cislo(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new ChybaDb('Neplatné ID.', 400);
  return n;
}

function dnes() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function jeDatum(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

function pripravOdberatela(b) {
  const o = vyber(b, POLIA_ODBERATEL);
  for (const k of ['ico', 'dic']) if (o[k]) o[k] = o[k].replace(/\s+/g, '');
  if (o.ic_dph) o.ic_dph = o.ic_dph.replace(/\s+/g, '').toUpperCase();
  if (o.krajina) o.krajina = o.krajina.toUpperCase();
  if (o.typ === 'osoba') o.nazov = '-'; // názov sa v databáze zloží z mena a priezviska
  if (o.efaktura === null) delete o.efaktura;
  return o;
}

function pripravAuto(b) {
  const a = vyber(b, POLIA_AUTO);
  if (a.vin) a.vin = a.vin.toUpperCase().replace(/\s+/g, '');
  if (a.ecv) a.ecv = a.ecv.toUpperCase().replace(/\s+/g, '');
  if (a.rok === '') a.rok = null;
  return a;
}

// ---------------------------------------------------------------------
// API
// ---------------------------------------------------------------------
const trasy = [];
const trasa = (metoda, vzor, fn) => {
  const kluce = [];
  const re = new RegExp('^' + vzor.replace(/:(\w+)/g, (_, k) => (kluce.push(k), '([^/]+)')) + '$');
  trasy.push({ metoda, re, kluce, fn });
};

trasa('GET', '/api/stav', async () => {
  const k = konfiguracia();
  if (!k.nastavene) return { pripojene: false, sprava: 'Chýba súbor .env alebo v ňom nie je SUPABASE_URL a SUPABASE_SECRET_KEY.' };
  try {
    await db.vyber('pouzivatelia', 'select=id&limit=1');
    return { pripojene: true, url: k.url };
  } catch (e) {
    return { pripojene: false, sprava: e.message };
  }
});

trasa('GET', '/api/pouzivatelia', () => db.vyber('pouzivatelia', 'aktivny=is.true&order=id.asc'));

trasa('GET', '/api/prehlad', async () => {
  const [prehlad] = await db.vyber('v_prehlad');
  const d = dnes();
  const [poSplatnosti, naFakturaciu, najblizsie, vraciaSa] = await Promise.all([
    db.vyber('v_faktury', 'po_splatnosti=is.true&order=datum_splatnosti.asc&limit=5'),
    db.vyber('v_prenajmy', `stav=neq.zruseny&faktura_id=is.null&datum_do=lte.${d}&order=fakturovat_do.asc`),
    db.vyber('v_prenajmy', `stav=eq.rezervacia&datum_od=gte.${d}&order=datum_od.asc&limit=5`),
    db.vyber('v_prenajmy', 'stav=eq.aktivny&order=datum_do.asc&limit=5'),
  ]);
  return { prehlad, poSplatnosti, naFakturaciu, najblizsie, vraciaSa, dnes: d };
});

// Odberatelia
trasa('GET', '/api/odberatelia', () => db.vyber('odberatelia', 'order=nazov.asc'));
trasa('POST', '/api/odberatelia', (_, b) => db.vloz('odberatelia', pripravOdberatela(b)));
trasa('PUT', '/api/odberatelia/:id', (p, b) => db.uprav('odberatelia', `id=eq.${cislo(p.id)}`, pripravOdberatela(b)));
trasa('DELETE', '/api/odberatelia/:id', (p) => db.zmaz('odberatelia', `id=eq.${cislo(p.id)}`));
// Overí v sieti Peppol, či odberateľ prijíma e-faktúry, a uloží Peppol ID
trasa('POST', '/api/odberatelia/:id/overit-efakturu', async (p) => {
  const id = cislo(p.id);
  const o = await db.jeden('odberatelia', `id=eq.${id}`);
  if (!o) throw new ChybaDb('Odberateľ sa nenašiel.', 404);
  if (o.typ === 'osoba') throw new ChybaDb('Fyzickej osobe (nepodnikateľovi) sa e-faktúra neposiela, stačí PDF alebo papierová faktúra.');
  let dic = o.dic;
  if (!dic && o.ico) {
    const r = await registre.vyhladaj(o.ico);
    dic = r.firma && r.firma.dic;
  }
  if (!dic) throw new ChybaDb('Na overenie e-faktúry treba DIČ odberateľa. Doplňte ho alebo použite vyhľadanie podľa IČO.');
  const e = await registre.overEfakturu(dic);
  if (e.stav === 'neovereny') throw new ChybaDb('Peppol Directory momentálne neodpovedá. Skúste to o chvíľu.', 502);
  const upravene = await db.uprav('odberatelia', `id=eq.${id}`, {
    dic, peppol_id: e.peppol_id, efaktura: e.stav, efaktura_overene: new Date().toISOString(),
  });
  return { odberatel: upravene, efaktura: e };
});

// Vyhľadanie v registroch (IČO / DIČ)
trasa('GET', '/api/register', async (_, __, q) => {
  try {
    const vysledok = await registre.vyhladaj(q.get('q'));
    const f = vysledok.firma || {};
    const filtre = [f.ico && `ico.eq.${f.ico}`, f.dic && `dic.eq.${f.dic}`].filter(Boolean);
    vysledok.existujuci = filtre.length ? await db.jeden('odberatelia', `or=(${filtre.join(',')})`) : null;
    return vysledok;
  } catch (e) {
    if (e.status === 400) throw new ChybaDb(e.message, 400);
    throw e;
  }
});

// Autá
trasa('GET', '/api/auta', () => db.vyber('auta', 'order=znacka.asc,model.asc'));
trasa('POST', '/api/auta', (_, b) => db.vloz('auta', pripravAuto(b)));
trasa('PUT', '/api/auta/:id', (p, b) => db.uprav('auta', `id=eq.${cislo(p.id)}`, pripravAuto(b)));
trasa('DELETE', '/api/auta/:id', (p) => db.zmaz('auta', `id=eq.${cislo(p.id)}`));

// Voľné autá v termíne (pre formulár nového prenájmu)
trasa('GET', '/api/volne-auta', async (_, __, q) => {
  const od = q.get('od'), doo = q.get('do');
  if (!jeDatum(od) || !jeDatum(doo) || doo <= od) throw new ChybaDb('Zadajte platný termín (vrátenie musí byť po prevzatí).');
  const auta = await db.vyber('auta', 'stav=eq.aktivne&order=znacka.asc,model.asc');
  const obsadene = await db.vyber('prenajmy', `select=auto_id&stav=neq.zruseny&datum_od=lt.${doo}&datum_do=gt.${od}`);
  const ids = new Set(obsadene.map((x) => x.auto_id));
  return auta.filter((a) => !ids.has(a.id));
});

// Prenájmy
trasa('GET', '/api/prenajmy', () => db.vyber('v_prenajmy', 'order=datum_od.desc,id.desc'));
trasa('POST', '/api/prenajmy', async (_, b) => {
  const p = vyber(b, POLIA_PRENAJOM);
  if (!p.auto_id || !p.odberatel_id) throw new ChybaDb('Vyberte auto aj odberateľa.');
  if (!jeDatum(p.datum_od) || !jeDatum(p.datum_do)) throw new ChybaDb('Zadajte dátum prevzatia aj vrátenia.');
  if (p.denna_sadzba === null || p.denna_sadzba === undefined || p.denna_sadzba === '') {
    const auto = await db.jeden('auta', `id=eq.${cislo(p.auto_id)}`);
    if (!auto) throw new ChybaDb('Vybrané auto neexistuje.');
    p.denna_sadzba = auto.denna_sadzba;
  }
  p.stav = p.datum_od <= dnes() ? 'aktivny' : 'rezervacia';
  return db.vloz('prenajmy', p);
});
trasa('PUT', '/api/prenajmy/:id', (p, b) => db.uprav('prenajmy', `id=eq.${cislo(p.id)}`, vyber(b, POLIA_PRENAJOM)));
trasa('POST', '/api/prenajmy/:id/stav', (p, b) => {
  const povolene = ['rezervacia', 'aktivny', 'ukonceny', 'zruseny'];
  if (!povolene.includes(b.stav)) throw new ChybaDb('Neplatný stav prenájmu.');
  return db.uprav('prenajmy', `id=eq.${cislo(p.id)}`, { stav: b.stav });
});
// Dátum vystavenia určuje databáza (vždy dnešný deň), aplikácia ho neposiela.
trasa('POST', '/api/prenajmy/:id/faktura', async (p) => {
  const id = await db.funkcia('vystav_fakturu', { p_prenajom_id: cislo(p.id) });
  return db.jeden('v_faktury', `id=eq.${id}`);
});

// Faktúry
trasa('GET', '/api/faktury', () => db.vyber('v_faktury', 'select=*,odberatel_udaje&order=rok.desc,poradie.desc'));
trasa('GET', '/api/faktury/:id', async (p) => {
  const id = cislo(p.id);
  const faktura = await db.jeden('v_faktury', `id=eq.${id}`);
  if (!faktura) throw new ChybaDb('Faktúra sa nenašla.', 404);
  const [polozky, historia] = await Promise.all([
    db.vyber('polozky_faktury', `faktura_id=eq.${id}&order=id.asc`),
    db.vyber('historia', `tabulka=eq.faktury&zaznam_id=eq.${id}&order=kedy.asc`),
  ]);
  return { faktura, polozky, odberatel: faktura.odberatel_udaje, dodavatel: faktura.dodavatel_udaje, historia };
});
trasa('POST', '/api/faktury/:id/uhradit', async (p) => {
  await db.funkcia('uhrad_fakturu', { p_faktura_id: cislo(p.id) });
  return { ok: true };
});
trasa('POST', '/api/faktury/:id/stornovat', async (p, b) => {
  await db.funkcia('stornuj_fakturu', { p_faktura_id: cislo(p.id), p_dovod: String(b.dovod || '') });
  return { ok: true };
});

// História zmien
trasa('GET', '/api/historia', (_, __, q) => {
  const f = ['order=kedy.desc,id.desc', `limit=${Math.min(Number(q.get('limit')) || 200, 500)}`];
  if (q.get('tabulka')) f.push(`tabulka=eq.${encodeURIComponent(q.get('tabulka'))}`);
  if (q.get('zaznam_id')) f.push(`zaznam_id=eq.${cislo(q.get('zaznam_id'))}`);
  if (q.get('pouzivatel_id')) f.push(`pouzivatel_id=eq.${cislo(q.get('pouzivatel_id'))}`);
  return db.vyber('v_historia', f.join('&'));
});

// Nastavenia
async function nacitajNastavenia() {
  const riadky = await db.vyber('nastavenia');
  return Object.fromEntries(riadky.map((r) => [r.kluc, r.hodnota]));
}
trasa('GET', '/api/nastavenia', nacitajNastavenia);
trasa('PUT', '/api/nastavenia', async (_, b) => {
  const povolene = new Set(Object.keys(await nacitajNastavenia()));
  for (const [kluc, hodnota] of Object.entries(b)) {
    if (!povolene.has(kluc)) continue;
    const h = String(hodnota ?? '').trim();
    if (kluc === 'dph_sadzba' && !(Number(h) >= 0 && Number(h) <= 100)) throw new ChybaDb('Sadzba DPH musí byť číslo od 0 do 100.');
    if (kluc === 'splatnost_dni' && !(Number.isInteger(Number(h)) && Number(h) >= 0 && Number(h) <= 365)) throw new ChybaDb('Splatnosť musí byť celý počet dní (0 – 365).');
    if (kluc === 'lehota_fakturacie_dni' && !(Number.isInteger(Number(h)) && Number(h) >= 0 && Number(h) <= 15)) throw new ChybaDb('Lehota na vystavenie faktúry môže byť najviac 15 dní (§ 73 zákona o DPH).');
    await db.uprav('nastavenia', `kluc=eq.${encodeURIComponent(kluc)}`, { hodnota: h });
  }
  return nacitajNastavenia();
});

// Obnovenie ukážkových dát (zmaže všetko a vloží demo dáta)
trasa('POST', '/api/demo-reset', async () => ({ sprava: await db.funkcia('naplnit_demo_data') }));

// ---------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------
const TYPY = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };

function posli(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function citajTelo(req) {
  let s = '';
  for await (const kus of req) {
    s += kus;
    if (s.length > 1e6) throw new ChybaDb('Príliš veľké dáta.', 413);
  }
  if (!s) return {};
  try { return JSON.parse(s); } catch { throw new ChybaDb('Neplatné dáta.', 400); }
}

function statickySubor(res, cesta) {
  const ciel = path.normalize(path.join(VEREJNE, cesta === '/' ? 'index.html' : cesta));
  if (!ciel.startsWith(VEREJNE)) { res.writeHead(403); return res.end(); }
  fs.readFile(ciel, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Stránka sa nenašla'); }
    res.writeHead(200, { 'Content-Type': TYPY[path.extname(ciel)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const uid = String(req.headers['x-pouzivatel-id'] || '');
  kontext.run(/^\d{1,12}$/.test(uid) ? uid : null, () => obsluz(req, res));
});

async function obsluz(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return statickySubor(res, decodeURIComponent(url.pathname));
  try {
    for (const t of trasy) {
      const m = t.metoda === req.method && url.pathname.match(t.re);
      if (!m) continue;
      const params = Object.fromEntries(t.kluce.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const telo = ['POST', 'PUT'].includes(req.method) ? await citajTelo(req) : {};
      const vysledok = await t.fn(params, telo, url.searchParams);
      return posli(res, 200, vysledok ?? { ok: true });
    }
    posli(res, 404, { chyba: 'Neznáma požiadavka.' });
  } catch (e) {
    const status = e instanceof ChybaDb ? e.status : 500;
    if (!(e instanceof ChybaDb)) console.error(e);
    posli(res, status, { chyba: e instanceof ChybaDb ? e.message : 'Neočakávaná chyba servera.' });
  }
}

function otvorPrehliadac(url) {
  const { spawn } = require('node:child_process');
  const [prikaz, arg] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(prikaz, arg, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
}

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    const k = konfiguracia();
    console.log('');
    console.log('  Autoleas Fakturácia beží.');
    console.log(`  Otvorte v prehliadači:  http://localhost:${PORT}`);
    console.log(k.nastavene ? `  Databáza: ${k.url || k.restUrl}` : '  POZOR: súbor .env nie je vyplnený – aplikácia ukáže návod.');
    console.log('  Ukončenie: v tomto okne stlačte Ctrl + C');
    console.log('');
    if (process.argv.includes('--otvorit')) otvorPrehliadac(`http://localhost:${PORT}`);
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`\n  Port ${PORT} je obsadený – aplikácia už pravdepodobne beží v inom okne.`);
      console.error(`  Otvorte http://localhost:${PORT} alebo zatvorte druhé okno.\n`);
      if (process.argv.includes('--otvorit')) otvorPrehliadac(`http://localhost:${PORT}`);
    } else console.error(e);
  });
}

module.exports = { server };
