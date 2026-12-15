'use strict';
// =====================================================================
// Autoleas Fakturácia – používateľské rozhranie
// =====================================================================

const $ = (s, el = document) => el.querySelector(s);
const obsah = $('#obsah');

// ---------- formátovanie ----------
const eurF = new Intl.NumberFormat('sk-SK', { style: 'currency', currency: 'EUR' });
const eur = (n) => eurF.format(Number(n || 0));
const datum = (s) => (s ? s.slice(0, 10).split('-').reverse().join('.') : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dnes = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const pridajDni = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const rozdielDni = (od, doo) => Math.round((new Date(doo + 'T12:00:00') - new Date(od + 'T12:00:00')) / 86400000);
const dniText = (n) => `${n} ${n === 1 ? 'deň' : n >= 2 && n <= 4 ? 'dni' : 'dní'}`;

const STAV_PRENAJMU = {
  rezervacia: ['Rezervácia', 's-modry'],
  aktivny: ['Prebieha', 's-oranzovy'],
  ukonceny: ['Ukončený', 's-zeleny'],
  zruseny: ['Zrušený', 's-sivy'],
};
const STAV_AUTA = { aktivne: ['V prevádzke', 's-zeleny'], servis: ['V servise', 's-oranzovy'], vyradene: ['Vyradené', 's-sivy'] };
const stitok = ([text, trieda]) => `<span class="stitok ${trieda}">${esc(text)}</span>`;
function stavFaktury(f) {
  if (f.stav === 'stornovana') return stitok(['Stornovaná', 's-sivy']);
  if (f.stav === 'uhradena') return stitok(['Uhradená', 's-zeleny']);
  if (f.po_splatnosti) return stitok([`Po splatnosti ${f.dni_po_splatnosti} d.`, 's-cerveny']);
  return stitok(['Neuhradená', 's-oranzovy']);
}

// ---------- komunikácia so serverom ----------
async function api(cesta, { method = 'GET', body } = {}) {
  const r = await fetch('/api' + cesta, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.chyba || 'Neznáma chyba.');
  return data;
}

function hlasenie(text, typ = '') {
  const el = document.createElement('div');
  el.className = 'hlasenie ' + typ;
  el.textContent = text;
  $('#hlasenia').appendChild(el);
  setTimeout(() => el.remove(), typ === 'chyba' ? 7000 : 3500);
}

// ---------- modálne okno ----------
function okno({ nadpis, telo, tlacidla = [] }) {
  return new Promise((resolve) => {
    const p = document.createElement('div');
    p.className = 'prekrytie';
    p.innerHTML = `<div class="okno" role="dialog" aria-modal="true">
      <div class="okno-hlavicka"><h2>${esc(nadpis)}</h2><button class="zavriet" aria-label="Zavrieť">×</button></div>
      <div class="okno-telo"><div class="chyba-box" hidden></div>${telo}</div>
      <div class="okno-pata"></div></div>`;
    const pata = $('.okno-pata', p);
    const zavri = (v) => { p.remove(); document.removeEventListener('keydown', klaves); resolve(v); };
    const klaves = (e) => { if (e.key === 'Escape') zavri(null); };
    document.addEventListener('keydown', klaves);
    $('.zavriet', p).onclick = () => zavri(null);
    p.addEventListener('mousedown', (e) => { if (e.target === p) zavri(null); });
    const ctx = {
      el: p,
      zavri,
      chyba(text) { const b = $('.chyba-box', p); b.hidden = !text; b.textContent = text || ''; },
    };
    for (const t of tlacidla) {
      const b = document.createElement('button');
      b.textContent = t.text;
      if (t.trieda) b.className = t.trieda;
      b.onclick = async () => {
        if (!t.akcia) return zavri(t.hodnota ?? null);
        b.disabled = true;
        try { await t.akcia(ctx); } catch (e) { ctx.chyba(e.message); } finally { b.disabled = false; }
      };
      pata.appendChild(b);
    }
    document.body.appendChild(p);
    const prve = $('input, select, textarea', p);
    if (prve) prve.focus();
    ctx.ready = true;
    p._ctx = ctx;
  });
}
const potvrd = (nadpis, text, tlacidlo = 'Potvrdiť', trieda = 'hlavne') =>
  okno({ nadpis, telo: `<p>${text}</p>`, tlacidla: [{ text: 'Späť', hodnota: false }, { text: tlacidlo, trieda, hodnota: true }] });

function formData(el) {
  const d = {};
  el.querySelectorAll('[name]').forEach((i) => { d[i.name] = i.value; });
  return d;
}

// Vykoná akciu, ukáže výsledok a obnoví stránku
async function akcia(fn, sprava) {
  try {
    await fn();
    if (sprava) hlasenie(sprava, 'ok');
    zobraz();
  } catch (e) {
    hlasenie(e.message, 'chyba');
  }
}

// =====================================================================
// STRÁNKY
// =====================================================================
const stranky = {};

// ---------- Prehľad ----------
stranky.prehlad = async () => {
  const { prehlad: p, poSplatnosti, naFakturaciu, najblizsie, vraciaSa } = await api('/prehlad');
  const kpi = (nazov, hodnota, pozn, trieda = '') =>
    `<div class="karta ${trieda}"><div class="kpi-nazov">${nazov}</div><div class="kpi-hodnota">${hodnota}</div><div class="kpi-pozn">${pozn}</div></div>`;
  const zoznam = (riadky, prazdne, hlavicka, riadok) => riadky.length
    ? `<div class="tabulka-obal"><table><thead><tr>${hlavicka}</tr></thead><tbody>${riadky.map(riadok).join('')}</tbody></table></div>`
    : `<div class="prazdne">${prazdne}</div>`;

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Prehľad</h1><div class="podnadpis">Stav k ${datum(dnes())}</div></div>
      <button class="hlavne" id="novy">+ Nový prenájom</button></div>
    <div class="mriezka kpi">
      ${kpi('Prenajaté autá dnes', `${p.auta_prenajate_dnes} / ${p.auta_aktivne}`, 'z áut v prevádzke')}
      ${kpi('Otvorené prenájmy', p.prenajmy_otvorene, 'prebiehajúce a rezervácie')}
      ${kpi('Čaká na fakturáciu', p.prenajmy_na_fakturaciu, 'ukončené bez faktúry', p.prenajmy_na_fakturaciu > 0 ? 'akcia' : '')}
      ${kpi('Neuhradené faktúry', eur(p.neuhradene_suma), `${p.neuhradene_pocet} faktúr`)}
      ${kpi('Po splatnosti', eur(p.po_splatnosti_suma), `${p.po_splatnosti_pocet} faktúr`, p.po_splatnosti_pocet > 0 ? 'varovanie' : '')}
      ${kpi('Fakturované tento mesiac', eur(p.fakturovane_tento_mesiac), 's DPH, bez storien')}
    </div>
    <div class="mriezka dve">
      <div class="karta"><h2>Čaká na fakturáciu</h2>
        ${zoznam(naFakturaciu, 'Všetky ukončené prenájmy sú vyfakturované.', '<th>Odberateľ / auto</th><th>Vrátené</th><th class="cislo">Bez DPH</th><th></th>',
          (r) => `<tr><td>${esc(r.odberatel)}<div class="tlmene">${esc(r.znacka)} ${esc(r.model)} · ${esc(r.ecv)}</div></td><td>${datum(r.datum_do)}</td><td class="cislo">${eur(r.suma_bez_dph)}</td>
            <td class="akcie"><button class="male hlavne" data-fakturovat="${r.id}">Fakturovať</button></td></tr>`)}
      </div>
      <div class="karta"><h2>Faktúry po splatnosti</h2>
        ${zoznam(poSplatnosti, 'Žiadna faktúra nie je po splatnosti.', '<th>Číslo</th><th>Odberateľ</th><th>Splatná</th><th class="cislo">Suma</th>',
          (f) => `<tr><td><a href="/faktura.html?id=${f.id}" target="_blank">${esc(f.cislo)}</a></td><td>${esc(f.odberatel)}</td>
            <td>${datum(f.datum_splatnosti)} ${stitok([`+${f.dni_po_splatnosti} d.`, 's-cerveny'])}</td><td class="cislo">${eur(f.spolu)}</td></tr>`)}
      </div>
      <div class="karta"><h2>Autá, ktoré sa vracajú</h2>
        ${zoznam(vraciaSa, 'Momentálne nie je prenajaté žiadne auto.', '<th>Auto</th><th>Odberateľ</th><th>Vrátenie</th>',
          (r) => `<tr><td>${esc(r.znacka)} ${esc(r.model)} <span class="tlmene">${esc(r.ecv)}</span></td><td>${esc(r.odberatel)}</td><td>${datum(r.datum_do)}</td></tr>`)}
      </div>
      <div class="karta"><h2>Najbližšie rezervácie</h2>
        ${zoznam(najblizsie, 'Žiadne budúce rezervácie.', '<th>Auto</th><th>Odberateľ</th><th>Termín</th>',
          (r) => `<tr><td>${esc(r.znacka)} ${esc(r.model)} <span class="tlmene">${esc(r.ecv)}</span></td><td>${esc(r.odberatel)}</td><td>${datum(r.datum_od)} – ${datum(r.datum_do)}</td></tr>`)}
      </div>
    </div>`;
  $('#novy').onclick = () => novyPrenajom();
  obsah.querySelectorAll('[data-fakturovat]').forEach((b) => { b.onclick = () => vystavFakturu(b.dataset.fakturovat); });
};

// ---------- Prenájmy ----------
let filterPrenajmov = 'otvorene';
stranky.prenajmy = async () => {
  const vsetky = await api('/prenajmy');
  const filtre = {
    otvorene: ['Otvorené', (r) => ['rezervacia', 'aktivny'].includes(r.stav)],
    nafakturaciu: ['Na fakturáciu', (r) => r.stav === 'ukonceny' && !r.faktura_id],
    ukoncene: ['Ukončené', (r) => r.stav === 'ukonceny'],
    zrusene: ['Zrušené', (r) => r.stav === 'zruseny'],
    vsetky: ['Všetky', () => true],
  };
  const hladat = ($('#hladat-p') || {}).value || '';
  const riadky = vsetky.filter(filtre[filterPrenajmov][1]).filter((r) =>
    !hladat || `${r.odberatel} ${r.ecv} ${r.znacka} ${r.model}`.toLowerCase().includes(hladat.toLowerCase()));

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Prenájmy</h1><div class="podnadpis">Evidencia prenájmov áut a ich fakturácia</div></div>
      <button class="hlavne" id="novy">+ Nový prenájom</button></div>
    <div class="filtre">
      ${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filterPrenajmov ? 'zvoleny' : ''}">${n} (${vsetky.filter(f).length})</button>`).join('')}
      <input id="hladat-p" class="hladat" placeholder="Hľadať odberateľa alebo auto…" value="${esc(hladat)}">
    </div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Odberateľ</th><th>Auto</th><th>Termín</th><th class="cislo">Dni</th><th class="cislo">Sadzba/deň</th><th class="cislo">Spolu bez DPH</th><th>Stav</th><th>Faktúra</th><th></th></tr></thead>
      <tbody>${riadky.length ? riadky.map((r) => `<tr>
        <td>${esc(r.odberatel)}${r.poznamka ? `<div class="tlmene">${esc(r.poznamka)}</div>` : ''}</td>
        <td>${esc(r.znacka)} ${esc(r.model)}<div class="tlmene">${esc(r.ecv)}</div></td>
        <td>${datum(r.datum_od)} – ${datum(r.datum_do)}</td>
        <td class="cislo">${r.dni}</td><td class="cislo">${eur(r.denna_sadzba)}</td><td class="cislo">${eur(r.suma_bez_dph)}</td>
        <td>${stitok(STAV_PRENAJMU[r.stav])}</td>
        <td>${r.faktura_id ? `<a href="/faktura.html?id=${r.faktura_id}" target="_blank">${esc(r.faktura_cislo)}</a>` : ''}</td>
        <td class="akcie">${akciePrenajmu(r)}</td></tr>`).join('') : '<tr><td colspan="9" class="prazdne">Žiadne prenájmy.</td></tr>'}</tbody>
    </table></div>`;

  $('#novy').onclick = () => novyPrenajom();
  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filterPrenajmov = b.dataset.filter; zobraz(); }; });
  const h = $('#hladat-p');
  h.oninput = () => { clearTimeout(h._t); h._t = setTimeout(async () => { await stranky.prenajmy(); const n = $('#hladat-p'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  pripojAkciePrenajmu(vsetky);
};

function akciePrenajmu(r) {
  const b = [];
  if (r.stav === 'rezervacia') b.push(`<button class="male" data-stav="aktivny" data-id="${r.id}">Odovzdať auto</button>`);
  if (r.stav === 'aktivny') b.push(`<button class="male" data-stav="ukonceny" data-id="${r.id}">Ukončiť</button>`);
  if (r.stav === 'ukonceny' && !r.faktura_id) b.push(`<button class="male hlavne" data-fakturovat="${r.id}">Vystaviť faktúru</button>`);
  if (!r.faktura_id && r.stav !== 'zruseny') b.push(`<button class="male" data-upravit="${r.id}">Upraviť</button>`);
  if (['rezervacia', 'aktivny'].includes(r.stav)) b.push(`<button class="male nebezpecne" data-stav="zruseny" data-id="${r.id}">Zrušiť</button>`);
  return b.join(' ');
}

function pripojAkciePrenajmu(vsetky) {
  obsah.querySelectorAll('[data-stav]').forEach((b) => {
    b.onclick = async () => {
      const stav = b.dataset.stav;
      if (stav === 'zruseny' && !(await potvrd('Zrušiť prenájom', 'Naozaj chcete prenájom zrušiť? Auto sa v danom termíne uvoľní.', 'Zrušiť prenájom', 'nebezpecne'))) return;
      const texty = { aktivny: 'Auto bolo odovzdané zákazníkovi.', ukonceny: 'Prenájom je ukončený a pripravený na fakturáciu.', zruseny: 'Prenájom bol zrušený.' };
      akcia(() => api(`/prenajmy/${b.dataset.id}/stav`, { method: 'POST', body: { stav } }), texty[stav]);
    };
  });
  obsah.querySelectorAll('[data-fakturovat]').forEach((b) => { b.onclick = () => vystavFakturu(b.dataset.fakturovat); });
  obsah.querySelectorAll('[data-upravit]').forEach((b) => {
    b.onclick = () => novyPrenajom(vsetky.find((r) => String(r.id) === b.dataset.upravit));
  });
}

async function vystavFakturu(prenajomId) {
  try {
    const nast = await api('/nastavenia');
    const ok = await potvrd('Vystaviť faktúru',
      `Faktúra dostane ďalšie poradové číslo, pripočíta sa DPH ${esc(nast.dph_sadzba)} % a splatnosť bude ${esc(nast.splatnost_dni)} dní. Vystavenú faktúru už nie je možné upravovať, iba stornovať.`,
      'Vystaviť faktúru');
    if (!ok) return;
    const f = await api(`/prenajmy/${prenajomId}/faktura`, { method: 'POST' });
    hlasenie(`Faktúra ${f.cislo} bola vystavená (${eur(f.spolu)}).`, 'ok');
    zobraz();
    window.open(`/faktura.html?id=${f.id}`, '_blank');
  } catch (e) {
    hlasenie(e.message, 'chyba');
  }
}

async function novyPrenajom(existujuci) {
  let odberatelia, auta;
  try { [odberatelia, auta] = await Promise.all([api('/odberatelia'), api('/auta')]); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const e = existujuci || { datum_od: dnes(), datum_do: pridajDni(dnes(), 3) };
  const telo = `
    <div class="pole"><label>Odberateľ</label><select name="odberatel_id"><option value="">— vyberte —</option>
      ${odberatelia.map((o) => `<option value="${o.id}" ${o.id === e.odberatel_id ? 'selected' : ''}>${esc(o.nazov)}</option>`).join('')}</select></div>
    <div class="riadok">
      <div class="pole"><label>Prevzatie auta</label><input type="date" name="datum_od" value="${e.datum_od}"></div>
      <div class="pole"><label>Vrátenie auta</label><input type="date" name="datum_do" value="${e.datum_do}"></div>
    </div>
    <div class="pole"><label>Auto <span class="tlmene" id="volne-info"></span></label><select name="auto_id"></select></div>
    <div class="riadok">
      <div class="pole"><label>Denná sadzba bez DPH (€)</label><input type="number" step="0.01" min="0" name="denna_sadzba" value="${e.denna_sadzba ?? ''}"></div>
      <div class="pole"><label>Poznámka</label><input name="poznamka" value="${esc(e.poznamka || '')}"></div>
    </div>
    <div class="suhrn" id="suhrn"></div>`;

  const ulozit = async (ctx) => {
    const d = formData(ctx.el);
    if (existujuci) await api(`/prenajmy/${existujuci.id}`, { method: 'PUT', body: d });
    else await api('/prenajmy', { method: 'POST', body: d });
    ctx.zavri(true);
    hlasenie(existujuci ? 'Prenájom bol upravený.' : 'Prenájom bol uložený.', 'ok');
    zobraz();
  };
  const promise = okno({
    nadpis: existujuci ? 'Upraviť prenájom' : 'Nový prenájom', telo,
    tlacidla: [{ text: 'Zrušiť', hodnota: null }, { text: 'Uložiť prenájom', trieda: 'hlavne', akcia: ulozit }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const sel = $('[name=auto_id]', el), od = $('[name=datum_od]', el), doo = $('[name=datum_do]', el), sadzba = $('[name=denna_sadzba]', el);
  let volne = [];

  const prepocitaj = () => {
    const a = auta.find((x) => String(x.id) === sel.value);
    const dni = od.value && doo.value ? rozdielDni(od.value, doo.value) : 0;
    const s = Number(sadzba.value || (a ? a.denna_sadzba : 0));
    $('#suhrn', el).innerHTML = dni > 0
      ? `<b>${dniText(dni)}</b> × ${eur(s)} = <b>${eur(dni * s)}</b> bez DPH <span class="tlmene">(cena sa vypočíta pri vystavení faktúry)</span>`
      : '<span style="color:var(--cervena)">Dátum vrátenia musí byť neskôr ako dátum prevzatia.</span>';
  };
  const nacitajVolne = async () => {
    const povodne = sel.value || (existujuci ? String(existujuci.auto_id) : '');
    if (!od.value || !doo.value || doo.value <= od.value) { sel.innerHTML = '<option value="">— najprv zadajte termín —</option>'; prepocitaj(); return; }
    try { volne = await api(`/volne-auta?od=${od.value}&do=${doo.value}`); } catch (err) { volne = []; }
    // pri úprave je pôvodné auto voľné aj samo pre seba
    if (existujuci && !volne.some((a) => a.id === existujuci.auto_id)) {
      const a = auta.find((x) => x.id === existujuci.auto_id);
      if (a) volne.unshift(a);
    }
    $('#volne-info', el).textContent = `– v tomto termíne je voľných ${volne.length} z ${auta.filter((a) => a.stav === 'aktivne').length} áut`;
    sel.innerHTML = '<option value="">— vyberte auto —</option>' + volne.map((a) =>
      `<option value="${a.id}" ${String(a.id) === povodne ? 'selected' : ''}>${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv)} · ${eur(a.denna_sadzba)}/deň</option>`).join('');
    prepocitaj();
  };
  sel.onchange = () => {
    const a = auta.find((x) => String(x.id) === sel.value);
    if (a && !existujuci) sadzba.value = a.denna_sadzba;
    prepocitaj();
  };
  od.onchange = () => { if (doo.value <= od.value) doo.value = pridajDni(od.value, 1); nacitajVolne(); };
  doo.onchange = nacitajVolne;
  sadzba.oninput = prepocitaj;
  nacitajVolne();
  return promise;
}

// ---------- Faktúry ----------
let filterFaktur = 'vsetky';
stranky.faktury = async () => {
  const vsetky = await api('/faktury');
  const filtre = {
    vsetky: ['Všetky', () => true],
    neuhradene: ['Neuhradené', (f) => f.stav === 'vystavena'],
    posplatnosti: ['Po splatnosti', (f) => f.po_splatnosti],
    uhradene: ['Uhradené', (f) => f.stav === 'uhradena'],
    stornovane: ['Stornované', (f) => f.stav === 'stornovana'],
  };
  const hladat = ($('#hladat-f') || {}).value || '';
  const riadky = vsetky.filter(filtre[filterFaktur][1]).filter((f) =>
    !hladat || `${f.cislo} ${f.odberatel} ${f.ecv}`.toLowerCase().includes(hladat.toLowerCase()));
  const sucet = riadky.filter((f) => f.stav !== 'stornovana').reduce((s, f) => s + Number(f.spolu), 0);

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Faktúry</h1><div class="podnadpis">Faktúry sa vystavujú z ukončených prenájmov</div></div></div>
    <div class="filtre">
      ${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filterFaktur ? 'zvoleny' : ''}">${n} (${vsetky.filter(f).length})</button>`).join('')}
      <input id="hladat-f" class="hladat" placeholder="Hľadať číslo, odberateľa, EČV…" value="${esc(hladat)}">
    </div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Číslo</th><th>Odberateľ</th><th>Auto</th><th>Vystavená</th><th>Splatná</th><th class="cislo">Základ</th><th class="cislo">DPH</th><th class="cislo">Spolu</th><th>Stav</th><th></th></tr></thead>
      <tbody>${riadky.length ? riadky.map((f) => `<tr style="${f.stav === 'stornovana' ? 'opacity:.6' : ''}">
        <td><a href="/faktura.html?id=${f.id}" target="_blank"><b>${esc(f.cislo)}</b></a></td>
        <td>${esc(f.odberatel)}</td><td>${esc(f.ecv)}</td>
        <td>${datum(f.datum_vystavenia)}</td><td>${datum(f.datum_splatnosti)}</td>
        <td class="cislo">${eur(f.zaklad)}</td><td class="cislo">${eur(f.dph)}</td><td class="cislo"><b>${eur(f.spolu)}</b></td>
        <td>${stavFaktury(f)}${f.uhradena_dna ? `<div class="tlmene">${datum(f.uhradena_dna)}</div>` : ''}</td>
        <td class="akcie">
          <a class="tlacidlo male" style="padding:4px 9px;font-size:13px" href="/faktura.html?id=${f.id}" target="_blank">Zobraziť</a>
          ${f.stav === 'vystavena' ? `<button class="male" data-uhradit="${f.id}" data-cislo="${esc(f.cislo)}">Uhradená</button>
          <button class="male nebezpecne" data-storno="${f.id}" data-cislo="${esc(f.cislo)}">Storno</button>` : ''}
        </td></tr>`).join('') : '<tr><td colspan="10" class="prazdne">Žiadne faktúry.</td></tr>'}</tbody>
      ${riadky.length ? `<tfoot><tr><td colspan="7" class="tlmene">Spolu (bez stornovaných)</td><td class="cislo"><b>${eur(sucet)}</b></td><td colspan="2"></td></tr></tfoot>` : ''}
    </table></div>`;

  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filterFaktur = b.dataset.filter; zobraz(); }; });
  const h = $('#hladat-f');
  h.oninput = () => { clearTimeout(h._t); h._t = setTimeout(async () => { await stranky.faktury(); const n = $('#hladat-f'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  obsah.querySelectorAll('[data-uhradit]').forEach((b) => {
    b.onclick = async () => {
      if (await potvrd('Označiť ako uhradenú', `Faktúra ${esc(b.dataset.cislo)} bude označená ako uhradená k dnešnému dňu.`, 'Označiť ako uhradenú'))
        akcia(() => api(`/faktury/${b.dataset.uhradit}/uhradit`, { method: 'POST' }), `Faktúra ${b.dataset.cislo} je uhradená.`);
    };
  });
  obsah.querySelectorAll('[data-storno]').forEach((b) => {
    b.onclick = async () => {
      if (await potvrd('Stornovať faktúru', `Faktúra ${esc(b.dataset.cislo)} bude stornovaná. Číslo faktúry zostane obsadené a prenájom bude možné vyfakturovať znova.`, 'Stornovať', 'nebezpecne'))
        akcia(() => api(`/faktury/${b.dataset.storno}/stornovat`, { method: 'POST' }), `Faktúra ${b.dataset.cislo} bola stornovaná.`);
    };
  });
};

// ---------- Odberatelia ----------
stranky.odberatelia = async () => {
  const zoznam = await api('/odberatelia');
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Odberatelia</h1><div class="podnadpis">Firmy a osoby, ktorým prenajímame autá</div></div>
      <button class="hlavne" id="novy">+ Nový odberateľ</button></div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Názov</th><th>IČO</th><th>IČ DPH</th><th>Adresa</th><th>Kontakt</th><th></th></tr></thead>
      <tbody>${zoznam.map((o) => `<tr>
        <td><b>${esc(o.nazov)}</b><div class="tlmene">${o.typ === 'osoba' ? 'Fyzická osoba' : 'Firma'}</div></td>
        <td>${esc(o.ico || '—')}</td><td>${esc(o.ic_dph || '—')}</td>
        <td>${esc(o.ulica || '')}<div class="tlmene">${esc(o.psc || '')} ${esc(o.mesto || '')}</div></td>
        <td>${esc(o.email || '')}<div class="tlmene">${esc(o.telefon || '')}</div></td>
        <td class="akcie"><button class="male" data-upravit="${o.id}">Upraviť</button> <button class="male nebezpecne" data-zmazat="${o.id}">Zmazať</button></td>
      </tr>`).join('') || '<tr><td colspan="6" class="prazdne">Zatiaľ žiadni odberatelia.</td></tr>'}</tbody>
    </table></div>`;
  $('#novy').onclick = () => formOdberatel();
  obsah.querySelectorAll('[data-upravit]').forEach((b) => { b.onclick = () => formOdberatel(zoznam.find((o) => String(o.id) === b.dataset.upravit)); });
  obsah.querySelectorAll('[data-zmazat]').forEach((b) => {
    b.onclick = async () => {
      const o = zoznam.find((x) => String(x.id) === b.dataset.zmazat);
      if (await potvrd('Zmazať odberateľa', `Naozaj zmazať odberateľa <b>${esc(o.nazov)}</b>?`, 'Zmazať', 'nebezpecne'))
        akcia(() => api(`/odberatelia/${o.id}`, { method: 'DELETE' }), 'Odberateľ bol zmazaný.');
    };
  });
};

function formOdberatel(o = {}) {
  const pole = (n, l, typ = 'text') => `<div class="pole"><label>${l}</label><input type="${typ}" name="${n}" value="${esc(o[n] || '')}"></div>`;
  return okno({
    nadpis: o.id ? 'Upraviť odberateľa' : 'Nový odberateľ',
    telo: `${pole('nazov', 'Názov / meno *')}
      <div class="pole"><label>Typ</label><select name="typ"><option value="firma">Firma</option><option value="osoba" ${o.typ === 'osoba' ? 'selected' : ''}>Fyzická osoba</option></select></div>
      <div class="riadok3">${pole('ico', 'IČO')}${pole('dic', 'DIČ')}${pole('ic_dph', 'IČ DPH')}</div>
      ${pole('ulica', 'Ulica a číslo')}
      <div class="riadok">${pole('mesto', 'Mesto')}${pole('psc', 'PSČ')}</div>
      <div class="riadok">${pole('email', 'E-mail', 'email')}${pole('telefon', 'Telefón')}</div>`,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        if (!d.nazov.trim()) throw new Error('Vyplňte názov odberateľa.');
        await api(o.id ? `/odberatelia/${o.id}` : '/odberatelia', { method: o.id ? 'PUT' : 'POST', body: d });
        ctx.zavri(true); hlasenie('Odberateľ bol uložený.', 'ok'); zobraz();
      },
    }],
  });
}

// ---------- Autá ----------
stranky.auta = async () => {
  const [zoznam, prenajmy] = await Promise.all([api('/auta'), api('/prenajmy')]);
  const d = dnes();
  const teraz = (a) => prenajmy.find((r) => r.auto_id === a.id && r.stav !== 'zruseny' && r.datum_od <= d && r.datum_do > d);
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Autá</h1><div class="podnadpis">Vozový park na prenájom</div></div>
      <button class="hlavne" id="novy">+ Nové auto</button></div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>EČV</th><th>Auto</th><th>Rok</th><th>Palivo</th><th class="cislo">Sadzba/deň bez DPH</th><th>Stav</th><th>Dnes</th><th></th></tr></thead>
      <tbody>${zoznam.map((a) => { const t = teraz(a); return `<tr>
        <td><b>${esc(a.ecv)}</b></td><td>${esc(a.znacka)} ${esc(a.model)}</td><td>${esc(a.rok || '')}</td><td>${esc(a.palivo || '')}</td>
        <td class="cislo">${eur(a.denna_sadzba)}</td><td>${stitok(STAV_AUTA[a.stav])}</td>
        <td>${t ? `<span class="tlmene">u: ${esc(t.odberatel)} do ${datum(t.datum_do)}</span>` : a.stav === 'aktivne' ? stitok(['Voľné', 's-modry']) : ''}</td>
        <td class="akcie"><button class="male" data-upravit="${a.id}">Upraviť</button> <button class="male nebezpecne" data-zmazat="${a.id}">Zmazať</button></td>
      </tr>`; }).join('') || '<tr><td colspan="8" class="prazdne">Zatiaľ žiadne autá.</td></tr>'}</tbody>
    </table></div>`;
  $('#novy').onclick = () => formAuto();
  obsah.querySelectorAll('[data-upravit]').forEach((b) => { b.onclick = () => formAuto(zoznam.find((a) => String(a.id) === b.dataset.upravit)); });
  obsah.querySelectorAll('[data-zmazat]').forEach((b) => {
    b.onclick = async () => {
      const a = zoznam.find((x) => String(x.id) === b.dataset.zmazat);
      if (await potvrd('Zmazať auto', `Naozaj zmazať auto <b>${esc(a.ecv)}</b>?`, 'Zmazať', 'nebezpecne'))
        akcia(() => api(`/auta/${a.id}`, { method: 'DELETE' }), 'Auto bolo zmazané.');
    };
  });
};

function formAuto(a = {}) {
  const pole = (n, l, typ = 'text', extra = '') => `<div class="pole"><label>${l}</label><input type="${typ}" name="${n}" value="${esc(a[n] ?? '')}" ${extra}></div>`;
  return okno({
    nadpis: a.id ? 'Upraviť auto' : 'Nové auto',
    telo: `<div class="riadok">${pole('ecv', 'EČV *')}${pole('rok', 'Rok výroby', 'number', 'min="1990" max="2100"')}</div>
      <div class="riadok">${pole('znacka', 'Značka *')}${pole('model', 'Model *')}</div>
      <div class="riadok3">
        <div class="pole"><label>Palivo</label><select name="palivo">${['diesel', 'benzín', 'hybrid', 'elektro', 'LPG'].map((p) => `<option ${a.palivo === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
        ${pole('denna_sadzba', 'Sadzba/deň bez DPH *', 'number', 'step="0.01" min="0"')}
        <div class="pole"><label>Stav</label><select name="stav">${Object.entries(STAV_AUTA).map(([k, [n]]) => `<option value="${k}" ${a.stav === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      </div>`,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        if (!d.ecv.trim() || !d.znacka.trim() || !d.model.trim() || d.denna_sadzba === '') throw new Error('Vyplňte EČV, značku, model a dennú sadzbu.');
        if (d.rok === '') d.rok = null;
        await api(a.id ? `/auta/${a.id}` : '/auta', { method: a.id ? 'PUT' : 'POST', body: d });
        ctx.zavri(true); hlasenie('Auto bolo uložené.', 'ok'); zobraz();
      },
    }],
  });
}

// ---------- Nastavenia a pravidlá ----------
stranky.nastavenia = async () => {
  const n = await api('/nastavenia');
  const pole = (k, l, typ = 'text') => `<div class="pole"><label>${l}</label><input type="${typ}" name="${k}" value="${esc(n[k] || '')}"></div>`;
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Nastavenia a pravidlá</h1><div class="podnadpis">Údaje dodávateľa na faktúre a pravidlá systému</div></div></div>
    <div class="mriezka dve">
      <div class="karta" id="form-nast"><h2>Dodávateľ (vaša firma)</h2>
        ${pole('dodavatel_nazov', 'Obchodné meno')}
        ${pole('dodavatel_ulica', 'Ulica a číslo')}
        <div class="riadok">${pole('dodavatel_mesto', 'Mesto')}${pole('dodavatel_psc', 'PSČ')}</div>
        <div class="riadok3">${pole('dodavatel_ico', 'IČO')}${pole('dodavatel_dic', 'DIČ')}${pole('dodavatel_ic_dph', 'IČ DPH')}</div>
        ${pole('dodavatel_iban', 'IBAN')}
        ${pole('dodavatel_register', 'Zápis v obchodnom registri')}
        <h2 style="margin-top:8px">Fakturácia</h2>
        <div class="riadok">${pole('dph_sadzba', 'Sadzba DPH (%)', 'number')}${pole('splatnost_dni', 'Splatnosť faktúr (dni)', 'number')}</div>
        <button class="hlavne" id="ulozit">Uložiť nastavenia</button>
      </div>
      <div>
        <div class="karta"><h2>Pravidlá systému</h2>
          <p class="tlmene">Pravidlá stráži priamo databáza, takže ich nie je možné obísť. Položky označené ako <span class="predpoklad">PREDPOKLAD</span> sme zvolili sami a treba ich potvrdiť s majiteľom.</p>
          <ol class="pravidla">
            <li>To isté auto nemôže byť prenajaté dvom zákazníkom v rovnakom čase.</li>
            <li>V deň vrátenia môže auto prevziať ďalší zákazník. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Počet fakturovaných dní = dátum vrátenia − dátum prevzatia. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Auto v servise alebo vyradené sa nedá prenajať.</li>
            <li>Faktúra sa vystavuje z prenájmu až po vrátení auta, k jednému prenájmu len jedna platná faktúra. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>DPH ${esc(n.dph_sadzba)} % sa počíta zo základu a zaokrúhľuje na centy.</li>
            <li>Splatnosť ${esc(n.splatnost_dni)} dní od vystavenia. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Čísla faktúr idú za sebou bez medzier v tvare RRRRNNNN (napr. 20260001), každý rok od 0001. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Vystavenú faktúru nie je možné upraviť ani zmazať, iba stornovať. Číslo stornovanej faktúry zostáva obsadené.</li>
            <li>Odberateľa alebo auto s históriou prenájmov nie je možné zmazať.</li>
            <li>Vyfakturovaný prenájom sa nedá meniť, kým sa faktúra nestornuje.</li>
          </ol>
        </div>
        <div class="karta" style="margin-top:16px"><h2>Ukážkové dáta</h2>
          <p class="tlmene">Zmaže všetky údaje v databáze a vloží znova fiktívne ukážkové dáta s dátumami podľa dnešného dňa. Hodí sa pred prezentáciou.</p>
          <button class="nebezpecne" id="reset">Obnoviť ukážkové dáta</button>
        </div>
      </div>
    </div>`;
  $('#ulozit').onclick = () => akcia(() => api('/nastavenia', { method: 'PUT', body: formData($('#form-nast')) }), 'Nastavenia boli uložené.');
  $('#reset').onclick = async () => {
    if (await potvrd('Obnoviť ukážkové dáta', 'Všetky odberatelia, autá, prenájmy a faktúry sa <b>zmažú</b> a nahradia ukážkovými. Pokračovať?', 'Áno, obnoviť', 'nebezpecne')) {
      try { const r = await api('/demo-reset', { method: 'POST' }); hlasenie(r.sprava, 'ok'); location.hash = '#prehlad'; zobraz(); } catch (e) { hlasenie(e.message, 'chyba'); }
    }
  };
};

// ---------- Nepripojená databáza ----------
function navodPripojenia(sprava) {
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Aplikácia ešte nie je pripojená k databáze</h1><div class="podnadpis">${esc(sprava || '')}</div></div>
      <button class="hlavne" onclick="location.reload()">Skúsiť znova</button></div>
    <div class="karta navod">
      <h2>Čo treba urobiť (stačí raz)</h2>
      <ol>
        <li>Na <a href="https://supabase.com/dashboard" target="_blank">supabase.com</a> si založte bezplatný projekt (región <b>Central EU (Frankfurt)</b>).</li>
        <li>V Supabase otvorte <b>SQL Editor</b>, vložte obsah súboru <code>supabase/01_schema.sql</code> a kliknite <b>Run</b>. Potom to isté so súborom <code>supabase/02_demo_data.sql</code>.</li>
        <li>V priečinku aplikácie skopírujte súbor <code>.env.example</code> ako <code>.env</code> a vyplňte v ňom <code>SUPABASE_URL</code> a <code>SUPABASE_SECRET_KEY</code> (nájdete v Supabase v <b>Project Settings → API Keys</b>).</li>
        <li>Zastavte aplikáciu (Ctrl + C) a spustite ju znova. Potom kliknite na <b>Skúsiť znova</b>.</li>
      </ol>
      <p class="tlmene">Podrobný návod je v súbore <code>README.md</code>.</p>
    </div>`;
}

// =====================================================================
// Navigácia
// =====================================================================
let pripojene = null;
async function zobraz() {
  const stranka = (location.hash || '#prehlad').slice(1);
  document.querySelectorAll('#navigacia a').forEach((a) => a.classList.toggle('aktivna', a.dataset.stranka === stranka));
  if (pripojene === null) {
    const s = await api('/stav').catch((e) => ({ pripojene: false, sprava: e.message }));
    pripojene = s.pripojene;
    $('#stav-db').innerHTML = s.pripojene
      ? '<span class="bodka ok"></span>Pripojené k Supabase'
      : '<span class="bodka chyba"></span>Databáza nepripojená';
    if (!s.pripojene) return navodPripojenia(s.sprava);
  }
  if (!pripojene) return;
  try {
    await (stranky[stranka] || stranky.prehlad)();
  } catch (e) {
    obsah.innerHTML = `<div class="chyba-box">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', zobraz);
zobraz();
