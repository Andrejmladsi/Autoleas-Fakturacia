'use strict';
// Splátkový kalendár náhradného vozidla: kontroly údajov načítaných z PDF.
// Rovnaké pravidlá používa kontrolné okno v prehliadači aj server pred zápisom do databázy.
(function (koren) {
  // Od tohto dňa musí byť každá splátka samostatná (elektronická) faktúra. Splátky s dodaním skôr pokrýva pôvodný kalendár.
  const EFAKTURA_OD = '2027-01-01';

  const centy = (n) => Math.round(Number(n) * 100);
  const cislice = (s) => String(s ?? '').replace(/\D/g, '');
  const bezDiakritiky = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const pridajDni = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const rozdielDni = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const prvyDenMesiaca = (iso) => `${iso.slice(0, 7)}-01`;
  const sk = (iso) => (iso ? iso.split('-').reverse().map((x) => String(Number(x))).join('.') : '—');
  const eur = (n) => Number(n).toFixed(2).replace('.', ',') + ' €';

  function jeDatum(iso) {
    if (!/^20\d\d-\d\d-\d\d$/.test(String(iso || ''))) return false;
    const d = new Date(iso + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
  }
  // „5.3.2027“ → 2027-03-05. Nečitateľný alebo neexistujúci dátum vráti null (nikdy neháda).
  function datumZTextu(t) {
    const m = String(t ?? '').replace(/\s/g, '').replace(/[,;:]/g, '.').match(/^\.*(\d{1,2})\.(\d{1,2})\.(20\d\d)\.*$/);
    if (!m) return null;
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return jeDatum(iso) ? iso : null;
  }
  // „1 234,56“ → 1234.56. Suma bez dvoch desatinných miest sa neprijme (chýbajúca čiarka by zmenila sumu stonásobne).
  function sumaZTextu(t) {
    const m = String(t ?? '').replace(/[\s€]/g, '').match(/^(\d{1,3}(?:\.\d{3})+|\d{1,6})[.,](\d{2})$/);
    return m ? Number(`${m[1].replace(/\./g, '')}.${m[2]}`) : null;
  }

  // Kontrolné číslice
  function platneIco(ico) {
    if (!/^\d{8}$/.test(String(ico || ''))) return false;
    const c = [...String(ico)].map(Number);
    const z = c.slice(0, 7).reduce((s, x, i) => s + x * (8 - i), 0) % 11;
    return c[7] === (z === 0 ? 1 : z === 1 ? 0 : 11 - z);
  }
  // IČ DPH platiteľa: SK + 10 číslic, číslo je deliteľné 11
  const platneIcDph = (s) => /^SK[1-9]\d{9}$/.test(String(s || '')) && Number(String(s).slice(2)) % 11 === 0;
  const HODNOTY_VIN = Object.fromEntries([...'ABCDEFGHJKLMNPRSTUVWXYZ'].map((z, i) => [z, [1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 7, 9, 2, 3, 4, 5, 6, 7, 8, 9][i]]));
  const VAHY_VIN = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  const tvarVin = (v) => /^[A-HJ-NPR-Z0-9]{17}$/.test(String(v || ''));
  // Kontrolná číslica VIN (9. znak). V Európe nie je povinná, preto nesúlad iba upozorní.
  function kontrolnaCislicaVin(vin) {
    if (!tvarVin(vin)) return false;
    const z = [...vin].reduce((s, x, i) => s + (HODNOTY_VIN[x] ?? Number(x)) * VAHY_VIN[i], 0) % 11;
    return vin[8] === (z === 10 ? 'X' : String(z));
  }
  const upravVin = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[OQ]/g, '0').replace(/I/g, '1');
  function upravEcv(v) {
    const t = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return /^[A-Z0-9]{7}$/.test(t) ? `${t.slice(0, 2)} ${t.slice(2)}` : t;
  }
  const platneEcv = (v) => /^[A-Z]{2} [A-Z0-9]{5}$/.test(String(v || ''));
  // Číslo kalendára „SG27001“ aj „SG 27001“ → „SG 27001“
  function upravCislo(v) {
    const m = String(v || '').toUpperCase().replace(/[\s.$-]/g, '').match(/^([A-Z]{0,3})(\d{4,7})$/);
    return m ? `${m[1] || 'SG'} ${m[2]}` : String(v || '').trim();
  }

  // Hranica medzi minulými splátkami a splátkami do dávky: nie skôr ako 1.1.2027 a nie skôr ako tento mesiac.
  function hranica(dnes) {
    const m = prvyDenMesiaca(dnes);
    return m > EFAKTURA_OD ? m : EFAKTURA_OD;
  }
  // 'stara'  – dodanie pred 1.1.2027, do dávky sa nikdy nezaradí
  // 'minula' – dodanie od 1.1.2027, ale pred týmto mesiacom (nezaradí sa, účtovník ju môže zaradiť ručne)
  // 'davka'  – tento mesiac a ďalšie
  function zaradenie(datumDodania, dnes) {
    if (datumDodania < EFAKTURA_OD) return 'stara';
    return datumDodania < hranica(dnes) ? 'minula' : 'davka';
  }

  const nazovNaPorovnanie = (s) => bezDiakritiky(s).toLowerCase().replace(/\b(spol|s)\s*\.?\s*(s)?\s*\.?\s*r\s*\.?\s*o\b\.?/g, 'sro').replace(/[^a-z0-9]/g, '');

  // Skontroluje celý kalendár. Vráti { polia: {nazov: {stav, sprava}}, riadky: [{ polia, spravy }], chyby, upozornenia }
  // stav: 'chyba' (uložiť sa nedá), 'over' (treba pozrieť do PDF), 'ok'
  function skontroluj(k, { sadzba = 23 } = {}) {
    const polia = {}, chyby = [], upozornenia = [];
    const nastav = (nazov, stav, sprava) => { polia[nazov] = { stav, sprava }; if (stav === 'chyba') chyby.push(sprava); else if (stav === 'over') upozornenia.push(sprava); };
    const ok = (nazov) => { if (!polia[nazov]) polia[nazov] = { stav: 'ok', sprava: '' }; };

    if (!/^[A-Z]{1,3} \d{4,7}$/.test(k.cislo || '')) nastav('cislo', 'chyba', 'Chýba číslo kalendára (napr. SG 27001).');
    else if (k.vs && k.vs !== k.cislo) nastav('cislo', 'over', `Číslo kalendára je ${k.cislo}, ale variabilný symbol v PDF je ${k.vs}. Overte, ktoré číslo platí.`);
    ok('cislo');
    if (!platneIco(k.ico)) nastav('ico', 'chyba', k.ico ? `IČO nájomcu ${k.ico} nemá správnu kontrolnú číslicu.` : 'Chýba IČO nájomcu.');
    else if (k.ico_prenajimatela && k.ico === k.ico_prenajimatela) nastav('ico', 'chyba', 'IČO nájomcu je rovnaké ako IČO prenajímateľa.');
    ok('ico');
    if (k.ic_dph && !platneIcDph(k.ic_dph)) nastav('ic_dph', 'over', `IČ DPH ${k.ic_dph} prečítané z PDF nemá správny tvar.`);
    ok('ic_dph');
    if (!tvarVin(k.vin)) nastav('vin', 'chyba', k.vin ? `VIN musí mať 17 znakov bez I, O a Q (teraz ${k.vin.length}).` : 'Chýba VIN.');
    else if (!kontrolnaCislicaVin(k.vin)) nastav('vin', 'over', 'VIN nemá správnu kontrolnú číslicu (9. znak). Porovnajte ho s PDF znak po znaku.');
    ok('vin');
    if (!platneEcv(k.ecv)) nastav('ecv', 'chyba', k.ecv ? `EČV ${k.ecv} nemá správny tvar (napr. BL 123AB).` : 'Chýba EČV.');
    ok('ecv');
    for (const [p, n] of [['znacka', 'značka vozidla'], ['model', 'model vozidla']]) { if (!String(k[p] || '').trim()) nastav(p, 'chyba', `Chýba ${n}.`); ok(p); }

    const s = k.splatky || [];
    const riadky = s.map(() => ({ polia: {}, spravy: [] }));
    const oznac = (i, pole, stav, sprava) => {
      const r = riadky[i];
      if (!r.polia[pole] || (r.polia[pole] === 'over' && stav === 'chyba')) r.polia[pole] = stav;
      if (!r.spravy.some((x) => x.sprava === sprava)) { r.spravy.push({ stav, sprava }); (stav === 'chyba' ? chyby : stav === 'over' ? upozornenia : []).push(`Splátka ${s[i].poradie || i + 1}: ${sprava}`); }
    };
    if (!s.length) chyby.push('V kalendári nie je žiadna splátka.');
    const mesiace = {};
    s.forEach((x, i) => {
      let uplne = true;
      for (const [p, n] of [['datum_dodania', 'dátum dodania'], ['datum_splatnosti', 'dátum splatnosti'], ['obdobie_od', 'začiatok obdobia'], ['obdobie_do', 'koniec obdobia']])
        if (!jeDatum(x[p])) { oznac(i, p, 'chyba', `nečitateľný ${n}.`); uplne = false; }
      if (!(Number(x.zaklad) > 0)) oznac(i, 'zaklad', 'chyba', 'nečitateľná suma bez DPH.');
      if (!(Number(x.dph_sadzba) >= 0) || x.dph_sadzba === null || x.dph_sadzba === '') oznac(i, 'dph_sadzba', 'chyba', 'nečitateľná sadzba DPH.');
      else if (Number(x.dph_sadzba) !== Number(sadzba)) oznac(i, 'dph_sadzba', 'over', `sadzba ${x.dph_sadzba} % je iná ako v Nastaveniach (${sadzba} %). Faktúra použije sadzbu z Nastavení.`);
      if (Number(x.zaklad) > 0 && Number(x.dph_sadzba) >= 0) {
        const dph = Math.round(centy(x.zaklad) * Number(x.dph_sadzba) / 100);
        if (x.dph == null || Math.abs(centy(x.dph) - dph) > 1) oznac(i, 'dph', 'over', `DPH nesedí so základom (${x.dph == null ? 'nečitateľná' : eur(x.dph)}, má byť ${eur(dph / 100)}).`);
        if (x.spolu == null || Math.abs(centy(x.spolu) - centy(x.zaklad) - dph) > 1) oznac(i, 'spolu', 'over', `suma k úhrade nesedí (${x.spolu == null ? 'nečitateľná' : eur(x.spolu)}, má byť ${eur((centy(x.zaklad) + dph) / 100)}).`);
        else if (centy(x.spolu) !== centy(x.zaklad) + dph) riadky[i].spravy.push({ stav: 'info', sprava: `v PDF je k úhrade ${eur(x.spolu)}, zo základu vychádza ${eur((centy(x.zaklad) + dph) / 100)} (zaokrúhlenie 1 cent). Faktúra bude na ${eur((centy(x.zaklad) + dph) / 100)}.` });
      }
      if (!uplne) return;
      if (x.obdobie_do < x.obdobie_od) oznac(i, 'obdobie_do', 'chyba', 'koniec obdobia je pred začiatkom.');
      else if (rozdielDni(x.obdobie_od, x.obdobie_do) > 31) oznac(i, 'obdobie_do', 'over', 'obdobie je dlhšie ako mesiac.');
      if (x.datum_dodania < x.obdobie_od || x.datum_dodania > x.obdobie_do) oznac(i, 'datum_dodania', 'over', 'dátum dodania je mimo fakturovaného obdobia.');
      else if (x.datum_dodania !== x.obdobie_od && x.datum_dodania !== x.obdobie_do) oznac(i, 'datum_dodania', 'over', 'dátum dodania nie je prvý ani posledný deň obdobia.');
      if (x.datum_splatnosti < x.datum_dodania) oznac(i, 'datum_splatnosti', 'over', 'splatnosť je pred dátumom dodania.');
      const m = x.datum_dodania.slice(0, 7);
      if (mesiace[m] !== undefined) oznac(i, 'datum_dodania', 'chyba', `v mesiaci ${m.slice(5)}/${m.slice(0, 4)} je už splátka ${s[mesiace[m]].poradie}.`);
      else mesiace[m] = i;
      const p = s[i - 1];
      if (p && jeDatum(p.obdobie_do) && x.obdobie_od !== pridajDni(p.obdobie_do, 1)) oznac(i, 'obdobie_od', x.obdobie_od <= p.obdobie_do ? 'chyba' : 'over', `obdobie nenadväzuje na predchádzajúcu splátku (tá končí ${sk(p.obdobie_do)}).`);
    });
    // Splatnosť má byť pri všetkých splátkach rovnaký počet dní od dodania, odchýlka býva chyba čítania
    const lehoty = s.map((x) => (jeDatum(x.datum_dodania) && jeDatum(x.datum_splatnosti) ? rozdielDni(x.datum_dodania, x.datum_splatnosti) : null));
    const obvykla = najcastejsia(lehoty.filter((x) => x !== null));
    lehoty.forEach((l, i) => { if (l !== null && obvykla !== null && Math.abs(l - obvykla) > 3) oznac(i, 'datum_splatnosti', 'over', `splatnosť je ${l} dní od dodania, pri ostatných splátkach ${obvykla}.`); });
    // Plná splátka má byť rovnaká, nižšia iba pri neúplnom mesiaci
    const plne = s.filter((x) => jeDatum(x.obdobie_od) && jeDatum(x.obdobie_do) && rozdielDni(x.obdobie_od, x.obdobie_do) >= 27 && Number(x.zaklad) > 0).map((x) => centy(x.zaklad));
    const bezna = najcastejsia(plne);
    s.forEach((x, i) => {
      if (!(Number(x.zaklad) > 0) || bezna === null || centy(x.zaklad) === bezna) return;
      const cely = jeDatum(x.obdobie_od) && jeDatum(x.obdobie_do) && rozdielDni(x.obdobie_od, x.obdobie_do) >= 27;
      if (cely || centy(x.zaklad) > bezna) oznac(i, 'zaklad', 'over', `suma ${eur(x.zaklad)} je iná ako pri ostatných splátkach (${eur(bezna / 100)}).`);
    });

    const prva = s[0], posledna = s[s.length - 1];
    if (!jeDatum(k.datum_prevzatia)) nastav('datum_prevzatia', 'over', 'Dátum prevzatia sa nepodarilo prečítať.');
    else if (prva && jeDatum(prva.obdobie_od) && prva.obdobie_od !== k.datum_prevzatia) nastav('datum_prevzatia', 'over', `Dátum prevzatia ${sk(k.datum_prevzatia)} sa nezhoduje so začiatkom prvej splátky ${sk(prva.obdobie_od)}.`);
    ok('datum_prevzatia');
    if (!jeDatum(k.datum_ukoncenia)) nastav('datum_ukoncenia', 'over', 'Predpokladaný dátum ukončenia sa nepodarilo prečítať.');
    else if (posledna && jeDatum(posledna.obdobie_do) && posledna.obdobie_do !== k.datum_ukoncenia) nastav('datum_ukoncenia', 'over', `Dátum ukončenia ${sk(k.datum_ukoncenia)} sa nezhoduje s koncom poslednej splátky ${sk(posledna.obdobie_do)}. Možno chýba splátka.`);
    ok('datum_ukoncenia');
    if (k.doba_splacania && s.length && Number(k.doba_splacania) !== s.length) nastav('doba_splacania', 'over', `V hlavičke PDF je doba splácania ${k.doba_splacania}, v tabuľke je splátok ${s.length}.`);
    ok('doba_splacania');
    return { polia, riadky, chyby: [...new Set(chyby)], upozornenia: [...new Set(upozornenia)] };
  }
  function najcastejsia(a) {
    if (!a.length) return null;
    const n = new Map();
    for (const x of a) n.set(x, (n.get(x) || 0) + 1);
    return [...n].sort((x, y) => y[1] - x[1])[0][0];
  }

  const api = { EFAKTURA_OD, hranica, zaradenie, skontroluj, datumZTextu, sumaZTextu, jeDatum, platneIco, platneIcDph, tvarVin, kontrolnaCislicaVin, upravVin, upravEcv, platneEcv, upravCislo, pridajDni, rozdielDni, nazovNaPorovnanie, najcastejsia, bezDiakritiky, cislice, sk };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else koren.kalendarPravidla = api;
})(typeof window !== 'undefined' ? window : globalThis);
