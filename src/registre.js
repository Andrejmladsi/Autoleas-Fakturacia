// Vyhľadávanie v overených verejných registroch.
//  - Register právnických osôb (RPO), Štatistický úrad SR: názov, sídlo, zápis v registri (licencia CC BY 4.0)
//  - Register účtovných závierok (RegisterUZ), Ministerstvo financií SR: DIČ
//  - VIES, Európska komisia: platnosť IČ DPH
//  - Peppol Directory (OpenPeppol): či firma prijíma e-faktúry cez sieť Peppol
//  - Photon (komoot, dáta © prispievatelia OpenStreetMap, ODbL): našepkávanie slovenských adries s PSČ

const { nazovNaPorovnanie } = require('../public/kalendar-pravidla.js');

const TIMEOUT_MS = 12000;

async function ziskajJson(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'autoleas-fakturacia-demo' }, signal: ac.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(t);
  }
}

const aktualne = (zoznam) => (zoznam || []).filter((x) => !x.validTo);
const posledne = (zoznam) => {
  const a = aktualne(zoznam);
  return a.length ? a[a.length - 1] : null;
};

// ---------- RPO ----------
async function rpo(ico) {
  const url = `https://api.statistics.sk/rpo/v1/search?identifier=${ico}`;
  // register občas krátko neodpovedá (HTTP 503), preto jeden pokus zopakujeme
  const data = await ziskajJson(url).catch(() => new Promise((ok) => setTimeout(ok, 800)).then(() => ziskajJson(url)));
  const vysledky = (data && data.results) || [];
  if (!vysledky.length) return null;
  // ak je viac záznamov, uprednostníme ten, ktorý má platný názov (nezaniknutý)
  const r = vysledky.find((x) => posledne(x.fullNames)) || vysledky[0];
  const nazov = posledne(r.fullNames) || (r.fullNames || []).slice(-1)[0];
  const adresa = posledne(r.addresses) || (r.addresses || []).slice(-1)[0] || {};
  const reg = r.sourceRegister || {};
  const urad = posledne(reg.registrationOffices);
  const cislo = posledne(reg.registrationNumbers);
  const ulica = [adresa.street || (adresa.municipality && adresa.municipality.value), [adresa.regNumber || null, adresa.buildingNumber].filter(Boolean).join('/')]
    .filter(Boolean).join(' ');
  return {
    nazov: nazov ? nazov.value : null,
    ulica: ulica || null,
    mesto: adresa.municipality ? adresa.municipality.value : null,
    psc: adresa.postalCodes && adresa.postalCodes[0] ? adresa.postalCodes[0].replace(/^(\d{3})(\d{2})$/, '$1 $2') : null,
    register: [reg.value && reg.value.value, urad && urad.value, cislo && cislo.value].filter(Boolean).join(', ') || null,
    zaniknuta: !posledne(r.fullNames) || Boolean(r.termination),
    vznik: r.establishment || null,
  };
}

// ---------- RegisterUZ (DIČ) ----------
async function registerUz(ico) {
  const zoznam = await ziskajJson(`https://www.registeruz.sk/cruz-public/api/uctovne-jednotky?zmenene-od=2000-01-01&ico=${ico}`);
  const ids = (zoznam && zoznam.id) || [];
  for (const id of ids.slice(-5).reverse()) {
    const u = await ziskajJson(`https://www.registeruz.sk/cruz-public/api/uctovna-jednotka?id=${id}`);
    if (u && u.stav !== 'ZMAZANÉ' && u.ico === ico) {
      return {
        nazov: u.nazovUJ || null,
        dic: u.dic && /^\d{10}$/.test(u.dic) ? u.dic : null,
        ulica: u.ulica || null,
        mesto: u.mesto || null,
        psc: u.psc ? u.psc.replace(/^(\d{3})(\d{2})$/, '$1 $2') : null,
        zrusena: u.datumZrusenia || null,
      };
    }
  }
  return null;
}

// ---------- VIES (IČ DPH) ----------
async function vies(dic) {
  const v = await ziskajJson(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/SK/vat/${dic}`);
  if (!v) return null;
  if (v.userError && !['VALID', 'INVALID'].includes(v.userError)) throw new Error(v.userError);
  return { platne: Boolean(v.isValid), ic_dph: v.isValid ? `SK${dic}` : null, nazov: v.name && v.name !== '---' ? v.name : null };
}

// IČ DPH z ľubovoľnej krajiny EÚ (napr. CZ12345678, DE123456789). Grécko má predponu EL.
// Rozdelenie adresy z VIES na ulicu, mesto a PSČ. Formát sa v krajinách líši
// (riadky alebo čiarky, PSČ pred/za mestom), preto je to najlepší odhad – účtovník ho môže upraviť.
const PSC_KRAJINY = {
  CZ: '\\d{3} ?\\d{2}', SK: '\\d{3} ?\\d{2}', SE: '\\d{3} ?\\d{2}', GR: '\\d{3} ?\\d{2}', EL: '\\d{3} ?\\d{2}',
  PL: '\\d{2}-\\d{3}', PT: '\\d{4}-\\d{3}', NL: '\\d{4} ?[A-Z]{2}', IE: '[AC-FHKNPRTV-Y]\\d[\\dW] ?[0-9AC-FHKNPRTV-Y]{4}',
  MT: '[A-Z]{3} ?\\d{4}', LV: 'LV-?\\d{4}', LT: 'LT-?\\d{5}', CY: '\\d{4}', AT: '\\d{4}', BE: '\\d{4}', BG: '\\d{4}',
  DK: '\\d{4}', HU: '\\d{4}', LU: '(?:L-)?\\d{4}', SI: '(?:SI-)?\\d{4}', DE: '\\d{5}', FR: '\\d{5}', IT: '\\d{5}',
  ES: '\\d{5}', FI: '\\d{5}', HR: '\\d{5}', EE: '\\d{5}', RO: '\\d{6}', XI: '[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}',
};
const KRAJINY_NAZVY = new Set(['IRELAND', 'EIRE', 'REPUBLIC OF IRELAND', 'AUSTRIA', 'OSTERREICH', 'GERMANY', 'DEUTSCHLAND', 'CZECH REPUBLIC',
  'CZECHIA', 'CESKA REPUBLIKA', 'CESKO', 'POLAND', 'POLSKA', 'HUNGARY', 'MAGYARORSZAG', 'FRANCE', 'ITALY', 'ITALIA', 'SPAIN', 'ESPANA',
  'NETHERLANDS', 'THE NETHERLANDS', 'NEDERLAND', 'HOLLAND', 'BELGIUM', 'BELGIQUE', 'BELGIE', 'LUXEMBOURG', 'PORTUGAL', 'GREECE', 'HELLAS',
  'SWEDEN', 'SVERIGE', 'DENMARK', 'DANMARK', 'FINLAND', 'SUOMI', 'ESTONIA', 'EESTI', 'LATVIA', 'LATVIJA', 'LITHUANIA', 'LIETUVA',
  'SLOVENIA', 'SLOVENIJA', 'CROATIA', 'HRVATSKA', 'ROMANIA', 'BULGARIA', 'CYPRUS', 'MALTA', 'SLOVAKIA', 'SLOVENSKO',
  'NORTHERN IRELAND', 'UNITED KINGDOM', 'UK', 'GREAT BRITAIN']);
function rozdelAdresu(adresa, krajina) {
  const text = String(adresa || '').replace(/\r/g, '').trim();
  if (!text) return {};
  const cisti = (x) => String(x || '').replace(/\s+/g, ' ').replace(/^[\s,;-]+|[\s,;-]+$/g, '').trim();
  let casti = text.split('\n').map(cisti).filter(Boolean);
  if (casti.length === 1) casti = casti[0].split(',').map(cisti).filter(Boolean);
  // názov krajiny (a pri Írsku grófstvo „CO. CORK“) na konci adresy nepatrí do mesta
  const bezDiak = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[.\s]+/g, ' ').trim();
  if (krajina === 'IE' && casti.length > 2) casti = casti.filter((c) => !/^(CO|COUNTY) /.test(bezDiak(c)));
  while (casti.length > 1) {
    const posl = bezDiak(casti[casti.length - 1]);
    if (KRAJINY_NAZVY.has(posl) || posl === krajina || (krajina === 'IE' && /^(CO|COUNTY) /.test(posl))) casti.pop();
    else {
      // krajina za mestom v tom istom riadku: „1010 WIEN AUSTRIA“, „DUBLIN 4 IRELAND“
      const m = [...KRAJINY_NAZVY].find((k) => posl.endsWith(' ' + k));
      if (m) casti[casti.length - 1] = cisti(casti[casti.length - 1].slice(0, casti[casti.length - 1].length - m.length));
      break;
    }
  }
  if (casti.length === 1) return { ulica: casti[0] };
  const vzor = new RegExp(`(?:^|[\\s,])(?:${krajina}-)?(${PSC_KRAJINY[krajina] || '\\d{4,6}'})(?=$|[\\s,])`, 'i');
  // PSČ hľadáme od posledného riadku (býva pri meste)
  for (let i = casti.length - 1; i >= 1; i--) {
    const m = casti[i].match(vzor);
    if (!m) continue;
    let mesto = cisti(casti[i].replace(m[0], ' '));
    let ulica = casti.slice(0, i).join(', ');
    // ak je za riadkom s PSČ ešte riadok, je to zvyčajne mesto (napr. IE: „DUBLIN 2“ za Eircode)
    if (!mesto && i < casti.length - 1) mesto = casti[i + 1];
    // PSČ samostatne na konci: mesto je predchádzajúca časť (HU „BUDAPEST\n1062“, IE „…, DUBLIN 18, D18 P521“)
    if (!mesto && i >= 2) { mesto = casti[i - 1]; ulica = casti.slice(0, i - 1).join(', '); }
    mesto = mesto.replace(/\s+\(?[A-Z]{2}\)?$/, (x) => (krajina === 'IT' ? '' : x)).trim(); // IT: provincia „RM“
    return { ulica, mesto, psc: m[1].toUpperCase().replace(/^(LV|LT|L|SI)-?/, (x, k) => `${k}-`) };
  }
  // bez PSČ: posledná časť je mesto (napr. „…, BARROW STREET, DUBLIN 4“)
  return { ulica: casti.slice(0, -1).join(', '), mesto: casti[casti.length - 1] };
}

async function overIcDph(icDph) {
  const t = String(icDph || '').replace(/[\s.-]/g, '').toUpperCase();
  const m = t.match(/^([A-Z]{2})([0-9A-Z]{2,13})$/);
  if (!m) return { platne: false, ic_dph: t, chyba: 'IČ DPH musí začínať kódom krajiny (napr. CZ, DE, AT) a pokračovať číslom.' };
  let v;
  try { v = await ziskajJson(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${m[1]}/vat/${m[2]}`); }
  catch { return { platne: null, ic_dph: t, chyba: 'Overenie vo VIES je momentálne nedostupné. Skúste to neskôr.' }; }
  if (!v || (v.userError && !['VALID', 'INVALID'].includes(v.userError))) {
    return { platne: null, ic_dph: t, chyba: `Overenie vo VIES je momentálne nedostupné${v && v.userError ? ` (${v.userError})` : ''}. Skúste to neskôr.` };
  }
  return {
    platne: Boolean(v.isValid), ic_dph: t, krajina: m[1] === 'EL' ? 'GR' : m[1],
    nazov: v.name && v.name !== '---' ? v.name : null,
    adresa: v.address && v.address !== '---' ? v.address : null,
    ...(v.address && v.address !== '---' ? { adresa_casti: rozdelAdresu(v.address, m[1] === 'EL' ? 'GR' : m[1]) } : {}),
    overene: v.isValid ? new Date().toISOString() : null,
  };
}

// ---------- Peppol ----------
// Slovenské Peppol ID má tvar 0245:DIČ (0245 = slovenská schéma, DIČ má 10 číslic).
const peppolId = (dic) => `0245:${dic}`;

// Peppol Directory: verejný zoznam účastníkov siete Peppol
async function peppolDirectory(pid) {
  const d = await ziskajJson(`https://directory.peppol.eu/search/1.0/json?participant=${encodeURIComponent('iso6523-actorid-upis::' + pid)}`);
  const m = d && d.matches && d.matches[0];
  if (!m) return { najdeny: false };
  const nazov = m.entities && m.entities[0] && m.entities[0].name && m.entities[0].name[0] && m.entities[0].name[0].name;
  const faktury = (m.docTypes || []).some((t) => /Invoice-2::Invoice/.test(t.value));
  return { najdeny: true, nazov: nazov || null, prijimaFaktury: faktury || !(m.docTypes || []).length, registrovany: m.entities && m.entities[0] && m.entities[0].regDate };
}

async function overEfakturu(dic) {
  const pid = peppolId(dic);
  let d = null;
  try { d = await peppolDirectory(pid); } catch { d = null; }
  return {
    peppol_id: pid,
    // „neprijíma“ znamená: Peppol Directory firmu nepozná (firma ešte nemá digitálneho poštára
    // alebo sa nedala zverejniť v zozname). Ak Directory neodpovie, stav ostáva neoverený.
    stav: d ? (d.najdeny && d.prijimaFaktury ? 'prijima' : 'neprijima') : 'neovereny',
    directory: d,
    nazov: d && d.nazov,
  };
}

// Spoločné vyhľadanie podľa IČO alebo DIČ.
// icDphZPdf = IČ DPH prečítané zo splátkového kalendára. Použije sa iba vtedy, keď DIČ nie je v registri účtovných závierok
// (alebo register neodpovedá), a iba ak ho VIES pozná pod rovnakým názvom firmy, aký je v registri právnických osôb.
async function vyhladaj(vstup, { icDphZPdf = null } = {}) {
  const q = String(vstup || '').replace(/\s+/g, '').toUpperCase().replace(/^SK/, '');
  const zdroje = [];
  const chyby = [];
  let ico = null, dic = null;
  if (/^\d{8}$/.test(q)) ico = q;
  else if (/^\d{10}$/.test(q)) dic = q;
  else if (/^0245:\d{10}$/.test(q)) dic = q.slice(5);
  else throw Object.assign(new Error('Zadajte IČO (8 číslic) alebo DIČ (10 číslic).'), { status: 400 });

  let firma = { ico, dic };
  if (ico) {
    const [r, u] = await Promise.allSettled([rpo(ico), registerUz(ico)]);
    if (r.status === 'fulfilled' && r.value) { Object.assign(firma, r.value); zdroje.push('Register právnických osôb (ŠÚ SR)'); }
    else if (r.status === 'rejected') chyby.push('Register právnických osôb je momentálne nedostupný.');
    if (u.status === 'fulfilled' && u.value) {
      const v = u.value;
      firma.dic = v.dic || firma.dic;
      for (const k of ['nazov', 'ulica', 'mesto', 'psc']) if (!firma[k] && v[k]) firma[k] = v[k];
      if (v.zrusena) firma.zaniknuta = true;
      zdroje.push('Register účtovných závierok (MF SR)');
    } else if (u.status === 'rejected') chyby.push('Register účtovných závierok je momentálne nedostupný.');
    if (!firma.nazov) {
      return { najdene: false, firma, zdroje, chyby, sprava: chyby.length ? chyby.join(' ') : 'Firma s týmto IČO sa v registroch nenašla.' };
    }
  }
  const dicZPdf = (String(icDphZPdf || '').replace(/\s/g, '').toUpperCase().match(/^SK(\d{10})$/) || [])[1];
  if (ico && dicZPdf && !firma.dic) {
    const v = await vies(dicZPdf).catch(() => null);
    if (v && v.platne && v.nazov && nazovNaPorovnanie(v.nazov) === nazovNaPorovnanie(firma.nazov)) { firma.dic = dicZPdf; firma.dic_z_pdf = true; }
    else chyby.push(v ? `IČ DPH z PDF (SK${dicZPdf}) sa nepodarilo priradiť k tejto firme.` : 'DIČ sa nepodarilo zistiť ani overiť (registre neodpovedajú). Skúste to znova.');
  } else if (dicZPdf && firma.dic && dicZPdf !== firma.dic) firma.dic_nesuhlasi = dicZPdf;
  dic = firma.dic;
  let efaktura = null;
  if (dic) {
    const [v, e] = await Promise.allSettled([vies(dic), overEfakturu(dic)]);
    if (v.status === 'fulfilled' && v.value) {
      firma.ic_dph = v.value.ic_dph;
      firma.platca_dph = v.value.platne;
      if (!firma.nazov && v.value.nazov) firma.nazov = v.value.nazov;
      zdroje.push('VIES – overenie IČ DPH (Európska komisia)');
    } else if (v.status === 'rejected') chyby.push('Overenie IČ DPH (VIES) je momentálne nedostupné.');
    if (e.status === 'fulfilled') {
      efaktura = e.value;
      if (!firma.nazov && efaktura.nazov) firma.nazov = efaktura.nazov;
      if (efaktura.directory) zdroje.push('Peppol Directory (OpenPeppol)');
    }
  }
  return { najdene: Boolean(firma.nazov || efaktura), firma, efaktura, zdroje, chyby, overene_kedy: new Date().toISOString() };
}

// Našepkávanie adresy: ulica a číslo, obec, PSČ (iba Slovensko). Verejný server Photon je určený
// na občasné vyhľadávanie, preto sa pýtame až po napísaní aspoň 3 znakov a s oneskorením.
const PAMAT_ADRIES = new Map(); // rovnaký dotaz sa druhýkrát nepýta
const SK_BBOX = '16.83,47.73,22.57,49.62';
async function hladajAdresu(text) {
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (q.length < 3) return { adresy: [] };
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=12&bbox=${SK_BBOX}&layer=house&layer=street`;
  const ulozene = PAMAT_ADRIES.get(q);
  if (ulozene) return ulozene;
  let data;
  try { data = await ziskajJson(url); } catch {
    // jeden opakovaný pokus (verejný server občas preruší spojenie)
    try { data = await ziskajJson(url); } catch { return { adresy: [], nedostupne: true }; }
  }
  const adresy = [], videne = new Set();
  for (const f of (data && data.features) || []) {
    const p = f.properties || {};
    if (p.countrycode !== 'SK') continue;
    const ulicaMeno = p.street || (p.type === 'street' ? p.name : '') || '';
    const mesto = p.city || p.locality || p.district || p.name || '';
    // v obciach bez ulíc sa píše obec a číslo domu
    const ulica = ulicaMeno ? `${ulicaMeno}${p.housenumber ? ' ' + p.housenumber : ''}` : p.housenumber ? `${mesto} ${p.housenumber}` : '';
    const psc = String(p.postcode || '').replace(/\s/g, '').replace(/^(\d{3})(\d{2})$/, '$1 $2');
    if (!ulica || !mesto) continue;
    const kluc = `${ulica}|${mesto}|${psc}`.toLowerCase();
    if (videne.has(kluc)) continue;
    videne.add(kluc);
    adresy.push({ ulica, mesto, psc, cast: p.district && p.district !== mesto ? p.district : '' });
    if (adresy.length >= 8) break;
  }
  if (PAMAT_ADRIES.size > 500) PAMAT_ADRIES.clear();
  PAMAT_ADRIES.set(q, { adresy });
  return { adresy };
}

module.exports = { vyhladaj, overEfakturu, peppolId, overIcDph, hladajAdresu, rozdelAdresu };
