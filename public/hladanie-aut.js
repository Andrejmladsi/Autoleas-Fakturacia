// Vyhľadávací riadok v záložke Autá (verzia 42, Andrej 28.12.2026).
//
// Text v tvare začiatku EČV („AA“, „BL 1“, „bl123ab“) nájde EČV, ktoré ním ZAČÍNAJÚ, a nič iné.
// Až keď tak nezačína žiadne EČV (napr. „VW“, „ID4“), hľadá sa vo všetkých údajoch.
// Iný text sa hľadá v značke, modeli, VIN, čísle EČV a pri dnešnom nájme (odberateľ, číslo zmluvy).
(function (koren) {
  const bezDiakritiky = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const spoj = (t) => bezDiakritiky(t).replace(/[\s-]/g, '');
  const ZACIATOK_ECV = /^[a-z]{2}(\d{1,3}|\d{3}[a-z]{1,2})?$/;

  // auta: [{ id, ecv, stareEcv: [], vin, texty: [] }], vráti Set s id vyhovujúcich áut
  function najdiAuta(auta, hladanyText) {
    const slova = bezDiakritiky(hladanyText).split(/\s+/).filter(Boolean);
    if (!slova.length) return new Set(auta.map((a) => a.id));
    const cele = spoj(hladanyText);

    if (ZACIATOK_ECV.test(cele)) {
      // Staré EČV až od prvej číslice: pri „AA“ majú zostať iba autá, ktoré majú AA teraz.
      const ajStare = /\d/.test(cele);
      const podlaEcv = auta.filter((a) => [a.ecv, ...(ajStare ? a.stareEcv : [])].some((e) => spoj(e).startsWith(cele)));
      if (podlaEcv.length) return new Set(podlaEcv.map((a) => a.id));
    }

    const vyhovuje = (a, slovo) => {
      const s = spoj(slovo);
      const vEcv = s && [a.ecv, ...(/\d/.test(s) ? a.stareEcv : [])].map(spoj)
        .some((e) => e.startsWith(s) || (/^\d/.test(s) && e.slice(2).startsWith(s))); // „123“ nájde BL 123AB
      if (vEcv) return true;
      if (s.length >= 4 && spoj(a.vin).includes(s)) return true;
      const text = bezDiakritiky(a.texty.filter(Boolean).join(' '));
      // jedno až dve písmená iba na začiatku slova, inak by vyhovelo takmer všetko
      return slovo.length > 2 ? text.includes(slovo) : text.split(/[^a-z0-9]+/).some((x) => x.startsWith(slovo));
    };
    return new Set(auta.filter((a) => slova.every((w) => vyhovuje(a, w))).map((a) => a.id));
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { najdiAuta };
  else koren.najdiAuta = najdiAuta;
})(typeof window !== 'undefined' ? window : globalThis);
