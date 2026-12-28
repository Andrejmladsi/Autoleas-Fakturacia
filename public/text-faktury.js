'use strict';
// Texty faktúry pre POHODU: hlavička (pole Text) a položky. Rovnaké v náhľade aj v XML.
// Limity POHODY (oficiálna XML schéma, invoice.xsd): hlavička 240, text položky 90, poznámka položky 90 znakov.
// Vzor z POHODY Autoleas: "Fakturujeme Vám prenájom vozidla Škoda Kamiq s EČV: AA 044PV za obdobie 12/2026"
// Dobropis (znenie Autoleas): "Oprava základu dane (dobropis) k dokladu por. číslo VF26000001: prenájom vozidla … za obdobie …"
// (obdobie = dni, za ktoré sa peniaze vracajú)
//
// Keď sa text nezmestí, skúšajú sa postupne kratšie znenia. Auto, EČV a obdobie ostávajú vždy priamo v texte položky,
// lebo názov položky je jediný text, ktorý je v e-faktúre povinný. Ak by sa predsa muselo niečo odrezať, vráti sa `skratene`.
(function (koren) {
  const LIMITY = { textHlavicky: 240, textPolozky: 90, poznamkaPolozky: 90 };
  // "[Dobropis k faktúre X – |Doúčtovanie k faktúre X – ]Nájom/Prenájom vozidla X, EČV Y, VIN Z, obdobie …"
  const POPIS = /^(.*?)((?:[Nn]|Pren)ájom) vozidla (.+?), EČV (.+?), VIN (\S+), (?:obdobie|za) (.+)$/;
  // staršie faktúry (vystavené pred zjednotením textu): "Prenájom vozidla X, VIN Z, EČV Y, obdobie …"
  const POPIS_STARY = /^(Prenájom) vozidla (.+?), VIN (\S+), EČV (.+?), obdobie (.+)$/;
  // Výpočet sumy (napr. „(15 dní × 610 €/30)“) do faktúry nepatrí – staršie položky ho ešte majú v texte.
  const BEZ_VYPOCTU = / \(\d+ dní × [\d ,.]+ €\/30\)/g;

  const cisty = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const orez = (t, n) => { t = cisty(t); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
  const zoznam = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} a ${a[a.length - 1]}`);
  const unik = (a) => [...new Set(a.filter(Boolean))];
  // 18.12.2026 – 31.12.2026 → 18.12.–31.12.2026 (cez Nový rok ostanú oba roky)
  const kratko = (o) => o.replace(/(\d\d\.\d\d\.)(\d{4}) – (\d\d\.\d\d\.)(\d{4})/g, (_, a, r1, b, r2) => (r1 === r2 ? `${a}–${b}${r2}` : `${a}${r1}–${b}${r2}`));

  function rozober(popis) {
    const t = cisty(popis).replace(BEZ_VYPOCTU, '');
    let m = t.match(POPIS), s = null;
    if (!m && (s = t.match(POPIS_STARY))) m = [s[0], '', s[1], s[2], s[4], s[3], s[5]];
    if (!m) return null;
    let zvysok = m[6];
    const zm = zvysok.match(/ – (nevyfakturované včas.*)$/);
    if (zm) zvysok = zvysok.slice(0, zm.index);
    const i = zvysok.search(/ \(|, dodatok/);
    const pred = m[1].match(/^(Dobropis|Doúčtovanie)(?: k faktúre (.+?))? – $/);
    return {
      druh: pred ? pred[1] : '', povodne: pred && pred[2] ? pred[2].split(', ') : [], najom: m[2], auto: m[3], ecv: m[4], vin: m[5],
      obdobie: i >= 0 ? zvysok.slice(0, i) : zvysok,
      detail: i >= 0 ? zvysok.slice(i).replace(/^ \((.*?)\)/, '$1').replace(/^, /, '') : '', zmeskane: zm ? zm[1] : '',
    };
  }

  // Text a poznámka položky, presne ako idú do POHODY.
  function textPolozky(p) {
    const MAX = LIMITY.textPolozky, r = rozober(p.popis);
    if (!r) { const t = cisty(p.popis); return { text: orez(t, MAX), poznamka: '', skratene: t.length > MAX }; }
    const cisla = r.povodne.join(', ');
    const dlhy = r.druh ? `${r.druh}${cisla ? ` k faktúre ${cisla}` : ''} – ` : '';
    const kratky = r.druh ? `${r.druh}${cisla ? ` k ${cisla}:` : ' –'} ` : '';
    const bez = r.druh ? `${r.druh} – ` : '';
    const k = kratko(r.obdobie);
    const zostav = (pred, auto, obdobie, vin = '') => `${pred}${r.najom} ${auto}, ${r.ecv}, ${vin}${obdobie}`;
    const sVin = zostav(dlhy, r.auto, r.obdobie, `VIN ${r.vin}, `);
    let text, vPoznamke = [], skratene = false;
    if (sVin.length <= MAX) text = sVin;
    else {
      vPoznamke.push(`VIN ${r.vin}`);
      text = [zostav(dlhy, r.auto, r.obdobie), zostav(dlhy, r.auto, k), zostav(kratky, r.auto, k)].find((t) => t.length <= MAX);
      if (!text) {
        // číslo pôvodnej faktúry ide do poznámky položky (je aj v hlavičke), skráti sa iba názov auta
        if (cisla) vPoznamke.push(`k faktúre ${cisla}`);
        text = zostav(bez, r.auto, k);
        if (text.length > MAX) {
          skratene = true;
          text = orez(zostav(bez, orez(r.auto, Math.max(r.auto.length - (text.length - MAX), 8)), k), MAX);
        }
      }
    }
    const P = LIMITY.poznamkaPolozky;
    const spoj = (...a) => [...vPoznamke, ...a].filter(Boolean).join('; ');
    const krDetail = r.detail.replace('opravený nárok: ', 'spolu ');
    const varianty = [spoj(r.detail, r.zmeskane), spoj(krDetail, r.zmeskane), spoj(krDetail, r.zmeskane && 'nevyfakturované včas'), spoj(krDetail)]; // zmeškanie je vždy aj v hlavičke
    const poznamka = varianty.find((t) => t.length <= P);
    if (poznamka === undefined) skratene = true;
    return { text, poznamka: poznamka === undefined ? orez(varianty[3], P) : poznamka, skratene };
  }

  // Text hlavičky. Vráti { text, skratene }.
  function hlavicka(f, polozky) {
    const MAX = LIMITY.textHlavicky;
    const r = (polozky || []).map((p) => rozober(p.popis));
    if (!r.length || r.some((x) => !x)) {
      const t = cisty(polozky && polozky.length === 1 ? polozky[0].popis : `Prenájom vozidiel${f.zmluva_cislo ? ' podľa zmluvy ' + f.zmluva_cislo : ''}`);
      return { text: orez(t, MAX), skratene: t.length > MAX };
    }
    const auta = [];
    for (const x of r) if (!auta.some((a) => a.ecv === x.ecv)) auta.push(x);
    const obdobia = unik(r.map((x) => x.obdobie));
    const zmeskane = unik(r.filter((x) => x.zmeskane).map((x) => x.obdobie));
    const zaObdobie = ` za obdobie ${zoznam(obdobia)}`;
    const pocet = `prenájom ${auta.length} vozidiel podľa zmluvy ${f.zmluva_cislo || ''}`.trim();
    let predmet = auta.length === 1
      ? `prenájom vozidla ${auta[0].auto} s EČV: ${auta[0].ecv}`
      : `prenájom vozidiel s EČV: ${zoznam(auta.map((a) => a.ecv))}`;
    if (auta.length > 1 && (predmet + zaObdobie).length > 150) predmet = pocet;
    const poznamka = zmeskane.length ? ` (vrátane obdobia ${zoznam(zmeskane)}, ktoré nebolo vyfakturované včas)` : '';
    const krPoznamka = zmeskane.length ? ' (vrátane období, ktoré neboli vyfakturované včas)' : '';
    const zPoloziek = r.flatMap((x) => x.povodne);
    const povodne = unik(zPoloziek.concat(f.typ === 'dobropis' ? [f.povodna_cislo] : []));
    const cisla = zoznam(povodne) || '—';
    const kr = kratko(zaObdobie), pol = ' za obdobia podľa položiek';
    const doklad = povodne.length > 1 ? 'dokladom' : 'dokladu';
    let varianty;
    // Skracuje sa vždy celé znenie, nikdy sa neodreže koniec s obdobím. Čísla faktúr a obdobia sú aj pri položkách.
    if (f.typ === 'dobropis') {
      const uvod = 'Oprava základu dane (dobropis) k';
      varianty = [
        `${uvod} ${doklad} por. číslo ${cisla}: ${predmet}${zaObdobie}`,
        `${uvod} ${doklad} por. číslo ${cisla}: ${predmet}${kr}`,
        `Dobropis k ${doklad} ${cisla}: ${predmet}${kr}`,
        `${uvod} ${doklad} por. číslo ${cisla}: ${auta.length > 1 ? pocet : predmet}${pol}`,
        `${uvod} ${povodne.length} dokladom podľa položiek: ${auta.length > 1 ? pocet : predmet}${pol}`,
      ];
    } else if (r.every((x) => x.druh === 'Doúčtovanie')) {
      varianty = [
        `Doúčtovanie k faktúre ${cisla}: ${predmet}${zaObdobie}${poznamka}`,
        `Doúčtovanie k faktúre ${cisla}: ${predmet}${kr}${krPoznamka}`,
        `Doúčtovanie k ${povodne.length} faktúram podľa položiek: ${auta.length > 1 ? pocet : predmet}${pol}${krPoznamka}`,
      ];
    } else {
      varianty = [
        `Fakturujeme Vám ${predmet}${zaObdobie}${poznamka}`,
        `Fakturujeme Vám ${predmet}${kr}${kratko(poznamka)}`,
        `Fakturujeme Vám ${predmet}${kr}${krPoznamka}`,
        `Fakturujeme Vám ${auta.length > 1 ? pocet : predmet}${pol}${krPoznamka}`,
      ];
    }
    const text = varianty.map(cisty).find((t) => t.length <= MAX);
    return text ? { text, skratene: false } : { text: orez(varianty[varianty.length - 1], MAX), skratene: true };
  }
  const textFaktury = (f, polozky) => hlavicka(f, polozky).text;

  const api = { textFaktury, hlavicka, textPolozky, rozober, LIMITY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(koren, { textFaktury, textPolozky });
})(typeof window !== 'undefined' ? window : globalThis);
