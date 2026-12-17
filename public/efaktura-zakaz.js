'use strict';
// Odberatelia, ktorým sa e-faktúra nesmie vyhotoviť (§ 85o ods. 2 zákona č. 222/2004 Z. z. o DPH, od 1. 1. 2027):
// príjemca je Slovenská informačná služba alebo Vojenské spravodajstvo, alebo plnenie súvisí s utajovanou skutočnosťou.
// Ministerstvo obrany SR sa iba upozorní na preverenie. Aplikácia faktúry neposiela a nič neblokuje, iba upozorní účtovníka.
// SIS a Vojenské spravodajstvo rozpoznáva aj SQL funkcia efaktura_zakaz (01_schema.sql).
(function (koren) {
  const ICO_MO_SR = '30845572'; // Ministerstvo obrany SR (register právnických osôb)
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

  // o = odberateľ alebo jeho údaje na faktúre. Vráti null alebo { zakaz, text }:
  // zakaz = true  → výrazné upozornenie, e-faktúra sa NEPOSIELA (SIS, Vojenské spravodajstvo),
  // zakaz = false → menej výrazné upozornenie, treba preveriť (MO SR, ručné označenie).
  // Aplikácia nič neblokuje: faktúra sa vystaví každému, ide iba o spôsob doručenia.
  function efakturaZakaz(o) {
    if (!o) return null;
    const n = norm(o.nazov);
    const neposiela = (kto) => ({ zakaz: true, text: `${kto}: e-faktúra sa neposiela (§ 85o ods. 2 zákona o DPH). Faktúru doručte ako PDF alebo na papieri.` });
    if (n.includes('informacna sluzba')) return neposiela('Slovenská informačná služba');
    if (n.includes('vojenske spravodajstvo')) return neposiela('Vojenské spravodajstvo');
    if (o.ico === ICO_MO_SR || n.includes('ministerstvo obrany')) return { zakaz: false, text: 'Ministerstvo obrany SR: preverte, či sa má faktúra poslať ako e-faktúra.' };
    if (o.efaktura_preverit) return { zakaz: false, text: 'Odberateľ je označený na preverenie: preverte, či sa má faktúra poslať ako e-faktúra.' };
    return null;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { efakturaZakaz };
  else koren.efakturaZakaz = efakturaZakaz;
})(typeof window !== 'undefined' ? window : globalThis);
