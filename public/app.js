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
// EČV: 8 znakov, tretí je medzera (BL 123AB). BL123AB alebo BL-123AB sa upraví na tento tvar.
const formatEcv = (s) => {
  const v = String(s || '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{7}$/.test(v) ? `${v.slice(0, 2)} ${v.slice(2)}` : v;
};
const jeEcv = (s) => /^[A-Z0-9]{2} [A-Z0-9]{5}$/.test(s || '');
// Ceny a DPH v celých centoch (rovnako ako databáza a POHODA: DPH zo základu, zaokrúhlené na centy)
const centy = (n) => Math.round(Number(n) * 100);
const dphZoZakladu = (zaklad, sadzba) => Math.round(centy(zaklad) * Number(sadzba) / 100) / 100;
// Z ceny s DPH nájde základ, z ktorého po pripočítaní DPH vyjde presne zadaná suma (ak taký existuje)
function zakladZoSumySDph(sDph, sadzba) {
  const cel = centy(sDph);
  const odhad = Math.round(cel / (1 + Number(sadzba) / 100));
  for (const z of [odhad, odhad - 1, odhad + 1, odhad - 2, odhad + 2]) {
    if (z + Math.round(z * Number(sadzba) / 100) === cel) return { zaklad: z / 100, presne: true };
  }
  return { zaklad: odhad / 100, presne: false };
}
const dniText = (n) => `${n} ${n === 1 ? 'deň' : n >= 2 && n <= 4 ? 'dni' : 'dní'}`;

const STAV_PRENAJMU = {
  rezervacia: ['Rezervácia', 's-modry'],
  aktivny: ['Prebieha', 's-oranzovy'],
  ukonceny: ['Ukončený', 's-zeleny'],
  zruseny: ['Zrušený', 's-sivy'],
};
// Režim DPH zmluvy / krátkodobého prenájmu
const REZIM_DPH = {
  standard: ['S DPH 23 % (slovenská DPH)', 's-sivy'],
  prenesenie_eu: ['Bez DPH – prenesenie daňovej povinnosti (firma z EÚ)', 's-modry'],
  mimo_eu: ['Bez DPH – firma mimo EÚ', 's-modry'],
};
const REZIM_KRATKO = { standard: 'S DPH', prenesenie_eu: 'Bez DPH (prenesenie)', mimo_eu: 'Bez DPH (mimo EÚ)' };
const KRAJINY_EU = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'GR', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
// Ktoré režimy DPH pripadajú do úvahy pre odberateľa (konečnú kontrolu robí databáza)
function rezimyPre(o) {
  if (!o || o.typ !== 'firma' || !o.krajina || o.krajina === 'SK') return ['standard'];
  return KRAJINY_EU.includes(o.krajina) ? ['standard', 'prenesenie_eu'] : ['standard', 'mimo_eu'];
}
// Pole „Splatnosť“ do formulára zmluvy a krátkodobého prenájmu (prázdne = predvolená z Nastavení)
let predvolenaSplatnost = 14;
function poleSplatnosti(hodnota) {
  return `<div class="pole"><label>Splatnosť faktúr (dni)</label><input type="number" name="splatnost_dni" min="0" max="365" step="1" value="${hodnota ?? ''}" placeholder="predvolená (${predvolenaSplatnost} dní)">
    <div class="tlmene">Prázdne = predvolená z Nastavení. Iba údaj do XML pre POHODU.</div></div>`;
}
// Pole „DPH“ do formulára zmluvy a krátkodobého prenájmu
function poleRezimuDph(zvoleny = 'standard') {
  return `<div class="pole"><label>DPH</label><select name="rezim_dph">${Object.entries(REZIM_DPH).map(([k, [n]]) => `<option value="${k}" ${k === zvoleny ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <div class="tlmene" id="rezim-info"></div></div>`;
}
// Po zmene odberateľa alebo termínu ponúkne iba možné režimy a vysvetlí ich (dni = dĺžka nájmu, null = neurčito)
function obnovRezimDph(el, o, dni) {
  const sel = $('[name=rezim_dph]', el); if (!sel) return;
  const povolene = rezimyPre(o);
  [...sel.options].forEach((op) => { op.hidden = op.disabled = !povolene.includes(op.value); });
  if (!povolene.includes(sel.value)) sel.value = 'standard';
  sel.disabled = povolene.length === 1;
  const info = $('#rezim-info', el);
  info.innerHTML = povolene.length === 1
    ? (o && o.krajina && o.krajina !== 'SK' ? 'Zahraničnej fyzickej osobe sa fakturuje so slovenskou DPH (dlhodobý nájom konzultujte s účtovníčkou).' : 'Slovenskému odberateľovi vždy so slovenskou DPH.')
    : sel.value !== 'standard' && dni !== null && dni !== undefined && dni <= 30
      ? '<span style="color:var(--cervena)">Nájom do 30 dní sa zdaňuje na Slovensku. Bez DPH sa dá fakturovať až nájom dlhší ako 30 dní.</span>'
      : sel.value === 'prenesenie_eu' ? `Na faktúre bude text „Prenesenie daňovej povinnosti“. ${o.ic_dph_overene ? `IČ DPH ${esc(o.ic_dph)} je overené vo VIES.` : '<span style="color:var(--cervena)">IČ DPH odberateľa nie je overené vo VIES (overte ho v karte odberateľa).</span>'}`
      : sel.value === 'mimo_eu' ? 'Na faktúre bude text, že služba nepodlieha DPH v SR (miesto dodania mimo SR).'
      : 'Zahraničná firma: bez DPH sa dá fakturovať iba nájom dlhší ako 30 dní.';
}

const STAV_AUTA = { aktivne: ['V prevádzke', 's-zeleny'], servis: ['V servise', 's-oranzovy'], vyradene: ['Vyradené', 's-sivy'] };
const stitok = ([text, trieda]) => `<span class="stitok ${trieda}">${esc(text)}</span>`;
const EFAKTURA = { prijima: ['Prijíma e-faktúry', 's-zeleny'], neprijima: ['Neprijíma (nie je v Peppol)', 's-oranzovy'], neovereny: ['Neoverené', 's-sivy'] };
const casText = (s) => s ? new Date(s).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
function lehotaFakturacie(r, dnesD = dnes()) {
  const zostava = rozdielDni(dnesD, r.fakturovat_do);
  if (zostava < 0) return stitok(['Lehota uplynula', 's-cerveny']);
  if (zostava <= 3) return stitok([`Fakturovať do ${datum(r.fakturovat_do)}`, 's-cerveny']);
  return stitok([`Fakturovať do ${datum(r.fakturovat_do)}`, 's-oranzovy']);
}
function stavFaktury(f) {
  if (f.stav === 'stornovana') return stitok(['Stornovaná', 's-sivy']);
  if (f.stav === 'nahradena') return `<span title="Nebola včas odoslaná do POHODY, jej suma je vo faktúre ${esc(f.nahradena_cislo || '')}">${stitok(['Nahradená', 's-sivy'])}</span>`;
  if (f.prepadnuta) return `<span title="Uplynulo viac ako 15 dní od dodania. Suma sa pripočíta k najbližšej faktúre zmluvy vo fakturačnej dávke.">${stitok(['Neodoslaná včas', 's-cerveny'])}</span>`;
  // Úhrady a splatnosti sleduje POHODA. Tu vidíme iba to, či je doklad už v POHODE.
  if (f.pohoda_davka) return stitok(['V POHODE', 's-zeleny']);
  return stitok(['Na export', 's-modry']);
}

// ---------- komunikácia so serverom ----------
// Decentné upozornenie: jeden riadok s krátkym textom, zoznam sa rozbalí po prejdení myšou alebo kliknutí
// typ: 'oranzova' (treba doplniť) alebo 'cervena' (treba riešiť)
function upozornenie({ typ = 'oranzova', text, polozky = [], pomoc = '', odkaz = '' }) {
  return `<div class="upoz upoz-${typ}">
    <div class="upoz-riadok" tabindex="0" role="button" aria-expanded="false"><span class="upoz-bodka"></span><span class="upoz-text">${text}</span>
      <span class="upoz-viac">zobraziť zoznam <span class="upoz-sipka">▾</span></span>${odkaz ? `<span class="upoz-odkaz">${odkaz}</span>` : ''}</div>
    <div class="upoz-panel"><div class="upoz-obsah"><ul>${polozky.map((x) => `<li>${x}</li>`).join('')}</ul>${pomoc ? `<div class="upoz-pomoc">${pomoc}</div>` : ''}</div></div>
  </div>`;
}
function prepniUpozornenie(r) {
  const u = r.closest('.upoz');
  u.classList.toggle('otvorene');
  r.setAttribute('aria-expanded', String(u.classList.contains('otvorene')));
}
document.addEventListener('click', (e) => {
  const r = e.target.closest('.upoz-riadok');
  if (r && !e.target.closest('a, button')) prepniUpozornenie(r);
  // klik mimo zatvorí otvorené upozornenia
  document.querySelectorAll('.upoz.otvorene').forEach((u) => { if (!u.contains(e.target)) u.classList.remove('otvorene'); });
});
document.addEventListener('keydown', (e) => {
  const r = e.target.closest && e.target.closest('.upoz-riadok');
  if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); prepniUpozornenie(r); }
});

// Zoradenie zoznamov (pamätá si voľbu v prehliadači)
function zoradenie(kluc, moznosti) {
  const ulozene = localStorage.getItem('zoradenie-' + kluc);
  return moznosti[ulozene] ? ulozene : Object.keys(moznosti)[0];
}
function vyberZoradenia(kluc, moznosti) {
  const zvolene = zoradenie(kluc, moznosti);
  return `<label class="zoradenie">Zoradiť: <select data-zoradit="${kluc}">${Object.entries(moznosti).map(([k, [n]]) =>
    `<option value="${k}" ${k === zvolene ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
}
function zorad(zoznam, kluc, moznosti) {
  return [...zoznam].sort(moznosti[zoradenie(kluc, moznosti)][1]);
}
const porovnaj = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'sk', { numeric: true, sensitivity: 'base' });
document.addEventListener('change', (e) => {
  const s = e.target.closest && e.target.closest('[data-zoradit]');
  if (!s) return;
  localStorage.setItem('zoradenie-' + s.dataset.zoradit, s.value);
  zobraz();
});
const ZORADENIE_AUT = {
  abeceda: ['podľa abecedy (značka, model)', (a, b) => porovnaj(`${a.znacka} ${a.model}`, `${b.znacka} ${b.model}`) || porovnaj(a.ecv, b.ecv)],
  ecv: ['podľa EČV', (a, b) => porovnaj(a.ecv, b.ecv)],
  najnovsie: ['najnovšie pridané', (a, b) => b.id - a.id],
  najstarsie: ['najstaršie pridané', (a, b) => a.id - b.id],
};
const ZORADENIE_ODBERATELOV = {
  abeceda: ['podľa abecedy', (a, b) => porovnaj(a.nazov, b.nazov)],
  mesto: ['podľa obce', (a, b) => porovnaj(a.mesto, b.mesto) || porovnaj(a.nazov, b.nazov)],
  najnovsie: ['najnovšie pridaní', (a, b) => b.id - a.id],
  najstarsie: ['najstarší pridaní', (a, b) => a.id - b.id],
};

async function api(cesta, { method = 'GET', body } = {}) {
  const h = { 'x-pouzivatel-id': localStorage.getItem('pouzivatel') || '' };
  if (body) h['Content-Type'] = 'application/json';
  const r = await fetch('/api' + cesta, {
    method,
    headers: h,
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
    // Formulár so zmenenými údajmi sa nezavrie bez opýtania (údaje sa ukladajú iba tlačidlom Uložiť).
    let zmenene = false;
    const ukladaciForm = tlacidla.some((t) => t.akcia && t.trieda === 'hlavne');
    p.addEventListener('input', (e) => { if (!e.target.closest('.hladat, .zv-hladat')) zmenene = true; });
    p.addEventListener('change', (e) => { if (!e.target.closest('.hladat, .zv-hladat')) zmenene = true; });
    p._neulozene = () => ukladaciForm && zmenene;
    let pyta = false;
    const zavriPouzivatel = async () => {
      if (pyta) return;
      if (p._neulozene()) {
        pyta = true;
        const ok = await potvrd('Neuložené zmeny', 'Zadané údaje ešte nie sú uložené. Zavrieť okno bez uloženia?', 'Zavrieť bez uloženia', 'nebezpecne');
        pyta = false;
        if (!ok) return;
      }
      zavri(null);
    };
    const klaves = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.prekrytie')].pop() === p) zavriPouzivatel(); };
    document.addEventListener('keydown', klaves);
    $('.zavriet', p).onclick = () => zavriPouzivatel();
    p.addEventListener('mousedown', (e) => { if (e.target === p) zavriPouzivatel(); });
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
        if (!t.akcia) return t.hodnota === undefined ? zavriPouzivatel() : zavri(t.hodnota);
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
  const { prehlad: p, naExport, naFakturaciu, najblizsie, vraciaSa, poTermine = [], zmluvyNaFakturaciu: zf } = await api('/prehlad');
  const kpi = (nazov, hodnota, pozn, trieda = '') =>
    `<div class="karta ${trieda}"><div class="kpi-nazov">${nazov}</div><div class="kpi-hodnota">${hodnota}</div><div class="kpi-pozn">${pozn}</div></div>`;
  const zoznam = (riadky, prazdne, hlavicka, riadok) => riadky.length
    ? `<div class="tabulka-obal"><table><thead><tr>${hlavicka}</tr></thead><tbody>${riadky.map(riadok).join('')}</tbody></table></div>`
    : `<div class="prazdne">${prazdne}</div>`;

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Prehľad</h1><div class="podnadpis">Stav k ${datum(dnes())}</div></div>
      <div><button class="tl-zmena" id="zmena-vozidla">↩ Vrátenie / zmena vozidla</button> <button class="hlavne" id="nova-zmluva">+ Nová zmluva</button> <button class="hlavne" id="novy">+ Krátkodobý prenájom</button></div></div>
    ${poTermine.length ? upozornenie({ typ: 'cervena',
      text: `<b>${poTermine.length === 1 ? '1 auto je' : `${poTermine.length} ${poTermine.length < 5 ? 'autá sú' : 'áut je'}`} po termíne vrátenia</b>`,
      polozky: poTermine.map((r) => `<b>${esc(r.ecv || '')}</b> ${esc(r.znacka)} ${esc(r.model)} <span class="tlmene">· ${esc(r.odberatel)} · malo sa vrátiť ${datum(r.datum_do)}</span>`),
      pomoc: 'Ak auto už prišlo, zapíšte <b>Vrátenie auta</b> so skutočným dňom. Ak si ho klient nechá dlhšie, prenájom <b>Predĺžte</b>.',
      odkaz: '<a href="#prenajmy">Prejsť do archívu prenájmov →</a>' }) : ''}
    <div class="mriezka kpi">
      ${kpi('Prenajaté autá dnes', `${p.auta_prenajate_dnes} / ${p.auta_aktivne}`, 'z áut v evidencii')}
      ${kpi('Aktívne zmluvy', p.zmluvy_aktivne, `${p.auta_na_zmluvach_dnes} áut na zmluvách${p.zmluvy_bez_podpisu ? ` · <span style="color:var(--cervena)">${p.zmluvy_bez_podpisu} bez podpisu</span>` : ''}`)}
      ${kpi('Čaká na fakturáciu', p.prenajmy_na_fakturaciu + zf.doklady, `${zf.doklady} dokladov v dávke (${zf.dobropisy} dobropisy), ${p.prenajmy_na_fakturaciu} prenájmov`, (p.prenajmy_lehota_konci > 0 || zf.lehota_konci > 0) ? 'varovanie' : (p.prenajmy_na_fakturaciu + zf.doklady) > 0 ? 'akcia' : '')}
      ${kpi('Čaká na export do POHODY', p.na_export_pohoda, p.na_export_pohoda ? `${eur(p.na_export_suma)} s DPH` : 'všetko je v POHODE', p.na_export_pohoda ? 'akcia' : '')}
      ${kpi('Vystavené tento mesiac', eur(p.fakturovane_tento_mesiac), `${p.fakturovane_tento_mesiac_pocet} dokladov s DPH, bez storien`)}
      ${kpi('Odberatelia', p.odberatelia, `${p.odberatelia_efaktura} prijíma e-faktúry`)}
    </div>
    <div class="mriezka dve">
      <div class="karta"><h2>Čaká na fakturáciu</h2>
        <div class="suhrn" style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
          <div><b>Zmluvy:</b> ${zf.doklady ? `${zf.doklady} dokladov v mesačnej dávke${zf.dobropisy ? `, z toho ${zf.dobropisy} dobropisy` : ''}${zf.lehota_konci ? ` · <span style="color:var(--cervena)">lehota končí do 3 dní</span>` : ''}` : 'všetko vyfakturované'}</div>
          <span class="spacer"></span><a class="tlacidlo ${zf.doklady ? 'hlavne' : ''}" href="#davka">Fakturačná dávka →</a></div>
        ${naFakturaciu.length ? `<div class="tlmene" style="margin-bottom:6px"><b>Staršie krátkodobé prenájmy</b> (pred presunom do Zmlúv)</div>
        ${zoznam(naFakturaciu, '', '<th>Odberateľ / auto</th><th>Dodanie</th><th class="cislo">Bez DPH</th><th></th>',
          (r) => `<tr><td>${esc(r.odberatel)}<div class="tlmene">${esc(r.znacka)} ${esc(r.model)} · ${esc(r.ecv_v_case || r.ecv || '')}</div></td><td>${datum(r.datum_do)}<div>${lehotaFakturacie(r)}</div></td><td class="cislo">${eur(r.suma_bez_dph)}</td>
            <td class="akcie"><button class="male hlavne" data-fakturovat="${r.id}">Fakturovať</button></td></tr>`)}` : '<div class="tlmene">Krátkodobé prenájmy sú teraz zmluvy a fakturujú sa v dávke alebo tlačidlom „Vyfakturovať hneď“ v detaile zmluvy.</div>'}
      </div>
      <div class="karta"><div style="display:flex;align-items:center;gap:12px;margin-bottom:14px"><h2 style="margin:0">Čaká na export do POHODY</h2><span class="spacer"></span>
          ${naExport.length ? '<a class="tlacidlo hlavne" href="#pohoda">Export do POHODY →</a>' : ''}</div>
        ${zoznam(naExport.slice(0, 6), 'Všetky vystavené doklady sú už v POHODE.', '<th>Číslo</th><th>Odberateľ</th><th>Vystavená</th><th class="cislo">Spolu</th>',
          (f) => `<tr><td><a href="#nahlad" data-otvor-fakturu="${f.id}" title="Zobraziť náhľad">${esc(f.cislo)}</a>${f.typ === 'dobropis' ? ` ${stitok(['Dobropis', 's-cerveny'])}` : ''}</td><td>${esc(f.odberatel)}</td>
            <td>${datum(f.datum_vystavenia)}</td><td class="cislo">${eur(f.spolu)}</td></tr>`)}
        ${naExport.length > 6 ? `<div class="tlmene" style="margin-top:8px">a ďalších ${naExport.length - 6}</div>` : ''}
      </div>
      <div class="karta"><h2>Autá, ktoré sa vracajú</h2>
        ${zoznam(vraciaSa, 'Momentálne nie je prenajaté žiadne auto.', '<th>Auto</th><th>Odberateľ</th><th>Vrátenie</th>',
          (r) => `<tr><td>${esc(r.znacka)} ${esc(r.model)} <span class="tlmene">${esc(r.ecv)}</span></td><td>${esc(r.odberatel)}${r.zmluva_id ? `<div class="tlmene"><a href="#zmluvy" data-zmluva-detail="${r.zmluva_id}">${esc(r.zmluva_cislo)}</a></div>` : ''}</td><td>${datum(r.datum_do)}${r.po_termine ? `<div>${stitok(['Po termíne', 's-cerveny'])}</div>` : ''}</td></tr>`)}
      </div>
      <div class="karta"><h2>Najbližšie rezervácie</h2>
        ${zoznam(najblizsie, 'Žiadne budúce rezervácie.', '<th>Auto</th><th>Odberateľ</th><th>Termín</th>',
          (r) => `<tr><td>${esc(r.znacka)} ${esc(r.model)} <span class="tlmene">${esc(r.ecv)}</span></td><td>${esc(r.odberatel)}${r.zmluva_id ? `<div class="tlmene"><a href="#zmluvy" data-zmluva-detail="${r.zmluva_id}">${esc(r.zmluva_cislo)}</a></div>` : ''}</td><td>${datum(r.datum_od)} – ${datum(r.datum_do)}</td></tr>`)}
      </div>
    </div>`;
  $('#novy').onclick = () => novaZmluva('kratkodoba');
  $('#zmena-vozidla').onclick = () => zmenaVozidla();
  $('#nova-zmluva').onclick = () => novaZmluva();
  obsah.querySelectorAll('[data-zmluva-detail]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); detailZmluvy(a.dataset.zmluvaDetail); }; });
  obsah.querySelectorAll('[data-fakturovat]').forEach((b) => { b.onclick = () => vystavFakturu(b.dataset.fakturovat); });
};

// ---------- Prenájmy ----------
let filterPrenajmov = 'otvorene';
stranky.prenajmy = async () => {
  const vsetky = await api('/prenajmy');
  const filtre = {
    otvorene: ['Otvorené', (r) => ['rezervacia', 'aktivny'].includes(r.stav)],
    nafakturaciu: ['Na fakturáciu', (r) => r.stav === 'ukonceny' && !r.faktura_id],
    potermine: ['Po termíne', (r) => r.po_termine],
    ukoncene: ['Ukončené', (r) => r.stav === 'ukonceny'],
    zrusene: ['Zrušené', (r) => r.stav === 'zruseny'],
    vsetky: ['Všetky', () => true],
  };
  const hladat = ($('#hladat-p') || {}).value || '';
  const riadky = vsetky.filter(filtre[filterPrenajmov][1]).filter((r) =>
    !hladat || `${r.odberatel} ${r.ecv} ${r.znacka} ${r.model}`.toLowerCase().includes(hladat.toLowerCase()));

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Archív krátkodobých prenájmov</h1><div class="podnadpis">Prenájmy zadané pred presunom do Zmlúv. Nové krátkodobé prenájmy sa zadávajú v Zmluvách („+ Krátkodobý prenájom“). Otvorené prenájmy tu ešte dokončíte (vrátenie, faktúra).</div></div>
      <div><a class="tlacidlo" href="#zmluvy">← Zmluvy</a> <button class="hlavne" id="novy">+ Krátkodobý prenájom</button></div></div>
    <div class="filtre">
      ${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filterPrenajmov ? 'zvoleny' : ''}">${n} (${vsetky.filter(f).length})</button>`).join('')}
      <input id="hladat-p" class="hladat" placeholder="Hľadať odberateľa alebo auto…" value="${esc(hladat)}">
    </div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Odberateľ</th><th>Auto</th><th>Termín</th><th class="cislo">Spolu bez DPH</th><th>Stav</th><th>Faktúra</th><th></th></tr></thead>
      <tbody>${riadky.length ? riadky.map((r) => `<tr>
        <td>${esc(r.odberatel)}${r.poznamka ? `<div class="tlmene">${esc(r.poznamka)}</div>` : ''}</td>
        <td class="nowrap">${esc(r.znacka)} ${esc(r.model)}<div class="tlmene">${esc(r.ecv_v_case || r.ecv || 'bez EČV')} · VIN …${esc(r.vin.slice(-6))}</div></td>
        <td class="nowrap">${datum(r.datum_od)}<div class="tlmene">do ${datum(r.datum_do)} · ${dniText(r.dni)}</div></td>
        <td class="cislo"><b>${eur(r.suma_bez_dph)}</b><div class="tlmene">${r.cena_typ === 'spolu' ? 'dohodnutá suma' : `${eur(r.denna_sadzba)}/deň`}</div></td>
        <td>${stitok(STAV_PRENAJMU[r.stav])}${r.po_termine ? `<div style="margin-top:4px">${stitok(['Po termíne vrátenia', 's-cerveny'])}</div>` : ''}${r.predlzenie_z ? '<div class="tlmene">predĺženie</div>' : ''}</td>
        <td>${r.faktura_id ? `<a href="#nahlad" data-otvor-fakturu="${r.faktura_id}" title="Zobraziť náhľad">${esc(r.faktura_cislo)}</a>` : r.stav === 'ukonceny' ? lehotaFakturacie(r) : ''}</td>
        <td class="akcie">${akciePrenajmu(r)}</td></tr>`).join('') : '<tr><td colspan="7" class="prazdne">Žiadne prenájmy.</td></tr>'}</tbody>
    </table></div>`;

  $('#novy').onclick = () => novaZmluva('kratkodoba');
  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filterPrenajmov = b.dataset.filter; zobraz(); }; });
  const h = $('#hladat-p');
  h.oninput = () => { clearTimeout(h._t); h._t = setTimeout(async () => { await stranky.prenajmy(); const n = $('#hladat-p'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  pripojAkciePrenajmu(vsetky);
};

function akciePrenajmu(r) {
  const b = [];
  if (r.stav === 'rezervacia') b.push(`<button class="male" data-stav="aktivny" data-id="${r.id}">Odovzdať auto</button>`);
  if (r.stav === 'aktivny') b.push(`<button class="male ${r.po_termine ? 'hlavne' : ''}" data-vratit="${r.id}">Vrátenie auta</button>`);
  if (r.stav === 'aktivny') b.push(`<button class="male" data-predlzit="${r.id}">Predĺžiť</button>`);
  if (r.stav === 'ukonceny' && !r.faktura_id) b.push(`<button class="male hlavne" data-fakturovat="${r.id}">Vystaviť faktúru</button>`);
  if (!r.faktura_id && r.stav !== 'zruseny') b.push(`<button class="male" data-upravit="${r.id}">Upraviť</button>`);
  if (r.stav === 'rezervacia') b.push(`<button class="male nebezpecne" data-stav="zruseny" data-id="${r.id}">Zrušiť</button>`);
  return b.join(' ');
}

function pripojAkciePrenajmu(vsetky) {
  obsah.querySelectorAll('[data-stav]').forEach((b) => {
    b.onclick = async () => {
      const stav = b.dataset.stav;
      if (stav === 'zruseny' && !(await potvrd('Zrušiť prenájom', 'Naozaj chcete prenájom zrušiť? Auto sa v danom termíne uvoľní.', 'Zrušiť prenájom', 'nebezpecne'))) return;
      const texty = { aktivny: 'Auto bolo odovzdané zákazníkovi.', zruseny: 'Prenájom bol zrušený.' };
      akcia(() => api(`/prenajmy/${b.dataset.id}/stav`, { method: 'POST', body: { stav } }), texty[stav]);
    };
  });
  obsah.querySelectorAll('[data-fakturovat]').forEach((b) => { b.onclick = () => vystavFakturu(b.dataset.fakturovat); });
  const najdi = (id) => vsetky.find((r) => String(r.id) === id);
  obsah.querySelectorAll('[data-vratit]').forEach((b) => { b.onclick = () => vratenieAuta(najdi(b.dataset.vratit)); });
  obsah.querySelectorAll('[data-predlzit]').forEach((b) => { b.onclick = () => predlzeniePrenajmu(najdi(b.dataset.predlzit)); });
  obsah.querySelectorAll('[data-upravit]').forEach((b) => {
    b.onclick = () => novyPrenajom(vsetky.find((r) => String(r.id) === b.dataset.upravit));
  });
}

async function vystavFakturu(prenajomId) {
  if (!localStorage.getItem('pouzivatel')) return hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
  try {
    const nahlad = await api(`/prenajmy/${prenajomId}/nahlad`);
    const f = nahlad.faktura;
    nahlad.faktura.vystavil = menoPouzivatela();
    const p = okno({
      nadpis: 'Vystaviť faktúru – náhľad',
      telo: `
        ${upozornenieZakazu(nahlad.odberatel)}
        ${nahlad.upozornenia.length ? `<div class="chyba-box">${nahlad.upozornenia.map(esc).join('<br>')}</div>` : ''}
        <div class="mriezka" style="grid-template-columns: 1fr 300px; align-items:start">
          <div class="inv-paper"><div class="nahlad-mini">${window.vykresliFakturu(nahlad, { navrh: true })}</div></div>
          <div>
            <table class="kluc-hodnota">
              <tr><td>Odberateľ</td><td><b>${esc(nahlad.odberatel.nazov)}</b></td></tr>
              <tr><td>Vystavenie</td><td><b>${datum(f.datum_vystavenia)}</b><div class="tlmene">vždy dnešný deň</div></td></tr>
              <tr><td>Dodanie</td><td><b>${datum(f.datum_dodania)}</b><div class="tlmene">deň vrátenia auta</div></td></tr>
              <tr><td>Splatnosť</td><td>${datum(f.datum_splatnosti)}<div class="tlmene">iba údaj do POHODY</div></td></tr>
              <tr><td>Základ</td><td>${eur(f.zaklad)}</td></tr>
              <tr><td>DPH ${esc(f.dph_sadzba)} %</td><td>${eur(f.dph)}</td></tr>
              <tr><td>Spolu</td><td><b>${eur(f.spolu)}</b></td></tr>
              <tr><td>Vystavuje</td><td>${esc(menoPouzivatela())}</td></tr>
            </table>
            <p class="tlmene">Faktúra dostane číslo z číselného radu Autoleas (rovnaké ako v POHODE), variabilný symbol sú číslice z čísla. Vystavenú faktúru už nie je možné upravovať ani stornovať. Opravy sa robia dobropisom.</p>
            <label class="zaskrtnutie"><input type="checkbox" id="vf-kontrola"> Faktúru som skontroloval(a) v náhľade</label>
            <p class="tlmene">Zaškrtnutie je potrebné iba pre <b>Vystaviť a stiahnuť XML</b>. Bez neho faktúru skontrolujete neskôr v Náhľade faktúr.</p>
          </div>
        </div>`,
      tlacidla: [{ text: 'Späť' }, {
        text: 'Vystaviť faktúru',
        akcia: async (ctx) => {
          const nova = await api(`/prenajmy/${prenajomId}/faktura`, { method: 'POST' });
          ctx.zavri(true);
          hlasenie(`Faktúra ${nova.cislo} bola vystavená (${eur(nova.spolu)}). Pred exportom do POHODY ju skontrolujte v Náhľade faktúr.`, 'ok');
          zobraz();
        },
      }, {
        text: 'Vystaviť a stiahnuť XML', trieda: 'hlavne',
        akcia: async (ctx) => {
          if (!$('#vf-kontrola', ctx.el).checked) throw new Error('Pred stiahnutím XML skontrolujte faktúru v náhľade vľavo a zaškrtnite „Faktúru som skontroloval(a)“.');
          const nova = await api(`/prenajmy/${prenajomId}/faktura`, { method: 'POST' });
          ctx.zavri(true);
          try { await api(`/faktury/${nova.id}/kontrola`, { method: 'POST', body: { skontrolovana: true } }); } catch (e) { hlasenie(e.message, 'chyba'); }
          await exportujAStiahni([nova.id], `Faktúra ${nova.cislo} bola vystavená (${eur(nova.spolu)}).`);
        },
      }],
    });
    [...document.querySelectorAll('.prekrytie')].pop().querySelector('.okno').classList.add('siroke');
    return p;
  } catch (e) {
    hlasenie(e.message, 'chyba');
  }
}

// Rýchly export: vybrané (práve vystavené) doklady hneď uloží do XML pre POHODU.
// Ide cez rovnaký export ako stránka Export do POHODY: rovnaké kontroly, zápis do histórie exportov.
async function exportujAStiahni(ids, uvod = '') {
  try {
    const r = await api('/pohoda/export', { method: 'POST', body: { faktury: ids } });
    stiahniSubor(r.nazov_suboru, r.xml);
    const dobropis = r.dobropisy > 0;
    hlasenie(`${uvod} Stiahnutý súbor ${r.nazov_suboru} (${r.pocet} ${r.pocet === 1 ? 'doklad' : 'dokladov'}). Teraz ho naimportujte do POHODY.${dobropis ? ' Nezabudnite v POHODE vyriešiť dobropisy (započítať alebo nechať na úhradu).' : ''}`.trim(), 'ok');
  } catch (e) {
    hlasenie(`${uvod} XML sa nepodarilo vytvoriť: ${e.message} Doklad nájdete v Exporte do POHODY.`.trim(), 'chyba');
  }
  vybraneNaExport = null;
  zobraz();
}

// Cena prenájmu slovne (za deň alebo dohodnutá suma)
const cenaPrenajmuText = (r) => r.cena_typ === 'spolu'
  ? `dohodnutá suma ${eur(r.suma_spolu)} bez DPH (≈ ${eur(r.denna_sadzba)}/deň)` : `${eur(r.denna_sadzba)}/deň bez DPH`;
// Pole „cena za dni navyše“ pri prenájme za dohodnutú sumu (predvyplnené: suma / dni × dni navyše) – PREDPOKLAD
const poleCenyNavyse = () => `<div class="pole" id="pole-navyse"><label>Cena za dni navyše bez DPH (€) * <span class="tlmene" id="navyse-dni"></span></label>
  <input type="text" inputmode="decimal" name="cena_navyse"><div class="tlmene">Prenájom je za dohodnutú sumu. Predvyplnené je pomerne (suma / dni), cenu môžete prepísať podľa dohody.</div></div>`;
function pripojCenuNavyse(el, r, dniNavyse) {
  const pole = $('#pole-navyse', el); if (!pole) return;
  const vstup = $('[name=cena_navyse]', el);
  vstup.oninput = () => { vstup.dataset.zmenene = '1'; };
  pole.hidden = !(dniNavyse > 0);
  $('#navyse-dni', el).textContent = dniNavyse > 0 ? `(${dniText(dniNavyse)})` : '';
  if (!vstup.dataset.zmenene) vstup.value = dniNavyse > 0 ? (Math.round(Number(r.suma_spolu) / rozdielDni(r.datum_od, r.datum_do) * dniNavyse * 100) / 100).toFixed(2) : '';
}
const cenaNavyseZ = (el) => { const v = $('[name=cena_navyse]', el); return v && !$('#pole-navyse', el).hidden ? String(v.value).replace(/\s/g, '').replace(',', '.') : ''; };

async function vratenieAuta(r) {
  if (!r) return;
  if (!localStorage.getItem('pouzivatel')) return hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
  const predvolene = dnes(); // auto sa zvyčajne zapisuje v deň, keď prišlo
  const telo = `
    <p><b>${esc(r.znacka)} ${esc(r.model)}</b> ${esc(r.ecv || '')} · ${esc(r.odberatel)}<br>
      <span class="tlmene">Prevzaté ${datum(r.datum_od)}, plánované vrátenie ${datum(r.datum_do)}, ${cenaPrenajmuText(r)}</span></p>
    <div class="pole"><label>Skutočný deň vrátenia</label><input type="date" name="datum" value="${predvolene}" max="${dnes()}" min="${pridajDni(r.datum_od, 1)}"></div>
    ${r.cena_typ === 'spolu' ? poleCenyNavyse() : ''}
    <div class="suhrn" id="vr-info"></div>
    <p class="tlmene">Fakturuje sa podľa skutočného dňa vrátenia. Faktúra sa dá vystaviť až po zapísaní vrátenia.</p>`;
  const p = okno({
    nadpis: 'Vrátenie auta', telo,
    tlacidla: [{ text: 'Späť' }, {
      text: 'Zapísať vrátenie', trieda: 'hlavne',
      akcia: async (ctx) => {
        const { datum: d } = formData(ctx.el);
        await api(`/prenajmy/${r.id}/vratenie`, { method: 'POST', body: { datum: d, cena_navyse: cenaNavyseZ(ctx.el) } });
        ctx.zavri(true);
        hlasenie('Vrátenie auta je zapísané. Prenájom je pripravený na fakturáciu.', 'ok');
        zobraz();
      },
    }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const vstup = $('[name=datum]', el);
  const info = () => {
    const d = vstup.value;
    if (!d) { $('#vr-info', el).innerHTML = 'Zadajte deň vrátenia.'; return; }
    const dni = rozdielDni(r.datum_od, d);
    const rozdiel = rozdielDni(r.datum_do, d);
    const fix = r.cena_typ === 'spolu';
    pripojCenuNavyse(el, r, rozdiel);
    const navyse = fix ? Number(cenaNavyseZ(el) || 0) : rozdiel * Number(r.denna_sadzba);
    const spolu = fix ? `Spolu <b>${dniText(dni)}</b> za <b>${eur(Number(r.suma_spolu) + (rozdiel > 0 ? navyse : 0))}</b> bez DPH.`
      : `Spolu <b>${dniText(dni)}</b> × ${eur(r.denna_sadzba)} = <b>${eur(dni * Number(r.denna_sadzba))}</b> bez DPH.`;
    let text = rozdiel === 0 ? 'Vrátené v plánovaný deň.'
      : rozdiel > 0 ? `<b style="color:var(--cervena)">Vrátené o ${dniText(rozdiel)} neskôr</b> ako bolo dohodnuté, doúčtuje sa ${eur(navyse)} bez DPH.`
        : `Vrátené o ${dniText(-rozdiel)} skôr ako bolo dohodnuté.${fix ? ' Dohodnutá suma sa nemení.' : ''}`;
    if (r.faktura_id && rozdiel > 0) text += ' Prenájom už je vyfakturovaný, na dni navyše sa vytvorí nadväzujúci prenájom na samostatnú faktúru.';
    $('#vr-info', el).innerHTML = `${text}<br>${r.faktura_id ? '' : spolu}`;
  };
  vstup.oninput = info; el.addEventListener('input', (e) => { if (e.target.name === 'cena_navyse') info(); }); info();
  return p;
}

async function predlzeniePrenajmu(r) {
  if (!r) return;
  if (!localStorage.getItem('pouzivatel')) return hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
  const odDna = r.datum_do < dnes() ? dnes() : r.datum_do;
  const telo = `
    <p><b>${esc(r.znacka)} ${esc(r.model)}</b> ${esc(r.ecv || '')} · ${esc(r.odberatel)}<br>
      <span class="tlmene">Teraz do ${datum(r.datum_do)}, ${cenaPrenajmuText(r)}</span></p>
    <div class="riadok">
      <div class="pole"><label>Nový deň vrátenia</label><input type="date" name="datum" value="${pridajDni(odDna, 10)}" min="${pridajDni(r.datum_do, 1)}"></div>
      <div class="pole"><label>Poznámka (nepovinné)</label><input name="poznamka" placeholder="napr. klient volal 14.12."></div>
    </div>
    ${r.cena_typ === 'spolu' ? poleCenyNavyse() : ''}
    <div class="suhrn" id="pr-info"></div>
    <p class="tlmene">${r.cena_typ === 'spolu' ? 'Cena za dni navyše sa pripočíta k dohodnutej sume.' : 'Auto ostáva u klienta za rovnakú dennú sadzbu.'} Systém skontroluje, či auto v predĺženom termíne nemá inú rezerváciu.
      ${r.faktura_id ? 'Tento prenájom už je vyfakturovaný, preto sa dni navyše zapíšu ako nový nadväzujúci prenájom a vyfakturujú sa samostatne.' : 'Fakturuje sa až po vrátení auta, celý prenájom naraz.'}</p>`;
  const p = okno({
    nadpis: 'Predĺžiť prenájom', telo,
    tlacidla: [{ text: 'Späť' }, {
      text: 'Predĺžiť', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        d.cena_navyse = cenaNavyseZ(ctx.el);
        await api(`/prenajmy/${r.id}/predlzenie`, { method: 'POST', body: d });
        ctx.zavri(true);
        hlasenie(`Prenájom je predĺžený do ${datum(d.datum)}.`, 'ok');
        zobraz();
      },
    }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const vstup = $('[name=datum]', el);
  const info = () => {
    const d = vstup.value;
    const n = d ? rozdielDni(r.datum_do, d) : 0;
    pripojCenuNavyse(el, r, n);
    $('#pr-info', el).innerHTML = n <= 0 ? 'Nový deň vrátenia musí byť neskôr ako pôvodný.'
      : r.cena_typ === 'spolu' ? `Predĺženie o <b>${dniText(n)}</b> za <b>${eur(Number(cenaNavyseZ(el) || 0))}</b> bez DPH navyše.`
      : `Predĺženie o <b>${dniText(n)}</b> × ${eur(r.denna_sadzba)} = <b>${eur(n * Number(r.denna_sadzba))}</b> bez DPH navyše.`;
  };
  vstup.oninput = info; el.addEventListener('input', (e) => { if (e.target.name === 'cena_navyse') info(); }); info();
  return p;
}

// Výber odberateľa s možnosťou založiť nového priamo z formulára (zmluva aj krátkodobý prenájom)
function moznostiOdberatelov(odberatelia, zvoleny = '') {
  return `<option value="">— vyberte odberateľa —</option>
    <option value="__osoba">➕ Nový odberateľ – fyzická osoba (vyplním ručne)</option>
    <option value="__firma">➕ Nový odberateľ – firma / živnostník (podľa IČO)</option>
    <option value="__zahr">➕ Nový odberateľ – zahraničná firma</option>
    <optgroup label="Existujúci odberatelia">${odberatelia.map((o) => `<option value="${o.id}" ${String(o.id) === String(zvoleny ?? '') ? 'selected' : ''}>${esc(o.nazov)}${o.ico ? ` · IČO ${esc(o.ico)}` : ''}</option>`).join('')}</optgroup>`;
}
// Po výbere „➕ Nový odberateľ…“ otvorí formulár; vráti aktuálny zoznam odberateľov a nového odberateľa
async function novyOdberatelZVyberu(sel, odberatelia) {
  const v = sel.value;
  sel.value = '';
  const novy = await formOdberatel(v === '__osoba' ? { typ: 'osoba' } : v === '__zahr' ? { typ: 'firma', krajina: '' } : { typ: 'firma' }, { vnorene: true });
  if (novy && novy.id) {
    try { odberatelia = await api('/odberatelia'); } catch { odberatelia = [...odberatelia, novy]; }
    sel.innerHTML = moznostiOdberatelov(odberatelia, novy.id);
  }
  return odberatelia;
}
const MOZNOST_NOVE_AUTO = '<option value="__nove">➕ Pridať nové auto (značka, model, VIN, EČV)</option>';

async function novyPrenajom(existujuci) {
  let odberatelia, auta, sadzbaDph = 23;
  try { [odberatelia, auta] = await Promise.all([api('/odberatelia'), api('/auta')]); } catch (e) { return hlasenie(e.message, 'chyba'); }
  try { const n = await api('/nastavenia'); sadzbaDph = Number(n.dph_sadzba || 23); predvolenaSplatnost = Number(n.splatnost_dni || 14); } catch { /* predvolená sadzba */ }
  const e = existujuci || { datum_od: dnes(), datum_do: pridajDni(dnes(), 3) };
  const spoluE = e.cena_typ === 'spolu';
  const telo = `
    <div class="pole"><label>Odberateľ *</label><select name="odberatel_id">${moznostiOdberatelov(odberatelia, e.odberatel_id)}</select></div>
    <div class="riadok">
      <div class="pole"><label>Prevzatie auta</label><input type="date" name="datum_od" value="${e.datum_od}"></div>
      <div class="pole"><label>Vrátenie auta</label><input type="date" name="datum_do" value="${e.datum_do}"></div>
    </div>
    <div class="pole"><label>Auto <span class="tlmene" id="volne-info"></span></label><select name="auto_id"></select></div>
    <div class="pole"><label>Cena *</label>
      <div class="zm-ceny-prepinac"><label><input type="radio" name="cena_typ" value="den" ${spoluE ? '' : 'checked'}> za deň</label>
        <label><input type="radio" name="cena_typ" value="spolu" ${spoluE ? 'checked' : ''}> celková dohodnutá suma za celý prenájom</label></div>
      <div class="riadok"><div class="zm-cena"><input type="text" inputmode="decimal" id="pr-cena" value="${spoluE ? e.suma_spolu ?? '' : e.denna_sadzba ?? ''}" placeholder="suma v €"><div class="zm-prepocet tlmene" id="pr-prepocet"></div></div>
        <div class="zm-ceny-prepinac"><label><input type="radio" name="pr-dph" value="bez" checked> bez DPH</label><label><input type="radio" name="pr-dph" value="s"> s DPH (${sadzbaDph} %)</label></div></div></div>
    <div class="pole"><label>Poznámka</label><input name="poznamka" value="${esc(e.poznamka || '')}"></div>
    <div class="riadok">${poleRezimuDph(e.rezim_dph || 'standard')}${poleSplatnosti(e.splatnost_dni)}</div>
    <div class="suhrn" id="suhrn"></div>`;

  const ulozit = async (ctx) => {
    const d = formData(ctx.el);
    delete d['pr-dph'];
    d.cena_typ = $('[name=cena_typ]:checked', ctx.el).value;
    const c = cenaBezDph();
    if (!c) throw new Error(d.cena_typ === 'spolu' ? 'Zadajte dohodnutú celkovú sumu prenájmu.' : 'Zadajte dennú sadzbu prenájmu.');
    if (d.cena_typ === 'spolu') d.suma_spolu = c.zaklad; else d.denna_sadzba = c.zaklad;
    if (existujuci) await api(`/prenajmy/${existujuci.id}`, { method: 'PUT', body: d });
    else await api('/prenajmy', { method: 'POST', body: d });
    ctx.zavri(true);
    hlasenie(existujuci ? 'Krátkodobý prenájom bol upravený.' : 'Krátkodobý prenájom bol uložený.', 'ok');
    zobraz();
  };
  const promise = okno({
    nadpis: existujuci ? 'Upraviť krátkodobý prenájom' : 'Nový krátkodobý prenájom', telo,
    tlacidla: [{ text: 'Zrušiť' }, { text: 'Uložiť prenájom', trieda: 'hlavne', akcia: ulozit }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const sel = $('[name=auto_id]', el), od = $('[name=datum_od]', el), doo = $('[name=datum_do]', el), sadzba = $('#pr-cena', el);
  let volne = [];
  // zadaná cena prepočítaná na základ bez DPH (pri cene s DPH tak, aby na faktúre vyšla presne zadaná suma)
  function cenaBezDph() {
    const v = Number(String(sadzba.value).replace(/\s/g, '').replace(',', '.'));
    if (!(v > 0)) return null;
    const sDph = $('[name=pr-dph]:checked', el).value === 's' && $('[name=rezim_dph]', el).value === 'standard';
    return sDph ? { ...zakladZoSumySDph(v, sadzbaDph), sDph: true, zadane: v } : { zaklad: Math.round(v * 100) / 100, presne: true, sDph: false };
  }

  const odbSel = $('[name=odberatel_id]', el);
  const prepocitaj = () => {
    const dni = od.value && doo.value ? rozdielDni(od.value, doo.value) : 0;
    obnovRezimDph(el, odberatelia.find((o) => String(o.id) === odbSel.value), dni);
    const bezDph = $('[name=rezim_dph]', el).value !== 'standard';
    el.querySelectorAll('[name=pr-dph]').forEach((r) => { r.disabled = bezDph; if (bezDph && r.value === 'bez') r.checked = true; });
    const spolu = $('[name=cena_typ]:checked', el).value === 'spolu';
    const c = cenaBezDph();
    $('#pr-prepocet', el).textContent = !c ? '' : c.sDph ? `= základ ${eur(c.zaklad)} bez DPH${c.presne ? '' : ' (o 1 cent iná suma s DPH)'}` : bezDph ? 'faktúra bez DPH' : `= ${eur(c.zaklad + dphZoZakladu(c.zaklad, sadzbaDph))} s DPH`;
    const celkom = c ? (spolu ? c.zaklad : Math.round(dni * c.zaklad * 100) / 100) : 0;
    const sDphText = bezDph ? ' (bez DPH)' : ` bez DPH, s DPH ${eur(celkom + dphZoZakladu(celkom, sadzbaDph))}`;
    $('#suhrn', el).innerHTML = dni <= 0 ? '<span style="color:var(--cervena)">Dátum vrátenia musí byť neskôr ako dátum prevzatia.</span>'
      : !c ? `<b>${dniText(dni)}</b>. Zadajte ${spolu ? 'dohodnutú celkovú sumu' : 'dennú sadzbu'} pre tento prenájom.`
      : spolu ? `<b>${dniText(dni)}</b> za dohodnutú sumu <b>${eur(celkom)}</b>${sDphText} <span class="tlmene">(vychádza ${eur(celkom / dni)} za deň)</span>`
      : `<b>${dniText(dni)}</b> × ${eur(c.zaklad)} = <b>${eur(celkom)}</b>${sDphText}`;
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
    sel.innerHTML = '<option value="">— vyberte auto —</option>' + MOZNOST_NOVE_AUTO + volne.map((a) =>
      `<option value="${a.id}" ${String(a.id) === povodne ? 'selected' : ''}>${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv || 'bez EČV')} · VIN …${esc(a.vin.slice(-6))}</option>`).join('');
    prepocitaj();
  };
  sel.onchange = async () => {
    if (sel.value === '__nove') {
      sel.value = '';
      const auto = await formAuto({}, { vnorene: true });
      if (auto && auto.id) { auta = await api('/auta').catch(() => [...auta, auto]); await nacitajVolne(); sel.value = String(auto.id); }
    }
    prepocitaj();
  };
  od.onchange = () => { if (doo.value <= od.value) doo.value = pridajDni(od.value, 1); nacitajVolne(); };
  doo.onchange = nacitajVolne;
  sadzba.oninput = prepocitaj;
  el.querySelectorAll('[name=cena_typ], [name=pr-dph]').forEach((r) => { r.onchange = prepocitaj; });
  odbSel.addEventListener('change', async () => {
    if (odbSel.value.startsWith('__')) odberatelia = await novyOdberatelZVyberu(odbSel, odberatelia);
    prepocitaj();
  });
  $('[name=rezim_dph]', el).addEventListener('change', prepocitaj);
  nacitajVolne();
  return promise;
}

// ---------- Faktúry ----------
// Zoznam faktúr: vyhľadávanie, filtre, zoradenie a zoskupenie (verzia 27, v štýle Histórie zmien)
const filterF = { q: '', stav: '', typ: '', odberatel: '', vystavene: '', obdobie: '', zoradit: 'datum_desc', zoskupit: '' };
const mesiacFaktury = (f) => (f.obdobie || f.datum_dodania || '').slice(0, 7); // za aký mesiac (pri prenájme mesiac dodania)
const STAVY_FAKTUR = {
  naexport: ['Na export do POHODY', (f) => f.stav === 'vystavena' && !f.pohoda_davka && !f.prepadnuta],
  nekontrolovane: ['Čaká na kontrolu', (f) => f.stav === 'vystavena' && !f.pohoda_davka && !f.skontrolovana_kedy && !f.prepadnuta],
  vpohode: ['V POHODE', (f) => f.stav === 'vystavena' && f.pohoda_davka],
  neodoslane: ['Neodoslané včas', (f) => f.stav === 'vystavena' && f.prepadnuta],
  nahradene: ['Nahradené', (f) => f.stav === 'nahradena'],
};
const ZORADENIE_FAKTUR = {
  datum_desc: ['najnovšie vystavené', (a, b) => porovnaj(b.datum_vystavenia, a.datum_vystavenia) || porovnaj(b.cislo, a.cislo)],
  datum_asc: ['najstaršie vystavené', (a, b) => porovnaj(a.datum_vystavenia, b.datum_vystavenia) || porovnaj(a.cislo, b.cislo)],
  cislo_desc: ['číslo zostupne', (a, b) => porovnaj(b.cislo, a.cislo)],
  cislo_asc: ['číslo vzostupne', (a, b) => porovnaj(a.cislo, b.cislo)],
  suma_desc: ['suma od najvyššej', (a, b) => Number(b.spolu) - Number(a.spolu)],
  suma_asc: ['suma od najnižšej', (a, b) => Number(a.spolu) - Number(b.spolu)],
  odb_asc: ['odberateľ A – Z', (a, b) => porovnaj(a.odberatel, b.odberatel) || porovnaj(b.datum_vystavenia, a.datum_vystavenia)],
  odb_desc: ['odberateľ Z – A', (a, b) => porovnaj(b.odberatel, a.odberatel) || porovnaj(b.datum_vystavenia, a.datum_vystavenia)],
  obdobie_desc: ['fakturovaný mesiac (najnovší)', (a, b) => porovnaj(mesiacFaktury(b), mesiacFaktury(a)) || porovnaj(b.cislo, a.cislo)],
};
const ZOSKUPENIE_FAKTUR = {
  '': ['bez zoskupenia', null],
  vystavene: ['mesiac vystavenia', (f) => [f.datum_vystavenia.slice(0, 7), `Vystavené v ${mesiacText(f.datum_vystavenia.slice(0, 7) + '-01')}`]],
  obdobie: ['fakturovaný mesiac', (f) => [mesiacFaktury(f), `Za ${mesiacText(mesiacFaktury(f) + '-01')}`]],
  odberatel: ['odberateľ', (f) => [f.odberatel || '', f.odberatel || '—']],
};
const textHladaniaFaktury = (f) => bezDiakritikyText([f.cislo, f.odberatel, f.ecv, f.vin, f.zmluva_cislo, f.povodna_cislo,
  f.odberatel_udaje && f.odberatel_udaje.ico, f.odberatel_udaje && f.odberatel_udaje.ic_dph, f.spolu].filter(Boolean).join(' '));
stranky.faktury = async () => {
  const vsetky = await api('/faktury');
  const mesiaceZ = (fn) => [...new Set(vsetky.map(fn).filter(Boolean))].sort().reverse();
  const odberatelia = [...new Set(vsetky.map((f) => f.odberatel).filter(Boolean))].sort(porovnaj);
  const moznosti = (zoz, zvolene, text) => zoz.map((x) => `<option value="${esc(x)}" ${x === zvolene ? 'selected' : ''}>${esc(text ? text(x) : x)}</option>`).join('');
  const mText = (x) => mesiacText(x + '-01');
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Faktúry</h1><div class="podnadpis">Faktúry a dobropisy zo zmlúv (mesačné dávky) a z ukončených krátkodobých prenájmov</div></div></div>
    <div class="karta h-filtre">
      <div class="h-riadok">
        <input id="f-q" class="hladat h-hladat" placeholder="Hľadať: číslo faktúry, odberateľ, IČO, EČV, VIN, číslo zmluvy…" value="${esc(filterF.q)}">
        <select id="f-odberatel" title="Odberateľ"><option value="">Všetci odberatelia (${odberatelia.length})</option>${moznosti(odberatelia, filterF.odberatel)}</select>
      </div>
      <div class="h-riadok">
        <span class="h-popis">Stav</span>
        <div class="filtre" id="f-stavy"></div>
      </div>
      <div class="h-riadok">
        <span class="h-popis">Druh</span>
        <div class="filtre" id="f-typy"></div>
      </div>
      <div class="h-riadok">
        <span class="h-popis">Mesiac</span>
        <select id="f-vystavene" title="Kedy bola faktúra vystavená"><option value="">Vystavené kedykoľvek</option>${moznosti(mesiaceZ((f) => f.datum_vystavenia.slice(0, 7)), filterF.vystavene, (x) => 'vystavené v ' + mText(x))}</select>
        <select id="f-obdobie" title="Za aký mesiac je faktúra"><option value="">Za akýkoľvek mesiac</option>${moznosti(mesiaceZ(mesiacFaktury), filterF.obdobie, (x) => 'za ' + mText(x))}</select>
        <span class="spacer" style="flex:1"></span>
        <label class="zoradenie">Zoradiť: <select id="f-zoradit">${Object.entries(ZORADENIE_FAKTUR).map(([k, [n]]) => `<option value="${k}" ${k === filterF.zoradit ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="zoradenie">Zoskupiť: <select id="f-zoskupit">${Object.entries(ZOSKUPENIE_FAKTUR).map(([k, [n]]) => `<option value="${k}" ${k === filterF.zoskupit ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </div>
    </div>
    <div id="f-aktivne" class="h-aktivne"></div>
    <div class="karta tabulka-obal"><table class="h-tabulka" id="f-tabulka"></table></div>`;

  const vykresli = () => {
    const slova = bezDiakritikyText(filterF.q).split(/\s+/).filter(Boolean);
    const zakladne = vsetky.filter((f) =>
      (!slova.length || (() => { const t = textHladaniaFaktury(f), tk = t.replace(/[\s-]/g, ''); return slova.every((w) => t.includes(w) || tk.includes(w)); })())
      && (!filterF.odberatel || f.odberatel === filterF.odberatel)
      && (!filterF.vystavene || f.datum_vystavenia.startsWith(filterF.vystavene))
      && (!filterF.obdobie || mesiacFaktury(f) === filterF.obdobie));
    // počty pri tlačidlách stavu a druhu rátajú s ostatnými filtrami
    const sTypom = zakladne.filter((f) => !filterF.typ || f.typ === filterF.typ);
    const sStavom = zakladne.filter((f) => !filterF.stav || STAVY_FAKTUR[filterF.stav][1](f));
    $('#f-stavy').innerHTML = `<button data-stav="" class="${filterF.stav ? '' : 'zvoleny'}">Všetky <span class="h-pocet">${sTypom.length}</span></button>`
      + Object.entries(STAVY_FAKTUR).map(([k, [n, fn]]) => `<button data-stav="${k}" class="${k === filterF.stav ? 'zvoleny' : ''}">${n} <span class="h-pocet">${sTypom.filter(fn).length}</span></button>`).join('');
    $('#f-typy').innerHTML = [['', 'Všetky'], ['faktura', 'Faktúry'], ['dobropis', 'Dobropisy']].map(([k, n]) =>
      `<button data-typ="${k}" class="${k === filterF.typ ? 'zvoleny' : ''}">${n} <span class="h-pocet">${sStavom.filter((f) => !k || f.typ === k).length}</span></button>`).join('');
    obsah.querySelectorAll('[data-stav]').forEach((b) => { b.onclick = () => { filterF.stav = b.dataset.stav; vykresli(); }; });
    obsah.querySelectorAll('[data-typ]').forEach((b) => { b.onclick = () => { filterF.typ = b.dataset.typ; vykresli(); }; });

    const riadky = sTypom.filter((f) => !filterF.stav || STAVY_FAKTUR[filterF.stav][1](f)).sort(ZORADENIE_FAKTUR[filterF.zoradit][1]);
    const sucet = (arr) => arr.filter((f) => f.stav === 'vystavena').reduce((x, f) => x + Number(f.spolu), 0);

    // aktívne filtre (dajú sa jednotlivo zrušiť), počet a súčet
    const ak = [];
    if (filterF.q.trim()) ak.push(['q', `Hľadané: „${filterF.q.trim()}“`]);
    if (filterF.odberatel) ak.push(['odberatel', filterF.odberatel]);
    if (filterF.stav) ak.push(['stav', STAVY_FAKTUR[filterF.stav][0]]);
    if (filterF.typ) ak.push(['typ', filterF.typ === 'dobropis' ? 'Dobropisy' : 'Faktúry']);
    if (filterF.vystavene) ak.push(['vystavene', 'Vystavené v ' + mText(filterF.vystavene)]);
    if (filterF.obdobie) ak.push(['obdobie', 'Za ' + mText(filterF.obdobie)]);
    $('#f-aktivne').innerHTML = `<b>${riadky.length}</b> ${riadky.length === 1 ? 'doklad' : riadky.length >= 2 && riadky.length <= 4 ? 'doklady' : 'dokladov'} · spolu <b>${eur(sucet(riadky))}</b> s DPH`
      + (ak.length ? ' · ' + ak.map(([k, t]) => `<span class="h-cip">${esc(t)} <button data-zrus="${k}" title="Zrušiť filter">✕</button></span>`).join('') + ' <a href="#faktury" id="f-zrus">Zrušiť všetky filtre</a>' : '');
    obsah.querySelectorAll('[data-zrus]').forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.zrus; filterF[k] = '';
        const pole = { q: '#f-q', odberatel: '#f-odberatel', vystavene: '#f-vystavene', obdobie: '#f-obdobie' }[k];
        if (pole) $(pole).value = '';
        vykresli();
      };
    });
    const zrus = $('#f-zrus');
    if (zrus) zrus.onclick = (e) => { e.preventDefault(); Object.assign(filterF, { q: '', stav: '', typ: '', odberatel: '', vystavene: '', obdobie: '' }); zobraz(); };

    const riadok = (f) => `<tr style="${f.stav !== 'vystavena' ? 'opacity:.6' : ''}">
        <td><a href="#nahlad" data-otvor-fakturu="${f.id}" title="Zobraziť náhľad"><b>${esc(f.cislo)}</b></a>${f.typ === 'dobropis' ? `<div>${stitok(['Dobropis', 's-cerveny'])}${f.povodna_cislo ? `<span class="tlmene"> k ${esc(f.povodna_cislo)}</span>` : ''}</div>` : ''}${f.efaktura ? '<div><span class="stitok s-modry">e-faktúra</span></div>' : ''}</td>
        <td>${esc(f.odberatel)}</td><td>${f.zmluva_cislo ? `<span class="nowrap">${esc(f.zmluva_cislo)}</span><div class="tlmene orez" title="${esc(f.ecv || '')}">${esc(f.ecv || '')}</div>` : `Prenájom<div class="tlmene nowrap">${esc(f.ecv || '')}</div>`}</td>
        <td class="nowrap">${mesiacFaktury(f) ? mesiacKratko(mesiacFaktury(f) + '-01') : '—'}</td>
        <td class="nowrap">${datum(f.datum_vystavenia)}<div class="tlmene orez" title="Vystavil: ${esc(f.vystavil || '')}">${esc(f.vystavil || '')}</div></td>
        <td class="cislo"><b>${eur(f.spolu)}</b><div class="tlmene">základ ${eur(f.zaklad)}</div></td>
        <td><div class="stitky">${stavFaktury(f)}${f.pohoda_davka ? `<span class="tlmene nowrap">export ${datum(f.pohoda_export_kedy)}</span>` : ''}</div></td>
        <td class="akcie">
          <a class="tlacidlo male" style="padding:5px 10px;font-size:13px;border-radius:8px" href="#nahlad" data-nahlad="${f.id}">Náhľad</a>
        </td></tr>`;
    let telo;
    const skup = ZOSKUPENIE_FAKTUR[filterF.zoskupit][1];
    if (!riadky.length) telo = '<tr><td colspan="8" class="prazdne">Pre zvolené filtre nie sú žiadne faktúry.</td></tr>';
    else if (!skup) telo = riadky.map(riadok).join('');
    else {
      const skupiny = new Map();
      for (const f of riadky) { const [k, n] = skup(f); if (!skupiny.has(k)) skupiny.set(k, { n, r: [] }); skupiny.get(k).r.push(f); }
      telo = [...skupiny.values()].map((g) => `<tr class="h-den"><td colspan="5">${esc(g.n)} <span class="tlmene" style="font-weight:400">· ${g.r.length} ${g.r.length === 1 ? 'doklad' : g.r.length < 5 ? 'doklady' : 'dokladov'}</span></td><td class="cislo">${eur(sucet(g.r))}</td><td colspan="2"></td></tr>${g.r.map(riadok).join('')}`).join('');
    }
    $('#f-tabulka').innerHTML = `<thead><tr><th>Číslo</th><th>Odberateľ</th><th>Zmluva / auto</th><th>Za mesiac</th><th>Vystavená</th><th class="cislo">Spolu s DPH</th><th>Stav</th><th></th></tr></thead>
      <tbody>${telo}</tbody>
      ${riadky.length ? `<tfoot><tr><td colspan="5" class="tlmene">Spolu</td><td class="cislo"><b>${eur(sucet(riadky))}</b></td><td colspan="2"></td></tr></tfoot>` : ''}`;
    pripojAkcieFaktur();
  };
  let cas;
  $('#f-q').oninput = (e) => { clearTimeout(cas); cas = setTimeout(() => { filterF.q = e.target.value; vykresli(); }, 200); };
  $('#f-odberatel').onchange = (e) => { filterF.odberatel = e.target.value; vykresli(); };
  $('#f-vystavene').onchange = (e) => { filterF.vystavene = e.target.value; vykresli(); };
  $('#f-obdobie').onchange = (e) => { filterF.obdobie = e.target.value; vykresli(); };
  $('#f-zoradit').onchange = (e) => { filterF.zoradit = e.target.value; vykresli(); };
  $('#f-zoskupit').onchange = (e) => { filterF.zoskupit = e.target.value; vykresli(); };
  vykresli();
};
function pripojAkcieFaktur() {
  obsah.querySelectorAll('[data-nahlad]').forEach((a) => { a.onclick = () => { nahladId = a.dataset.nahlad; nahladFilter = 'vsetky'; }; });
}

// ---------- Odberatelia ----------
// Štítok pri odberateľovi, ktorému sa e-faktúra neposiela alebo ju treba preveriť (§ 85o ods. 2 zákona o DPH). Nič neblokuje.
function stitokZakazu(o, blok = true) {
  const z = window.efakturaZakaz && window.efakturaZakaz(o);
  if (!z) return '';
  return `<span class="stitok ${z.zakaz ? 's-cerveny' : 's-oranzovy'}" title="${esc(z.text)}">${z.zakaz ? 'Neposielať e-faktúru' : 'E-faktúru preveriť'}</span>${blok ? '<br>' : ' '}`;
}
// Výrazné upozornenie (dávka, náhľad, vystavenie faktúry)
function upozornenieZakazu(o) {
  const z = window.efakturaZakaz && window.efakturaZakaz(o);
  if (!z) return '';
  return z.zakaz ? `<div class="zakaz-efaktury"><b>Pozor: tomuto odberateľovi sa e-faktúra NEPOSIELA.</b> ${esc(z.text)}</div>`
    : `<div class="preverit-efakturu">${esc(z.text)}</div>`;
}
stranky.odberatelia = async () => {
  const zoznam = zorad(await api('/odberatelia'), 'odberatelia', ZORADENIE_ODBERATELOV);
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Odberatelia</h1><div class="podnadpis">Firmy, živnostníci a fyzické osoby, ktorým prenajímame autá</div></div>
      <div><button class="hlavne" id="nova-osoba">+ Fyzická osoba</button> <button class="hlavne" id="nova-zahr">+ Zahraničná firma</button> <button class="hlavne" id="novy">+ Firma podľa IČO</button></div></div>
    <div class="filtre"><span class="tlmene">${zoznam.length} odberateľov</span><span class="spacer"></span>${vyberZoradenia('odberatelia', ZORADENIE_ODBERATELOV)}</div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Názov / meno</th><th>IČO / DIČ</th><th>IČ DPH</th><th>Adresa</th><th>E-faktúra</th><th></th></tr></thead>
      <tbody>${zoznam.map((o) => `<tr>
        <td><b>${esc(o.nazov)}</b><div class="tlmene">${o.typ === 'osoba' ? 'Fyzická osoba' : o.krajina !== 'SK' ? `Zahraničná firma (${esc(o.krajina)})` : 'Firma / živnostník'}${o.email ? ' · ' + esc(o.email) : ''}</div></td>
        <td>${o.ico ? esc(o.ico) : '—'}<div class="tlmene">${esc(o.dic || '')}</div></td><td>${esc(o.ic_dph || '—')}${o.ic_dph_overene ? `<div class="tlmene">VIES ${datum(o.ic_dph_overene)}</div>` : ''}</td>
        <td class="nowrap">${esc(o.ulica || '')}<div class="tlmene">${esc(o.psc || '')} ${esc(o.mesto || '')}${o.krajina && o.krajina !== 'SK' ? ', ' + esc(o.krajina) : ''}</div></td>
        <td>${stitokZakazu(o)}${o.typ === 'osoba' ? '<span class="tlmene">netreba (PDF)</span>' : o.krajina !== 'SK' ? '<span class="tlmene">mimo SR</span>' : `${stitok(EFAKTURA[o.efaktura])}${o.peppol_id ? `<div class="tlmene">${esc(o.peppol_id)}</div>` : ''}${o.efaktura_overene ? `<div class="tlmene">overené ${datum(o.efaktura_overene)}</div>` : ''}`}</td>
        <td class="akcie">${o.typ === 'firma' && o.krajina === 'SK' ? `<button class="male" data-overit="${o.id}" title="Overiť, či prijíma e-faktúry (Peppol)">Overiť</button> ` : ''}<button class="male" data-upravit="${o.id}">Upraviť</button> <button class="male" data-historia="${o.id}">História</button> <button class="male nebezpecne" data-zmazat="${o.id}">Zmazať</button></td>
      </tr>`).join('') || '<tr><td colspan="6" class="prazdne">Zatiaľ žiadni odberatelia.</td></tr>'}</tbody>
    </table></div>`;
  $('#novy').onclick = () => formOdberatel({ typ: 'firma' });
  $('#nova-osoba').onclick = () => formOdberatel({ typ: 'osoba' });
  $('#nova-zahr').onclick = () => formOdberatel({ typ: 'firma', krajina: '' });
  obsah.querySelectorAll('[data-upravit]').forEach((b) => { b.onclick = () => formOdberatel(zoznam.find((o) => String(o.id) === b.dataset.upravit)); });
  obsah.querySelectorAll('[data-historia]').forEach((b) => { b.onclick = () => oknoHistorie('odberatelia', b.dataset.historia); });
  obsah.querySelectorAll('[data-overit]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Overujem…';
      try {
        const r = await api(`/odberatelia/${b.dataset.overit}/overit-efakturu`, { method: 'POST' });
        hlasenie(r.efaktura.stav === 'prijima' ? `${r.odberatel.nazov} prijíma e-faktúry (${r.efaktura.peppol_id}).` : `${r.odberatel.nazov} zatiaľ nie je v sieti Peppol.`, 'ok');
        zobraz();
      } catch (e) { hlasenie(e.message, 'chyba'); b.disabled = false; b.textContent = 'Overiť e-faktúru'; }
    };
  });
  obsah.querySelectorAll('[data-zmazat]').forEach((b) => {
    b.onclick = async () => {
      const o = zoznam.find((x) => String(x.id) === b.dataset.zmazat);
      if (await potvrd('Zmazať odberateľa', `Naozaj zmazať odberateľa <b>${esc(o.nazov)}</b>?`, 'Zmazať', 'nebezpecne'))
        akcia(() => api(`/odberatelia/${o.id}`, { method: 'DELETE' }), 'Odberateľ bol zmazaný.');
    };
  });
};

function vysledokRegistra(r) {
  const f = r.firma || {};
  const e = r.efaktura;
  return `<div class="suhrn">
    ${f.zaniknuta ? '<div style="color:var(--cervena);font-weight:600">Pozor: subjekt je v registri vedený ako zaniknutý.</div>' : ''}
    <b>${esc(f.nazov || '')}</b>${f.ico ? ` · IČO ${esc(f.ico)}` : ''}${f.dic ? ` · DIČ ${esc(f.dic)}` : ''}<br>
    ${f.platca_dph === true ? `Platiteľ DPH: <b>${esc(f.ic_dph)}</b> (overené vo VIES)` : f.platca_dph === false ? 'Nie je platiteľ DPH (podľa VIES)' : ''}<br>
    ${e ? `E-faktúra: ${stitok(EFAKTURA[e.stav])} Peppol ID <code>${esc(e.peppol_id)}</code>` : ''}
    <div class="tlmene" style="margin-top:6px">Zdroje: ${esc((r.zdroje || []).join(', ') || '—')}${(r.chyby || []).length ? `<br>${esc(r.chyby.join(' '))}` : ''}</div>
  </div>`;
}

// Našepkávanie adresy: počas písania ulice ponúkne adresy zo Slovenska a po výbere doplní obec a PSČ
function pripojNasepkavanieAdresy(el) {
  const ulica = $('[name=ulica]', el), mesto = $('[name=mesto]', el), psc = $('[name=psc]', el);
  if (!ulica || !mesto || !psc) return;
  const obal = document.createElement('div');
  obal.className = 'nasepkavac';
  ulica.parentNode.insertBefore(obal, ulica);
  obal.appendChild(ulica);
  ulica.setAttribute('autocomplete', 'off');
  ulica.placeholder = 'začnite písať ulicu a číslo, napr. Hlavná 12 Nitra';
  const zoznam = document.createElement('div');
  zoznam.className = 'nasepkavac-zoznam';
  zoznam.hidden = true;
  obal.appendChild(zoznam);
  let casovac = null, poradie = 0, adresy = [], aktivna = -1;
  const zavri = () => { zoznam.hidden = true; aktivna = -1; };
  const vyber = (a) => {
    ulica.value = a.ulica; mesto.value = a.mesto; psc.value = a.psc || '';
    adresy = [];
    zavri();
    [ulica, mesto, psc].forEach((x) => x.dispatchEvent(new Event('change', { bubbles: true })));
  };
  const vykresli = (text) => {
    zoznam.innerHTML = text || adresy.map((a, i) => `<div class="nasepkavac-polozka${i === aktivna ? ' aktivna' : ''}" data-i="${i}">
      <b>${esc(a.ulica)}</b><span class="tlmene">${esc(a.psc)} ${esc(a.mesto)}${a.cast ? ` (${esc(a.cast)})` : ''}</span></div>`).join('')
      + (adresy.length ? '<div class="nasepkavac-zdroj">Adresy: © prispievatelia OpenStreetMap</div>' : '');
    zoznam.hidden = false;
  };
  ulica.addEventListener('input', () => {
    clearTimeout(casovac);
    const q = ulica.value.trim();
    if (q.length < 3) { zavri(); return; }
    casovac = setTimeout(async () => {
      const moje = ++poradie;
      if (!adresy.length) vykresli('<div class="nasepkavac-prazdne">Hľadám adresy…</div>');
      // hľadá sa vždy odznova iba podľa napísaného textu (vyplnená obec ani PSČ vyhľadávanie neobmedzujú)
      const dotaz = q;
      let r;
      try { r = await api(`/adresy?q=${encodeURIComponent(dotaz)}`); } catch { r = { adresy: [], nedostupne: true }; }
      if (moje !== poradie || document.activeElement !== ulica) return;
      adresy = r.adresy || []; aktivna = -1;
      if (adresy.length) vykresli();
      else vykresli(`<div class="nasepkavac-prazdne">${r.nedostupne ? 'Našepkávanie adries je teraz nedostupné, vyplňte adresu ručne.' : 'Adresa sa nenašla. Skúste za ulicu a číslo napísať aj obec, alebo adresu vyplňte ručne.'}</div>`);
    }, 350);
  });
  ulica.addEventListener('keydown', (e) => {
    if (zoznam.hidden || !adresy.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      aktivna = (aktivna + (e.key === 'ArrowDown' ? 1 : -1) + adresy.length) % adresy.length;
      vykresli();
    } else if (e.key === 'Enter' && aktivna >= 0) { e.preventDefault(); vyber(adresy[aktivna]); }
    else if (e.key === 'Escape') { e.stopPropagation(); zavri(); }
  });
  zoznam.addEventListener('mousedown', (e) => {
    const p = e.target.closest('.nasepkavac-polozka');
    if (!p) return;
    e.preventDefault();
    vyber(adresy[Number(p.dataset.i)]);
  });
  ulica.addEventListener('blur', () => setTimeout(zavri, 150));
}

function formOdberatel(o = {}, { vnorene = false } = {}) {
  const typ = o.typ || 'firma';
  // zahraničná firma: krajina iná ako SK (nová zahraničná firma má krajina = '')
  const zahr = typ === 'firma' && o.krajina !== undefined && o.krajina !== null && o.krajina !== 'SK';
  let overenie = null; // výsledok z registra
  let vies = null; // overenie IČ DPH zahraničnej firmy
  const pole = (n, l, typInput = 'text', extra = '') => `<div class="pole"><label>${l}</label><input type="${typInput}" name="${n}" value="${esc(o[n] || '')}" ${extra}></div>`;
  const firma = `
    <div class="pole"><label>IČO * <span class="tlmene">– údaje sa doplnia z verejných registrov</span></label>
      <div style="display:flex;gap:8px"><input name="ico" value="${esc(o.ico || '')}" inputmode="numeric" maxlength="8" placeholder="8 číslic">
      <button type="button" class="hlavne" id="hladat-ico" style="white-space:nowrap">Vyhľadať v registri</button></div></div>
    <div id="vysledok-registra"></div>
    ${pole('nazov', 'Obchodné meno *')}
    <div class="riadok3">${pole('dic', 'DIČ')}${pole('ic_dph', 'IČ DPH')}${pole('peppol_id', 'Peppol ID', 'text', 'placeholder="0245:DIČ"')}</div>
    ${pole('register', 'Zápis v registri')}`;
  const zahranicna = `
    <div class="riadok"><div class="pole"><label>Krajina * <span class="tlmene">(2 písmená, napr. CZ, AT, DE, HU, UA)</span></label><input name="krajina" value="${esc(o.krajina || '')}" maxlength="2" style="text-transform:uppercase"></div>
      <div class="pole"><label>IČ DPH <span class="tlmene">(pri firme z EÚ, napr. CZ12345678)</span></label>
        <div style="display:flex;gap:8px"><input name="ic_dph" value="${esc(o.ic_dph || '')}" style="text-transform:uppercase"><button type="button" id="overit-vies" style="white-space:nowrap">Overiť vo VIES</button></div></div></div>
    <div id="vysledok-vies">${o.ic_dph_overene ? `<div class="tlmene">IČ DPH overené vo VIES ${datum(o.ic_dph_overene)}.</div>` : ''}</div>
    ${pole('nazov', 'Obchodné meno *')}
    ${pole('register', 'Registračné číslo firmy v jej krajine (nepovinné)')}`;
  const osoba = `
    <div class="riadok">${pole('meno', 'Meno *')}${pole('priezvisko', 'Priezvisko *')}</div>`;
  const telo = `
    <input type="hidden" name="typ" value="${typ}">
    ${typ === 'osoba' ? osoba : zahr ? zahranicna : firma}
    ${pole('ulica', 'Ulica a číslo *')}
    <div class="riadok3">${pole('mesto', 'Mesto / obec *')}${pole('psc', zahr ? 'PSČ (nepovinné)' : 'PSČ *')}${zahr ? '' : pole('krajina', 'Krajina', 'text', 'maxlength="2" placeholder="SK"')}</div>
    ${zahr ? '<p class="tlmene">Zahraničnej firme sa krátkodobý nájom (do 30 dní) fakturuje so slovenskou DPH. Bez DPH (prenesenie daňovej povinnosti) sa dá fakturovať až nájom dlhší ako 30 dní a pri firme z EÚ iba s platným IČ DPH overeným vo VIES.</p>' : ''}
    <div class="riadok">${pole('email', 'E-mail', 'email')}${pole('telefon', 'Telefón')}</div>
    ${typ === 'firma' ? `<label class="zaskrtnutie"><input type="checkbox" id="efaktura-preverit" ${o.efaktura_preverit ? 'checked' : ''}> Pri fakturácii upozorniť, že treba preveriť, či sa má poslať e-faktúra</label>
      <p class="tlmene">Slovenskej informačnej službe a Vojenskému spravodajstvu sa e-faktúra neposiela (§ 85o ods. 2 zákona o DPH). Tých aplikácia rozpozná podľa názvu sama, Ministerstvo obrany SR označí na preverenie.</p>` : ''}
    ${typ === 'osoba' ? '<p class="tlmene">Fyzickej osobe (nepodnikateľovi) sa e-faktúra neposiela, faktúra sa jej dáva ako PDF alebo na papieri. Ukladáme iba údaje potrebné na faktúru.</p>' : ''}`;

  const promise = okno({
    nadpis: o.id ? 'Upraviť odberateľa' : typ === 'osoba' ? 'Nová fyzická osoba' : zahr ? 'Nová zahraničná firma' : 'Nová firma / živnostník',
    telo,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        if (!d.krajina) d.krajina = 'SK';
        if (typ === 'osoba' && (!d.meno.trim() || !d.priezvisko.trim())) throw new Error('Vyplňte meno aj priezvisko.');
        if (zahr) {
          d.krajina = (d.krajina || '').trim().toUpperCase();
          if (!/^[A-Z]{2}$/.test(d.krajina) || d.krajina === 'SK') throw new Error('Zadajte krajinu firmy ako 2 písmená (napr. CZ, AT, DE). Slovenskú firmu založte cez „Firma podľa IČO“.');
          if (!d.nazov.trim()) throw new Error('Vyplňte obchodné meno.');
          d.ic_dph = (d.ic_dph || '').replace(/[\s.-]/g, '').toUpperCase();
          d.ic_dph_overene = vies && vies.platne && vies.ic_dph === d.ic_dph ? vies.overene : (d.ic_dph && d.ic_dph === (o.ic_dph || '') ? o.ic_dph_overene || null : null);
        } else if (typ === 'firma' && (!d.ico.trim() || !d.nazov.trim())) throw new Error('Vyplňte IČO a obchodné meno (najjednoduchšie cez Vyhľadať v registri).');
        if (!d.ulica.trim() || !d.mesto.trim() || (!zahr && !d.psc.trim())) throw new Error(zahr ? 'Vyplňte adresu (ulica a mesto).' : 'Vyplňte adresu (ulica, mesto, PSČ).');
        if (overenie && overenie.efaktura) d.efaktura = overenie.efaktura.stav;
        if (typ === 'firma') d.efaktura_preverit = $('#efaktura-preverit', ctx.el).checked;
        d.zdroj_udajov = overenie ? (overenie.zdroje || []).join(', ') : (o.zdroj_udajov || 'ručne');
        const ulozeny = await api(o.id ? `/odberatelia/${o.id}` : '/odberatelia', { method: o.id ? 'PUT' : 'POST', body: d });
        ctx.zavri(ulozeny || true); hlasenie('Odberateľ bol uložený.', 'ok'); if (!vnorene) zobraz();
      },
    }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  if (!zahr) pripojNasepkavanieAdresy(el);
  const btnVies = $('#overit-vies', el);
  if (btnVies) {
    btnVies.onclick = async () => {
      const ic = $('[name=ic_dph]', el).value.replace(/[\s.-]/g, '').toUpperCase();
      btnVies.disabled = true; btnVies.textContent = 'Overujem…';
      try {
        vies = await api(`/vies?ic_dph=${encodeURIComponent(ic)}`);
        const box = $('#vysledok-vies', el);
        if (vies.platne) {
          box.innerHTML = `<div class="vysledok-ok" style="margin-bottom:8px">${stitok(['Platné IČ DPH (VIES)', 's-zeleny'])} ${esc(vies.nazov || '')}${vies.adresa ? `<div class="tlmene">${esc(vies.adresa)}</div>` : ''}</div>`;
          const n = $('[name=nazov]', el); if (n && !n.value && vies.nazov) n.value = vies.nazov;
          const k = $('[name=krajina]', el); if (k && !k.value && vies.krajina) k.value = vies.krajina;
          // adresa z VIES rozdelená na ulicu, mesto a PSČ (doplní sa iba do prázdnych polí, účtovník ju môže upraviť)
          const a = vies.adresa_casti || {};
          const doplnene = ['ulica', 'mesto', 'psc'].filter((pole) => { const i = $(`[name=${pole}]`, el); if (i && !i.value.trim() && a[pole]) { i.value = a[pole]; return true; } return false; });
          if (vies.adresa) box.insertAdjacentHTML('beforeend', `<div class="tlmene" style="margin:-4px 0 8px">${doplnene.length ? 'Adresa z VIES je doplnená nižšie – skontrolujte ju, formát sa v krajinách líši.' : ''}</div>`);
        } else box.innerHTML = `<div class="chyba-box">${esc(vies.chyba || 'IČ DPH nie je platné (VIES). Bez DPH sa takejto firme fakturovať nedá.')}</div>`;
      } catch (e) { $('#vysledok-vies', el).innerHTML = `<div class="chyba-box">${esc(e.message)}</div>`; }
      finally { btnVies.disabled = false; btnVies.textContent = 'Overiť vo VIES'; }
    };
  }
  const btn = $('#hladat-ico', el);
  if (btn) {
    const nastav = (k, v) => { const i = $(`[name=${k}]`, el); if (i && v) i.value = v; };
    const hladaj = async () => {
      const ico = $('[name=ico]', el).value.replace(/\s/g, '');
      btn.disabled = true; btn.textContent = 'Hľadám…';
      try {
        const r = await api(`/register?q=${encodeURIComponent(ico)}`);
        if (!r.najdene) { $('#vysledok-registra', el).innerHTML = `<div class="chyba-box">${esc(r.sprava || 'Nenašlo sa.')}</div>`; return; }
        overenie = r;
        const f = r.firma;
        ['nazov', 'dic', 'ic_dph', 'ulica', 'mesto', 'psc', 'register'].forEach((k) => nastav(k, f[k]));
        if (r.efaktura) nastav('peppol_id', r.efaktura.peppol_id);
        nastav('krajina', 'SK');
        $('#vysledok-registra', el).innerHTML = vysledokRegistra(r) +
          (r.existujuci && String(r.existujuci.id) !== String(o.id) ? `<div class="chyba-box" style="margin-top:8px">Tento odberateľ už v evidencii je: ${esc(r.existujuci.nazov)}.</div>` : '');
      } catch (e) {
        $('#vysledok-registra', el).innerHTML = `<div class="chyba-box">${esc(e.message)}</div>`;
      } finally { btn.disabled = false; btn.textContent = 'Vyhľadať v registri'; }
    };
    btn.onclick = hladaj;
    $('[name=ico]', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hladaj(); } });
    if (o.prednastavene) hladaj();
  }
  return promise;
}

// ---------- E-faktúra (overenie IČO) ----------
stranky.efaktura = async () => {
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Overenie e-faktúry</h1><div class="podnadpis">Zistí, či firma prijíma e-faktúry cez sieť Peppol, a priradí jej Peppol ID</div></div></div>
    <div class="mriezka dve">
      <div>
        <div class="karta">
          <label>IČO alebo DIČ firmy</label>
          <div style="display:flex;gap:8px"><input id="ef-q" placeholder="napr. 35763469" inputmode="numeric"><button class="hlavne" id="ef-hladat" style="white-space:nowrap">Overiť</button></div>
          <div id="ef-vysledok" style="margin-top:16px"></div>
        </div>
      </div>
      <div class="karta"><h2>Ako to funguje</h2>
        <ol class="pravidla">
          <li>Podľa IČO nájdeme firmu v <b>Registri právnických osôb</b> (Štatistický úrad SR) a jej DIČ v <b>Registri účtovných závierok</b> (Ministerstvo financií SR).</li>
          <li>IČ DPH overíme v európskom systéme <b>VIES</b>.</li>
          <li>Slovenské Peppol ID má tvar <code>0245:DIČ</code>. V zozname <b>Peppol Directory</b> (OpenPeppol) overíme, či firma prijíma e-faktúry.</li>
        </ol>
        <p class="tlmene">Ak firmu v Peppol Directory nenájdeme, ešte to neznamená, že e-faktúry neprijíma: zápis do zoznamu nie je povinný. Vtedy treba overiť priamo u odberateľa alebo u digitálneho poštára. Od 1. 1. 2027 musia mať digitálneho poštára všetci platitelia DPH.</p>
      </div>
    </div>`;
  const q = $('#ef-q'), btn = $('#ef-hladat'), out = $('#ef-vysledok');
  const over = async () => {
    btn.disabled = true; btn.textContent = 'Overujem…'; out.innerHTML = '<div class="tlmene">Pýtam sa verejných registrov…</div>';
    try {
      const r = await api(`/register?q=${encodeURIComponent(q.value)}`);
      if (!r.najdene) { out.innerHTML = `<div class="chyba-box">${esc(r.sprava || 'Nenašlo sa.')}</div>`; return; }
      const f = r.firma, e = r.efaktura;
      out.innerHTML = `
        <div style="font-size:18px;font-weight:700">${esc(f.nazov || '')}</div>
        <div class="tlmene">${esc([f.ulica, f.psc, f.mesto].filter(Boolean).join(', '))}</div>
        <table class="kluc-hodnota" style="margin-top:10px">
          <tr><td>IČO</td><td>${esc(f.ico || '—')}</td></tr>
          <tr><td>DIČ</td><td>${esc(f.dic || '—')}</td></tr>
          <tr><td>IČ DPH</td><td>${f.platca_dph ? `${esc(f.ic_dph)} ${stitok(['platný (VIES)', 's-zeleny'])}` : f.platca_dph === false ? 'nie je platiteľ DPH' : '—'}</td></tr>
          <tr><td>Peppol ID</td><td>${e ? `<code>${esc(e.peppol_id)}</code>` : '—'}</td></tr>
          <tr><td>E-faktúry</td><td>${e ? stitok(EFAKTURA[e.stav]) : '—'}${e && e.directory && e.directory.registrovany ? ` <span class="tlmene">v Peppol od ${datum(e.directory.registrovany)}</span>` : ''}</td></tr>
        </table>
        ${f.zaniknuta ? '<div class="chyba-box">Subjekt je v registri vedený ako zaniknutý.</div>' : ''}
        <div class="tlmene" style="margin:8px 0 12px">Zdroje: ${esc(r.zdroje.join(', '))}. Overené ${casText(r.overene_kedy)}.${r.chyby.length ? '<br>' + esc(r.chyby.join(' ')) : ''}</div>
        ${r.existujuci
          ? `<button class="hlavne" id="ef-ulozit">Uložiť Peppol ID k odberateľovi ${esc(r.existujuci.nazov)}</button>`
          : f.ico ? '<button class="hlavne" id="ef-pridat">Pridať ako nového odberateľa</button>' : ''}`;
      const ul = $('#ef-ulozit');
      if (ul) ul.onclick = () => akcia(() => api(`/odberatelia/${r.existujuci.id}/overit-efakturu`, { method: 'POST' }), 'Peppol ID a stav e-faktúry boli uložené k odberateľovi.');
      const pr = $('#ef-pridat');
      if (pr) pr.onclick = () => formOdberatel({ typ: 'firma', ico: f.ico, prednastavene: true });
    } catch (e) {
      out.innerHTML = `<div class="chyba-box">${esc(e.message)}</div>`;
    } finally { btn.disabled = false; btn.textContent = 'Overiť'; }
  };
  btn.onclick = over;
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') over(); });
  q.focus();
};

// ---------- Náhľad faktúr ----------
let nahladId = null, nahladFilter = 'nakontrolu';
// Číslo faktúry kdekoľvek v aplikácii otvorí jej náhľad (tlačí sa až z POHODY)
document.addEventListener('click', (e) => {
  const odkaz = e.target.closest('[data-otvor-fakturu]');
  if (!odkaz) return;
  nahladId = odkaz.dataset.otvorFakturu; nahladFilter = 'vsetky';
  document.querySelectorAll('.prekrytie').forEach((p) => p.remove());
  if (location.hash === '#nahlad') { e.preventDefault(); zobraz(); }
});
stranky.nahlad = async () => {
  const vsetky = await api('/faktury');
  const filtre = {
    nakontrolu: ['Na kontrolu', (f) => f.stav === 'vystavena' && !f.pohoda_davka && !f.skontrolovana_kedy],
    naexport: ['Na export do POHODY', (f) => f.stav === 'vystavena' && !f.pohoda_davka],
    vsetky: ['Všetky', () => true],
  };
  if (!filtre[nahladFilter]) nahladFilter = 'nakontrolu';
  const zoznam = vsetky.filter(filtre[nahladFilter][1]);
  const aktualna = zoznam.find((f) => String(f.id) === String(nahladId)) || zoznam[0];
  const moznoKontrolovat = aktualna && aktualna.stav === 'vystavena' && !aktualna.prepadnuta && !aktualna.pohoda_davka;
  const moznoMenitDodanie = moznoKontrolovat;
  if (!zoznam.some((f) => String(f.id) === String(nahladId))) nahladId = zoznam[0] ? zoznam[0].id : null;
  const i = zoznam.findIndex((f) => String(f.id) === String(nahladId));
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Náhľad faktúr</h1><div class="podnadpis">Každú faktúru pred exportom skontrolujte a označte ako skontrolovanú. Do POHODY sa dajú stiahnuť iba skontrolované. QR kód na úhradu doplní POHODA.</div></div>
      <a class="tlacidlo" href="#pohoda">Pokračovať na export do POHODY →</a></div>
    <div class="filtre">${Object.entries(filtre).map(([k, [n, fn]]) => `<button data-filter="${k}" class="${k === nahladFilter ? 'zvoleny' : ''}">${n} (${vsetky.filter(fn).length})</button>`).join('')}</div>
    ${zoznam.length ? `<div class="nv-layout">
      <div class="nv-list">${zoznam.map((f) => `<button class="nv-item ${String(f.id) === String(nahladId) ? 'aktivna' : ''}" data-id="${f.id}">
        <b>${f.skontrolovana_kedy ? '<span style="color:var(--zelena)" title="Skontrolovaná">✓</span> ' : ''}${esc(f.cislo)}</b><span>${eur(f.spolu)}</span><span class="nv-meno">${esc(f.odberatel)} · ${datum(f.datum_vystavenia)}</span></button>`).join('')}</div>
      <div><div class="nv-toolbar">
        <button id="nv-pred" ${i <= 0 ? 'disabled' : ''}>← Predchádzajúca</button>
        <span class="tlmene">${i + 1} / ${zoznam.length}</span>
        <button id="nv-dalsia" ${i >= zoznam.length - 1 ? 'disabled' : ''}>Ďalšia →</button>
        <span class="spacer"></span>
        ${!moznoKontrolovat ? (aktualna && aktualna.pohoda_davka ? stitok(['V POHODE', 's-zeleny']) : '')
          : aktualna.skontrolovana_kedy ? `${stitok(['✓ Skontrolovaná', 's-zeleny'])} <span class="tlmene">${esc(aktualna.skontroloval || '')}, ${casText(aktualna.skontrolovana_kedy)}</span> <button class="male" id="nv-zrusit-kontrolu">Zrušiť kontrolu</button>`
          : '<button class="hlavne" id="nv-kontrola">✓ Skontrolované, ďalšia</button>'}
      </div>
      ${moznoMenitDodanie ? `<div class="nv-dodanie">Dátum dodania: <b>${datum(aktualna.datum_dodania)}</b> <button class="male" id="nv-dodanie">Zmeniť dátum dodania</button></div>` : ''}
      <div class="inv-paper" id="nv-harok"><div class="nacitavam">Načítavam…</div></div></div>
    </div>` : '<div class="karta prazdne">Žiadne faktúry na zobrazenie.</div>'}`;
  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { nahladFilter = b.dataset.filter; nahladId = null; zobraz(); }; });
  obsah.querySelectorAll('.nv-item').forEach((b) => { b.onclick = () => { nahladId = b.dataset.id; stranky.nahlad(); }; });
  if (!zoznam.length) return;
  $('#nv-pred').onclick = () => { nahladId = zoznam[i - 1].id; stranky.nahlad(); };
  $('#nv-dalsia').onclick = () => { nahladId = zoznam[i + 1].id; stranky.nahlad(); };
  const kontrola = async (ano) => {
    if (!localStorage.getItem('pouzivatel')) return hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
    try {
      await api(`/faktury/${aktualna.id}/kontrola`, { method: 'POST', body: { skontrolovana: ano } });
      if (ano) {
        // ďalšia neskontrolovaná faktúra v poradí
        const dalsia = zoznam.slice(i + 1).find((f) => !f.skontrolovana_kedy) || zoznam.find((f) => !f.skontrolovana_kedy && f.id !== aktualna.id);
        nahladId = dalsia ? dalsia.id : aktualna.id;
        hlasenie(`${aktualna.cislo} je skontrolovaná.${dalsia ? '' : ' Všetky faktúry sú skontrolované, môžete ich stiahnuť v Exporte do POHODY.'}`, 'ok');
      }
      stranky.nahlad();
    } catch (e) { hlasenie(e.message, 'chyba'); }
  };
  const bD = $('#nv-dodanie'); if (bD) bD.onclick = () => zmenDodanie(aktualna).then((ok) => { if (ok) stranky.nahlad(); });
  const bK = $('#nv-kontrola'); if (bK) bK.onclick = () => kontrola(true);
  const bZ = $('#nv-zrusit-kontrolu'); if (bZ) bZ.onclick = () => kontrola(false);
  const data = await api(`/faktury/${nahladId}`);
  $('#nv-harok').innerHTML = upozornenieZakazu(data.faktura.odberatel_udaje || data.odberatel) + window.vykresliFakturu(data);
};

// Ručná zmena dátumu dodania (iba v rámci mesiaca a najviac 15 dní pred vystavením aj dneškom).
async function zmenDodanie(f) {
  if (!localStorage.getItem('pouzivatel')) { hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba'); return false; }
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const den = (s) => { const [r, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(r, m - 1, d); };
  const lehota = 15;
  const dod = den(f.datum_dodania);
  const zaciatok = new Date(dod.getFullYear(), dod.getMonth(), 1);
  const koniec = new Date(dod.getFullYear(), dod.getMonth() + 1, 0);
  const dnes = den(iso(new Date()));
  const vyst = den(f.datum_vystavenia);
  const najskor = new Date(Math.max(vyst, dnes)); najskor.setDate(najskor.getDate() - lehota);
  const od = new Date(Math.max(zaciatok, najskor));
  const doD = f.prenajom_id ? new Date(Math.min(koniec, vyst)) : koniec;
  const mesiac = `${String(dod.getMonth() + 1).padStart(2, '0')}/${dod.getFullYear()}`;
  const ok = await okno({
    nadpis: `Dátum dodania – ${f.cislo}`,
    telo: `<p>Aktuálny dátum dodania: <b>${datum(f.datum_dodania)}</b></p>
      <label>Nový dátum dodania<input type="date" name="datum" value="${f.datum_dodania.slice(0, 10)}" min="${iso(od)}" max="${iso(doD)}"></label>
      <div class="tlmene" style="margin:6px 0 12px">Povolené od ${datum(iso(od))} do ${datum(iso(doD))}: iba v mesiaci ${mesiac} (hranica mesiaca je kľúčová pre DPH) a najviac ${lehota} dní pred vystavením aj pred dneškom (§ 73 zákona o DPH).</div>
      <label>Dôvod (nepovinné)<input type="text" name="dovod" maxlength="300" placeholder="napr. podľa preberacieho protokolu"></label>
      ${f.skontrolovana_kedy ? '<div class="pohoda-upoz" style="margin-top:10px">⚠ Faktúra je už skontrolovaná. Po zmene dátumu ju treba skontrolovať znova.</div>' : ''}`,
    tlacidla: [{ text: 'Späť' }, { text: 'Uložiť dátum', trieda: 'hlavne', akcia: async (ctx) => {
      await api(`/faktury/${f.id}/datum-dodania`, { method: 'POST', body: { datum: $('[name=datum]', ctx.el).value, dovod: $('[name=dovod]', ctx.el).value } });
      ctx.zavri(true);
    } }],
  });
  if (ok) hlasenie(`Dátum dodania faktúry ${f.cislo} bol zmenený a zapísaný do histórie.${f.skontrolovana_kedy ? ' Faktúru skontrolujte znova.' : ''}`, 'ok');
  return ok;
}

// ---------- Export do POHODY ----------
let vybraneNaExport = null;
function stiahniSubor(nazov, obsahSuboru) {
  const blob = new Blob([obsahSuboru], { type: 'application/xml;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = nazov;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
stranky.pohoda = async () => {
  const d = await api('/pohoda');
  const ok = d.faktury.filter((f) => !f.kontrola.chyby.length);
  if (!vybraneNaExport) vybraneNaExport = new Set(ok.map((f) => String(f.id)));
  const vybrane = d.faktury.filter((f) => vybraneNaExport.has(String(f.id)) && !f.kontrola.chyby.length);
  const suma = vybrane.reduce((s, f) => s + Number(f.spolu), 0);
  const dobropisy = vybrane.filter((f) => f.typ === 'dobropis');
  const pripomienkaDobropisy = (zoznamText) => `<b>Pripomienka k dobropisom:</b> ${zoznamText}
    Po importe ich v POHODE treba vyriešiť ručne pri každom dobropise:
    <ul style="margin:6px 0 0;padding-left:20px">
      <li>ak klient <b>pôvodnú faktúru ešte nezaplatil</b>, dobropis s ňou v POHODE <b>započítajte</b> (klient zaplatí iba rozdiel),</li>
      <li>ak klient <b>pôvodnú faktúru už zaplatil</b>, dobropis nechajte <b>na úhradu</b> (peniaze mu vrátite).</li>
    </ul>`;
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Export do POHODY</h1><div class="podnadpis">Vybrané faktúry sa uložia do jedného XML súboru, ktorý sa do POHODY naimportuje jedným krokom.</div></div></div>
    <div class="mriezka dve">
      <div class="karta">
        <div class="nv-toolbar"><h2 style="margin:0">Faktúry na export (${d.faktury.length})</h2><span class="spacer"></span>
          <button class="male" id="vsetky">Vybrať všetky</button><button class="male" id="ziadne">Zrušiť výber</button></div>
        ${d.faktury.length ? `<div class="tabulka-obal"><table>
          <thead><tr><th></th><th>Číslo</th><th>Odberateľ</th><th>Vystavená</th><th class="cislo">Spolu</th></tr></thead>
          <tbody>${d.faktury.map((f) => `<tr>
            <td><input type="checkbox" data-id="${f.id}" ${vybraneNaExport.has(String(f.id)) && !f.kontrola.chyby.length ? 'checked' : ''} ${f.kontrola.chyby.length ? 'disabled' : ''} style="width:auto"></td>
            <td><a href="#nahlad" data-nahlad="${f.id}">${esc(f.cislo)}</a>${f.typ === 'dobropis' ? `<div>${stitok(['Dobropis', 's-cerveny'])}</div>` : ''}</td>
            <td>${esc(f.odberatel)}${f.skontrolovana_kedy ? `<div class="tlmene">✓ skontroloval(a) ${esc(f.skontroloval || '')}, ${casText(f.skontrolovana_kedy)}</div>` : ''}${f.kontrola.chyby.map((c) => `<div class="pohoda-chyby">✖ ${esc(c)}${!f.skontrolovana_kedy && /skontrolovaná/.test(c) ? ` <a href="#nahlad" data-skontrolovat="${f.id}">Skontrolovať →</a>` : ''}</div>`).join('')}${f.kontrola.upozornenia.map((c) => `<div class="pohoda-upoz">⚠ ${esc(c)}</div>`).join('')}</td>
            <td>${datum(f.datum_vystavenia)}</td><td class="cislo">${eur(f.spolu)}</td></tr>`).join('')}</tbody></table></div>`
          : '<div class="prazdne">Všetky vystavené faktúry sú už exportované.</div>'}
        ${dobropisy.length ? `<div class="upozornenie-box" style="margin-top:12px">${pripomienkaDobropisy(`v exporte ${dobropisy.length === 1 ? 'je 1 dobropis' : `sú ${dobropisy.length} dobropisy`} (${dobropisy.map((f) => `${esc(f.cislo)}${f.povodna_cislo ? ` k faktúre ${esc(f.povodna_cislo)}` : ''}`).join(', ')}).`)}</div>` : ''}
        <div class="suhrn" style="margin-top:12px; display:flex; align-items:center; gap:12px; flex-wrap:wrap">
          <div>Vybrané: <b>${vybrane.length}</b> dokladov${dobropisy.length ? `, z toho ${dobropisy.length} ${dobropisy.length === 1 ? 'dobropis' : 'dobropisy'}` : ''}, spolu <b>${eur(suma)}</b></div><span class="spacer"></span>
          <button class="hlavne" id="export" ${vybrane.length ? '' : 'disabled'}>⇩ Stiahnuť XML pre POHODU</button>
        </div>
        <p class="tlmene">Každá faktúra sa dá exportovať iba raz. Ak treba súbor stiahnuť znova, použite históriu exportov vpravo, súbor bude rovnaký.</p>
      </div>
      <div>
        <div class="karta"><h2>Ako naimportovať do POHODY</h2>
          <ol class="pravidla">
            <li>Najprv každú faktúru skontrolujte v <a href="#nahlad">Náhľade faktúr</a> a označte ju ako skontrolovanú. Kto a kedy kontroloval, sa zapíše do histórie.</li>
            <li>Kliknite na <b>Stiahnuť XML pre POHODU</b>. Stiahnuť sa dajú iba skontrolované doklady.</li>
            <li>V POHODE otvorte účtovnú jednotku Autoleas a zvoľte <b>Súbor › Dátová komunikácia › XML import…</b></li>
            <li>Vyberte stiahnutý súbor a potvrďte. Faktúry sa objavia vo <b>Vydaných faktúrach</b>.</li>
            <li>Faktúra príde do POHODY s rovnakým číslom ako v aplikácii (napr. VF26001734), s variabilným symbolom, predkontáciou a účtom z Nastavení. Ak by v POHODE už doklad s rovnakým číslom bol, POHODA ho neprijme.</li>
            <li><b>Dobropis</b> má v texte aj v poli Pôvodný doklad číslo faktúry, ku ktorej patrí.</li>
          </ol>
          <p class="tlmene">Pred prvým ostrým importom odporúčame skúsiť import na kópii účtovnej jednotky. Súbor sa dá overiť aj proti schémam POHODY: pretiahnite ho na <code>validovat-xml.bat</code>.</p>
        </div>
        <div class="karta" style="margin-top:16px"><h2>História exportov</h2>
          ${d.exporty.length ? `<table><thead><tr><th>Kedy</th><th>Kto</th><th class="cislo">Faktúr</th><th class="cislo">Suma</th><th></th></tr></thead><tbody>
            ${d.exporty.map((e) => `<tr><td>${casText(e.kedy)}<div class="tlmene">${esc(e.davka)}</div></td><td>${esc(e.pouzivatel)}</td><td class="cislo">${e.pocet}</td><td class="cislo">${eur(e.suma)}</td>
              <td class="akcie"><button class="male" data-stiahnut="${e.id}">Stiahnuť znova</button></td></tr>`).join('')}</tbody></table>`
            : '<div class="prazdne">Zatiaľ žiadny export.</div>'}
        </div>
      </div>
    </div>`;
  obsah.querySelectorAll('input[type=checkbox][data-id]').forEach((c) => {
    c.onchange = () => { if (c.checked) vybraneNaExport.add(c.dataset.id); else vybraneNaExport.delete(c.dataset.id); stranky.pohoda(); };
  });
  obsah.querySelectorAll('[data-nahlad]').forEach((a) => { a.onclick = () => { nahladId = a.dataset.nahlad; nahladFilter = 'naexport'; }; });
  obsah.querySelectorAll('[data-skontrolovat]').forEach((a) => { a.onclick = () => { nahladId = a.dataset.skontrolovat; nahladFilter = 'nakontrolu'; }; });
  const v = $('#vsetky'); if (v) v.onclick = () => { vybraneNaExport = new Set(ok.map((f) => String(f.id))); stranky.pohoda(); };
  const z = $('#ziadne'); if (z) z.onclick = () => { vybraneNaExport = new Set(); stranky.pohoda(); };
  $('#export').onclick = async () => {
    if (!localStorage.getItem('pouzivatel')) return hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
    const ok2 = await potvrd('Stiahnuť XML pre POHODU', `Do súboru sa uloží <b>${vybrane.length}</b> dokladov v sume <b>${eur(suma)}</b>. Označia sa ako exportované a druhýkrát sa už exportovať nedajú.${dobropisy.length ? `<div class="upozornenie-box" style="margin:12px 0 0">${pripomienkaDobropisy(`${dobropisy.length === 1 ? 'je tu 1 dobropis' : `sú tu ${dobropisy.length} dobropisy`}.`)}</div>` : ''}`, 'Stiahnuť XML');
    if (!ok2) return;
    try {
      const r = await api('/pohoda/export', { method: 'POST', body: { faktury: vybrane.map((f) => f.id) } });
      stiahniSubor(r.nazov_suboru, r.xml);
      hlasenie(`Stiahnutý súbor ${r.nazov_suboru} (${r.pocet} dokladov). Teraz ho naimportujte do POHODY.${dobropisy.length ? ' Nezabudnite v POHODE vyriešiť dobropisy (započítať alebo nechať na úhradu).' : ''}`, 'ok');
      vybraneNaExport = null;
      zobraz();
    } catch (e) { hlasenie(e.message, 'chyba'); }
  };
  obsah.querySelectorAll('[data-stiahnut]').forEach((b) => {
    b.onclick = async () => {
      try { const r = await api(`/pohoda/exporty/${b.dataset.stiahnut}`); stiahniSubor(r.subor, r.xml); } catch (e) { hlasenie(e.message, 'chyba'); }
    };
  });
};

// ---------- História zmien ----------
const AKCIE = { 'nová zmluva': ['Nová zmluva', 's-modry'], podpis: ['Podpis zmluvy', 's-zeleny'], 'príloha': ['PDF zmluvy', 's-modry'], dodatok: ['Dodatok', 's-oranzovy'], vytvorenie: ['Vytvorenie', 's-modry'], zmena: ['Zmena', 's-oranzovy'], zmazanie: ['Zmazanie', 's-cerveny'], vystavenie: ['Vystavenie faktúry', 's-zeleny'], storno: ['Storno', 's-cerveny'], kontrola: ['Kontrola faktúry', 's-zeleny'], 'zmena dodania': ['Zmena dátumu dodania', 's-oranzovy'], 'vrátenie': ['Vrátenie auta', 's-modry'], 'zmena EČV': ['Zmena EČV', 's-oranzovy'], 'predĺženie': ['Predĺženie', 's-oranzovy'], 'ukážkové dáta': ['Ukážkové dáta', 's-sivy'], 'export do POHODY': ['Export do POHODY', 's-modry'] , nahradenie: ['Nahradenie faktúry', 's-oranzovy'], predaj: ['Predaj vozidla', 's-cerveny'], 'zrušenie predaja': ['Zrušenie predaja', 's-sivy'] };
const NAZVY_POLI = { cislo: 'číslo', ecv: 'EČV', vin: 'VIN', stav: 'stav', denna_sadzba: 'sadzba', datum_od: 'od', datum_do: 'do', nazov: 'názov', ulica: 'ulica', mesto: 'mesto', psc: 'PSČ', ic_dph: 'IČ DPH', dic: 'DIČ', ico: 'IČO', peppol_id: 'Peppol ID', efaktura: 'e-faktúra', efaktura_overene: 'overenie e-faktúry', email: 'e-mail', telefon: 'telefón', poznamka: 'poznámka', auto_id: 'auto', odberatel_id: 'odberateľ', znacka: 'značka', model: 'model', meno: 'meno', priezvisko: 'priezvisko', krajina: 'krajina', splatnost_dni: 'splatnosť (dni)', obdobie: 'fakturačné obdobie', fakturacia: 'fakturácia', cena_typ: 'typ ceny', suma_spolu: 'dohodnutá suma', rezim_dph: 'režim DPH', efaktura_preverit: 'preveriť e-faktúru', podpisana: 'podpísaná' };
function popisZmien(h) {
  if (h.popis) return esc(h.popis);
  if (!h.zmeny) return '';
  if (h.akcia === 'zmena') {
    return Object.entries(h.zmeny).filter(([k]) => NAZVY_POLI[k]).map(([k, v]) => {
      const f = (x) => (x === null || x === undefined || x === '' ? '—' : /^\d{4}-\d{2}-\d{2}/.test(String(x)) && k.startsWith('datum') ? datum(String(x)) : String(x));
      return `${NAZVY_POLI[k]}: <s>${esc(f(v.pred))}</s> → <b>${esc(f(v.po))}</b>`;
    }).join('<br>');
  }
  const z = h.zmeny;
  return esc([z.nazov, z.vin && `VIN ${z.vin}`, z.ecv && `EČV ${z.ecv}`, z.datum_od && `${datum(z.datum_od)} – ${datum(z.datum_do)}`].filter(Boolean).join(', '));
}
function tabulkaHistorie(riadky) {
  return `<table><thead><tr><th>Kedy</th><th>Kto</th><th>Záznam</th><th>Akcia</th><th>Podrobnosti</th></tr></thead>
    <tbody>${riadky.map((h) => `<tr><td style="white-space:nowrap">${casText(h.kedy)}</td><td>${esc(h.pouzivatel || '—')}</td>
      <td>${esc(h.zaznam || '')}</td><td>${stitok(AKCIE[h.akcia] || [h.akcia, 's-sivy'])}</td><td>${popisZmien(h)}</td></tr>`).join('')
      || '<tr><td colspan="5" class="prazdne">Žiadne záznamy.</td></tr>'}</tbody></table>`;
}
async function oknoHistorie(tabulka, id) {
  try {
    const riadky = await api(`/historia?tabulka=${tabulka}&zaznam_id=${id}`);
    const ecv = tabulka === 'auta' ? await api(`/ecv-historia?auto_id=${id}`) : [];
    okno({ nadpis: tabulka === 'auta' ? 'História auta' : 'História zmien', telo: `${tabulkaEcv(ecv)}<div class="tabulka-obal">${tabulkaHistorie(riadky)}</div>`, tlacidla: [{ text: 'Zavrieť', trieda: 'hlavne' }] });
    const el = [...document.querySelectorAll('.prekrytie')].pop();
    $('.okno', el).style.width = 'min(900px, 100%)';
    zapojZrusenieEcv(el);
  } catch (e) { hlasenie(e.message, 'chyba'); }
}
// Stránka História zmien: vyhľadávanie, filtre a postupné načítanie (verzia 20)
const TYPY_ZAZNAMOV = { faktury: 'Faktúry a dobropisy', zmluvy: 'Zmluvy a dodatky', prenajmy: 'Krátkodobé prenájmy', odberatelia: 'Odberatelia', auta: 'Autá', system: 'Systém' };
// Poradie akcií vo filtri: vytvorenie a zmeny údajov, fakturácia, zmluvy, prenájmy
const PORADIE_AKCII = ['vytvorenie', 'zmena', 'zmazanie', 'vystavenie', 'kontrola', 'zmena dodania', 'export do POHODY', 'nahradenie', 'storno', 'nová zmluva', 'dodatok', 'príloha', 'podpis', 'predĺženie', 'vrátenie', 'zmena EČV', 'ukážkové dáta'];
const filterH = { q: '', akcie: [], tabulka: '', pouzivatel_id: '', od: '', do: '', zaznam: null };
const STRANKA_HISTORIE = 100;
const mesiacOd = (n) => { const d = new Date(dnes() + 'T12:00:00'); d.setDate(1); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 10); };
const OBDOBIA = {
  dnes: ['Dnes', () => [dnes(), dnes()]],
  vcera: ['Včera', () => [pridajDni(dnes(), -1), pridajDni(dnes(), -1)]],
  tyzden: ['Posledných 7 dní', () => [pridajDni(dnes(), -6), dnes()]],
  mesiac: ['Tento mesiac', () => [mesiacOd(0), dnes()]],
  minuly: ['Minulý mesiac', () => [mesiacOd(-1), pridajDni(mesiacOd(0), -1)]],
};
function parametreHistorie(offset) {
  const p = new URLSearchParams({ limit: STRANKA_HISTORIE, offset });
  if (filterH.q.trim()) p.set('q', filterH.q.trim());
  if (filterH.akcie.length) p.set('akcie', filterH.akcie.join(','));
  if (filterH.zaznam) { p.set('tabulka', filterH.zaznam.tabulka); p.set('zaznam_id', filterH.zaznam.id); }
  else if (filterH.tabulka) p.set('tabulka', filterH.tabulka);
  if (filterH.pouzivatel_id) p.set('pouzivatel_id', filterH.pouzivatel_id);
  if (filterH.od) p.set('od', filterH.od);
  if (filterH.do) p.set('do', filterH.do);
  return p.toString();
}
const DNI_TYZDNA = ['nedeľa', 'pondelok', 'utorok', 'streda', 'štvrtok', 'piatok', 'sobota'];
function denHistorie(kedy) {
  const d = new Date(kedy);
  const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const nazov = iso === dnes() ? 'Dnes' : iso === pridajDni(dnes(), -1) ? 'Včera' : DNI_TYZDNA[d.getDay()][0].toUpperCase() + DNI_TYZDNA[d.getDay()].slice(1);
  return { iso, text: `${nazov}, ${datum(iso)}` };
}
function odkazZaznamu(h) {
  const nazov = esc(h.zaznam || TYPY_ZAZNAMOV[h.tabulka] || h.tabulka);
  if (h.akcia === 'zmazanie' || !h.zaznam_id) return nazov;
  if (h.tabulka === 'faktury') return `<a href="#nahlad" data-otvor-fakturu="${h.zaznam_id}" title="Zobraziť náhľad faktúry">${nazov}</a>`;
  if (h.tabulka === 'zmluvy') return `<a href="#historia" data-h-zmluva="${h.zaznam_id}" title="Otvoriť detail zmluvy">${nazov}</a>`;
  return nazov;
}
function riadkyHistorie(riadky, poslednyDen) {
  let den = poslednyDen;
  return riadky.map((h) => {
    const d = denHistorie(h.kedy);
    const hlavicka = d.iso !== den ? `<tr class="h-den" data-den="${d.iso}"><td colspan="5">${d.text}</td></tr>` : '';
    den = d.iso;
    const cas = new Date(h.kedy).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
    return `${hlavicka}<tr><td class="nowrap tlmene">${cas}</td><td>${esc(h.pouzivatel || '—')}</td>
      <td>${odkazZaznamu(h)}${h.zaznam_id && !(filterH.zaznam) ? `<div><a href="#historia" class="h-cela" data-h-zaznam="${h.tabulka}:${h.zaznam_id}" data-h-nazov="${esc(h.zaznam || '')}">celá história záznamu</a></div>` : ''}</td>
      <td>${stitok(AKCIE[h.akcia] || [h.akcia, 's-sivy'])}</td><td>${popisZmien(h)}</td></tr>`;
  }).join('');
}
stranky.historia = async () => {
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>História zmien</h1><div class="podnadpis">Kto, kedy a čo zmenil alebo vyfakturoval. Záznamy sa nedajú upraviť ani zmazať.</div></div></div>
    <div class="karta h-filtre">
      <div class="h-riadok">
        <input id="h-q" class="hladat h-hladat" placeholder="Hľadať: číslo zmluvy alebo faktúry, EČV, VIN, firma, meno, IČO…" value="${esc(filterH.q)}">
        <select id="h-tabulka" title="Typ záznamu"><option value="">Všetky záznamy</option>${Object.entries(TYPY_ZAZNAMOV).map(([k, n]) => `<option value="${k}" ${k === filterH.tabulka ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <select id="h-pouzivatel" title="Kto zmenu urobil"><option value="">Všetci používatelia</option></select>
      </div>
      <div class="h-riadok">
        <span class="h-popis">Obdobie</span>
        <input type="date" id="h-od" value="${filterH.od}" title="Od"> – <input type="date" id="h-do" value="${filterH.do}" title="Do">
        <div class="filtre h-obdobia">${Object.entries(OBDOBIA).map(([k, [n]]) => `<button data-obdobie="${k}">${n}</button>`).join('')}<button data-obdobie="">Celé obdobie</button></div>
      </div>
      <div class="h-riadok"><span class="h-popis">Akcia</span><div class="filtre h-akcie" id="h-akcie"></div></div>
    </div>
    <div id="h-aktivne" class="h-aktivne"></div>
    <div class="karta tabulka-obal"><table class="h-tabulka"><thead><tr><th>Čas</th><th>Kto</th><th>Záznam</th><th>Akcia</th><th>Podrobnosti</th></tr></thead><tbody id="h-telo"></tbody></table></div>
    <div class="h-dalsie" id="h-dalsie"></div>`;

  let nacitane = 0, poslednyDen = null, poradie = 0;
  const oznacObdobie = () => obsah.querySelectorAll('[data-obdobie]').forEach((b) => {
    const k = b.dataset.obdobie;
    const [od, doo] = k ? OBDOBIA[k][1]() : ['', ''];
    b.classList.toggle('zvoleny', filterH.od === od && filterH.do === doo);
  });
  const aktivne = () => {
    const casti = [];
    if (filterH.zaznam) casti.push(['zaznam', `Iba záznam: ${filterH.zaznam.nazov || filterH.zaznam.tabulka + ' #' + filterH.zaznam.id}`]);
    if (filterH.q.trim()) casti.push(['q', `Hľadané: „${filterH.q.trim()}“`]);
    if (filterH.tabulka && !filterH.zaznam) casti.push(['tabulka', TYPY_ZAZNAMOV[filterH.tabulka]]);
    if (filterH.pouzivatel_id) casti.push(['pouzivatel_id', 'Používateľ: ' + ($('#h-pouzivatel').selectedOptions[0]?.textContent || filterH.pouzivatel_id)]);
    if (filterH.od || filterH.do) casti.push(['obdobie', `Obdobie: ${filterH.od ? datum(filterH.od) : '…'} – ${filterH.do ? datum(filterH.do) : '…'}`]);
    filterH.akcie.forEach((a) => casti.push(['akcia:' + a, (AKCIE[a] || [a])[0]]));
    return casti;
  };
  async function nacitaj(dalsie = false) {
    const moje = ++poradie;
    if (!dalsie) { nacitane = 0; poslednyDen = null; }
    let r;
    try { r = await api('/historia/hladat?' + parametreHistorie(nacitane)); } catch (e) { hlasenie(e.message, 'chyba'); return; }
    if (moje !== poradie) return; // medzitým prišiel novší dopyt
    const telo = $('#h-telo');
    if (!dalsie) telo.innerHTML = '';
    if (!r.riadky.length && !dalsie) telo.innerHTML = '<tr><td colspan="5" class="prazdne">Pre zvolené filtre nie sú žiadne záznamy.</td></tr>';
    telo.insertAdjacentHTML('beforeend', riadkyHistorie(r.riadky, poslednyDen));
    if (r.riadky.length) poslednyDen = denHistorie(r.riadky[r.riadky.length - 1].kedy).iso;
    nacitane += r.riadky.length;

    // Používatelia (všetci, ktorí niekedy niečo urobili)
    const sel = $('#h-pouzivatel');
    if (sel.options.length === 1) {
      sel.insertAdjacentHTML('beforeend', r.pouzivatelia.map((u) => `<option value="${u.id}">${esc(u.meno)}</option>`).join(''));
      sel.value = filterH.pouzivatel_id;
    }
    // Akcie s počtami pri ostatných filtroch
    const zname = PORADIE_AKCII.filter((a) => r.akcie[a] || filterH.akcie.includes(a)).concat(Object.keys(r.akcie).filter((a) => !PORADIE_AKCII.includes(a)));
    $('#h-akcie').innerHTML = `<button data-akcia="" class="${filterH.akcie.length ? '' : 'zvoleny'}">Všetky</button>` + zname.map((a) =>
      `<button data-akcia="${esc(a)}" class="${filterH.akcie.includes(a) ? 'zvoleny' : ''}">${esc((AKCIE[a] || [a])[0])} <span class="h-pocet">${r.akcie[a] || 0}</span></button>`).join('');
    $('#h-akcie').querySelectorAll('[data-akcia]').forEach((b) => {
      b.onclick = () => {
        const a = b.dataset.akcia;
        filterH.akcie = !a ? [] : filterH.akcie.includes(a) ? filterH.akcie.filter((x) => x !== a) : [...filterH.akcie, a];
        nacitaj();
      };
    });
    // Aktívne filtre (dajú sa jednotlivo zrušiť) a počet výsledkov
    const ak = aktivne();
    $('#h-aktivne').innerHTML = `<b>${r.pocet.toLocaleString('sk-SK')}</b> ${r.pocet === 1 ? 'záznam' : r.pocet >= 2 && r.pocet <= 4 ? 'záznamy' : 'záznamov'}`
      + (ak.length ? ' · ' + ak.map(([k, t]) => `<span class="h-cip">${esc(t)} <button data-zrus="${esc(k)}" title="Zrušiť filter">✕</button></span>`).join('') + ' <a href="#historia" id="h-zrus-vsetko">Zrušiť všetky filtre</a>' : '');
    $('#h-aktivne').querySelectorAll('[data-zrus]').forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.zrus;
        if (k === 'obdobie') { filterH.od = ''; filterH.do = ''; $('#h-od').value = ''; $('#h-do').value = ''; oznacObdobie(); }
        else if (k === 'q') { filterH.q = ''; $('#h-q').value = ''; }
        else if (k === 'tabulka') { filterH.tabulka = ''; $('#h-tabulka').value = ''; }
        else if (k === 'pouzivatel_id') { filterH.pouzivatel_id = ''; $('#h-pouzivatel').value = ''; }
        else if (k === 'zaznam') filterH.zaznam = null;
        else if (k.startsWith('akcia:')) filterH.akcie = filterH.akcie.filter((x) => x !== k.slice(6));
        nacitaj();
      };
    });
    const zrusVsetko = $('#h-zrus-vsetko');
    if (zrusVsetko) zrusVsetko.onclick = (e) => { e.preventDefault(); Object.assign(filterH, { q: '', akcie: [], tabulka: '', pouzivatel_id: '', od: '', do: '', zaznam: null }); zobraz(); };
    $('#h-dalsie').innerHTML = nacitane < r.pocet
      ? `<span class="tlmene">Zobrazených ${nacitane.toLocaleString('sk-SK')} z ${r.pocet.toLocaleString('sk-SK')}</span> <button id="h-viac">Načítať ďalších ${Math.min(STRANKA_HISTORIE, r.pocet - nacitane)}</button>`
      : (r.pocet > STRANKA_HISTORIE ? '<span class="tlmene">Zobrazené sú všetky záznamy.</span>' : '');
    const viac = $('#h-viac');
    if (viac) viac.onclick = () => { viac.disabled = true; nacitaj(true); };
  }

  // Ovládanie filtrov
  let casovac;
  $('#h-q').oninput = (e) => { clearTimeout(casovac); casovac = setTimeout(() => { filterH.q = e.target.value; nacitaj(); }, 300); };
  $('#h-tabulka').onchange = (e) => { filterH.tabulka = e.target.value; nacitaj(); };
  $('#h-pouzivatel').onchange = (e) => { filterH.pouzivatel_id = e.target.value; nacitaj(); };
  const zmenaDatumu = () => { filterH.od = $('#h-od').value; filterH.do = $('#h-do').value; oznacObdobie(); nacitaj(); };
  $('#h-od').onchange = zmenaDatumu; $('#h-do').onchange = zmenaDatumu;
  obsah.querySelectorAll('[data-obdobie]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.obdobie;
      [filterH.od, filterH.do] = k ? OBDOBIA[k][1]() : ['', ''];
      $('#h-od').value = filterH.od; $('#h-do').value = filterH.do;
      oznacObdobie(); nacitaj();
    };
  });
  // Klik na „celá história záznamu“ alebo na zmluvu v tabuľke
  $('#h-telo').onclick = (e) => {
    const z = e.target.closest('[data-h-zaznam]');
    if (z) { e.preventDefault(); const [tabulka, id] = z.dataset.hZaznam.split(':'); filterH.zaznam = { tabulka, id, nazov: z.dataset.hNazov }; nacitaj(); window.scrollTo(0, 0); return; }
    const zm = e.target.closest('[data-h-zmluva]');
    if (zm && typeof detailZmluvy === 'function') { e.preventDefault(); detailZmluvy(Number(zm.dataset.hZmluva)); }
  };
  oznacObdobie();
  await nacitaj();
};

// ---------- Autá ----------
let filterAut = 'evidencia'; // 'evidencia' = autá Autoleasu, 'predane' = predané
let hladatAuta = '';
stranky.auta = async () => {
  const [vsetkyAuta, prenajmy, useky, predaje, ecvHistoria] = await Promise.all([api('/auta'), api('/prenajmy'), api('/zmluvy-auta'), api('/predaje'), api('/ecv-historia')]);
  const pocetPredanych = vsetkyAuta.filter((a) => a.predane_dna).length;
  if (!pocetPredanych) filterAut = 'evidencia';
  const zoznam = zorad(vsetkyAuta.filter((a) => (filterAut === 'predane') === Boolean(a.predane_dna)), 'auta', ZORADENIE_AUT);
  const d = dnes();
  // Cena nie je vlastnosťou auta: ukazujeme cenu z aktuálnej zmluvy (mesačne) alebo krátkodobého prenájmu (za deň).
  const zPrenajmu = (r) => ({ odberatel: r.odberatel, datum_od: r.datum_od, datum_do: r.datum_do, po_termine: r.po_termine, cena: r.cena_typ === 'spolu' ? r.suma_spolu : r.denna_sadzba, za: r.cena_typ === 'spolu' ? 'celý prenájom' : 'deň', krat: true });
  const zUseku = (u) => ({ odberatel: u.odberatel, zmluva: u.zmluva_cislo, zmluva_id: u.zmluva_id, datum_od: u.datum_od, datum_do: u.datum_do,
    cena: u.cena_typ === 'denna' ? u.denna_cena : u.cena_typ === 'spolu' ? u.suma_spolu : u.mesacna_cena,
    za: u.cena_typ === 'denna' ? 'deň' : u.cena_typ === 'spolu' ? 'celý prenájom' : 'mesiac', krat: u.cena_typ && u.cena_typ !== 'mesacna' });
  const teraz = (a) => {
    const r = prenajmy.find((x) => x.auto_id === a.id && (x.stav === 'aktivny' || (x.stav !== 'zruseny' && x.datum_od <= d && x.datum_do > d)));
    if (r) return zPrenajmu(r);
    const u = useky.find((x) => x.auto_id === a.id && x.datum_od <= d && (!x.datum_do || x.datum_do >= d));
    return u ? zUseku(u) : null;
  };
  const dalsie = (a) => [
    ...prenajmy.filter((x) => x.auto_id === a.id && x.stav === 'rezervacia' && x.datum_od > d).map(zPrenajmu),
    ...useky.filter((x) => x.auto_id === a.id && x.datum_od > d).map(zUseku),
  ].sort((x, y) => (x.datum_od < y.datum_od ? -1 : 1))[0];
  const cenaText = (t) => `<b>${eur(t.cena)}</b> <span class="tlmene">/ ${t.za}</span>`;
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Autá</h1><div class="podnadpis">Vozový park na prenájom. Auto je určené číslom VIN, EČV sa môže meniť.</div></div>
      <button class="hlavne" id="novy">+ Nové auto</button></div>
    <div class="filtre"><input id="auta-hladat" class="hladat" type="search" style="max-width:420px;flex:1 1 300px" autocomplete="off" placeholder="Hľadať: začiatok EČV, auto, VIN, komu je prenajaté…" value="${esc(hladatAuta)}">
      <span class="tlmene" id="auta-pocet"></span></div>
    <div class="filtre">${pocetPredanych ? `<button data-filter-aut="evidencia" class="${filterAut === 'evidencia' ? 'zvoleny' : ''}">V evidencii <span class="h-pocet" id="auta-pocet-evidencia">${vsetkyAuta.length - pocetPredanych}</span></button><button data-filter-aut="predane" class="${filterAut === 'predane' ? 'zvoleny' : ''}">Predané <span class="h-pocet" id="auta-pocet-predane">${pocetPredanych}</span></button>` : `<span class="tlmene">${zoznam.length} áut</span>`}<span class="spacer"></span>${vyberZoradenia('auta', ZORADENIE_AUT)}</div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>EČV</th><th>Auto / VIN</th><th>Dnes</th><th class="cislo">Aktuálna cena bez DPH</th><th></th></tr></thead>
      <tbody>${zoznam.map((a) => { if (a.predane_dna) return riadokPredaneho(a, predaje.find((p) => p.auto_id === a.id), ecvHistoria.filter((h) => h.auto_id === a.id)); const t = teraz(a), n = dalsie(a); return `<tr data-auto="${a.id}">
        <td class="nowrap">${a.ecv ? `<b>${esc(a.ecv)}</b>` : stitok(['bez EČV', 's-cerveny'])}${predosleEcv(ecvHistoria.filter((h) => h.auto_id === a.id))}</td><td class="nowrap">${esc(a.znacka)} ${esc(a.model)}<div class="tlmene"><code>${esc(a.vin)}</code></div></td>
        <td>${t ? `${stitok([t.zmluva ? 'Na zmluve' : 'Krátkodobý prenájom', 's-oranzovy'])}<div class="tlmene orez" style="max-width:220px" title="${esc(t.odberatel)}">${esc(t.odberatel)}</div><div class="tlmene">${t.zmluva ? esc(t.zmluva) + ' · ' : ''}${t.datum_do ? 'do ' + datum(t.datum_do) : 'na dobu neurčitú'}</div>${t.po_termine ? stitok(['Po termíne vrátenia', 's-cerveny']) : ''}` : a.stav === 'aktivne' ? stitok(['Voľné', 's-zeleny']) : stitok(STAV_AUTA[a.stav])}</td>
        <td class="cislo auta-cena">${t ? `${cenaText(t)}<div class="tlmene">${t.zmluva ? (t.krat ? (t.za === 'deň' ? 'cena za deň (krátkodobý prenájom)' : 'dohodnutá suma (krátkodobý prenájom)') : 'mesačná cena zo zmluvy') : t.za === 'deň' ? 'denná sadzba prenájmu' : 'dohodnutá suma prenájmu'}</div>` : '<span class="tlmene">—</span>'}
          ${n ? `<div class="tlmene" title="${esc(n.odberatel)}">ďalej od ${datum(n.datum_od)}: ${eur(n.cena)} / ${n.za}${n.zmluva ? ` (${esc(n.zmluva)})` : ''}</div>` : ''}</td>
        <td class="akcie auta-akcie">${t ? `<button class="male tl-zmena" data-zmena-auta="${a.id}">Vrátenie / zmena</button> ` : ''}<button class="male" data-zmena-ecv="${a.id}">Zmena EČV</button> <button class="male" data-upravit="${a.id}">Upraviť</button> <button class="male" data-predaj="${a.id}">Predaj</button> <button class="male" data-historia="${a.id}">História</button> <button class="male nebezpecne" data-zmazat="${a.id}">Zmazať</button></td>
      </tr>`; }).join('') || '<tr><td colspan="5" class="prazdne">Zatiaľ žiadne autá.</td></tr>'}<tr id="auta-nic" hidden><td colspan="5" class="prazdne"></td></tr></tbody>
    </table></div>`;
  $('#novy').onclick = () => formAuto();
  // Hľadanie bez prekreslenia stránky (kurzor ostane v poli): skryjú sa riadky, ktoré nevyhovujú.
  const naHladanie = vsetkyAuta.map((a) => {
    const t = a.predane_dna ? null : teraz(a);
    return { id: a.id, ecv: a.ecv, vin: a.vin, stareEcv: ecvHistoria.filter((h) => h.auto_id === a.id && h.platne_do).map((h) => h.ecv),
      texty: [a.znacka, a.model, ...(t ? [t.odberatel, t.zmluva] : [])] };
  });
  const idPredanych = new Set(vsetkyAuta.filter((a) => a.predane_dna).map((a) => a.id));
  const slovoAuta = (n) => (n === 1 ? 'auto' : n >= 2 && n <= 4 ? 'autá' : 'áut');
  const filtrujAuta = () => {
    hladatAuta = $('#auta-hladat').value;
    const najdene = najdiAuta(naHladanie, hladatAuta);
    const predanych = [...najdene].filter((id) => idPredanych.has(id)).length;
    const vEvidencii = najdene.size - predanych;
    const [tu, inde] = filterAut === 'predane' ? [predanych, vEvidencii] : [vEvidencii, predanych];
    obsah.querySelectorAll('tr[data-auto]').forEach((r) => { r.hidden = !najdene.has(Number(r.dataset.auto)); });
    if (pocetPredanych) { $('#auta-pocet-evidencia').textContent = vEvidencii; $('#auta-pocet-predane').textContent = predanych; }
    const hlada = Boolean(hladatAuta.trim());
    $('#auta-pocet').textContent = hlada ? `${tu} ${slovoAuta(tu)}` : '';
    $('#auta-nic').hidden = !(hlada && !tu && zoznam.length);
    $('#auta-nic td').textContent = `Hľadaniu „${hladatAuta.trim()}“ tu nevyhovuje žiadne auto.${inde ? ` ${filterAut === 'predane' ? 'V evidencii' : 'Medzi predanými'}: ${inde} ${slovoAuta(inde)}.` : ''}`;
  };
  $('#auta-hladat').oninput = filtrujAuta; filtrujAuta();
  obsah.querySelectorAll('[data-filter-aut]').forEach((b) => { b.onclick = () => { filterAut = b.dataset.filterAut; stranky.auta(); }; });
  obsah.querySelectorAll('[data-predaj]').forEach((b) => { b.onclick = () => predajVozidla(zoznam.find((a) => String(a.id) === b.dataset.predaj)); });
  obsah.querySelectorAll('[data-zrus-predaj]').forEach((b) => { b.onclick = () => zrusPredaj(zoznam.find((a) => String(a.id) === b.dataset.zrusPredaj)); });
  obsah.querySelectorAll('[data-zmena-auta]').forEach((b) => { b.onclick = () => zmenaVozidla(b.dataset.zmenaAuta); });
  obsah.querySelectorAll('[data-zmena-ecv]').forEach((b) => { b.onclick = () => formZmenaEcv(b.dataset.zmenaEcv); });
  obsah.querySelectorAll('[data-historia]').forEach((b) => { b.onclick = () => oknoHistorie('auta', b.dataset.historia); });
  obsah.querySelectorAll('[data-upravit]').forEach((b) => { b.onclick = () => formAuto(zoznam.find((a) => String(a.id) === b.dataset.upravit)); });
  obsah.querySelectorAll('[data-zmazat]').forEach((b) => {
    b.onclick = async () => {
      const a = zoznam.find((x) => String(x.id) === b.dataset.zmazat);
      if (await potvrd('Zmazať auto', `Naozaj zmazať auto <b>${esc(a.znacka)} ${esc(a.model)}</b> (VIN ${esc(a.vin)})?`, 'Zmazať', 'nebezpecne'))
        akcia(() => api(`/auta/${a.id}`, { method: 'DELETE' }), 'Auto bolo zmazané.');
    };
  });
};

function formAuto(a = {}, { vnorene = false } = {}) {
  const pole = (n, l, typ = 'text', extra = '') => `<div class="pole"><label>${l}</label><input type="${typ}" name="${n}" value="${esc(a[n] ?? '')}" ${extra}></div>`;
  const promise = okno({
    nadpis: a.id ? 'Upraviť auto' : 'Nové auto',
    telo: `${pole('vin', 'VIN (17 znakov) *', 'text', `maxlength="17" style="font-family:monospace;text-transform:uppercase" ${a.id ? 'readonly title="VIN sa po založení auta nemení"' : ''}`)}
      ${a.id ? `<div class="pole"><label>EČV</label><div style="display:flex;align-items:center;gap:12px"><b>${esc(a.ecv || 'bez EČV')}</b><button type="button" class="male" id="auto-zmena-ecv">Zmena EČV</button></div>
        <div class="tlmene">EČV sa mení cez „Zmena EČV“, aby ostalo v histórii, odkedy a dokedy ho auto malo.</div></div>`
        : pole('ecv', 'EČV * <span class="tlmene">(8 znakov, tretí je medzera, napr. BL 123AB)</span>', 'text', 'maxlength="9" placeholder="BL 123AB" style="text-transform:uppercase"')}
      <div id="auto-prenos"></div>
      <div class="riadok">${pole('znacka', 'Značka *')}${pole('model', 'Model *')}</div>
      <p class="tlmene">Cena sa pri aute nezadáva. To isté auto sa môže prenajať za rôzne ceny, cenu určuje až konkrétny prenájom (za deň) alebo zmluva (za mesiac).</p>`,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        d.vin = d.vin.replace(/\s/g, '').toUpperCase();
        if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(d.vin)) throw new Error('VIN musí mať presne 17 znakov (písmená a číslice, bez I, O a Q).');
        if (!d.znacka.trim() || !d.model.trim()) throw new Error('Vyplňte značku a model.');
        if (!a.id) d.ecv = formatEcv(d.ecv);
        if (!a.id && !jeEcv(d.ecv)) throw new Error('EČV je povinné a musí mať 8 znakov, tretí je medzera (napr. BL 123AB). Zápis BL123AB alebo BL-123AB sa upraví sám.');
        if (!a.id && $('.ecv-prenos', ctx.el)) Object.assign(d, udajePrenosu(ctx.el), { datum: $('[name=prenos-datum]', ctx.el).value });
        const ulozene = await api(a.id ? `/auta/${a.id}` : '/auta', { method: a.id ? 'PUT' : 'POST', body: d });
        ctx.zavri(ulozene || true); hlasenie('Auto bolo uložené.', 'ok'); if (!vnorene) zobraz();
      },
    }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const ecv = $('[name=ecv]', el), vin = $('[name=vin]', el);
  if (ecv) {
    ecv.addEventListener('blur', () => { ecv.value = formatEcv(ecv.value); });
    // EČV, ktoré má teraz iné auto, sa dá pri založení auta rovno presunúť
    const miesto = $('#auto-prenos', el);
    let udaje = null;
    Promise.all([api('/auta'), api('/zmluvy-auta'), api('/prenajmy')]).then((x) => { udaje = x; skontroluj(); }).catch(() => {});
    const skontroluj = () => {
      if (!udaje) return;
      const [auta, useky, prenajmy] = udaje;
      const drzitel = obnovPrenos(miesto, { ecv: formatEcv(ecv.value), autoId: null, ecvTohtoAuta: null, auta, useky, prenajmy, priZmene: () => {} });
      if (drzitel && !$('[name=prenos-datum]', miesto)) {
        $('.ecv-prenos', miesto).insertAdjacentHTML('beforeend', `<div class="pole" style="margin:12px 0 0"><label>Dátum výmeny * <span class="tlmene">(prvý deň s EČV na novom aute)</span></label><input type="date" name="prenos-datum" max="${dnes()}" value="${dnes()}"></div>`);
      }
    };
    ecv.addEventListener('input', skontroluj); ecv.addEventListener('blur', skontroluj);
  }
  const zmenaEcv = $('#auto-zmena-ecv', el);
  if (zmenaEcv) zmenaEcv.onclick = () => { el._ctx.zavri(null); formZmenaEcv(a.id); };
  const vinInfo = document.createElement('div');
  vinInfo.className = 'tlmene';
  vin.after(vinInfo);
  const vinPocet = () => { const v = vin.value.replace(/\s/g, ''); vinInfo.textContent = v ? `${v.length} / 17 znakov` : ''; vinInfo.style.color = v && v.length !== 17 ? 'var(--cervena)' : ''; };
  vin.addEventListener('input', vinPocet); vinPocet();
  return promise;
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
        <div class="riadok">${pole('dodavatel_iban', 'IBAN')}${pole('dodavatel_peppol_id', 'Peppol ID (0245:DIČ)')}</div>
        ${pole('dodavatel_register', 'Zápis v obchodnom registri')}
        <h2 style="margin-top:8px">Fakturácia</h2>
        <div class="riadok3">${pole('dph_sadzba', 'Sadzba DPH (%)', 'number')}${pole('splatnost_dni', 'Predvolená splatnosť (dni)', 'number')}${pole('lehota_fakturacie_dni', 'Lehota na vystavenie (dni)', 'number')}</div>
        <h2 style="margin-top:8px">Číselný rad faktúr</h2>
        <p class="tlmene">Rad „Vystavené faktúry – Prenájom vozidiel“: predpona + rok (2 číslice) + 6 číslic, napr. <b>VF26001734</b>. Faktúra má v aplikácii aj v POHODE rovnaké číslo. Do poľa <b>Prvé číslo v roku</b> zadajte číslo, ktoré by v POHODE nasledovalo (napr. 1734). Ak už aplikácia vystavila vyššie číslo, pokračuje od neho.</p>
        <div class="riadok3">${pole('cislo_prefix', 'Predpona')}${pole('cislo_od_rok', 'Pre rok', 'number')}${pole('cislo_od', 'Prvé číslo v roku', 'number')}</div>
        <p class="tlmene" id="ukazka-cisla"></p>
        <h2 style="margin-top:8px">Export do POHODY</h2>
        <p class="tlmene">Skratky nižšie musia existovať v číselníkoch vašej POHODY. Prázdne pole sa do POHODY neposiela.</p>
        <div class="riadok">${pole('pohoda_predkontacia', 'Predkontácia')}${pole('pohoda_ucet', 'Bankový účet (skratka v POHODE)')}</div>
        <div class="riadok3">${pole('pohoda_stredisko', 'Stredisko')}${pole('pohoda_cinnost', 'Činnosť')}${pole('pohoda_zakazka', 'Zákazka')}</div>
        <div class="riadok3">${pole('pohoda_clenenie_dph', 'Členenie DPH')}${pole('pohoda_kvdph_platca', 'KV DPH – platiteľ')}${pole('pohoda_kvdph_neplatca', 'KV DPH – neplatiteľ')}</div>
        <div class="riadok">${pole('pohoda_clenenie_prenesenie', 'Členenie DPH – prenesenie (EÚ)')}${pole('pohoda_clenenie_mimo_eu', 'Členenie DPH – firma mimo EÚ')}</div>
        <p class="tlmene">Skratky členenia pre faktúry bez DPH sú <span class="predpoklad">PREDPOKLAD</span>, potvrďte ich s účtovníčkou podľa číselníka POHODY. KV DPH sa pri faktúrach bez DPH neposiela.</p>
        <div class="riadok">${pole('pohoda_konst_symbol', 'Konštantný symbol')}
          <div class="pole"><label>Prepojiť s adresárom POHODY podľa IČO</label><select name="pohoda_prepojit_adresar"><option value="nie">nie</option><option value="ano" ${n.pohoda_prepojit_adresar === 'ano' ? 'selected' : ''}>áno</option></select></div></div>
        <button class="hlavne" id="ulozit">Uložiť nastavenia</button>
      </div>
      <div>
        <div class="karta"><h2>Pravidlá systému</h2>
          <p class="tlmene">Pravidlá stráži priamo databáza, takže ich nie je možné obísť. Položky označené ako <span class="predpoklad">PREDPOKLAD</span> sme zvolili sami a treba ich potvrdiť s majiteľom.</p>
          <ol class="pravidla">
            <li>To isté auto nemôže byť prenajaté dvom zákazníkom v rovnakom čase. V deň vrátenia ho môže prevziať ďalší zákazník: deň vrátenia platí pôvodný zákazník, nový až od nasledujúceho dňa.</li>
            <li>Auto je určené číslom <b>VIN</b>. Zmena EČV, prenos na iné auto aj vzájomná výmena sa zapisuje s dátumom, pri aute ostáva história, odkedy a dokedy malo ktoré EČV. Na faktúre je EČV platné vo fakturovanom období, ak sa počas neho zmenilo, uvedú sa obe. Vystavená faktúra sa nemení.</li>
            <li>Počet fakturovaných dní = dátum vrátenia − dátum prevzatia (deň vrátenia sa platí, deň prevzatia nie).</li>
            <li><b>Dátum vystavenia</b> faktúry je vždy dnešný deň a nedá sa zmeniť (e-faktúra sa odosiela v deň vystavenia).</li>
            <li><b>Dátum dodania</b> je deň vrátenia auta. Faktúru nejde vystaviť pred dodaním. Ak od dodania uplynulo viac ako ${esc(n.lehota_fakturacie_dni || 15)} dní, dátum dodania sa posunie na deň vystavenia mínus ${esc(n.lehota_fakturacie_dni || 15)} dní, ale iba v rámci toho istého mesiaca (§ 73 zákona o DPH, hranica mesiaca sa kvôli DPH nesmie prekročiť). Posun sa zapíše do histórie.</li>
            <li><b>Ochrana pred dvojitou fakturáciou:</b> k jednému prenájmu môže existovať iba jedna platná faktúra.</li>
            <li>Krátkodobý prenájom sa fakturuje až po zapísaní <b>Vrátenia auta</b> so skutočným dňom vrátenia. Pri neskoršom vrátení sa dni navyše vyfakturujú za rovnakú dennú sadzbu. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Ak si klient chce auto nechať dlhšie, prenájom sa <b>predĺži</b> (kontroluje sa, či auto nemá ďalšiu rezerváciu). Ak bol prenájom už vyfakturovaný, dni navyše sa zapíšu ako nadväzujúci prenájom so samostatnou faktúrou. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Auto, ktoré malo byť vrátené a nie je zapísané vrátenie, sa zobrazí ako <b>po termíne vrátenia</b> na Prehľade.</li>
            <li><b>Vystaviť a stiahnuť XML</b> vystaví doklad rovnako ako bežne (všetky kontroly, história) a hneď ho uloží do XML pre POHODU. Doklad sa potom už neexportuje znova.</li>
            <li>Aplikácia <b>nesleduje úhrady ani splatnosti</b>. Platby, výpisy z banky a upomienky ostávajú v POHODE. Splatnosť sa iba zapíše do XML: predvolene ${esc(n.splatnost_dni)} dní, pri zmluve alebo krátkodobom prenájme sa dá nastaviť iná (napr. 7 dní).</li>
            <li>DPH ${esc(n.dph_sadzba)} % sa počíta zo <b>súčtu základov</b> na faktúre a zaokrúhľuje na centy (matematicky). Rovnako to robí POHODA pri nastavení „Zaokrúhliť súčet DPH v každej sadzbe“, ktoré aplikácia posiela v XML, a aj e-faktúra (EN 16931). Celková suma dokladu sa nezaokrúhľuje. <span class="predpoklad">PREDPOKLAD</span></li>
            <li><b>Bez DPH</b> sa dá fakturovať iba zahraničnej firme a iba nájom dlhší ako 30 dní: firme z EÚ s platným IČ DPH ako <b>prenesenie daňovej povinnosti</b> (§ 15 ods. 1 a § 74 ods. 1 písm. m zákona o DPH, súhrnný výkaz), firme mimo EÚ ako službu mimo SR. Krátkodobý nájom do 30 dní sa zdaňuje tam, kde sa auto odovzdá, teda na Slovensku s DPH, aj pri zahraničnom klientovi (§ 16 ods. 2). Režim DPH sa nastaví pri zmluve alebo krátkodobom prenájme; po vyfakturovaní sa už nedá zmeniť. <span class="predpoklad">PREDPOKLAD</span> (auto sa vždy odovzdáva na Slovensku)</li>
            <li><b>EČV</b> má 8 znakov a tretí je medzera (<b>BL 123AB</b>). Zápis bez medzery alebo s pomlčkou sa upraví automaticky. EČV je povinné; bez neho môže auto ostať iba dočasne, keď sa jeho EČV presunulo na iné auto. <b>VIN</b> musí mať 17 znakov.</li>
            <li>Faktúry a dobropisy dostávajú čísla za sebou z radu <b>${esc(n.cislo_prefix || 'VF')}RR000000</b> (napr. VF26001734), každý rok od začiatku. Rovnaké číslo sa pošle do POHODY, variabilný symbol = číslice z čísla (26001734). <span class="predpoklad">PREDPOKLAD</span>: dobropisy v rovnakom rade ako faktúry.</li>
            <li>Krátkodobý prenájom má cenu <b>za deň</b> alebo <b>celkovú dohodnutú sumu</b> (zadať sa dá bez DPH aj s DPH). Pri dohodnutej sume sa pri predĺžení alebo neskorom vrátení zadáva cena za dni navyše (predvyplnené pomerne: suma / dni); pri skoršom vrátení sa dohodnutá suma nemení. <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Pred exportom do POHODY musí účtovník každú faktúru <b>skontrolovať v náhľade</b> a označiť. Stiahnuť sa dajú iba skontrolované, kto a kedy kontroloval sa zapíše do histórie.</li>
            <li>Každá faktúra sa do POHODY exportuje iba raz. Stiahnutú dávku je možné stiahnuť znova v rovnakom znení.</li>
            <li><b>Neodoslaná faktúra:</b> ak faktúra zo zmluvy nebola exportovaná do POHODY do 15 dní od dátumu dodania, už sa poslať nedá. Fakturačná dávka jej sumu (aj viac zmeškaných mesiacov) pripočíta k najbližšej faktúre zmluvy a pôvodná faktúra sa označí ako <b>nahradená</b> (do POHODY nepôjde, zostane v evidencii aj s číslom).</li>
            <li>Vystavenú faktúru nie je možné upraviť, zmazať ani stornovať. Chyba sa opravuje dobropisom (pri zmluvách ho navrhne fakturačná dávka).</li>
            <li>Faktúra si uchováva údaje odberateľa a dodávateľa z času vystavenia. Neskoršia zmena adresy ju nezmení.</li>
            <li>Každá zmena, vystavenie a export do POHODY sa zapíše do <b>histórie</b> (kto a kedy). História sa nedá zmazať.</li>
            <li>Odberateľa alebo auto s históriou prenájmov nie je možné zmazať.</li>
            <li><b>Odberatelia bez e-faktúry</b> (§ 85o ods. 2 zákona o DPH): faktúra sa vystaví každému, nič sa neblokuje. Pri Slovenskej informačnej službe a Vojenskom spravodajstve aplikácia výrazne upozorní, že sa e-faktúra neposiela. Pri Ministerstve obrany SR (a odberateľoch označených v karte) menej výrazne upozorní, že treba preveriť, či sa má e-faktúra poslať. Upozornenie je v dávke, pri vystavení, v náhľade aj pri exporte.</li>
          </ol>
          <h2 style="margin-top:16px">Zmluvy a mesačná fakturácia</h2>
          <ol class="pravidla">
            <li>Auto je na zmluve od – do (vrátane). Auto nemôže byť naraz na dvoch zmluvách ani krátkodobo prenajaté.</li>
            <li>Zmluva sa fakturuje buď <b>vopred</b> (začiatkom mesiaca za aktuálny mesiac), alebo <b>za uplynulý mesiac</b>.</li>
            <li><b>Fakturačné obdobie</b> sa volí pri zmluve: kalendárny mesiac, alebo mesiac od začiatku zmluvy (napr. 12.11. – 11.12.), ktorý sa vždy fakturuje celou mesačnou sumou bez ohľadu na počet dní. Pri fakturácii za uplynulé obdobie sa obdobie ponúkne až po jeho skončení.</li>
            <li>Celý kalendárny mesiac = mesačná cena. Neúplný mesiac = mesačná cena / 30 × počet dní (najviac 30), bez ohľadu na dĺžku mesiaca; zaokrúhľuje sa až výsledná suma. Pri vrátení 30. dňa v 31-dňovom mesiaci sa preto dobropis za jeden deň nevystavuje.</li>
            <li>Termín, autá a ceny sa menia iba <b>dodatkom</b> (predĺženie, výmena vozidla, zmena ceny) alebo zápisom <b>vrátenia vozidla</b> (skoršie vrátenie, protokol PDF je nepovinný). Pri výmene sa staré auto počíta do dňa pred výmenou, nové od dňa výmeny. <span class="predpoklad">PREDPOKLAD</span></li>
            <li><b>Predĺženie</b> dodatkom môže platiť pre celú zmluvu alebo iba pre jedno auto. Dni navyše vyfakturuje najbližšia mesačná dávka ako doúčtovanie (cena / 30 × dni pri neúplnom mesiaci). <span class="predpoklad">PREDPOKLAD</span></li>
            <li>Dávka porovná, čo sa malo vyfakturovať, s tým, čo už bolo vyfakturované (bez storien). Kladný rozdiel = faktúra alebo doúčtovanie, záporný = <b>dobropis</b> (napr. pri skoršom vrátení už vyfakturovaného mesiaca, bez ohľadu na to, či je faktúra zaplatená). Dobropis aj doúčtovanie majú v texte číslo pôvodnej faktúry. Dobropis má v texte dni, za ktoré sa peniaze vracajú (napr. pri vrátení 15.12. obdobie 16.12. – 31.12.). Ten istý mesiac sa preto nedá vyfakturovať dvakrát.</li>
            <li><b>Dátum dodania</b>: pri fakturácii vopred prvý deň prenájmu v danom mesiaci (1., alebo napr. 5. ak prenájom začal 5.), pri fakturácii za uplynulý mesiac posledný deň prenájmu v mesiaci. Ak sa faktúra vystavuje neskôr ako 15 dní po tomto dni, dátum dodania sa posunie na deň vystavenia mínus 15 dní, ale iba v rámci toho istého mesiaca. Ak by posun prešiel do ďalšieho mesiaca, položka je zmeškaná (pozri nižšie).</li>
            <li>Ak sa mesiac nestihol vyfakturovať včas, nevystavuje sa so starým dátumom. <b>Pripočíta sa k najbližšej faktúre</b> tej istej zmluvy (faktúra za 2 mesiace): v texte je to uvedené, suma zodpovedá obom mesiacom a dátum dodania je ako pri bežnej faktúre za neskorší mesiac.</li>
            <li>Dobropis má dátum vystavenia aj dodania dnešný a odkazuje na pôvodnú faktúru. <span class="predpoklad">PREDPOKLAD</span> (dátumy dobropisu potvrdí účtovníčka)</li>
            <li>K zmluve sa prikladá PDF. Účtovník zaškrtne, že je <b>kompletne podpísaná</b> (dá sa iba s priloženým PDF). Rovnako sa ku každému <b>dodatku</b> priloží PDF a označí podpis. Fakturačná dávka upozorní na zmluvy a dodatky bez podpisu, fakturáciu však nezablokuje.</li>
            <li><b>Odovzdanie auta v ten istý deň:</b> deň vrátenia platí pôvodný zákazník, nový až od nasledujúceho dňa. Zmluva preto môže začať najskôr deň po vrátení auta z krátkodobého prenájmu; krátkodobý prenájom môže začať v posledný deň zmluvy (platí sa od ďalšieho dňa).</li>
          </ol>
        </div>
        <div class="karta" style="margin-top:16px"><h2>Ukážkové dáta</h2>
          <p><b>Doplniť ukážkové zmluvy</b> – pridá 6 ukážkových zmlúv (zahraničná firma, fyzická osoba, SIS, ministerstvo, predčasne ukončená, predĺženie a zmena ceny) aj s ich faktúrami. <b>Nič nezmaže</b>, vaše údaje ostanú. Opakované kliknutie už nič nepridá.</p>
          <button class="hlavne" id="doplnit-demo">Doplniť ukážkové zmluvy</button>
          <p class="tlmene" style="margin-top:18px"><b>Uzavrieť staré ukážkové faktúry</b> – ukážkové faktúry s dátumom dodania starším ako 15 dní sa už do POHODY poslať nedajú. Toto ich označí ako „už v POHODE“. Ak ich neuzavriete, fakturačná dávka ich pripočíta k najbližšej faktúre zmluvy (ako skutočnú neodoslanú faktúru). Nič sa nezmaže. Iba pre ukážkové dáta.</p>
          <button id="uzavriet-stare">Uzavrieť staré ukážkové faktúry</button>
          <p class="tlmene" style="margin-top:18px"><b>Obnoviť ukážkové dáta</b> – zmaže všetky údaje v databáze (aj tie, ktoré ste zadali sami) a vloží znova fiktívne ukážkové dáta s dátumami podľa dnešného dňa.</p>
          <button class="nebezpecne" id="reset">Obnoviť ukážkové dáta</button>
        </div>
      </div>
    </div>`;
  const ukazkaCisla = () => {
    const v = (k) => $(`#form-nast [name="${k}"]`).value.trim();
    const rok = v('cislo_od_rok').slice(-2), od = Math.max(1, Number(v('cislo_od')) || 1);
    $('#ukazka-cisla').innerHTML = `Ďalšia faktúra v roku ${esc(v('cislo_od_rok'))} dostane číslo najmenej <b>${esc(v('cislo_prefix'))}${esc(rok)}${String(od).padStart(6, '0')}</b>.`;
  };
  ['cislo_prefix', 'cislo_od_rok', 'cislo_od'].forEach((k) => $(`#form-nast [name="${k}"]`).addEventListener('input', ukazkaCisla));
  ukazkaCisla();
  $('#ulozit').onclick = () => akcia(() => api('/nastavenia', { method: 'PUT', body: formData($('#form-nast')) }), 'Nastavenia boli uložené.');
  $('#doplnit-demo').onclick = async () => {
    if (!pracuje()) return;
    if (!(await potvrd('Doplniť ukážkové zmluvy', 'Pridá sa 6 ukážkových zmlúv aj s odberateľmi, autami, dodatkami a faktúrami. Existujúce údaje sa <b>nezmažú ani nezmenia</b>. Pokračovať?', 'Áno, doplniť'))) return;
    try { const r = await api('/demo-doplnit', { method: 'POST' }); hlasenie(r.sprava, 'ok'); } catch (e) { hlasenie(e.message, 'chyba'); }
  };
  $('#uzavriet-stare').onclick = async () => {
    if (!pracuje()) return;
    if (!(await potvrd('Uzavrieť staré ukážkové faktúry', 'Faktúry, ktoré čakajú na export a majú dátum dodania starší ako 15 dní, sa označia ako <b>už prenesené do POHODY</b> (zapíše sa do histórie). Skutočné XML sa pre ne nevyrobí. Pokračovať?', 'Áno, uzavrieť'))) return;
    try { const r = await api('/demo-uzavriet-stare', { method: 'POST' }); hlasenie(r.sprava, 'ok'); } catch (e) { hlasenie(e.message, 'chyba'); }
  };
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
let pouzivatelia = [];
const menoPouzivatela = () => (pouzivatelia.find((p) => String(p.id) === localStorage.getItem('pouzivatel')) || {}).meno || '—';
function vykresliPouzivatela() {
  const el = $('#pouzivatel');
  if (!el) return;
  const aktualny = localStorage.getItem('pouzivatel') || '';
  el.innerHTML = `<label for="pouz-select">Pracuje</label><select id="pouz-select"><option value="">— vyberte —</option>${
    pouzivatelia.map((p) => `<option value="${p.id}" ${String(p.id) === aktualny ? 'selected' : ''}>${esc(p.meno)}</option>`).join('')}</select>`;
  $('#pouz-select').onchange = (e) => { localStorage.setItem('pouzivatel', e.target.value); hlasenie(`Pracuje: ${menoPouzivatela()}`); };
}

let pripojene = null;
// ---------- Vyhľadávanie naprieč aplikáciou ----------
let hladanyText = '';
const ghl = document.getElementById('globalne-hladanie');
if (ghl) {
  ghl.addEventListener('input', () => {
    clearTimeout(ghl._t);
    ghl._t = setTimeout(() => {
      hladanyText = ghl.value.trim();
      if (location.hash !== '#hladat') location.hash = '#hladat'; else zobraz();
    }, 300);
  });
  ghl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(ghl._t); hladanyText = ghl.value.trim(); if (location.hash !== '#hladat') location.hash = '#hladat'; else zobraz(); } });
}
const STAV_ZMLUVY_TEXT = { aktivna: ['Aktívna', 's-zeleny'], pripravena: ['Začína neskôr', 's-modry'], ukoncena: ['Ukončená', 's-sivy'], predcasne_ukoncena: ['Predčasne ukončená', 's-oranzovy'] };
function odkazFaktury(f) {
  return `<a href="#nahlad" data-otvor-fakturu="${f.id}" title="Zobraziť náhľad">${esc(f.cislo)}</a>${f.typ === 'dobropis' ? ' <span class="tlmene">(dobropis)</span>' : ''}${f.stav === 'stornovana' ? ' <span class="tlmene">(stornovaná)</span>' : ''}${f.stav === 'nahradena' ? ` <span class="tlmene">(nahradená ${esc(f.nahradena_cislo || '')})</span>` : ''}`;
}
const odkazZmluvy = (id, cislo) => `<a href="#hladat" data-zmluva-detail="${id}">${esc(cislo)}</a>`;
const terminText = (od, doo) => `${datum(od)} – ${doo ? datum(doo) : 'na dobu neurčitú'}`;
stranky.hladat = async () => {
  if (ghl && !ghl.value && hladanyText) ghl.value = hladanyText;
  const q = hladanyText;
  if (q.replace(/\s/g, '').length < 2) {
    obsah.innerHTML = `<div class="hlavicka"><div><h1>Vyhľadávanie</h1><div class="podnadpis">Napíšte vľavo hore EČV, VIN (stačí časť), meno alebo názov odberateľa, IČO, číslo zmluvy alebo faktúry.</div></div></div>`;
    return;
  }
  const r = await api(`/hladat?q=${encodeURIComponent(q)}`);
  if (q !== hladanyText) return; // medzitým sa píše ďalej
  const pocet = r.auta.length + r.odberatelia.length + r.zmluvy.length + r.faktury.length;
  const riadok = (nazov, obsahRiadku) => obsahRiadku ? `<div class="hl-vazba"><span class="hl-vazba-nazov">${nazov}</span><div>${obsahRiadku}</div></div>` : '';
  const zoznamFaktur = (f, spolu) => f.length ? f.map(odkazFaktury).join(', ') + (spolu > f.length ? ` <span class="tlmene">a ďalšie (${spolu - f.length})</span>` : '') : '';
  const skupina = (nadpis, polozky) => polozky.length ? `<h2 class="hl-skupina">${nadpis} <span class="tlmene">(${polozky.length})</span></h2>${polozky.join('')}` : '';
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Vyhľadávanie: „${esc(q)}“</h1><div class="podnadpis">${pocet ? `Nájdené: ${pocet}. Pri každej položke vidíte, čo je k nej viazané. Kliknutím na zmluvu alebo faktúru ju otvoríte.` : 'Nič sa nenašlo. Skúste kratší text, napríklad časť EČV alebo VIN.'}</div></div></div>
    ${skupina('Autá', r.auta.map((a) => `<div class="karta hl-karta">
      <div class="hl-hlava"><b>${esc(a.ecv || '—')}</b> ${esc(a.znacka)} ${esc(a.model)} <span class="tlmene">· VIN <code>${esc(a.vin)}</code></span>${a.predane_dna ? ` ${stitok([`Predané ${datum(a.predane_dna)}`, 's-sivy'])}` : ''}</div>
      ${riadok('Predošlé EČV', (a.ecv_historia || []).filter((h) => h.platne_do).map((h) => `<b>${esc(h.ecv)}</b> ${h.platne_od ? `od ${datum(h.platne_od)} ` : ''}do ${datum(h.platne_do)}`).join('<br>'))}
      ${riadok('Zmluvy', a.zmluvy.map((u) => `${odkazZmluvy(u.id, u.cislo)} · ${esc(u.odberatel)} · ${terminText(u.datum_od, u.datum_do)} · ${u.cena_typ === 'denna' ? `${eur(u.denna_cena)}/deň` : u.cena_typ === 'spolu' ? `suma ${eur(u.suma_spolu)}` : `${eur(u.mesacna_cena)}/mes.`}`).join('<br>'))}
      ${riadok('Krátkodobé prenájmy', a.prenajmy.map((p) => `${esc(p.odberatel)} · ${datum(p.datum_od)} – ${datum(p.datum_do)} · ${STAV_PRENAJMU[p.stav] ? STAV_PRENAJMU[p.stav][0] : esc(p.stav)}${p.faktura_id ? ` · faktúra ${odkazFaktury({ id: p.faktura_id, cislo: p.faktura_cislo })}` : ''}`).join('<br>'))}
      ${riadok('Faktúry', zoznamFaktur(a.faktury, 0))}
      ${!a.zmluvy.length && !a.prenajmy.length ? '<div class="tlmene">Auto zatiaľ nie je na žiadnej zmluve ani v prenájme.</div>' : ''}
    </div>`))}
    ${skupina('Odberatelia', r.odberatelia.map((o) => `<div class="karta hl-karta">
      <div class="hl-hlava"><b>${esc(o.nazov)}</b> <span class="tlmene">· ${o.typ === 'osoba' ? 'fyzická osoba' : o.krajina !== 'SK' ? `zahraničná firma (${esc(o.krajina)})` : 'firma'}${o.ico ? ` · IČO ${esc(o.ico)}` : ''}${o.ic_dph ? ` · IČ DPH ${esc(o.ic_dph)}` : ''} · ${esc(o.ulica || '')}, ${esc(o.psc || '')} ${esc(o.mesto || '')}</span></div>
      ${riadok('Zmluvy', o.zmluvy.map((z) => `${odkazZmluvy(z.id, z.cislo)} ${stitok(STAV_ZMLUVY_TEXT[z.stav] || [z.stav, ''])} · ${esc(z.auta_text || 'bez áut')} · ${terminText(z.datum_od, z.datum_do)}`).join('<br>'))}
      ${riadok('Krátkodobé prenájmy', o.prenajmy.map((p) => `${esc(p.auto)} · ${datum(p.datum_od)} – ${datum(p.datum_do)} · ${STAV_PRENAJMU[p.stav] ? STAV_PRENAJMU[p.stav][0] : esc(p.stav)}`).join('<br>'))}
      ${riadok(`Faktúry`, zoznamFaktur(o.faktury, o.faktury_pocet))}
      ${!o.zmluvy.length && !o.prenajmy.length && !o.faktury_pocet ? '<div class="tlmene">Zatiaľ bez zmlúv, prenájmov a faktúr.</div>' : ''}
    </div>`))}
    ${skupina('Zmluvy', r.zmluvy.map((z) => `<div class="karta hl-karta">
      <div class="hl-hlava">${odkazZmluvy(z.id, z.cislo)} ${stitok(STAV_ZMLUVY_TEXT[z.stav] || [z.stav, ''])} · <b>${esc(z.odberatel)}</b> <span class="tlmene">· ${terminText(z.datum_od, z.datum_do)}</span></div>
      ${riadok('Autá', esc(z.auta_text || '—'))}
    </div>`))}
    ${skupina('Faktúry', r.faktury.map((f) => `<div class="karta hl-karta">
      <div class="hl-hlava">${odkazFaktury(f)} · <b>${esc(f.odberatel)}</b> <span class="tlmene">· vystavená ${datum(f.datum_vystavenia)} · ${eur(f.spolu)} s DPH · ${f.pohoda ? 'v POHODE' : 'čaká na export'}</span></div>
      ${riadok(f.zmluva_cislo ? 'Zmluva' : 'Auto', f.zmluva_cislo ? `${odkazZmluvy(f.zmluva_id, f.zmluva_cislo)} · ${esc(f.ecv || '')}` : esc(f.ecv || ''))}
    </div>`))}`;
  obsah.querySelectorAll('[data-zmluva-detail]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); detailZmluvy(b.dataset.zmluvaDetail); }; });
};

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
    if (s.migracie && s.migracie.stav === 'chyba') hlasenie(`Databázu sa nepodarilo automaticky aktualizovať: ${s.migracie.sprava}`, 'chyba');
    else if (s.migracie && s.migracie.pouzite && s.migracie.pouzite.length) hlasenie(s.migracie.sprava, 'ok');
    if (s.verzia) $('#stav-db').title = `Verzia aplikácie ${s.verzia}. ${s.migracie ? s.migracie.sprava : ''}`;
    pouzivatelia = await api('/pouzivatelia').catch(() => []);
    if (!pouzivatelia.some((p) => String(p.id) === localStorage.getItem('pouzivatel'))) localStorage.removeItem('pouzivatel');
    vykresliPouzivatela();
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

// ---------- Nahrávanie PDF pretiahnutím myšou (drag and drop) ----------
// Každé pole na PDF sa zmení na plochu, kam sa dá súbor pretiahnuť; kliknutím sa otvorí výber súboru ako doteraz.
// Pretiahnutý súbor sa vloží do poľa a spustí sa rovnaká akcia ako pri výbere kliknutím.
function pripravDropZony(koren = document) {
  koren.querySelectorAll('input[type=file][accept*="pdf"]:not([data-drop])').forEach((inp) => {
    inp.dataset.drop = '1';
    let zona = inp.closest('label');
    if (zona) {
      zona.classList.add('drop-zona', 'drop-male');
      zona.insertAdjacentHTML('beforeend', '<span class="drop-hint">alebo pretiahnite PDF sem</span>');
    } else {
      // viditeľné pole vo formulári: nahradí sa veľkou plochou
      zona = document.createElement('label');
      zona.className = 'drop-zona drop-velka';
      zona.innerHTML = '<span class="drop-ikona">📄</span><span class="drop-text"><b>Pretiahnite PDF sem</b> alebo kliknite a vyberte súbor</span>';
      inp.parentNode.insertBefore(zona, inp);
      zona.appendChild(inp);
      inp.hidden = true;
      inp.addEventListener('change', () => {
        const f = inp.files && inp.files[0];
        zona.querySelector('.drop-text').innerHTML = f ? `📎 <b>${esc(f.name)}</b> <span class="tlmene">– vybrané, uloží sa tlačidlom Uložiť</span>` : '<b>Pretiahnite PDF sem</b> alebo kliknite a vyberte súbor';
        zona.classList.toggle('drop-vybrane', Boolean(f));
      });
    }
    const nad = (e) => { e.preventDefault(); e.stopPropagation(); zona.classList.add('drop-nad'); };
    zona.addEventListener('dragenter', nad);
    zona.addEventListener('dragover', nad);
    zona.addEventListener('dragleave', (e) => { if (!zona.contains(e.relatedTarget)) zona.classList.remove('drop-nad'); });
    zona.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); zona.classList.remove('drop-nad');
      const subory = [...(e.dataTransfer && e.dataTransfer.files || [])];
      if (!subory.length) return;
      const pdf = subory.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
      if (!pdf.length) return hlasenie('Pretiahnite súbor vo formáte PDF.', 'chyba');
      const dt = new DataTransfer();
      (inp.multiple ? pdf : pdf.slice(0, 1)).forEach((f) => dt.items.add(f));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}
// polia vznikajú v oknách a stránkach priebežne
new MutationObserver(() => pripravDropZony()).observe(document.body, { childList: true, subtree: true });
// súbor pustený mimo plochy nesmie otvoriť PDF v prehliadači (a zavrieť tak aplikáciu)
['dragover', 'drop'].forEach((t) => window.addEventListener(t, (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); }));
