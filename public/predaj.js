// Predaj vozidla (verzia 39, Andrej 28.12.2026).
// Pred zápisom sa ukáže, na ktorých zmluvách auto ešte je a či nebolo vyfakturované aj za dni po predaji.
// Náhľad počíta databáza rovnakým výpočtom ako fakturačnú dávku, takže ukazuje presne to, čo dávka potom navrhne.

function riadokPredaneho(a, p, ecvHistoria = []) {
  return `<tr data-auto="${a.id}">
    <td class="nowrap">${a.ecv ? `<b>${esc(a.ecv)}</b>` : '—'}${predosleEcv(ecvHistoria)}</td><td class="nowrap">${esc(a.znacka)} ${esc(a.model)}<div class="tlmene"><code>${esc(a.vin)}</code></div></td>
    <td>${stitok([`Predané ${datum(a.predane_dna)}`, 's-sivy'])}${p && p.poznamka ? `<div class="tlmene">${esc(p.poznamka)}</div>` : ''}</td>
    <td class="cislo"><span class="tlmene">—</span></td>
    <td class="akcie auta-akcie"><button class="male" data-zmena-ecv="${a.id}">Zmena EČV</button> <button class="male" data-historia="${a.id}">História</button> <button class="male" data-zrus-predaj="${a.id}">Zrušiť predaj</button></td></tr>`;
}

const DRUH_ZMLUVY = { dlhodoba: 'Zmluva', kratkodoba: 'Krátkodobý prenájom', nahradne: 'Náhradné vozidlo' };

async function predajVozidla(a) {
  if (!pracuje()) return;
  let nahlad = null;      // posledná odpoveď kontroly
  let poradieKontroly = 0;
  const zadane = {};      // usek_id -> { datum, suma } zadané používateľom
  let el;

  const cisloZ = (t) => { const x = String(t ?? '').replace(/\s/g, '').replace(',', '.'); return x === '' ? null : Number(x); };
  const najmy = () => (nahlad ? nahlad.najmy : []).map((n) => ({ usek_id: n.usek_id, ...(zadane[n.usek_id] || {}) }));

  const kartaNajmu = (n, den) => {
    const z = zadane[n.usek_id] || {};
    const pomerne = n.cena_typ === 'spolu' && !n.buduci
      ? Math.round(n.suma_spolu * (rozdielDni(n.datum_od, z.datum || den) + 1) / (rozdielDni(n.datum_od, n.datum_do) + 1) * 100) / 100 : null;
    return `<div class="pv-najom">
      <div><b>${esc(DRUH_ZMLUVY[n.typ_zmluvy] || 'Zmluva')} ${esc(n.cislo)}</b> · ${esc(n.odberatel)}
        <div class="tlmene">${datum(n.datum_od)} – ${n.datum_do ? datum(n.datum_do) : 'na dobu neurčitú'}${n.buduci ? '' : n.prebieha ? ' · prebieha' : ' · už skončila, ale až po dni predaja'}</div></div>
      ${n.buduci ? '<div class="pv-buduci">Nájom sa mal začať až po predaji. Auto sa zákazníkovi neodovzdá a nič sa zaň nevyfakturuje.</div>'
        : `<div class="riadok"><div class="pole"><label>Posledný deň nájmu</label><input type="date" data-pv-datum="${n.usek_id}" value="${z.datum || den}" min="${n.datum_od}" max="${den}"></div>
          ${n.cena_typ === 'spolu' ? `<div class="pole"><label>Suma za skutočné dni bez DPH (€) *</label><input type="text" inputmode="decimal" data-pv-suma="${n.usek_id}" value="${z.suma ?? ''}">
            <div class="tlmene">Dohodnutá suma za celý prenájom je ${eur(n.suma_spolu)}, pomerne podľa dní by to bolo ${eur(pomerne)}.</div></div>` : ''}</div>`}
    </div>`;
  };

  const vykresli = (den) => {
    const box = $('#pv-kontrola', el);
    const n = nahlad;
    const otvorene = n.prenajmy.filter((p) => p.otvoreny), stare = n.prenajmy.filter((p) => !p.otvoreny);
    const dobropisy = n.doklady.filter((d) => Number(d.rozdiel) < 0), doplatky = n.doklady.filter((d) => Number(d.rozdiel) > 0);
    const spolu = dobropisy.reduce((s, d) => s + Number(d.rozdiel), 0);
    const tento = `${dnes().slice(0, 7)}-01`;
    box.innerHTML = `
      ${otvorene.length ? `<div class="zakaz-efaktury"><b>Auto má otvorený prenájom v Archíve prenájmov, predaj sa zatiaľ nedá zapísať.</b>
        ${otvorene.map((p) => `${esc(p.odberatel)}, ${datum(p.datum_od)} – ${datum(p.datum_do)}`).join('<br>')}<br>Najprv tam zapíšte Vrátenie auta alebo prenájom zrušte.</div>` : ''}
      <h3>1. Zmluvy po dni predaja</h3>
      ${n.najmy.length ? `<p class="tlmene">Auto je po dni predaja ešte na ${n.najmy.length === 1 ? 'tejto zmluve' : 'týchto zmluvách'}. Zápisom predaja sa nájom auta ukončí. Ak sa auto vrátilo skôr ako v deň predaja, upravte posledný deň nájmu.
          Ak má zákazník dostať iné auto na tej istej zmluve, okno zavrite a najprv v zmluve zapíšte <b>Výmenu vozidla</b>.</p>${n.najmy.map((x) => kartaNajmu(x, den)).join('')}`
        : '<div class="pv-ok">✓ Auto nie je po dni predaja na žiadnej zmluve.</div>'}
      <h3>2. Fakturácia po dni predaja</h3>
      ${otvorene.length ? '<p class="tlmene">Skontroluje sa po uzavretí otvoreného prenájmu.</p>' : dobropisy.length ? `<div class="pv-dobropis"><b>Treba vystaviť dobropis: ${eur(spolu)} bez DPH.</b> Pripraví ho fakturačná dávka, tu sa ešte nič nevystaví.</div>
        <div class="tabulka-obal"><table><thead><tr><th>Zmluva</th><th>Mesiac</th><th class="cislo">Vyfakturované</th><th class="cislo">Správne má byť</th><th class="cislo">Dobropis bez DPH</th><th>Dávka</th></tr></thead><tbody>
        ${dobropisy.map((d) => `<tr title="${esc(d.popis)}"><td>${esc(d.zmluva_cislo)}<div class="tlmene">${esc(d.odberatel)}</div></td><td>${mesiacKratko(d.mesiac)}</td><td class="cislo">${eur(d.vyfakturovane)}</td>
          <td class="cislo">${eur(d.narok)}<div class="tlmene">${dniText(d.dni)}</div></td><td class="cislo"><b>${eur(d.rozdiel)}</b></td><td>${mesiacText(d.davka)}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="pv-ok">✓ ${n.faktury.length ? 'Dni po predaji sú už vyrovnané, dobropis netreba.' : 'Za dni po predaji nebolo nič vyfakturované, dobropis netreba.'}</div>`}
      ${doplatky.length ? `<p class="tlmene">Za dni nájmu do predaja ešte treba vyfakturovať ${eur(doplatky.reduce((s, d) => s + Number(d.rozdiel), 0))} bez DPH (${[...new Set(doplatky.map((d) => esc(d.zmluva_cislo)))].join(', ')}). Aj to pripraví dávka za ${mesiacText(tento)}.</p>` : ''}
      ${stare.length ? `<div class="zakaz-efaktury"><b>Starý krátkodobý prenájom z archívu presahuje deň predaja, dobropis urobte ručne v POHODE.</b>
        ${stare.map((p) => `${esc(p.odberatel)}, ${datum(p.datum_od)} – ${datum(p.datum_do)}${p.faktura ? `, faktúra ${esc(p.faktura)}` : ', bez faktúry'}`).join('<br>')}</div>` : ''}
      ${n.najmy.length ? `<label class="zaskrtnutie pv-potvrdenie"><input type="checkbox" id="pv-suhlas"> Skontroloval(a) som zmluvy a súhlasím s ukončením nájmu tohto auta.</label>` : ''}`;
    box.querySelectorAll('[data-pv-datum]').forEach((i) => { i.onchange = () => { (zadane[i.dataset.pvDatum] = zadane[i.dataset.pvDatum] || {}).datum = i.value; kontrola(); }; });
    box.querySelectorAll('[data-pv-suma]').forEach((i) => { i.onchange = () => {
      const s = cisloZ(i.value);
      (zadane[i.dataset.pvSuma] = zadane[i.dataset.pvSuma] || {}).suma = s === null || Number.isNaN(s) ? undefined : s;
      kontrola();
    }; });
  };

  const kontrola = async () => {
    const den = $('[name=datum]', el).value, moja = ++poradieKontroly;
    const chyba = $('.chyba-box', el);
    if (!den) { nahlad = null; $('#pv-kontrola', el).innerHTML = ''; return; }
    for (const z of Object.values(zadane)) if (z.datum && z.datum > den) delete z.datum;
    try {
      const r = await api(`/auta/${a.id}/predaj/nahlad`, { method: 'POST', body: { datum: den, najmy: Object.entries(zadane).map(([id, z]) => ({ usek_id: Number(id), ...z })) } });
      if (moja !== poradieKontroly) return; // medzitým sa zmenil dátum
      nahlad = r; chyba.hidden = true;
      vykresli(den);
    } catch (e) {
      if (moja !== poradieKontroly) return;
      nahlad = null; chyba.hidden = false; chyba.textContent = e.message;
      $('#pv-kontrola', el).innerHTML = '';
    }
  };

  const ulozene = okno({
    nadpis: `Predaj vozidla – ${a.ecv || 'bez EČV'} ${a.znacka} ${a.model}`,
    telo: `<div class="tlmene" style="margin-bottom:10px">VIN <code>${esc(a.vin)}</code></div>
      <div class="riadok"><div class="pole"><label>Deň predaja *</label><input type="date" name="datum" value="${dnes()}" max="${dnes()}">
        <div class="tlmene">Posledný deň, keď auto patrilo Autoleasu.</div></div>
      <div class="pole"><label>Poznámka (nepovinná)</label><input name="poznamka" maxlength="300" placeholder="napr. komu sa auto predalo"></div></div>
      <div id="pv-kontrola"></div>`,
    tlacidla: [{ text: 'Späť' }, { text: 'Zapísať predaj', trieda: 'hlavne', akcia: async (ctx) => {
      if (!nahlad) throw new Error('Najprv zadajte platný deň predaja.');
      if (nahlad.prenajmy.some((p) => p.otvoreny)) throw new Error('Auto má otvorený prenájom v Archíve prenájmov. Najprv ho tam uzavrite.');
      const bezSumy = nahlad.najmy.find((n) => n.cena_typ === 'spolu' && !n.buduci && (zadane[n.usek_id] || {}).suma === undefined);
      if (bezSumy) throw new Error(`Pri zmluve ${bezSumy.cislo} zadajte sumu za skutočné dni nájmu.`);
      if (nahlad.najmy.length && !$('#pv-suhlas', ctx.el).checked) throw new Error('Potvrďte zaškrtnutím, že súhlasíte s ukončením nájmu na uvedených zmluvách.');
      const f = formData(ctx.el);
      await api(`/auta/${a.id}/predaj`, { method: 'POST', body: { datum: f.datum, poznamka: f.poznamka, najmy: najmy() } });
      ctx.zavri(nahlad.doklady.filter((d) => Number(d.rozdiel) < 0));
    } }],
  });
  el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  $('[name=datum]', el).onchange = kontrola;
  kontrola();

  const dobropisy = await ulozene;
  if (!dobropisy) return;
  hlasenie('Predaj vozidla bol zapísaný.', 'ok');
  zobraz();
  if (!dobropisy.length) return;
  const prvaDavka = dobropisy.map((d) => d.davka).sort()[0];
  const ist = await okno({
    nadpis: 'Predaj je zapísaný, treba vystaviť dobropis',
    telo: `<p>${[...new Set(dobropisy.map((d) => d.davka))].sort().map((m) => `Dobropis <b>${eur(dobropisy.filter((d) => d.davka === m).reduce((s, d) => s + Number(d.rozdiel), 0))}</b> bez DPH čaká vo fakturačnej dávke za <b>${mesiacText(m)}</b>.`).join('<br>')}</p>
      <p class="tlmene">V dávke ho skontrolujete a vystavíte rovnako ako dobropis pri vrátení vozidla.</p>`,
    tlacidla: [{ text: 'Neskôr', hodnota: false }, { text: 'Prejsť do dávky', trieda: 'hlavne', hodnota: true }],
  });
  if (!ist) return;
  davkaMesiac = prvaDavka; davkaDruh = '';
  if (location.hash === '#davka') zobraz(); else location.hash = '#davka';
}

async function zrusPredaj(a) {
  if (!pracuje()) return;
  if (!(await potvrd('Zrušiť predaj', `Použite iba vtedy, keď bol predaj zapísaný omylom. Auto <b>${esc(a.ecv || '')} ${esc(a.znacka)} ${esc(a.model)}</b> sa vráti do evidencie a zmluvy, ktoré predaj ukončil, budú pokračovať ako predtým. Ak už bol vystavený dobropis, dávka navrhne doúčtovanie.`, 'Zrušiť predaj', 'nebezpecne'))) return;
  try {
    const r = await api(`/auta/${a.id}/predaj`, { method: 'DELETE' });
    hlasenie(r.neobnovene ? `Predaj bol zrušený, ale zmluvy ${r.neobnovene} sa medzitým zmenili. Skontrolujte ich ručne.` : 'Predaj bol zrušený, auto je späť v evidencii.', r.neobnovene ? 'chyba' : 'ok');
    filterAut = 'evidencia';
    zobraz();
  } catch (e) { hlasenie(e.message, 'chyba'); }
}
