'use strict';
// Text faktúry (hlavička) – rovnaký v náhľade aj v XML pre POHODU.
// Vzor z POHODY Autoleas: "Fakturujeme Vám prenájom vozidla Škoda Kamiq s EČV: AA 044PV za obdobie 12/2026"
// Dobropis (znenie Autoleas): "Oprava základu dane (dobropis) k dokladu por. číslo VF26000001: prenájom vozidla … za obdobie …"
// (obdobie = dni, za ktoré sa peniaze vracajú)
(function (koren) {
  const LIMIT = 240;
  const POPIS = /^(.*?)((?:[Nn]|Pren)ájom) vozidla (.+?), EČV (.+?), VIN (\S+), (?:obdobie|za) (.+)$/;
  const ZMESKANE = / – nevyfakturované včas.*$/;

  function rozober(popis) {
    const m = String(popis || '').match(POPIS);
    if (!m) return null;
    let zvysok = m[6];
    const zmeskane = ZMESKANE.test(zvysok);
    zvysok = zvysok.replace(ZMESKANE, '');
    const i = zvysok.search(/ \(|, dodatok/);
    const pred = m[1].match(/^(Dobropis|Doúčtovanie) k faktúre (\S+) – $/);
    return { druh: pred ? pred[1] : '', povodna: pred ? pred[2] : '', auto: m[3], ecv: m[4], obdobie: i >= 0 ? zvysok.slice(0, i) : zvysok, zmeskane };
  }
  const zoznam = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} a ${a[a.length - 1]}`);
  const unik = (a) => [...new Set(a.filter(Boolean))];

  function textFaktury(f, polozky) {
    const r = (polozky || []).map((p) => rozober(p.popis));
    if (!r.length || r.some((x) => !x)) {
      const t = polozky && polozky.length === 1 ? polozky[0].popis : `Prenájom vozidiel${f.zmluva_cislo ? ' podľa zmluvy ' + f.zmluva_cislo : ''}`;
      return orez(t);
    }
    const auta = [];
    for (const x of r) if (!auta.some((a) => a.ecv === x.ecv)) auta.push(x);
    const obdobia = unik(r.map((x) => x.obdobie));
    const zmeskane = unik(r.filter((x) => x.zmeskane).map((x) => x.obdobie));
    const zaObdobie = ` za obdobie ${zoznam(obdobia)}`;
    let predmet = auta.length === 1
      ? `prenájom vozidla ${auta[0].auto} s EČV: ${auta[0].ecv}`
      : `prenájom vozidiel s EČV: ${zoznam(auta.map((a) => a.ecv))}`;
    if (auta.length > 1 && (predmet + zaObdobie).length > 150) predmet = `prenájom ${auta.length} vozidiel podľa zmluvy ${f.zmluva_cislo || ''}`.trim();
    const poznamka = zmeskane.length ? ` (vrátane obdobia ${zoznam(zmeskane)}, ktoré nebolo vyfakturované včas)` : '';
    const druhy = unik(r.map((x) => x.druh));
    const povodne = unik(r.map((x) => x.povodna).concat(f.typ === 'dobropis' ? [f.povodna_cislo] : []));
    if (f.typ === 'dobropis') {
      const zvysok = `${povodne.length > 1 ? 'dokladom' : 'dokladu'} por. číslo ${zoznam(povodne) || '—'}: ${predmet}${zaObdobie}`;
      const cely = `Oprava základu dane (dobropis) k ${zvysok}`;
      // pri viacerých faktúrach sa radšej skráti úvod, aby sa neodrezalo obdobie
      return orez(cely.length <= LIMIT ? cely : `Dobropis k ${zvysok}`);
    }
    if (druhy.length === 1 && druhy[0] === 'Doúčtovanie') return orez(`Doúčtovanie k faktúre ${zoznam(povodne)}: ${predmet}${zaObdobie}`);
    return orez(`Fakturujeme Vám ${predmet}${zaObdobie}${poznamka}`);
  }
  function orez(t) {
    t = String(t).replace(/\s+/g, ' ').trim();
    return t.length > LIMIT ? t.slice(0, LIMIT - 1).trimEnd() + '…' : t;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { textFaktury, rozober };
  else koren.textFaktury = textFaktury;
})(typeof window !== 'undefined' ? window : globalThis);
