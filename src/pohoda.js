// Export vystavených faktúr do XML pre STORMWARE POHODA (XML komunikácia, dataPack verzia 2.0).
// Formát je rovnaký ako v aplikácii TODOS Refakturácia a je overený proti oficiálnym XSD schémam
// POHODY (priečinok schemas/, version_2). Import do POHODY: Súbor › Dátová komunikácia › XML import.
const crypto = require('node:crypto');
const { textFaktury } = require('../public/text-faktury.js');
const { efakturaZakaz } = require('../public/efaktura-zakaz.js');

const NS = {
  dat: 'http://www.stormware.cz/schema/version_2/data.xsd',
  inv: 'http://www.stormware.cz/schema/version_2/invoice.xsd',
  typ: 'http://www.stormware.cz/schema/version_2/type.xsd',
};
// Sadzby DPH v POHODE od 1. 1. 2025: 23 % = high, 19 % = low, 5 % = third, 0 % = none
const SADZBY = { 23: 'high', 19: 'low', 5: 'third', 0: 'none' };
const LIMITY = { textHlavicky: 240, textPolozky: 90, poznamkaPolozky: 90, firma: 255, meno: 64, mesto: 45, ulica: 64, psc: 15 };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const skrat = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const suma = (n) => Number(n).toFixed(2);
const sk = (iso) => String(iso).slice(0, 10).split('-').reverse().join('.');

// Text, ktorý musí byť na faktúre bez slovenskej DPH
const TEXT_REZIMU = {
  prenesenie_eu: 'Prenesenie daňovej povinnosti. Miesto dodania služby podľa § 15 ods. 1 zákona č. 222/2004 Z. z. o DPH (čl. 44 a 196 smernice 2006/112/ES), daň odvedie príjemca služby.',
  mimo_eu: 'Služba nepodlieha DPH v SR, miesto dodania je mimo SR podľa § 15 ods. 1 zákona č. 222/2004 Z. z. o DPH.',
};

// Dátum pred 15 dňami (YYYY-MM-DD, miestny čas): staršie dodanie sa už nesmie exportovať.
function pred15dnami() {
  const d = new Date(); d.setDate(d.getDate() - 15);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Kontroly pred exportom. Vráti { chyby: [...], upozornenia: [...] } pre jednu faktúru.
function skontroluj(f, polozky, n) {
  const chyby = [], upozornenia = [];
  const o = f.odberatel_udaje || {};
  if (f.stav === 'stornovana') chyby.push('Faktúra je stornovaná.');
  if (f.stav === 'nahradena') chyby.push(`Faktúra bola nahradená faktúrou ${f.nahradena_cislo || ''} (nebola včas odoslaná do POHODY).`);
  if (f.pohoda_export_id) chyby.push(`Faktúra už bola exportovaná (dávka ${f.pohoda_davka}).`);
  else if (f.stav === 'vystavena' && !f.skontrolovana_kedy) chyby.push('Ešte nie je skontrolovaná v náhľade.');
  if (f.stav === 'vystavena' && !f.pohoda_export_id && String(f.datum_dodania).slice(0, 10) < pred15dnami()) {
    chyby.push(`Dátum dodania ${sk(f.datum_dodania)} je viac ako 15 dní pred dneškom (§ 73 zákona o DPH). Do POHODY ju už nie je možné poslať.`
      + (f.zmluva_id ? ' Jej suma sa pripočíta k najbližšej faktúre zmluvy vo fakturačnej dávke a táto faktúra sa potom označí ako nahradená.' : ''));
  }
  if (f.typ === 'dobropis') {
    if (!(Number(f.zaklad) < 0)) chyby.push('Dobropis musí mať záporný základ dane.');
    if (!f.povodna_cislo) upozornenia.push('Dobropis nemá číslo pôvodnej faktúry.');
  } else if (!(Number(f.zaklad) > 0)) chyby.push('Základ dane musí byť väčší ako 0.');
  if (String(f.datum_vystavenia) < '2025-01-01') chyby.push('Faktúry vystavené pred 1. 1. 2025 sa neexportujú (iné sadzby DPH).');
  if (!(Number(f.dph_sadzba) in SADZBY)) chyby.push(`Sadzbu DPH ${f.dph_sadzba} % POHODA nepozná.`);
  if (!polozky.length) chyby.push('Faktúra nemá položky.');
  const zahranicny = o.krajina && o.krajina !== 'SK';
  if (o.typ === 'firma' && !zahranicny && !/^\d{8}$/.test(o.ico || '')) chyby.push('Odberateľ (firma) nemá platné IČO.');
  const rezim = f.rezim_dph || 'standard';
  if (rezim !== 'standard') {
    if (Number(f.dph) !== 0 || Number(f.dph_sadzba) !== 0) chyby.push('Faktúra bez DPH má nenulovú DPH.');
    if (rezim === 'prenesenie_eu' && !o.ic_dph) chyby.push('Prenesenie daňovej povinnosti: odberateľovi chýba IČ DPH.');
    if (rezim === 'prenesenie_eu' && !o.ic_dph_overene) upozornenia.push('IČ DPH odberateľa nebolo overené vo VIES. Overte ho v karte odberateľa.');
    if (rezim === 'prenesenie_eu') upozornenia.push('Bez DPH – prenesenie daňovej povinnosti: patrí do súhrnného výkazu (nie do KV DPH).');
    if (rezim === 'mimo_eu') upozornenia.push('Bez DPH – odberateľ mimo EÚ: nepatrí do súhrnného výkazu ani KV DPH.');
  }
  // PSČ je povinné iba pri slovenskom odberateľovi (zahraničné adresy ho nemusia mať, napr. Írsko)
  if (!o.ulica || !o.mesto || (!o.psc && (o.krajina || 'SK') === 'SK')) chyby.push('Odberateľovi chýba adresa.');
  const zakaz = efakturaZakaz(o);
  if (zakaz) upozornenia.push(zakaz.zakaz ? `POZOR, E-FAKTÚRA SA NEPOSIELA – ${zakaz.text}` : `Preveriť e-faktúru – ${zakaz.text}`);
  if (zahranicny && rezim === 'standard') upozornenia.push('Zahraničný odberateľ so slovenskou DPH (krátkodobý nájom alebo fyzická osoba).');
  if (!/^\d{8}$/.test((f.dodavatel_udaje || {}).dodavatel_ico || '')) chyby.push('V nastaveniach chýba platné IČO vašej firmy (dodávateľa).');
  return { chyby, upozornenia };
}

// Text položky v jednotnom poradí model, EČV, VIN, obdobie (max. 90 znakov).
// Podrobnosti (opravený nárok pri doúčtovaní, dodatok, dohodnutá suma) idú do poznámky položky.
// Ak by sa text s VIN do 90 znakov nezmestil, VIN sa presunie do poznámky, aby obdobie ostalo v texte.
// Výpočet sumy (napr. „(15 dní × 610 €/30)“) do faktúry nepatrí – staršie položky ho ešte majú v texte.
const BEZ_VYPOCTU = / \(\d+ dní × [\d ,.]+ €\/30\)/g;
function textPolozky(f, p) {
  const popis = String(p.popis).replace(BEZ_VYPOCTU, '');
  let r = null;
  // "[Dobropis – |Doúčtovanie – ]Nájom/Prenájom vozidla X, EČV Y, VIN Z, obdobie …"
  let m = popis.match(/^(.*?)((?:[Nn]|Pren)ájom) vozidla (.+?), EČV (.+?), VIN (\S+), (?:obdobie|za) (.+)$/);
  if (m) r = { pred: m[1], druh: m[2], auto: m[3], ecv: m[4], vin: m[5], zvysok: m[6] };
  // staršie faktúry (vystavené pred zjednotením textu): "Prenájom vozidla X, VIN Z, EČV Y, obdobie …"
  m = !r && popis.match(/^(Prenájom) vozidla (.+?), VIN (\S+), EČV (.+?), obdobie (.+)$/);
  if (m) r = { pred: '', druh: m[1], auto: m[2], ecv: m[4], vin: m[3], zvysok: m[5] };
  if (!r) return { text: skrat(popis, LIMITY.textPolozky), poznamka: '' };
  // zmeškaná položka: "… obdobie 11/2026 – nevyfakturované včas, pripočítané k faktúre za 12/2026"
  const zm = r.zvysok.match(/ – (nevyfakturované včas.*)$/);
  if (zm) r.zvysok = r.zvysok.slice(0, zm.index);
  const i = r.zvysok.search(/ \(|, dodatok/);
  const obdobie = i >= 0 ? r.zvysok.slice(0, i) : r.zvysok;
  const detail = [i >= 0 ? r.zvysok.slice(i).replace(/^ \((.*?)\)/, '$1').replace(/^, /, '') : '', zm ? zm[1] : ''].filter(Boolean).join('; ');
  const sVin = `${r.pred}${r.druh} ${r.auto}, ${r.ecv}, VIN ${r.vin}, ${obdobie}`;
  if (sVin.length <= LIMITY.textPolozky) return { text: sVin, poznamka: skrat(detail, LIMITY.poznamkaPolozky) };
  // Ani bez VIN sa nezmestí: vynechá sa číslo pôvodnej faktúry (je v hlavičke a v poznámke položky) a potom sa skráti názov auta, nikdy nie obdobie.
  const zostav = (pred, auto) => `${pred}${r.druh} ${auto}, ${r.ecv}, ${obdobie}`;
  let pred = r.pred, auto = r.auto, povodna = '';
  if (zostav(pred, auto).length > LIMITY.textPolozky) pred = pred.replace(/ (k faktúre .+?) – $/, (_, k) => { povodna = k; return ' – '; });
  const navyse = zostav(pred, auto).length - LIMITY.textPolozky;
  if (navyse > 0) auto = skrat(auto, Math.max(auto.length - navyse, 8));
  return {
    text: skrat(zostav(pred, auto), LIMITY.textPolozky),
    poznamka: skrat([`VIN ${r.vin}`, povodna, detail].filter(Boolean).join('; '), LIMITY.poznamkaPolozky),
  };
}

function idDavky(faktury, datum) {
  const odtlacok = crypto.createHash('sha256').update(faktury.map((f) => `${f.id}:${f.cislo}:${f.spolu}`).join('|')).digest('hex').slice(0, 10);
  return `AUTOLEAS-${datum.replace(/-/g, '')}-${odtlacok}`;
}

// Vygeneruje XML. faktury = záznamy z v_faktury, polozkyPodla = { faktura_id: [položky] }, n = nastavenia
function vytvorXml(faktury, polozkyPodla, n, { davka, aplikacia = 'Autoleas Fakturácia' } = {}) {
  const ico = faktury[0].dodavatel_udaje.dodavatel_ico;
  const L = [];
  const ref = (tag, ids, odsadenie) => { if (ids) L.push(`${odsadenie}<${tag}><typ:ids>${esc(ids)}</typ:ids></${tag}>`); };
  const poznamka = `Autoleas Fakturácia – dávka ${davka}, ${faktury.length} faktúr`;
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(`<dat:dataPack xmlns:dat="${NS.dat}" xmlns:inv="${NS.inv}" xmlns:typ="${NS.typ}" version="2.0" id="${esc(davka)}" ico="${esc(ico)}" application="${esc(aplikacia)}" note="${esc(poznamka)}">`);
  faktury.forEach((f, i) => {
    const o = f.odberatel_udaje || {};
    const polozky = polozkyPodla[f.id] || [];
    const rezim = f.rezim_dph || 'standard';
    // Faktúra bez slovenskej DPH nepatrí do kontrolného výkazu, KV DPH sa neposiela.
    const kvdph = rezim !== 'standard' ? null : o.ic_dph ? n.pohoda_kvdph_platca : n.pohoda_kvdph_neplatca;
    const clenenie = rezim === 'prenesenie_eu' ? n.pohoda_clenenie_prenesenie : rezim === 'mimo_eu' ? n.pohoda_clenenie_mimo_eu : n.pohoda_clenenie_dph;
    const dobropis = f.typ === 'dobropis';
    const textHlavicky = skrat(textFaktury(f, polozky), LIMITY.textHlavicky);
    // Číslo z číselného radu Autoleas (napr. VF26001734). Staré interné čísla (len číslice) sa neposielajú.
    const cisloPohody = /^[A-Za-z]/.test(f.cislo || '') ? f.cislo : null;
    L.push(`  <dat:dataPackItem version="2.0" id="${esc(davka)}-${String(i + 1).padStart(3, '0')}">`);
    L.push('    <inv:invoice version="2.0">');
    L.push('      <inv:invoiceHeader>');
    // Dobropis = issuedCreditNotice, položky so záporným množstvom (ako pri ručnom zadaní v POHODE).
    L.push(`        <inv:invoiceType>${dobropis ? 'issuedCreditNotice' : 'issuedInvoice'}</inv:invoiceType>`);
    // Číslo faktúry = číslo z aplikácie (rovnaké ako v POHODE). checkDuplicity: POHODA odmietne
    // doklad, ak už v agende faktúra s týmto číslom je. Variabilný symbol = číslice z čísla (VF26001687 → 26001687).
    if (cisloPohody) {
      L.push(`        <inv:number><typ:numberRequested checkDuplicity="true">${esc(cisloPohody)}</typ:numberRequested></inv:number>`);
      L.push(`        <inv:symVar>${esc(cisloPohody.replace(/\D/g, ''))}</inv:symVar>`);
    }
    if (dobropis && f.povodna_cislo) L.push(`        <inv:originalDocumentNumber>${esc(skrat(f.povodna_cislo, 32))}</inv:originalDocumentNumber>`);
    L.push(`        <inv:date>${f.datum_vystavenia}</inv:date>`);
    L.push(`        <inv:dateTax>${f.datum_dodania}</inv:dateTax>`);
    L.push(`        <inv:dateAccounting>${f.datum_dodania}</inv:dateAccounting>`);
    L.push(`        <inv:dateDue>${f.datum_splatnosti}</inv:dateDue>`);
    ref('inv:accounting', n.pohoda_predkontacia, '        ');
    ref('inv:classificationVAT', clenenie, '        ');
    ref('inv:classificationKVDPH', kvdph, '        ');
    L.push(`        <inv:text>${esc(textHlavicky)}</inv:text>`);
    L.push('        <inv:partnerIdentity>');
    L.push(`          <typ:address${n.pohoda_prepojit_adresar === 'ano' ? ' linkToAddress="true"' : ''}>`);
    if (o.typ === 'osoba') L.push(`            <typ:name>${esc(skrat(o.nazov, LIMITY.meno))}</typ:name>`);
    else L.push(`            <typ:company>${esc(skrat(o.nazov, LIMITY.firma))}</typ:company>`);
    L.push(`            <typ:city>${esc(skrat(o.mesto, LIMITY.mesto))}</typ:city>`);
    L.push(`            <typ:street>${esc(skrat(o.ulica, LIMITY.ulica))}</typ:street>`);
    if (o.psc) L.push(`            <typ:zip>${esc(skrat(o.psc, LIMITY.psc))}</typ:zip>`);
    if (o.ico) L.push(`            <typ:ico>${esc(o.ico)}</typ:ico>`);
    if (o.dic) L.push(`            <typ:dic>${esc(o.dic)}</typ:dic>`);
    if (o.ic_dph) L.push(`            <typ:icDph>${esc(o.ic_dph)}</typ:icDph>`);
    if (o.peppol_id) L.push(`            <typ:peppolID>${esc(o.peppol_id)}</typ:peppolID>`);
    L.push(`            <typ:country><typ:ids>${esc(o.krajina || 'SK')}</typ:ids></typ:country>`);
    if (o.telefon) L.push(`            <typ:phone>${esc(skrat(o.telefon, 40))}</typ:phone>`);
    if (o.email) L.push(`            <typ:email>${esc(skrat(o.email, 98))}</typ:email>`);
    L.push('          </typ:address>');
    L.push('        </inv:partnerIdentity>');
    L.push('        <inv:paymentType><typ:paymentType>draft</typ:paymentType></inv:paymentType>');
    ref('inv:account', n.pohoda_ucet, '        ');
    if (n.pohoda_konst_symbol) L.push(`        <inv:symConst>${esc(n.pohoda_konst_symbol)}</inv:symConst>`);
    ref('inv:centre', n.pohoda_stredisko, '        ');
    ref('inv:activity', n.pohoda_cinnost, '        ');
    ref('inv:contract', n.pohoda_zakazka, '        ');
    const zdroj = f.zmluva_id ? `zmluva ${f.zmluva_cislo}${dobropis ? `, k faktúre ${f.povodna_cislo || '—'}` : ''}` : `prenájom #${f.prenajom_id}`;
    if (TEXT_REZIMU[rezim]) L.push(`        <inv:note>${esc(TEXT_REZIMU[rezim])}</inv:note>`);
    L.push(`        <inv:intNote>${esc(`Autoleas Fakturácia, ${f.cislo}, dávka ${davka}, ${zdroj}, vystavil ${f.vystavil || '—'}`)}</inv:intNote>`);
    L.push('      </inv:invoiceHeader>');
    L.push('      <inv:invoiceDetail>');
    for (const p of polozky) {
      const t = textPolozky(f, p);
      L.push('        <inv:invoiceItem>');
      L.push(`          <inv:text>${esc(t.text)}</inv:text>`);
      L.push(`          <inv:quantity>${Number(p.mnozstvo)}</inv:quantity>`);
      L.push(`          <inv:unit>${esc(skrat(p.jednotka, 10))}</inv:unit>`);
      L.push('          <inv:payVAT>false</inv:payVAT>');
      L.push(`          <inv:rateVAT>${SADZBY[Number(f.dph_sadzba)]}</inv:rateVAT>`);
      L.push('          <inv:homeCurrency>');
      L.push(`            <typ:unitPrice>${suma(p.cena_jednotkova)}</typ:unitPrice>`);
      L.push('          </inv:homeCurrency>');
      if (t.poznamka) L.push(`          <inv:note>${esc(t.poznamka)}</inv:note>`);
      L.push('        </inv:invoiceItem>');
    }
    L.push('      </inv:invoiceDetail>');
    // Zaokrúhlenie nastavíme výslovne, aby nezáviselo od Globálneho nastavenia POHODY:
    // doklad sa nezaokrúhľuje, DPH = súčet základov v sadzbe × sadzba, zaokrúhlené na centy
    // (rovnako počíta aplikácia aj e-faktúra podľa EN 16931).
    L.push('      <inv:invoiceSummary>');
    L.push('        <inv:roundingDocument>none</inv:roundingDocument>');
    L.push('        <inv:roundingVAT>noneEveryRate</inv:roundingVAT>');
    L.push('      </inv:invoiceSummary>');
    L.push('    </inv:invoice>');
    L.push('  </dat:dataPackItem>');
  });
  L.push('</dat:dataPack>');
  return L.join('\r\n') + '\r\n';
}

module.exports = { vytvorXml, skontroluj, idDavky, sk, TEXT_REZIMU };
