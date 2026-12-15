// Autoleas Fakturácia – lokálny server.
// Spustenie: npm start  -> otvorte http://localhost:3000
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const KOREN = path.join(__dirname, '..');
const ENV_SUBOR = path.join(KOREN, '.env');
if (fs.existsSync(ENV_SUBOR)) process.loadEnvFile(ENV_SUBOR);

const { db, konfiguracia, ChybaDb } = require('./supabase');

const PORT = Number(process.env.PORT) || 3000;
const VEREJNE = path.join(KOREN, 'public');

// ---------------------------------------------------------------------
// Pomocné funkcie
// ---------------------------------------------------------------------
const POLIA_ODBERATEL = ['nazov', 'typ', 'ico', 'dic', 'ic_dph', 'ulica', 'mesto', 'psc', 'email', 'telefon'];
const POLIA_AUTO = ['ecv', 'znacka', 'model', 'rok', 'palivo', 'denna_sadzba', 'stav'];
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
    await db.vyber('nastavenia', 'select=kluc&limit=1');
    return { pripojene: true, url: k.url };
  } catch (e) {
    return { pripojene: false, sprava: e.message };
  }
});

trasa('GET', '/api/prehlad', async () => {
  const [prehlad] = await db.vyber('v_prehlad');
  const poSplatnosti = await db.vyber('v_faktury', 'po_splatnosti=is.true&order=datum_splatnosti.asc&limit=5');
  const naFakturaciu = await db.vyber('v_prenajmy', 'stav=eq.ukonceny&faktura_id=is.null&order=datum_do.asc');
  const dnes_ = dnes();
  const najblizsie = await db.vyber('v_prenajmy', `stav=eq.rezervacia&datum_od=gte.${dnes_}&order=datum_od.asc&limit=5`);
  const vraciaSa = await db.vyber('v_prenajmy', `stav=eq.aktivny&order=datum_do.asc&limit=5`);
  return { prehlad, poSplatnosti, naFakturaciu, najblizsie, vraciaSa };
});

// Odberatelia
trasa('GET', '/api/odberatelia', () => db.vyber('odberatelia', 'order=nazov.asc'));
trasa('POST', '/api/odberatelia', (_, b) => db.vloz('odberatelia', vyber(b, POLIA_ODBERATEL)));
trasa('PUT', '/api/odberatelia/:id', (p, b) => db.uprav('odberatelia', `id=eq.${cislo(p.id)}`, vyber(b, POLIA_ODBERATEL)));
trasa('DELETE', '/api/odberatelia/:id', (p) => db.zmaz('odberatelia', `id=eq.${cislo(p.id)}`));

// Autá
trasa('GET', '/api/auta', () => db.vyber('auta', 'order=znacka.asc,model.asc'));
trasa('POST', '/api/auta', (_, b) => {
  const a = vyber(b, POLIA_AUTO);
  if (a.ecv) a.ecv = a.ecv.toUpperCase().replace(/\s+/g, '');
  return db.vloz('auta', a);
});
trasa('PUT', '/api/auta/:id', (p, b) => {
  const a = vyber(b, POLIA_AUTO);
  if (a.ecv) a.ecv = a.ecv.toUpperCase().replace(/\s+/g, '');
  return db.uprav('auta', `id=eq.${cislo(p.id)}`, a);
});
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
trasa('POST', '/api/prenajmy/:id/faktura', async (p) => {
  const id = await db.funkcia('vystav_fakturu', { p_prenajom_id: cislo(p.id) });
  return db.jeden('v_faktury', `id=eq.${id}`);
});

// Faktúry
trasa('GET', '/api/faktury', () => db.vyber('v_faktury', 'order=rok.desc,poradie.desc'));
trasa('GET', '/api/faktury/:id', async (p) => {
  const id = cislo(p.id);
  const faktura = await db.jeden('v_faktury', `id=eq.${id}`);
  if (!faktura) throw new ChybaDb('Faktúra sa nenašla.', 404);
  const [polozky, odberatel, nastavenia] = await Promise.all([
    db.vyber('polozky_faktury', `faktura_id=eq.${id}&order=id.asc`),
    db.jeden('odberatelia', `id=eq.${faktura.odberatel_id}`),
    nacitajNastavenia(),
  ]);
  return { faktura, polozky, odberatel, dodavatel: nastavenia };
});
trasa('POST', '/api/faktury/:id/uhradit', async (p) => {
  await db.funkcia('uhrad_fakturu', { p_faktura_id: cislo(p.id) });
  return { ok: true };
});
trasa('POST', '/api/faktury/:id/stornovat', async (p) => {
  await db.funkcia('stornuj_fakturu', { p_faktura_id: cislo(p.id) });
  return { ok: true };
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

const server = http.createServer(async (req, res) => {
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
});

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
