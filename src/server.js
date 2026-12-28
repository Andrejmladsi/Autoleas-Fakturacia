// Autoleas Fakturácia – lokálny server.
// Spustenie: npm start  -> otvorte http://localhost:3000
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const KOREN = path.join(__dirname, '..');
const ENV_SUBOR = path.join(KOREN, '.env');
if (fs.existsSync(ENV_SUBOR)) process.loadEnvFile(ENV_SUBOR);

const { db, konfiguracia, ChybaDb, kontext } = require('./supabase');
const registre = require('./registre');
const pohoda = require('./pohoda');
const { vytvorZip } = require('./zip');
const { efakturaZakaz } = require('../public/efaktura-zakaz.js');
const kalendar = require('../public/kalendar-pravidla.js');
const ulozisko = require('./ulozisko');
const { aktualizujDatabazu } = require('./migracie');
let stavMigracii = { stav: 'nenastavene', sprava: '' };

const PORT = Number(process.env.PORT) || 3000;
const VEREJNE = path.join(KOREN, 'public');

// ---------------------------------------------------------------------
// Pomocné funkcie
// ---------------------------------------------------------------------
const POLIA_ODBERATEL = ['typ', 'nazov', 'meno', 'priezvisko', 'ico', 'dic', 'ic_dph', 'ulica', 'mesto', 'psc', 'krajina',
  'email', 'telefon', 'register', 'peppol_id', 'efaktura', 'zdroj_udajov', 'ic_dph_overene', 'efaktura_preverit'];
const REZIMY_DPH = ['standard', 'prenesenie_eu', 'mimo_eu'];
// Rok výroby, palivo, stav ani sadzba sa pri aute nezadávajú (cena patrí k prenájmu alebo zmluve).
const POLIA_AUTO = ['vin', 'ecv', 'znacka', 'model'];
const POLIA_PRENAJOM = ['auto_id', 'odberatel_id', 'datum_od', 'datum_do', 'denna_sadzba', 'cena_typ', 'suma_spolu', 'poznamka', 'rezim_dph', 'splatnost_dni'];
// Cena krátkodobého prenájmu: denná sadzba alebo dohodnutá celková suma (obe bez DPH)
function overCenuPrenajmu(p) {
  if (p.cena_typ === 'spolu') {
    if (!(Number(p.suma_spolu) > 0)) throw new ChybaDb('Zadajte dohodnutú celkovú sumu prenájmu bez DPH.');
    delete p.denna_sadzba; // dopočíta databáza (suma / dni)
  } else if (p.cena_typ !== undefined || p.denna_sadzba !== undefined) {
    p.cena_typ = 'den'; p.suma_spolu = null;
    if (!(Number(p.denna_sadzba) > 0)) throw new ChybaDb('Zadajte dennú sadzbu bez DPH dohodnutú pre tento prenájom.');
  }
  return p;
}
const cenaNavyse = (b) => (b.cena_navyse === '' || b.cena_navyse == null ? null : Number(b.cena_navyse));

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

// Posun dátumu dodania (rovnaké pravidlo ako posun_dodania v databáze): staršie ako lehota → dnes − lehota,
// ale iba v rámci mesiaca dodania. Cez hranicu mesiaca vráti null (lehota uplynula).
function posunDodania(dodanie, den, lehota = 15) {
  const od = posunDni(den, -lehota);
  if (dodanie >= od) return dodanie;
  const [r, m] = dodanie.split('-').map(Number);
  const koniec = new Date(Date.UTC(r, m, 0)).toISOString().slice(0, 10);
  return od <= koniec ? od : null;
}
function posunDni(iso, n) {
  const x = new Date(iso + 'T12:00:00');
  x.setDate(x.getDate() + n);
  return x.toISOString().slice(0, 10);
}
const prvyDenMesiaca = (iso) => `${iso.slice(0, 7)}-01`;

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
  if (o.krajina && o.krajina !== 'SK' && o.typ === 'firma') { o.efaktura = 'neovereny'; o.peppol_id = null; } // slovenský Peppol sa týka iba SK firiem
  return o;
}

function pripravAuto(b) {
  const a = vyber(b, POLIA_AUTO);
  if (a.vin) a.vin = a.vin.toUpperCase().replace(/\s+/g, '');
  if (typeof a.ecv === 'string') a.ecv = a.ecv.trim().toUpperCase() || null; // tvar AA 111AA zjednotí databáza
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
  if (!k.nastavene) return { pripojene: false, sprava: 'Chýba súbor .env alebo v ňom nie je SUPABASE_URL a SUPABASE_SECRET_KEY.', migracie: stavMigracii };
  try {
    await db.vyber('pouzivatelia', 'select=id&limit=1');
    return { pripojene: true, url: k.url, migracie: stavMigracii, verzia: require('../package.json').version };
  } catch (e) {
    const sprava = stavMigracii.stav === 'chyba' ? `${e.message} Automatická aktualizácia databázy zlyhala: ${stavMigracii.sprava}` : e.message;
    return { pripojene: false, sprava, migracie: stavMigracii };
  }
});

trasa('GET', '/api/pouzivatelia', () => db.vyber('pouzivatelia', 'aktivny=is.true&order=id.asc'));

trasa('GET', '/api/prehlad', async () => {
  const [prehlad] = await db.vyber('v_prehlad');
  const d = dnes();
  const [naExport, naFakturaciu, najblizsie, vraciaSa, poTermine] = await Promise.all([
    db.vyber('v_faktury', 'stav=eq.vystavena&pohoda_export_id=is.null&select=id,cislo,typ,odberatel,datum_vystavenia,spolu&order=id.desc'),
    db.vyber('v_prenajmy', 'stav=eq.ukonceny&faktura_id=is.null&order=fakturovat_do.asc'),
    db.vyber('v_prenajmy', `stav=eq.rezervacia&datum_od=gte.${d}&order=datum_od.asc&limit=5`),
    db.vyber('v_prenajmy', 'stav=eq.aktivny&order=datum_do.asc&limit=5'),
    db.vyber('v_prenajmy', 'po_termine=is.true&order=datum_do.asc'),
  ]);
  // krátkodobé prenájmy na zmluvách (verzia 34): prebiehajúce a budúce
  const kratko = await db.vyber('v_zmluvy_vozidla', `typ_zmluvy=eq.kratkodoba&datum_do=gte.${d}&select=zmluva_id,zmluva_cislo,odberatel,znacka,model,ecv_v_case,ecv_teraz,datum_od,datum_do&order=datum_od.asc`);
  const zUseku = (u) => ({ zmluva_id: u.zmluva_id, zmluva_cislo: u.zmluva_cislo, odberatel: u.odberatel, znacka: u.znacka, model: u.model, ecv: u.ecv_v_case || u.ecv_teraz, datum_od: u.datum_od, datum_do: u.datum_do });
  najblizsie.push(...kratko.filter((u) => u.datum_od > d).map(zUseku));
  najblizsie.sort((a, b) => (a.datum_od < b.datum_od ? -1 : 1)).splice(5);
  vraciaSa.push(...kratko.filter((u) => u.datum_od <= d).map(zUseku));
  vraciaSa.sort((a, b) => (a.datum_do < b.datum_do ? -1 : 1)).splice(5);
  const davka = await db.funkcia('polozky_navrhu', { p_mesiac: prvyDenMesiaca(d) });
  const doklady = new Set(davka.filter((x) => !x.po_lehote).map((x) => `${x.zmluva_id}-${Number(x.rozdiel) < 0}`));
  const zmluvyNaFakturaciu = {
    doklady: doklady.size,
    dobropisy: [...doklady].filter((k) => k.endsWith('true')).length,
    lehota_konci: davka.filter((x) => !x.po_lehote && x.fakturovat_do && x.fakturovat_do <= posunDni(d, 3)).length,
  };
  return { prehlad, naExport, naFakturaciu, najblizsie, vraciaSa, poTermine, zmluvyNaFakturaciu, dnes: d };
});

// Odberatelia
// Vyhľadávanie naprieč aplikáciou: autá, odberatelia, zmluvy a faktúry aj s tým, čo je k nim viazané
const bezDiakritiky = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const kompaktne = (t) => bezDiakritiky(t).replace(/[\s.\-/,]/g, '');
function zhoda(dotaz, ...polia) {
  const q = bezDiakritiky(dotaz).trim(), qk = kompaktne(dotaz);
  return polia.some((p) => p != null && p !== '' && (bezDiakritiky(p).includes(q) || (qk.length >= 3 && kompaktne(p).includes(qk))));
}
trasa('GET', '/api/hladat', async (_, __, qs) => {
  const q = String(qs.get('q') || '').trim().slice(0, 80);
  if (bezDiakritiky(q).replace(/\s/g, '').length < 2) return { q, auta: [], odberatelia: [], zmluvy: [], faktury: [] };
  const [auta, odberatelia, zmluvy, useky, prenajmy, faktury, ecvHistoria] = await Promise.all([
    db.vyber('auta', 'select=id,vin,ecv,znacka,model,predane_dna&order=znacka.asc,model.asc'),
    db.vyber('odberatelia', 'select=id,typ,nazov,ico,dic,ic_dph,ulica,mesto,psc,krajina,email,telefon&order=nazov.asc'),
    db.vyber('v_zmluvy', 'select=id,cislo,odberatel_id,odberatel,datum_od,datum_do,stav,auta_text,ecv_predtym,poznamka&order=cislo.desc'),
    db.vyber('v_zmluvy_vozidla', 'select=zmluva_id,auto_id,ecv_v_case,datum_od,datum_do,mesacna_cena,cena_typ,denna_cena,suma_spolu,zmluva_cislo,odberatel&order=datum_od.desc'),
    db.vyber('v_prenajmy', 'select=id,auto_id,odberatel_id,odberatel,datum_od,datum_do,stav,faktura_id,faktura_cislo,poznamka&order=datum_od.desc'),
    db.vyber('v_faktury', 'select=id,cislo,typ,stav,odberatel_id,odberatel,zmluva_id,zmluva_cislo,prenajom_id,ecv,vin,datum_vystavenia,spolu,pohoda_davka&order=id.desc'),
    db.vyber('ecv_historia', 'select=auto_id,ecv,platne_od,platne_do&order=platne_do.desc.nullsfirst'),
  ]);
  const fakt = (f) => ({ id: f.id, cislo: f.cislo, typ: f.typ, stav: f.stav, odberatel: f.odberatel, datum_vystavenia: f.datum_vystavenia, spolu: f.spolu, pohoda: Boolean(f.pohoda_davka) });
  const najdeneAuta = auta.filter((a) => zhoda(q, a.ecv, a.vin, `${a.znacka} ${a.model}`)
    || ecvHistoria.some((h) => h.auto_id === a.id && zhoda(q, h.ecv))
    || useky.some((u) => u.auto_id === a.id && zhoda(q, u.ecv_v_case))).slice(0, 10).map((a) => {
    const zm = useky.filter((u) => u.auto_id === a.id);
    const ids = new Set(zm.map((u) => u.zmluva_id));
    return {
      ...a,
      ecv_historia: ecvHistoria.filter((h) => h.auto_id === a.id),
      zmluvy: zm.map((u) => ({ id: u.zmluva_id, cislo: u.zmluva_cislo, odberatel: u.odberatel, datum_od: u.datum_od, datum_do: u.datum_do, mesacna_cena: u.mesacna_cena, cena_typ: u.cena_typ, denna_cena: u.denna_cena, suma_spolu: u.suma_spolu })),
      prenajmy: prenajmy.filter((r) => r.auto_id === a.id && r.stav !== 'zruseny').slice(0, 5),
      faktury: faktury.filter((f) => (f.vin && String(f.vin).includes(a.vin)) || (f.zmluva_id && ids.has(f.zmluva_id) && a.ecv && String(f.ecv || '').includes(a.ecv))).slice(0, 6).map(fakt),
    };
  });
  const najdeniOdb = odberatelia.filter((o) => zhoda(q, o.nazov, o.ico, o.dic, o.ic_dph, o.email, o.telefon, `${o.ulica} ${o.mesto}`)).slice(0, 10).map((o) => {
    const f = faktury.filter((x) => x.odberatel_id === o.id);
    return {
      ...o,
      zmluvy: zmluvy.filter((z) => z.odberatel_id === o.id),
      prenajmy: prenajmy.filter((r) => r.odberatel_id === o.id && r.stav !== 'zruseny').slice(0, 5)
        .map((r) => ({ ...r, auto: (() => { const a = auta.find((x) => x.id === r.auto_id); return a ? `${a.znacka} ${a.model} ${a.ecv || ''}`.trim() : ''; })() })),
      faktury_pocet: f.length,
      faktury: f.slice(0, 6).map(fakt),
    };
  });
  return {
    q,
    auta: najdeneAuta,
    odberatelia: najdeniOdb,
    zmluvy: zmluvy.filter((z) => zhoda(q, z.cislo, z.poznamka)).slice(0, 10),
    faktury: faktury.filter((f) => zhoda(q, f.cislo)).slice(0, 10).map((f) => ({ ...fakt(f), zmluva_id: f.zmluva_id, zmluva_cislo: f.zmluva_cislo, ecv: f.ecv })),
  };
});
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
    const vysledok = await registre.vyhladaj(q.get('q'), { icDphZPdf: q.get('ic_dph') });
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
trasa('POST', '/api/auta', async (_, b) => {
  const a = pripravAuto(b);
  if (!b.povodne) return db.vloz('auta', a);
  // nové auto preberá EČV z iného auta
  overDatumEcv(b.datum);
  const id = await db.funkcia('nove_auto_s_ecv', { p_vin: a.vin, p_ecv: a.ecv, p_znacka: a.znacka, p_model: a.model, p_datum: b.datum, ...prenosEcv(b) });
  return db.jeden('auta', `id=eq.${id}`);
});
// EČV sa pri úprave auta nemení, na to je zápis zmeny EČV (s dátumom a históriou)
trasa('PUT', '/api/auta/:id', (p, b) => {
  const { ecv, ...a } = pripravAuto(b);
  return db.uprav('auta', `id=eq.${cislo(p.id)}`, a);
});
function overDatumEcv(d) { if (!jeDatum(d)) throw new ChybaDb('Zadajte dátum, od ktorého má auto nové EČV.'); }
const prenosEcv = (b) => ({
  p_povodne: ['nove', 'vymena', 'bez'].includes(b.povodne) ? b.povodne : null,
  p_povodne_ecv: b.povodne === 'nove' ? String(b.povodne_ecv || '') : null,
  p_poznamka: String(b.poznamka || '').trim().slice(0, 200) || null,
});
trasa('GET', '/api/ecv-historia', (_, __, q) => db.vyber('v_ecv_historia', `${q.get('auto_id') ? `auto_id=eq.${cislo(q.get('auto_id'))}&` : ''}order=platne_do.desc.nullsfirst`));
trasa('POST', '/api/auta/:id/ecv', async (p, b) => {
  const id = cislo(p.id), ecv = String(b.ecv || '');
  if (b.druh === 'oprava') await db.funkcia('oprav_ecv', { p_auto_id: id, p_ecv: ecv });
  else {
    overDatumEcv(b.datum);
    await db.funkcia('zmen_ecv', { p_auto_id: id, p_ecv: ecv, p_datum: b.datum, ...prenosEcv(b) });
  }
  return db.jeden('auta', `id=eq.${id}`);
});
trasa('POST', '/api/ecv-zmeny/:id/zrusit', async (p) => {
  await db.funkcia('zrus_zmenu_ecv', { p_zmena_id: cislo(p.id) });
  return { ok: true };
});
trasa('DELETE', '/api/auta/:id', (p) => db.zmaz('auta', `id=eq.${cislo(p.id)}`));

// Predaj vozidla (verzia 39): náhľad ukáže zmluvy a dobropisy skôr, ako sa niečo uloží. Pravidlá stráži databáza.
trasa('GET', '/api/predaje', () => db.vyber('predaje', 'zrusene=is.null&select=id,auto_id,datum,poznamka,zapisane'));
function parametrePredaja(p, b) {
  if (!jeDatum(b.datum)) throw new ChybaDb('Zadajte deň predaja.');
  const najmy = (Array.isArray(b.najmy) ? b.najmy : []).map((n) => {
    const v = { usek_id: cislo(n.usek_id) };
    if (n.datum) { if (!jeDatum(n.datum)) throw new ChybaDb('Zadajte platný posledný deň nájmu.'); v.datum = n.datum; }
    if (n.suma !== undefined && n.suma !== null && n.suma !== '') {
      if (!Number.isFinite(Number(n.suma))) throw new ChybaDb('Suma za skutočné dni nájmu musí byť číslo.');
      v.suma = Number(n.suma);
    }
    return v;
  });
  return { p_auto_id: cislo(p.id), p_datum: b.datum, p_najmy: najmy };
}
trasa('POST', '/api/auta/:id/predaj/nahlad', (p, b) => db.funkcia('predaj_vozidla_nahlad', parametrePredaja(p, b)));
trasa('POST', '/api/auta/:id/predaj', async (p, b) => ({
  id: await db.funkcia('predaj_vozidla', { ...parametrePredaja(p, b), p_poznamka: String(b.poznamka || '').trim().slice(0, 300) || null }),
}));
trasa('DELETE', '/api/auta/:id/predaj', async (p) => ({ neobnovene: await db.funkcia('zrus_predaj', { p_auto_id: cislo(p.id) }) }));

// Voľné autá v termíne (pre formulár nového prenájmu a zmluvy).
// Krátkodobý prenájom: od – do (deň vrátenia je voľný). Zmluva (typ=zmluva): od – do vrátane, do môže chýbať (neurčito).
trasa('GET', '/api/volne-auta', async (_, __, q) => {
  const od = q.get('od'), doo = q.get('do') || null, zmluva = q.get('typ') === 'zmluva';
  if (zmluva) {
    if (!jeDatum(od) || (doo && (!jeDatum(doo) || doo < od))) throw new ChybaDb('Zadajte platný termín zmluvy.');
  } else if (!jeDatum(od) || !jeDatum(doo) || doo <= od) throw new ChybaDb('Zadajte platný termín (vrátenie musí byť po prevzatí).');
  const koniecP = zmluva ? (doo ? `datum_od=lte.${doo}&` : '') : `datum_od=lt.${doo}&`;
  const koniecU = zmluva ? (doo ? `datum_od=lte.${doo}&` : '') : `datum_od=lt.${doo}&`;
  const [auta, obsadeneP, obsadeneU] = await Promise.all([
    db.vyber('auta', 'stav=eq.aktivne&order=znacka.asc,model.asc'),
    db.vyber('prenajmy', `select=auto_id&stav=neq.zruseny&${koniecP}datum_do=gt.${od}`),
    db.vyber('zmluvy_vozidla', `select=auto_id&${koniecU}or=(datum_do.is.null,datum_do.gte.${od})`),
  ]);
  const ids = new Set([...obsadeneP, ...obsadeneU].map((x) => x.auto_id));
  // predané auto je voľné najviac do dňa predaja
  return auta.filter((a) => !ids.has(a.id) && (!a.predane_dna || (doo && doo <= a.predane_dna)));
});

// Zmluvy (dlhodobý nájom s mesačnou fakturáciou)
function mesiacParam(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})(-\d{2})?$/);
  if (!m) return prvyDenMesiaca(dnes());
  return `${m[1]}-${m[2]}-01`;
}
// Zoznam zmlúv s aktuálnym stavom fakturácie (Andrej 21.12.2026): čo čaká na vystavenie v dávke tohto mesiaca,
// čo je vystavené a čaká na kontrolu alebo export, a posledný doklad, ktorý už je v POHODE.
trasa('GET', '/api/zmluvy', async () => {
  const [zmluvy, navrh, doklady] = await Promise.all([
    db.vyber('v_zmluvy', 'order=datum_od.desc,id.desc'),
    db.funkcia('polozky_navrhu', { p_mesiac: prvyDenMesiaca(dnes()) }),
    db.vyber('v_faktury', 'zmluva_id=not.is.null&stav=eq.vystavena&select=id,cislo,typ,zmluva_id,spolu,datum_dodania,skontrolovana_kedy,pohoda_davka,prepadnuta&order=id.asc'),
  ]);
  const stav = {};
  const pre = (id) => (stav[id] = stav[id] || { na_vystavenie: [], vystavene: [], posledny: null });
  // Na vystavenie: položky dávky tohto mesiaca, zvlášť faktúra a dobropis; zmeškané (po lehote) samostatne.
  const vystav = {};
  for (const x of navrh) {
    const druh = Number(x.rozdiel) < 0 ? 'dobropis' : x.po_lehote ? 'zmeskane' : 'faktura';
    const k = `${x.zmluva_id}|${druh}`;
    const v = vystav[k] = vystav[k] || { zmluva_id: x.zmluva_id, druh, suma: 0, pomerna: false, mesiace: new Set() };
    v.suma = r2(v.suma + Number(x.rozdiel));
    if (!x.cely_mesiac) v.pomerna = true;
    v.mesiace.add(String(x.mesiac).slice(0, 7));
  }
  for (const v of Object.values(vystav)) pre(v.zmluva_id).na_vystavenie.push({ druh: v.druh, suma: v.suma, pomerna: v.pomerna, mesiace: [...v.mesiace].sort() });
  for (const f of doklady) {
    const d = { cislo: f.cislo, typ: f.typ, spolu: f.spolu, datum_dodania: f.datum_dodania };
    if (f.pohoda_davka) pre(f.zmluva_id).posledny = d; // doklady sú zoradené od najstaršieho
    else if (!f.prepadnuta) pre(f.zmluva_id).vystavene.push({ ...d, id: f.id, faza: f.skontrolovana_kedy ? 'export' : 'kontrola' });
  }
  return zmluvy.map((z) => ({ ...z, fakt_stav: stav[z.id] || { na_vystavenie: [], vystavene: [], posledny: null } }));
});
trasa('GET', '/api/zmluvy-auta', () => db.vyber('v_zmluvy_vozidla', 'neodovzdane=is.false&order=datum_od.asc'));
trasa('GET', '/api/zmluvy/:id', async (p) => {
  const id = cislo(p.id);
  const zmluva = await db.jeden('v_zmluvy', `id=eq.${id}`);
  if (!zmluva) throw new ChybaDb('Zmluva sa nenašla.', 404);
  const [auta, dodatky, faktury, rozpis, historia, prilohy] = await Promise.all([
    db.vyber('v_zmluvy_vozidla', `zmluva_id=eq.${id}&order=datum_od.asc,id.asc`),
    db.vyber('dodatky', `zmluva_id=eq.${id}&order=poradie.asc,id.asc`),
    db.vyber('v_faktury', `zmluva_id=eq.${id}&select=id,cislo,typ,stav,datum_vystavenia,datum_dodania,obdobie,zaklad,spolu,povodna_cislo,pohoda_davka&order=id.desc`),
    db.funkcia('navrh_fakturacie', { p_mesiac: prvyDenMesiaca(dnes()), p_zmluva_id: id }),
    db.vyber('v_historia', `tabulka=eq.zmluvy&zaznam_id=eq.${id}&order=kedy.desc,id.desc`),
    db.vyber('zmluvy_prilohy', `zmluva_id=eq.${id}&select=id,nazov_suboru,velkost,nahrane,nahral_id,dodatok_id&order=nahrane.asc`),
  ]);
  const mena = dodatky.some((x) => x.podpisany_oznacil_id || x.vytvoril_id)
    ? Object.fromEntries((await db.vyber('pouzivatelia', 'select=id,meno')).map((u) => [u.id, u.meno])) : {};
  for (const x of dodatky) {
    x.prilohy = prilohy.filter((pr) => pr.dodatok_id === x.id);
    x.podpisany_oznacil = mena[x.podpisany_oznacil_id] || null;
    x.vytvoril = mena[x.vytvoril_id] || null;
  }
  const splatky = zmluva.typ_zmluvy === 'nahradne' ? await splatkySoStavom(`zmluva_id=eq.${id}`) : undefined;
  return { zmluva, auta, dodatky, faktury, rozpis, historia, splatky, prilohy: prilohy.filter((pr) => !pr.dodatok_id) };
});

// ---------- Náhradné vozidlá: splátkové kalendáre (verzia 37) ----------
// Splátky s aktuálnym stavom: minula (nefakturuje sa), vyfakturovana, vratene (po vrátení auta), na_vystavenie, buduca
async function splatkySoStavom(filter) {
  const splatky = await db.vyber('splatky', `${filter ? filter + '&' : ''}order=zmluva_id.asc,poradie.asc`);
  if (!splatky.length) return [];
  const useky = [...new Set(splatky.map((x) => x.usek_id))].join(',');
  const [auta, polozky] = await Promise.all([
    db.vyber('zmluvy_vozidla', `id=in.(${useky})&select=id,datum_do,neodovzdane`),
    db.vyber('polozky_faktury', `usek_id=in.(${useky})&select=faktura_id,usek_id,mesiac,zaklad`),
  ]);
  const ids = [...new Set(polozky.map((x) => x.faktura_id))];
  const faktury = ids.length ? await db.vyber('v_faktury', `id=in.(${ids.join(',')})&select=id,cislo,typ,stav,prepadnuta,pohoda_davka`) : [];
  const tento = prvyDenMesiaca(dnes());
  return splatky.map((x) => {
    const { datum_do: koniec, neodovzdane } = auta.find((a) => a.id === x.usek_id);
    const doklady = polozky.filter((p) => p.usek_id === x.usek_id && p.mesiac === x.mesiac)
      .map((p) => faktury.find((f) => f.id === p.faktura_id)).filter((f) => f && f.stav === 'vystavena' && !f.prepadnuta);
    const stav = doklady.some((f) => f.typ === 'faktura') ? 'vyfakturovana' : !x.fakturovat ? 'minula'
      : neodovzdane || (koniec && koniec < x.obdobie_od) ? 'vratene' : x.mesiac <= tento ? 'na_vystavenie' : 'buduca';
    return { ...x, stav, doklady: doklady.map((f) => ({ id: f.id, cislo: f.cislo, typ: f.typ, pohoda: Boolean(f.pohoda_davka) })) };
  });
}
trasa('GET', '/api/nahradne', async () => {
  const [zmluvy, splatky, vozidla] = await Promise.all([
    db.vyber('v_zmluvy', 'typ_zmluvy=eq.nahradne&order=datum_od.desc,id.desc'),
    splatkySoStavom(''),
    db.vyber('v_zmluvy_vozidla', 'typ_zmluvy=eq.nahradne&select=zmluva_id,znacka,model,vin,ecv_v_case,ecv_teraz'),
  ]);
  return zmluvy.map((z) => ({ ...z, auto: vozidla.find((v) => v.zmluva_id === z.id) || {}, splatky: splatky.filter((x) => x.zmluva_id === z.id) }));
});
// Porovnanie prečítaného kalendára s databázou: duplicita, auto podľa VIN aj EČV, obsadený termín, odberateľ podľa IČO
trasa('GET', '/api/nahradne/kontrola', async (_, __, q) => {
  const cisloK = kalendar.upravCislo(q.get('cislo')), vin = kalendar.upravVin(q.get('vin')), ecv = kalendar.upravEcv(q.get('ecv'));
  const ico = kalendar.cislice(q.get('ico')), od = q.get('od'), doo = q.get('do');
  const [duplicita, auto, autoEcv, odberatel] = await Promise.all([
    cisloK ? db.jeden('v_zmluvy', `cislo=eq.${encodeURIComponent(cisloK)}&select=id,cislo,odberatel,typ_zmluvy`) : null,
    kalendar.tvarVin(vin) ? db.jeden('auta', `vin=eq.${vin}&select=id,vin,ecv,znacka,model`) : null,
    kalendar.platneEcv(ecv) ? db.jeden('auta', `ecv=eq.${encodeURIComponent(ecv)}&stav=neq.vyradene&select=id,vin,ecv,znacka,model`) : null,
    /^\d{8}$/.test(ico) ? db.jeden('odberatelia', `ico=eq.${ico}`) : null,
  ]);
  let obsadene = [];
  if (auto && jeDatum(od) && jeDatum(doo)) {
    obsadene = (await db.vyber('v_zmluvy_vozidla', `auto_id=eq.${auto.id}&datum_od=lte.${doo}&select=zmluva_id,zmluva_cislo,odberatel,datum_od,datum_do,typ_zmluvy`))
      .filter((u) => !u.datum_do || u.datum_do >= od);
  }
  // EČV z PDF, ktoré auto malo v minulosti (tabuľky sa medzitým vymenili alebo presunuli), nie je chyba
  const historia = auto ? await db.vyber('ecv_historia', `auto_id=eq.${auto.id}&order=platne_od.desc.nullslast`) : [];
  const ecvPredtym = historia.find((h) => h.ecv === ecv && h.platne_do) || null;
  const aktualne = historia.find((h) => !h.platne_do) || null;
  return { duplicita, auto, auto_ecv: autoEcv && (!auto || autoEcv.id !== auto.id) && !ecvPredtym ? autoEcv : null, obsadene, odberatel,
    ecv_predtym: ecvPredtym, ecv_novsie: aktualne && jeDatum(od) && aktualne.platne_od && aktualne.platne_od >= od ? aktualne : null };
});
// Zápis skontrolovaného kalendára. Rovnaké kontroly ako v prehliadači sa tu zopakujú, o zaradení splátok rozhoduje server.
trasa('POST', '/api/nahradne', async (_, b) => {
  const k = b.kalendar || {};
  k.cislo = kalendar.upravCislo(k.cislo);
  k.vin = kalendar.upravVin(k.vin);
  k.ecv = kalendar.upravEcv(k.ecv);
  k.splatky = (Array.isArray(k.splatky) ? k.splatky : []).map((x, i) => ({
    poradie: i + 1, datum_dodania: x.datum_dodania, datum_splatnosti: x.datum_splatnosti, obdobie_od: x.obdobie_od, obdobie_do: x.obdobie_do,
    zaklad: Number(x.zaklad), dph_sadzba: x.dph_sadzba == null || x.dph_sadzba === '' ? null : Number(x.dph_sadzba),
    dph: x.dph == null || x.dph === '' ? null : Number(x.dph), spolu: x.spolu == null || x.spolu === '' ? null : Number(x.spolu), zaradit: x.zaradit === true,
  }));
  const { chyby } = kalendar.skontroluj(k);
  if (chyby.length) throw new ChybaDb(`Kalendár sa nedá uložiť: ${chyby[0]}`);
  const d = dnes();
  const splatky = k.splatky.map(({ zaradit, ...x }) => {
    const z = kalendar.zaradenie(x.datum_dodania, d);
    return { ...x, fakturovat: z === 'davka' || (z === 'minula' && zaradit) };
  });
  let odberatel = null, odberatelId = null;
  if (b.odberatel_id) {
    const o = await db.jeden('odberatelia', `id=eq.${cislo(b.odberatel_id)}&select=id,ico`);
    if (!o || o.ico !== k.ico) throw new ChybaDb('Vybraný odberateľ má iné IČO ako splátkový kalendár.');
    odberatelId = o.id;
  }
  if (b.odberatel) {
    odberatel = pripravOdberatela({ ...b.odberatel, typ: 'firma' });
    if (odberatel.ico !== k.ico) throw new ChybaDb('Odberateľ má iné IČO ako splátkový kalendár.');
    if (!odberatel.nazov) throw new ChybaDb('Chýba názov odberateľa. Vyhľadajte ho v registroch podľa IČO.');
  }
  if (!odberatelId && !odberatel) throw new ChybaDb('Chýba odberateľ. Vyhľadajte ho v registroch podľa IČO.');
  const id = await db.funkcia('vytvor_nahradne', { p: {
    cislo: k.cislo, poznamka: String(b.poznamka || '').trim() || null, odberatel_id: odberatelId, odberatel,
    auto: { vin: k.vin, ecv: k.ecv, znacka: String(k.znacka).trim(), model: String(k.model).trim() }, splatky,
  } });
  return { id, fakturovat: splatky.filter((x) => x.fakturovat).length, minule: splatky.filter((x) => !x.fakturovat).length };
});
trasa('POST', '/api/zmluvy', async (_, b) => {
  const kratkodoba = b.typ_zmluvy === 'kratkodoba';
  const vozidla = (Array.isArray(b.vozidla) ? b.vozidla : []).map((v) => (kratkodoba ? {
    auto_id: v.auto_id ? cislo(v.auto_id) : null,
    cena_typ: v.cena_typ === 'spolu' ? 'spolu' : 'denna',
    cena: v.cena === '' || v.cena == null ? null : Number(v.cena),
  } : {
    auto_id: v.auto_id ? cislo(v.auto_id) : null,
    mesacna_cena: v.mesacna_cena === '' || v.mesacna_cena == null ? null : Number(v.mesacna_cena),
  }));
  if (kratkodoba && !jeDatum(b.datum_do)) throw new ChybaDb('Pri krátkodobej zmluve zadajte deň vrátenia auta.');
  if (!jeDatum(b.datum_od)) throw new ChybaDb('Zadajte začiatok zmluvy.');
  if (b.datum_do && !jeDatum(b.datum_do)) throw new ChybaDb('Neplatný koniec zmluvy.');
  const ids = vozidla.map((v) => v.auto_id).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new ChybaDb('To isté auto je na zmluve dvakrát.');
  const rezim = b.rezim_dph || 'standard';
  if (!REZIMY_DPH.includes(rezim)) throw new ChybaDb('Neplatný režim DPH.');
  if (rezim !== 'standard') {
    // kontrola vopred, aby nevznikla zmluva s nesprávnym režimom
    const dni = b.datum_do ? Math.round((Date.parse(b.datum_do) - Date.parse(b.datum_od)) / 86400000) + 1 : null;
    await db.funkcia('_over_rezim_dph', { p_rezim: rezim, p_odberatel_id: b.odberatel_id ? cislo(b.odberatel_id) : null, p_dni: dni });
  }
  const id = await db.funkcia(kratkodoba ? 'vytvor_kratkodobu_zmluvu' : 'vytvor_zmluvu', {
    p_cislo: String(b.cislo || '').trim() || null,
    p_odberatel_id: b.odberatel_id ? cislo(b.odberatel_id) : null,
    p_datum_od: b.datum_od, p_datum_do: b.datum_do || null,
    p_fakturacia: b.fakturacia, p_poznamka: String(b.poznamka || '').trim() || null,
    p_vozidla: vozidla,
  });
  if (rezim !== 'standard') await db.uprav('zmluvy', `id=eq.${id}`, { rezim_dph: rezim });
  const splatnost = vyber(b, ['splatnost_dni']).splatnost_dni;
  if (splatnost != null) await db.uprav('zmluvy', `id=eq.${id}`, { splatnost_dni: splatnost });
  if (b.obdobie === 'od_zaciatku' && !kratkodoba) await db.uprav('zmluvy', `id=eq.${id}`, { obdobie: 'od_zaciatku' });
  return db.jeden('v_zmluvy', `id=eq.${id}`);
});
// Režim DPH zmluvy sa dá zmeniť, kým zmluva nemá faktúry (stráži databáza)
trasa('POST', '/api/zmluvy/:id/rezim-dph', async (p, b) => {
  if (!REZIMY_DPH.includes(b.rezim_dph)) throw new ChybaDb('Neplatný režim DPH.');
  await db.uprav('zmluvy', `id=eq.${cislo(p.id)}`, { rezim_dph: b.rezim_dph });
  return db.jeden('v_zmluvy', `id=eq.${cislo(p.id)}`);
});
// Účtovník označí faktúru ako skontrolovanú v náhľade (podmienka exportu do POHODY)
trasa('POST', '/api/faktury/:id/kontrola', async (p, b) => {
  await db.funkcia('oznac_kontrolu', { p_faktura_id: cislo(p.id), p_skontrolovana: b.skontrolovana !== false });
  return db.jeden('v_faktury', `id=eq.${cislo(p.id)}&select=id,cislo,skontrolovana_kedy,skontroloval`);
});
// Ručná zmena dátumu dodania pred exportom do POHODY (pravidlá stráži databáza)
trasa('POST', '/api/faktury/:id/datum-dodania', async (p, b) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.datum || ''))) throw new ChybaDb('Zadajte platný dátum dodania.');
  await db.funkcia('zmen_datum_dodania', { p_faktura_id: cislo(p.id), p_datum: b.datum, p_dovod: b.dovod ? String(b.dovod).slice(0, 300) : null });
  return db.jeden('v_faktury', `id=eq.${cislo(p.id)}&select=id,cislo,datum_dodania,skontrolovana_kedy`);
});
// Overenie IČ DPH zahraničnej firmy v systéme VIES (Európska komisia)
// Našepkávanie adresy (ulica, obec, PSČ) pri zadávaní odberateľa
trasa('GET', '/api/adresy', (_, __, q) => registre.hladajAdresu(q.get('q')));
trasa('GET', '/api/vies', async (_, __, q) => {
  return registre.overIcDph(String(q.get('ic_dph') || ''));
});
trasa('PUT', '/api/zmluvy/:id', (p, b) => db.uprav('zmluvy', `id=eq.${cislo(p.id)}`, vyber(b, ['cislo', 'poznamka', 'splatnost_dni', 'obdobie'])));
trasa('DELETE', '/api/zmluvy/:id', async (p) => {
  const cesty = (await db.vyber('zmluvy_prilohy', `zmluva_id=eq.${cislo(p.id)}&ulozisko=not.is.null&select=ulozisko`)).map((x) => x.ulozisko);
  await db.funkcia('zmaz_zmluvu', { p_zmluva_id: cislo(p.id) });
  await ulozisko.zmaz(cesty).catch((e) => console.error('  Úložisko PDF:', e.message));
  return { ok: true };
});
// PDF zmluvy a stav podpisu
// PDF sa nahráva a otvára iba cez túto stránku. Ukladá sa do úložiska Supabase Storage;
// keď úložisko nie je dostupné, uloží sa do databázy ako doteraz (nič sa nestratí).
trasa('POST', '/api/zmluvy/:id/prilohy', async (p, b) => {
  const obsah = String(b.obsah || '').replace(/^data:[^,]*,/, '');
  if (!obsah) throw new ChybaDb('Vyberte súbor PDF.');
  const data = Buffer.from(obsah, 'base64');
  if (!data.length) throw new ChybaDb('Súbor je prázdny.');
  if (data.length > 10 * 1024 * 1024) throw new ChybaDb('Súbor je väčší ako 10 MB. Naskenujte zmluvu v nižšom rozlíšení.');
  if (data.subarray(0, 4).toString('latin1') !== '%PDF') throw new ChybaDb('Priložiť je možné iba súbor PDF.');
  const zmluvaId = cislo(p.id);
  const parametre = { p_zmluva_id: zmluvaId, p_nazov: String(b.nazov || 'zmluva.pdf'), p_dodatok_id: b.dodatok_id ? cislo(b.dodatok_id) : null };
  let cesta = null;
  if (ulozisko.adresa().nastavene) {
    cesta = ulozisko.novaCesta(zmluvaId);
    try { await ulozisko.nahraj(cesta, data); } catch (e) { console.error('  Úložisko PDF nedostupné, ukladám do databázy:', e.message); cesta = null; }
  }
  try {
    const id = await db.funkcia('pridaj_prilohu', cesta
      ? { ...parametre, p_obsah: null, p_ulozisko: cesta, p_velkost: data.length }
      : { ...parametre, p_obsah: obsah });
    return { id };
  } catch (e) {
    if (cesta) await ulozisko.zmaz(cesta).catch(() => {});
    throw e;
  }
});
trasa('DELETE', '/api/prilohy/:id', async (p) => {
  const cesta = await db.funkcia('zmaz_prilohu', { p_priloha_id: cislo(p.id) });
  if (cesta) await ulozisko.zmaz(cesta).catch((e) => console.error('  Úložisko PDF:', e.message));
  return { ok: true };
});
async function nacitajPdf(id) {
  const pr = await db.jeden('zmluvy_prilohy', `id=eq.${cislo(id)}&select=id,nazov_suboru,ulozisko,obsah`);
  if (!pr) throw new ChybaDb('Príloha sa nenašla.', 404);
  return { nazov: pr.nazov_suboru, data: pr.ulozisko ? await ulozisko.stiahni(pr.ulozisko) : Buffer.from(pr.obsah, 'base64') };
}
trasa('GET', '/api/prilohy/:id', async (p) => {
  const pr = await nacitajPdf(p.id);
  return { subor: { typ: 'application/pdf', nazov: pr.nazov, data: pr.data } };
});
// Register zmlúv: všetky PDF zmlúv v jednom ZIP s jednotnými názvami súborov
// „EČV, odberateľ, do DD.MM.RRRR alebo neurčito, číslo zmluvy.pdf“ – jeden súbor pre každé auto na zmluve,
// aby sa dala zmluva nájsť podľa EČV aj podľa odberateľa. Ukončené zmluvy sú v podpriečinku.
function bezpecnyNazov(t) {
  return String(t || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
}
function datumSk(d) { const [r, m, de] = String(d).slice(0, 10).split('-'); return `${de}.${m}.${r}`; }
trasa('GET', '/api/register-zmluv', async () => {
  const [zmluvy, useky, prilohy, dodatky] = await Promise.all([
    db.vyber('v_zmluvy', 'select=id,cislo,odberatel,datum_do,stav,typ_zmluvy&order=cislo.asc'),
    db.vyber('v_zmluvy_vozidla', 'select=zmluva_id,auto_id,ecv_v_case,ecv_teraz,vin,datum_od&order=datum_od.asc,id.asc'),
    db.vyber('zmluvy_prilohy', 'select=id,zmluva_id,dodatok_id&order=nahrane.asc,id.asc'),
    db.vyber('dodatky', 'select=id,poradie,typ,ucinnost'),
  ]);
  const poradieDodatku = Object.fromEntries(dodatky.map((d) => [d.id, d.poradie]));
  // Vrátenie vozidla nie je dodatok – PDF je protokol o vrátení (verzia 22)
  const nazovDodatku = Object.fromEntries(dodatky.map((d) => [d.id, d.typ === 'skorsie_vratenie' ? `protokol o vrátení ${datumSk(d.ucinnost)}` : `dodatok č. ${d.poradie}`]));
  const dnesText = datumSk(dnes());
  const koren = `Register zmlúv ${dnesText}`;
  const subory = [], pouzite = new Set(), bezPdf = [];
  for (const z of zmluvy) {
    const pdf = prilohy.filter((p) => p.zmluva_id === z.id && !p.dodatok_id);
    // PDF dodatkov za zmluvou, zoradené podľa čísla dodatku
    const pdfDodatkov = prilohy.filter((p) => p.zmluva_id === z.id && p.dodatok_id)
      .sort((a, b) => (poradieDodatku[a.dodatok_id] || 999) - (poradieDodatku[b.dodatok_id] || 999) || a.dodatok_id - b.dodatok_id);
    if (!pdf.length) bezPdf.push(z);
    if (!pdf.length && !pdfDodatkov.length) continue;
    // každé auto, ktoré bolo na zmluve (aj vymenené), aby sa zmluva dala nájsť aj ku starším faktúram
    const auta = [];
    for (const u of useky.filter((x) => x.zmluva_id === z.id)) {
      const oznacenie = u.ecv_v_case || u.ecv_teraz || `VIN ${u.vin}`;
      if (!auta.includes(oznacenie)) auta.push(oznacenie);
    }
    if (!auta.length) auta.push('bez auta');
    const koniec = z.datum_do ? `do ${datumSk(z.datum_do)}` : 'neurčito';
    const zaklad0 = z.typ_zmluvy === 'nahradne' ? `${koren}/Náhradné vozidlá` : koren;
    const priecinok = ['ukoncena', 'predcasne_ukoncena'].includes(z.stav) ? `${zaklad0}/Ukončené zmluvy` : zaklad0;
    const vsetky = pdf.map((x, i) => ({ id: x.id, pripona: pdf.length > 1 ? `, PDF ${i + 1} z ${pdf.length}` : '' }));
    for (const x of pdfDodatkov) {
      const rovnake = pdfDodatkov.filter((y) => y.dodatok_id === x.dodatok_id);
      vsetky.push({ id: x.id, pripona: `, ${nazovDodatku[x.dodatok_id]}${rovnake.length > 1 ? `, PDF ${rovnake.indexOf(x) + 1} z ${rovnake.length}` : ''}` });
    }
    for (const { id, pripona: poradie } of vsetky) {
      const { data } = await nacitajPdf(id);
      for (const auto of auta) {
        const zaklad = bezpecnyNazov(`${auto}, ${z.odberatel}, ${koniec}, ${z.cislo}${poradie}`).slice(0, 180);
        let nazov = `${priecinok}/${zaklad}.pdf`;
        for (let n = 2; pouzite.has(nazov.toLowerCase()); n++) nazov = `${priecinok}/${zaklad} (${n}).pdf`;
        pouzite.add(nazov.toLowerCase());
        subory.push({ nazov, data });
      }
    }
  }
  if (!subory.length && !bezPdf.length) throw new ChybaDb('Zatiaľ nie je evidovaná žiadna zmluva.');
  if (bezPdf.length) {
    const text = `Zmluvy, ku ktorým zatiaľ nie je priložené PDF (stav k ${dnesText}):\r\n\r\n`
      + bezPdf.map((z) => `${z.cislo} - ${z.odberatel}${z.datum_do ? `, do ${datumSk(z.datum_do)}` : ', neurčito'}${z.stav === 'ukoncena' ? ' (ukončená)' : ''}`).join('\r\n') + '\r\n';
    subory.push({ nazov: `${koren}/_Chýba PDF zmluvy.txt`, data: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]) });
  }
  subory.sort((a, b) => a.nazov.localeCompare(b.nazov, 'sk', { numeric: true }));
  return { subor: { typ: 'application/zip', nazov: `Register zmluv ${dnesText}.zip`, data: vytvorZip(subory), stiahnut: true } };
});
trasa('POST', '/api/dodatky/:id/podpis', async (p, b) => {
  await db.funkcia('oznac_podpis_dodatku', { p_dodatok_id: cislo(p.id), p_podpisany: Boolean(b.podpisany) });
  return { ok: true };
});
trasa('POST', '/api/zmluvy/:id/podpis', async (p, b) => {
  await db.funkcia('oznac_podpis', { p_zmluva_id: cislo(p.id), p_podpisana: Boolean(b.podpisana) });
  return { ok: true };
});

trasa('POST', '/api/zmluvy/:id/dodatok', async (p, b) => {
  const typy = ['predlzenie', 'skorsie_vratenie', 'vymena_vozidla', 'zmena_ceny'];
  if (!typy.includes(b.typ)) throw new ChybaDb('Vyberte typ dodatku.');
  if (!jeDatum(b.datum)) throw new ChybaDb('Zadajte dátum.');
  const id = await db.funkcia('pridaj_dodatok', {
    p_zmluva_id: cislo(p.id), p_typ: b.typ, p_datum: b.datum,
    p_usek_id: b.usek_id ? cislo(b.usek_id) : null,
    p_auto_id: b.auto_id ? cislo(b.auto_id) : null,
    p_cena: b.cena === '' || b.cena == null ? null : Number(b.cena),
    p_poznamka: String(b.poznamka || '').trim() || null,
  });
  return { id };
});

// Fakturačná dávka: návrh (čo sa vystaví) a vystavenie
// Zaokrúhlenie na centy ako v databáze (polovica od nuly, aj pre záporné sumy dobropisov)
const r2 = (n) => { const x = Number(n); return Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-9) / 100; };
// DPH zo súčtu základov v jednej sadzbe, počítané v celých centoch (bez chýb desatinných čísel)
const dphZo = (zaklad, sadzba) => {
  const c = Math.round(Math.abs(Number(zaklad)) * 100) * Number(sadzba); // centy × sadzba
  return Math.sign(Number(zaklad)) * Math.round(c / 100 + 1e-9) / 100;
};
async function navrhDavky(mesiac) {
  const [polozky, n] = await Promise.all([
    db.funkcia('polozky_navrhu', { p_mesiac: mesiac }),
    nacitajNastavenia(),
  ]);
  const sadzbaSk = Number(n.dph_sadzba);
  // Faktúry zo zmlúv, ktoré sa nestihli odoslať do POHODY do 15 dní od dodania: ich položky sú v návrhu znova
  // a po vystavení dávky sa označia ako nahradené (Andrej 17.12.2026).
  const neodoslane = await db.vyber('v_faktury', 'stav=eq.vystavena&prepadnuta=is.true&select=id,cislo,typ,zmluva_id,zmluva_cislo,odberatel,datum_dodania,spolu&order=id.asc');
  const polNeodoslanych = neodoslane.length ? await db.vyber('polozky_faktury', `faktura_id=in.(${neodoslane.map((f) => f.id).join(',')})&select=faktura_id,usek_id,mesiac`) : [];
  const nahradza = {};
  for (const p of polNeodoslanych) {
    const k = `${p.usek_id}|${String(p.mesiac).slice(0, 10)}`;
    const c = neodoslane.find((f) => f.id === p.faktura_id).cislo;
    (nahradza[k] = nahradza[k] || []).includes(c) || nahradza[k].push(c);
  }
  for (const x of polozky) { const c = nahradza[`${x.usek_id}|${String(x.mesiac).slice(0, 10)}`]; if (c) x.nahradza = c.join(', '); }
  const zmIds = [...new Set(polozky.map((x) => x.zmluva_id))];
  const zmluvyInfo = zmIds.length ? await db.vyber('zmluvy', `id=in.(${zmIds.join(',')})&select=id,rezim_dph,splatnost_dni,fakturacia,datum_do,typ_zmluvy`) : [];
  // Náhradné vozidlá: číslo splátky a splatnosť podľa splátkového kalendára (ak ešte neuplynula)
  const zNahradne = zmluvyInfo.filter((z) => z.typ_zmluvy === 'nahradne').map((z) => z.id);
  const splatky = zNahradne.length ? await db.vyber('splatky', `zmluva_id=in.(${zNahradne.join(',')})&select=usek_id,mesiac,poradie,datum_splatnosti`) : [];
  for (const x of polozky) x.splatka = splatky.find((y) => y.usek_id === x.usek_id && y.mesiac === x.mesiac) || null;
  const rezimy = Object.fromEntries(zmluvyInfo.map((z) => [z.id, z.rezim_dph]));
  const splatnostZmluvy = Object.fromEntries(zmluvyInfo.map((z) => [z.id, z.splatnost_dni]));
  const sadzbaPre = (zid) => (rezimy[zid] && rezimy[zid] !== 'standard' ? 0 : sadzbaSk);
  const ods = [...new Set(polozky.map((x) => x.odberatel_id))];
  const odberatelia = ods.length ? await db.vyber('odberatelia', `id=in.(${ods.join(',')})`) : [];
  const dodavatel = Object.fromEntries(Object.entries(n).filter(([k]) => k.startsWith('dodavatel_')));
  const d = dnes();
  const splatnost = (dni) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + Number(dni ?? n.splatnost_dni)); return x.toISOString().slice(0, 10); };
  // Zmeškaná položka (po lehote) sa pripočíta k najbližšej faktúre tej istej zmluvy; bez nej čaká na ďalšiu dávku.
  const sVcasnou = new Set(polozky.filter((x) => !x.po_lehote && Number(x.rozdiel) > 0).map((x) => x.zmluva_id));
  const doklady = new Map();
  for (const x of polozky) {
    const dobropis = Number(x.rozdiel) < 0;
    const kluc = `${x.zmluva_id}-${dobropis ? 'D' : 'F'}`;
    if (!doklady.has(kluc)) {
      doklady.set(kluc, {
        kluc, zmluva_id: x.zmluva_id, zmluva_cislo: x.zmluva_cislo, odberatel: x.odberatel, fakturacia: x.fakturacia,
        typ: dobropis ? 'dobropis' : 'faktura', nahradne: zNahradne.includes(x.zmluva_id), polozky: [], blokovane: [],
      });
    }
    const doc = doklady.get(kluc);
    const zaklad = r2(x.rozdiel), dph = dphZo(zaklad, sadzbaPre(x.zmluva_id));
    const pol = { ...x, zaklad, dph, spolu: r2(zaklad + dph) };
    if (x.po_lehote && sVcasnou.has(x.zmluva_id)) pol.pripocitana = true;
    if (x.po_lehote && !pol.pripocitana) {
      // V ktorej dávke sa zmeškaná položka pripočíta: najbližšia faktúra zmluvy je v dávke za ďalší mesiac
      // (vopred: faktúra za ďalší mesiac, za uplynulý mesiac: faktúra za tento mesiac). Ak zmluva skončí skôr, ďalšia faktúra nebude.
      const zm = zmluvyInfo.find((z) => z.id === x.zmluva_id) || {};
      const m = new Date(`${mesiac.slice(0, 7)}-01T12:00:00`);
      const dalsiMesiac = new Date(m.getFullYear(), m.getMonth() + 1, 1, 12).toISOString().slice(0, 10);
      const zaciatokDalsej = x.fakturacia === 'vopred' ? dalsiMesiac : `${mesiac.slice(0, 7)}-01`;
      pol.dalsia_davka = zm.typ_zmluvy !== 'kratkodoba' && (!zm.datum_do || zm.datum_do >= zaciatokDalsej) ? dalsiMesiac : null;
      pol.kratkodoba = zm.typ_zmluvy === 'kratkodoba';
      pol.dalsie_obdobie = zaciatokDalsej;
    }
    (x.po_lehote && !pol.pripocitana ? doc.blokovane : doc.polozky).push(pol);
  }
  const zoznam = [...doklady.values()].map((doc) => {
    const sucet = (k) => r2(doc.polozky.reduce((s, p) => s + p[k], 0));
    const o = odberatelia.find((x) => x.id === doc.polozky.concat(doc.blokovane)[0].odberatel_id) || {};
    // jedna faktúra = jeden dátum dodania podľa posledného mesiaca (vopred = najskorší začiatok, inak posledný deň)
    const posledny = doc.polozky.map((p) => p.mesiac).sort().pop();
    const zPosledneho = doc.polozky.filter((p) => p.mesiac === posledny).map((p) => p.datum_dodania).sort();
    const dodania = doc.typ === 'faktura' && doc.fakturacia === 'vopred' ? zPosledneho.slice(0, 1) : doc.polozky.map((p) => p.datum_dodania).sort();
    for (const p of doc.polozky) if (p.pripocitana) p.popis += ` – nevyfakturované včas, pripočítané k faktúre za ${posledny.slice(5, 7)}/${posledny.slice(0, 4)}`;
    const sadzba = sadzbaPre(doc.zmluva_id), rezim_dph = rezimy[doc.zmluva_id] || 'standard';
    const faktura = {
      cislo: null, typ: doc.typ, zmluva_cislo: doc.zmluva_cislo, datum_vystavenia: d,
      datum_dodania: dodania.length ? dodania[dodania.length - 1] : null,
      dodanie_povodne: (() => { const p = doc.polozky.find((x) => x.datum_dodania === (dodania.length ? dodania[dodania.length - 1] : null)); return p ? p.dodanie_povodne : null; })(),
      datum_splatnosti: (doc.typ === 'faktura' && doc.polozky.map((p) => p.splatka && p.splatka.datum_splatnosti).filter((x) => x && x >= d).sort().pop())
        || splatnost(splatnostZmluvy[doc.zmluva_id]),
      zaklad: sucet('zaklad'), dph_sadzba: sadzba, rezim_dph, dph: dphZo(sucet('zaklad'), sadzba),
      spolu: r2(sucet('zaklad') + dphZo(sucet('zaklad'), sadzba)), stav: 'navrh',
      efaktura: o.typ === 'firma' && o.efaktura === 'prijima' && Boolean(o.peppol_id) && !(efakturaZakaz(o) || {}).zakaz,
    };
    return { ...doc, faktura, efaktura_zakaz: efakturaZakaz(o), nahlad: { navrh: true, faktura, polozky: doc.polozky, odberatel: o, dodavatel,
      nastavenia: { pohoda_konst_symbol: n.pohoda_konst_symbol } } };
  });
  zoznam.neodoslane = neodoslane;
  return zoznam;
}
trasa('GET', '/api/davka', async (_, __, q) => {
  const mesiac = mesiacParam(q.get('mesiac'));
  const [doklady, stav, davky, pouzivatelia] = await Promise.all([
    navrhDavky(mesiac),
    db.funkcia('navrh_fakturacie', { p_mesiac: mesiac }),
    db.vyber('fakturacne_davky', 'order=kedy.desc&limit=12'),
    db.vyber('pouzivatelia'),
  ]);
  const mena = Object.fromEntries(pouzivatelia.map((u) => [u.id, u.meno]));
  // Zmluvy bez priloženého PDF alebo bez označenia „kompletne podpísaná“ (upozornenie pred fakturáciou)
  const vDavke = new Set(doklady.map((x) => x.zmluva_id));
  // Dodatky bez podpisu (iba upozornenie, fakturáciu neblokujú)
  const dodatkyBezPodpisu = (await db.vyber('v_zmluvy', 'dodatky_bez_podpisu=gt.0&select=id,cislo,odberatel,stav,dodatky_bez_podpisu&order=cislo.asc'))
    .filter((z) => z.stav !== 'ukoncena' || vDavke.has(z.id))
    .map((z) => ({ ...z, v_davke: vDavke.has(z.id) }));
  const bezPodpisu = (await db.vyber('v_zmluvy', 'podpisana=is.false&typ_zmluvy=neq.nahradne&select=id,cislo,odberatel,stav,pocet_priloh&order=cislo.asc'))
    .filter((z) => z.stav !== 'ukoncena' || vDavke.has(z.id))
    .map((z) => ({ ...z, v_davke: vDavke.has(z.id) }));
  for (const x of doklady) x.bez_podpisu = bezPodpisu.find((z) => z.id === x.zmluva_id) || null;
  // zmluvy, ktoré sú za tento mesiac už vyfakturované (bez rozdielov)
  const sRozdielom = new Set(stav.filter((x) => Number(x.rozdiel) !== 0).map((x) => x.zmluva_id));
  const vyfakturovane = {};
  for (const x of stav) {
    if (sRozdielom.has(x.zmluva_id)) continue;
    const posledny = x.fakturacia === 'vopred' ? mesiac : null;
    if (posledny && x.mesiac !== mesiac) continue;
    const v = vyfakturovane[x.zmluva_id] || (vyfakturovane[x.zmluva_id] = { zmluva_id: x.zmluva_id, zmluva_cislo: x.zmluva_cislo, odberatel: x.odberatel, fakturacia: x.fakturacia, mesiac: x.mesiac, suma: 0 });
    if (x.mesiac > v.mesiac) { v.mesiac = x.mesiac; v.suma = 0; }
    if (x.mesiac === v.mesiac) v.suma = r2(v.suma + Number(x.vyfakturovane));
  }
  const nahradne = new Set((await db.vyber('v_zmluvy', 'typ_zmluvy=eq.nahradne&select=id')).map((z) => z.id));
  for (const v of Object.values(vyfakturovane)) v.nahradne = nahradne.has(v.zmluva_id);
  return {
    mesiac, dnes: dnes(), doklady, bezPodpisu, dodatkyBezPodpisu, neodoslane: doklady.neodoslane || [],
    vyfakturovane: Object.values(vyfakturovane).sort((a, b) => a.zmluva_cislo.localeCompare(b.zmluva_cislo)),
    davky: davky.map((x) => ({ ...x, pouzivatel: mena[x.pouzivatel_id] || '—' })),
  };
});
trasa('POST', '/api/davka', async (_, b) => {
  const mesiac = mesiacParam(b.mesiac);
  const zmluvy = Array.isArray(b.zmluvy) && b.zmluvy.length ? b.zmluvy.map(cislo) : null;
  const davka = await db.funkcia('vystav_davku', { p_mesiac: mesiac, p_zmluvy: zmluvy });
  const faktury = await db.vyber('v_faktury', `davka_id=eq.${davka}&select=id,cislo,typ,odberatel,zmluva_cislo,spolu&order=id.asc`);
  return { davka, faktury };
});

// Prenájmy
trasa('GET', '/api/prenajmy', () => db.vyber('v_prenajmy', 'order=datum_od.desc,id.desc'));
trasa('POST', '/api/prenajmy', async (_, b) => {
  const p = vyber(b, POLIA_PRENAJOM);
  if (!p.auto_id || !p.odberatel_id) throw new ChybaDb('Vyberte auto aj odberateľa.');
  if (!jeDatum(p.datum_od) || !jeDatum(p.datum_do)) throw new ChybaDb('Zadajte dátum prevzatia aj vrátenia.');
  if (p.cena_typ === undefined) p.cena_typ = 'den';
  overCenuPrenajmu(p);
  p.stav = p.datum_od <= dnes() ? 'aktivny' : 'rezervacia';
  return db.vloz('prenajmy', p);
});
trasa('PUT', '/api/prenajmy/:id', (p, b) => {
  return db.uprav('prenajmy', `id=eq.${cislo(p.id)}`, overCenuPrenajmu(vyber(b, POLIA_PRENAJOM)));
});
trasa('POST', '/api/prenajmy/:id/stav', (p, b) => {
  const povolene = ['rezervacia', 'aktivny', 'zruseny'];
  if (b.stav === 'ukonceny') throw new ChybaDb('Vrátenie auta zapíšte tlačidlom „Vrátenie auta“ (so skutočným dňom vrátenia).');
  if (!povolene.includes(b.stav)) throw new ChybaDb('Neplatný stav prenájmu.');
  return db.uprav('prenajmy', `id=eq.${cislo(p.id)}`, { stav: b.stav });
});
// Vrátenie auta so skutočným dňom a predĺženie prenájmu (všetky pravidlá stráži databáza)
trasa('POST', '/api/prenajmy/:id/vratenie', async (p, b) => {
  if (!jeDatum(b.datum)) throw new ChybaDb('Zadajte deň vrátenia auta.');
  return { id: await db.funkcia('vrat_auto', { p_prenajom_id: cislo(p.id), p_datum: b.datum, p_cena_navyse: cenaNavyse(b) }) };
});
trasa('POST', '/api/prenajmy/:id/predlzenie', async (p, b) => {
  if (!jeDatum(b.datum)) throw new ChybaDb('Zadajte nový deň vrátenia.');
  return { id: await db.funkcia('predlz_prenajom', { p_prenajom_id: cislo(p.id), p_datum: b.datum, p_poznamka: b.poznamka || null, p_cena_navyse: cenaNavyse(b) }) };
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
  const n = await nacitajNastavenia();
  return { faktura, polozky, odberatel: faktura.odberatel_udaje, dodavatel: faktura.dodavatel_udaje, historia,
    nastavenia: { pohoda_konst_symbol: n.pohoda_konst_symbol } };
});

// História zmien
trasa('GET', '/api/historia', (_, __, q) => {
  const f = ['order=kedy.desc,id.desc', `limit=${Math.min(Number(q.get('limit')) || 200, 500)}`];
  if (q.get('tabulka')) f.push(`tabulka=eq.${encodeURIComponent(q.get('tabulka'))}`);
  if (q.get('zaznam_id')) f.push(`zaznam_id=eq.${cislo(q.get('zaznam_id'))}`);
  if (q.get('pouzivatel_id')) f.push(`pouzivatel_id=eq.${cislo(q.get('pouzivatel_id'))}`);
  return db.vyber('v_historia', f.join('&'));
});
// Stránka História zmien: filtre (akcia, typ záznamu, účtovník, dátum) a vyhľadávanie
trasa('GET', '/api/historia/hladat', (_, __, q) => {
  const datumParam = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(q.get(x) || '')) ? q.get(x) : null);
  const akcie = String(q.get('akcie') || '').split(',').map((x) => x.trim()).filter(Boolean);
  return db.funkcia('hladaj_historiu', {
    p_hladat: String(q.get('q') || '').slice(0, 100) || null,
    p_akcie: akcie.length ? akcie : null,
    p_tabulka: q.get('tabulka') || null,
    p_pouzivatel_id: q.get('pouzivatel_id') ? cislo(q.get('pouzivatel_id')) : null,
    p_od: datumParam('od'),
    p_do: datumParam('do'),
    p_zaznam_id: q.get('zaznam_id') ? cislo(q.get('zaznam_id')) : null,
    p_limit: Math.min(Number(q.get('limit')) || 100, 500),
    p_offset: Math.max(Number(q.get('offset')) || 0, 0),
  });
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
    if (kluc === 'pohoda_prepojit_adresar' && !['ano', 'nie'].includes(h)) throw new ChybaDb('Prepojenie s adresárom: áno alebo nie.');
    if (kluc === 'cislo_prefix' && !/^[A-Z]{1,6}$/.test(h)) throw new ChybaDb('Predpona číselného radu: 1 až 6 veľkých písmen bez diakritiky (napr. VF).');
    if (kluc === 'cislo_od_rok' && !/^20\d\d$/.test(h)) throw new ChybaDb('Rok číselného radu musí byť štvorciferný (napr. 2026).');
    if (kluc === 'cislo_od' && !(/^\d{1,6}$/.test(h) && Number(h) >= 1)) throw new ChybaDb('Prvé číslo v roku: celé číslo od 1 do 999999 (napr. 1734 pre VF26001734).');
    if (kluc === 'lehota_fakturacie_dni' && !(Number.isInteger(Number(h)) && Number(h) >= 0 && Number(h) <= 15)) throw new ChybaDb('Lehota na vystavenie faktúry môže byť najviac 15 dní (§ 73 zákona o DPH).');
    await db.uprav('nastavenia', `kluc=eq.${encodeURIComponent(kluc)}`, { hodnota: h });
  }
  return nacitajNastavenia();
});

// Náhľad faktúry pred vystavením (nič sa neukladá)
trasa('GET', '/api/prenajmy/:id/nahlad', async (p) => {
  const id = cislo(p.id);
  const [r, n] = await Promise.all([db.jeden('v_prenajmy', `id=eq.${id}`), nacitajNastavenia()]);
  if (!r) throw new ChybaDb('Prenájom sa nenašiel.', 404);
  const [o, a] = await Promise.all([db.jeden('odberatelia', `id=eq.${r.odberatel_id}`), db.jeden('auta', `id=eq.${r.auto_id}`)]);
  const d = dnes();
  const posun = (iso, dni) => { const x = new Date(iso + 'T12:00:00'); x.setDate(x.getDate() + dni); return x.toISOString().slice(0, 10); };
  const dni = r.dni;
  const spolu = r.cena_typ === 'spolu';
  const zaklad = spolu ? Number(r.suma_spolu) : Math.round(dni * Number(r.denna_sadzba) * 100) / 100;
  const sadzba = r.rezim_dph && r.rezim_dph !== 'standard' ? 0 : Number(n.dph_sadzba);
  const dph = dphZo(zaklad, sadzba);
  const upozornenia = [];
  if (r.faktura_id) upozornenia.push(`K prenájmu už existuje faktúra ${r.faktura_cislo}.`);
  if (r.datum_do > d) upozornenia.push('Prenájom ešte neskončil – faktúru zatiaľ nie je možné vystaviť.');
  else if (r.fakturovat_do < d) upozornenia.push('Lehota na vystavenie faktúry uplynula (dodanie sa dá posunúť najviac do konca mesiaca dodania + 15 dní).');
  const lehota = Number(n.lehota_fakturacie_dni ?? 15);
  const dodanie = posunDodania(r.datum_do, d, lehota) || r.datum_do;
  if (dodanie !== r.datum_do) upozornenia.push(`Dátum dodania bude posunutý z ${r.datum_do.split('-').reverse().join('.')} na ${dodanie.split('-').reverse().join('.')} (lehota ${lehota} dní, v rámci toho istého mesiaca).`);
  const fmt = (x) => x.split('-').reverse().join('.');
  const ecv = r.ecv_v_case || (a && a.ecv) || '—';
  return {
    navrh: true,
    upozornenia,
    faktura: {
      cislo: null, datum_vystavenia: d, datum_dodania: dodanie, dodanie_povodne: r.datum_do, datum_splatnosti: posun(d, Number(r.splatnost_dni ?? n.splatnost_dni)),
      zaklad, dph_sadzba: sadzba, rezim_dph: r.rezim_dph || 'standard', dph, spolu: Math.round((zaklad + dph) * 100) / 100, stav: 'navrh',
      vystavil: null, efaktura: o.typ === 'firma' && o.efaktura === 'prijima' && Boolean(o.peppol_id) && !(efakturaZakaz(o) || {}).zakaz,
    },
    polozky: [{
      popis: `Prenájom vozidla ${a.znacka} ${a.model}, EČV ${ecv}, VIN ${a.vin}, obdobie ${fmt(r.datum_od)} – ${fmt(r.datum_do)}${spolu ? ` (${dni} ${dni === 1 ? 'deň' : dni <= 4 ? 'dni' : 'dní'}, dohodnutá suma)` : ''}`,
      mnozstvo: spolu ? 1 : dni, jednotka: spolu ? 'ks' : 'deň', cena_jednotkova: spolu ? zaklad : Number(r.denna_sadzba), zaklad, dph, spolu: Math.round((zaklad + dph) * 100) / 100,
    }],
    odberatel: o,
    dodavatel: Object.fromEntries(Object.entries(n).filter(([k]) => k.startsWith('dodavatel_'))),
    nastavenia: { pohoda_konst_symbol: n.pohoda_konst_symbol },
  };
});

// Export do POHODY
async function nacitajNaExport(ids) {
  const filter = ids ? `id=in.(${ids.map(cislo).join(',')})` : 'stav=eq.vystavena&pohoda_export_id=is.null';
  const faktury = await db.vyber('v_faktury', `select=*,odberatel_udaje,dodavatel_udaje&${filter}&order=rok.asc,poradie.asc`);
  const polozky = faktury.length ? await db.vyber('polozky_faktury', `faktura_id=in.(${faktury.map((f) => f.id).join(',')})&order=id.asc`) : [];
  const podla = {};
  for (const x of polozky) (podla[x.faktura_id] = podla[x.faktura_id] || []).push(x);
  return { faktury, podla };
}
trasa('GET', '/api/pohoda', async () => {
  const [n, { faktury, podla }, exporty] = await Promise.all([
    nacitajNastavenia(),
    nacitajNaExport(),
    db.vyber('pohoda_exporty', 'select=id,davka,nazov_suboru,kedy,pocet,suma,pouzivatel_id&order=kedy.desc&limit=50'),
  ]);
  const pouzivatelia = Object.fromEntries((await db.vyber('pouzivatelia')).map((u) => [u.id, u.meno]));
  return {
    faktury: faktury.map((f) => ({ ...f, kontrola: pohoda.skontroluj(f, podla[f.id] || [], n) })),
    exporty: exporty.map((e) => ({ ...e, pouzivatel: pouzivatelia[e.pouzivatel_id] || '—' })),
    nastavenia: Object.fromEntries(Object.entries(n).filter(([k]) => k.startsWith('pohoda_'))),
  };
});
trasa('POST', '/api/pohoda/export', async (_, b) => {
  const ids = Array.isArray(b.faktury) ? b.faktury : [];
  if (!ids.length) throw new ChybaDb('Vyberte aspoň jednu faktúru.');
  const [n, { faktury, podla }] = await Promise.all([nacitajNastavenia(), nacitajNaExport(ids)]);
  if (faktury.length !== ids.length) throw new ChybaDb('Niektorá z vybraných faktúr sa nenašla.');
  const chyby = [];
  for (const f of faktury) for (const c of pohoda.skontroluj(f, podla[f.id] || [], n).chyby) chyby.push(`${f.cislo}: ${c}`);
  if (chyby.length) throw new ChybaDb('Export je zablokovaný. ' + chyby.join(' '));
  const datum = dnes();
  const davka = pohoda.idDavky(faktury, datum);
  const xml = pohoda.vytvorXml(faktury, podla, n, { davka });
  const nazov = `Autoleas_POHODA_${datum}_${faktury.length}fa.xml`;
  await db.funkcia('zaznamenaj_pohoda_export', { p_davka: davka, p_nazov: nazov, p_xml: xml, p_faktury: faktury.map((f) => f.id) });
  return { davka, nazov_suboru: nazov, pocet: faktury.length, dobropisy: faktury.filter((f) => f.typ === 'dobropis').length, xml };
});
trasa('GET', '/api/pohoda/exporty/:id', async (p) => {
  const e = await db.jeden('pohoda_exporty', `id=eq.${cislo(p.id)}`);
  if (!e) throw new ChybaDb('Export sa nenašiel.', 404);
  return { subor: e.nazov_suboru, xml: e.xml };
});

// Obnovenie ukážkových dát (zmaže všetko a vloží demo dáta)
trasa('POST', '/api/demo-reset', async () => {
  const cesty = (await db.vyber('zmluvy_prilohy', 'ulozisko=not.is.null&select=ulozisko')).map((x) => x.ulozisko);
  const sprava = await db.funkcia('naplnit_demo_data');
  await ulozisko.zmaz(cesty).catch((e) => console.error('  Úložisko PDF:', e.message));
  presunPdfDoUloziska().catch((e) => console.error('  Presun PDF do úložiska:', e.message));
  return { sprava };
});

// Doplní 6 ukážkových zmlúv bez mazania existujúcich dát (opakované kliknutie nič nepridá)
trasa('POST', '/api/demo-doplnit', async () => {
  const sprava = `${await db.funkcia('doplnit_ukazkove_zmluvy')} ${await db.funkcia('doplnit_kratkodobe_zmluvy')}`;
  presunPdfDoUloziska().catch((e) => console.error('  Presun PDF do úložiska:', e.message));
  return { sprava };
});

// Staré ukážkové faktúry, ktoré sa už nedajú exportovať (dodanie > 15 dní), označí ako prenesené do POHODY
trasa('POST', '/api/demo-uzavriet-stare', async () => ({ sprava: await db.funkcia('uzavriet_stare_ukazkove') }));

// ---------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------
const TYPY = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

function posli(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function citajTelo(req) {
  let s = '';
  for await (const kus of req) {
    s += kus;
    if (s.length > 15e6) throw new ChybaDb('Súbor je príliš veľký (najviac 10 MB).', 413);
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
      if (vysledok && vysledok.subor && Buffer.isBuffer(vysledok.subor.data)) {
        const f = vysledok.subor;
        res.writeHead(200, {
          'Content-Type': f.typ, 'Content-Length': f.data.length, 'Cache-Control': 'no-store',
          'Content-Disposition': `${f.stiahnut ? 'attachment' : 'inline'}; filename="${f.nazov.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.nazov)}`,
        });
        return res.end(f.data);
      }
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

// Staršie PDF uložené v databáze sa po štarte presunú do úložiska. Záznam v databáze sa prepíše až vtedy,
// keď sa súbor z úložiska znova stiahne a je zhodný (rovnaký kontrolný súčet). Pri chybe ostane PDF v databáze.
async function presunPdfDoUloziska() {
  if (!ulozisko.adresa().nastavene || !konfiguracia().nastavene) return;
  const zoznam = await db.vyber('zmluvy_prilohy', 'ulozisko=is.null&select=id,zmluva_id&order=id.asc');
  if (!zoznam.length) return;
  let ok = 0;
  for (const x of zoznam) {
    const pr = await db.jeden('zmluvy_prilohy', `id=eq.${x.id}&ulozisko=is.null&select=obsah`);
    if (!pr || !pr.obsah) continue;
    const data = Buffer.from(pr.obsah, 'base64');
    const cesta = ulozisko.novaCesta(x.zmluva_id);
    try {
      await ulozisko.nahraj(cesta, data);
      const spat = await ulozisko.stiahni(cesta);
      const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
      if (hash(spat) !== hash(data)) throw new Error('kontrolný súčet nesedí');
      await db.funkcia('presun_prilohu_do_uloziska', { p_priloha_id: x.id, p_cesta: cesta });
      ok++;
    } catch (e) {
      await ulozisko.zmaz(cesta).catch(() => {});
      console.error(`  PDF č. ${x.id} ostáva v databáze: ${e.message}`);
      return;
    }
  }
  console.log(`  PDF presunuté do úložiska Supabase: ${ok} z ${zoznam.length}.`);
}

async function start() {
  console.log('');
  console.log('  Autoleas Fakturácia – kontrolujem databázu…');
  stavMigracii = await aktualizujDatabazu();
  console.log(`  ${stavMigracii.stav === 'chyba' ? 'POZOR: ' : ''}${stavMigracii.sprava}`);
  setTimeout(() => presunPdfDoUloziska().catch((e) => console.error('  Presun PDF do úložiska:', e.message)), 2000);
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
}

if (require.main === module) {
  start();
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`\n  Port ${PORT} je obsadený – aplikácia už pravdepodobne beží v inom okne.`);
      console.error(`  Otvorte http://localhost:${PORT} alebo zatvorte druhé okno.\n`);
      if (process.argv.includes('--otvorit')) otvorPrehliadac(`http://localhost:${PORT}`);
    } else console.error(e);
  });
}

module.exports = { server };
