'use strict';
// Odberatelia, ktorým sa e-faktúra nesmie vyhotoviť (§ 85o ods. 2 zákona č. 222/2004 Z. z. o DPH, od 1. 1. 2027):
// príjemca je Slovenská informačná služba alebo Vojenské spravodajstvo, alebo plnenie súvisí s utajovanou skutočnosťou.
// Ministerstvo obrany SR sa iba upozorní na preverenie (obrana štátu, utajované skutočnosti).
// Aplikácia faktúry neposiela, iba upozorní účtovníka. Rovnaké pravidlo je v SQL funkcii efaktura_zakaz (01_schema.sql).
(function (koren) {
  const ICO_MO_SR = '30845572'; // Ministerstvo obrany SR (register právnických osôb)
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

  // o = odberateľ alebo jeho údaje na faktúre. Vráti null alebo { zakaz: true|false, text }.
  function efakturaZakaz(o) {
    if (!o) return null;
    const n = norm(o.nazov);
    if (n.includes('informacna sluzba')) return { zakaz: true, text: 'Slovenská informačná služba: e-faktúru vystaviť nesmie (§ 85o ods. 2 zákona o DPH). Faktúra sa posiela ako PDF alebo papier.' };
    if (n.includes('vojenske spravodajstvo')) return { zakaz: true, text: 'Vojenské spravodajstvo: e-faktúru vystaviť nesmie (§ 85o ods. 2 zákona o DPH). Faktúra sa posiela ako PDF alebo papier.' };
    if (o.ico === ICO_MO_SR || n.includes('ministerstvo obrany')) return { zakaz: false, text: 'Ministerstvo obrany SR: preverte, či plnenie nesúvisí s utajovanými skutočnosťami alebo obranou štátu. Vtedy sa e-faktúra vystaviť nesmie.' };
    if (o.efaktura_preverit) return { zakaz: false, text: 'Odberateľ je označený na preverenie e-faktúry (napr. utajované skutočnosti, § 85o ods. 2 zákona o DPH). E-faktúra sa vystaviť nesmie, ak plnenie súvisí s utajovanou skutočnosťou.' };
    return null;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { efakturaZakaz };
  else koren.efakturaZakaz = efakturaZakaz;
})(typeof window !== 'undefined' ? window : globalThis);
