'use strict';
// =====================================================================
// Zmluvy (dlhodobý nájom), dodatky a mesačná fakturačná dávka
// Používa pomocné funkcie z app.js (api, okno, esc, eur, datum, stitok…).
// =====================================================================

const MESIACE = ['január', 'február', 'marec', 'apríl', 'máj', 'jún', 'júl', 'august', 'september', 'október', 'november', 'december'];
const mesiacText = (iso) => (iso ? `${MESIACE[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');
const mesiacKratko = (iso) => (iso ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
const posunMesiac = (iso, n) => { const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
const FAKTURACIA = { vopred: ['Vopred (začiatkom mesiaca)', 's-modry'], pozadu: ['Za uplynulý mesiac', 's-oranzovy'] };
const STAV_ZMLUVY = { aktivna: ['Aktívna', 's-zeleny'], pripravena: ['Začne ' , 's-modry'], ukoncena: ['Ukončená', 's-sivy'] };
const DRUH = {
  faktura: ['Nájom', 's-modry'],
  douctovanie: ['Doúčtovanie', 's-oranzovy'],
  dobropis: ['Dobropis', 's-cerveny'],
  vyfakturovane: ['Vyfakturované', 's-zeleny'],
};
const TYP_DODATKU = {
  predlzenie: 'Predĺženie zmluvy',
  skorsie_vratenie: 'Skoršie vrátenie vozidla',
  vymena_vozidla: 'Výmena vozidla',
  zmena_ceny: 'Zmena mesačnej ceny',
};
const terminZmluvy = (z) => `${datum(z.datum_od)} – ${z.datum_do ? datum(z.datum_do) : 'na dobu neurčitú'}`;
const stavZmluvy = (z) => z.stav === 'pripravena' ? stitok([`Začína ${datum(z.datum_od)}`, 's-modry']) : stitok(STAV_ZMLUVY[z.stav]);
const druhRiadku = (r) => {
  if (r.druh === 'faktura' && !r.cely_mesiac) return stitok(['Pomerná časť', 's-modry']);
  if (r.druh === 'faktura') return stitok(['Mesačný nájom', 's-modry']);
  return stitok(DRUH[r.druh]);
};
const pracuje = () => {
  if (localStorage.getItem('pouzivatel')) return true;
  hlasenie('Najprv vyberte vľavo dole, kto pracuje.', 'chyba');
  return false;
};
const posledneOkno = () => [...document.querySelectorAll('.prekrytie')].pop();
const stavPodpisu = (z) => z.podpisana ? stitok(['Podpísaná', 's-zeleny'])
  : Number(z.pocet_priloh) ? stitok(['Chýba podpis', 's-cerveny']) : stitok(['Chýba PDF', 's-cerveny']);
const velkostText = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.ceil(b / 1024)} kB`);
// Načíta PDF zo vstupu typu file ako base64 a nahrá ho k zmluve
function nahrajPdf(zmluvaId, subor) {
  return new Promise((resolve, reject) => {
    if (!subor) return reject(new Error('Vyberte súbor PDF.'));
    if (subor.size > 10 * 1024 * 1024) return reject(new Error('Súbor je väčší ako 10 MB.'));
    const r = new FileReader();
    r.onload = () => api(`/zmluvy/${zmluvaId}/prilohy`, { method: 'POST', body: { nazov: subor.name, obsah: r.result } }).then(resolve, reject);
    r.onerror = () => reject(new Error('Súbor sa nepodarilo načítať.'));
    r.readAsDataURL(subor);
  });
}

// ---------- Zoznam zmlúv ----------
let filterZmluv = 'aktivne';
stranky.zmluvy = async () => {
  const vsetky = await api('/zmluvy');
  const filtre = {
    aktivne: ['Aktívne', (z) => z.stav === 'aktivna'],
    pripravene: ['Začínajú neskôr', (z) => z.stav === 'pripravena'],
    ukoncene: ['Ukončené', (z) => z.stav === 'ukoncena'],
    vsetky: ['Všetky', () => true],
  };
  const riadky = vsetky.filter(filtre[filterZmluv][1]);
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Zmluvy</h1><div class="podnadpis">Dlhodobý nájom s mesačnou fakturáciou. Zmeny sa robia dodatkami a premietnu sa do najbližšej fakturačnej dávky.</div></div>
      <div><a class="tlacidlo" href="#davka">Fakturačná dávka →</a> <button class="hlavne" id="nova">+ Nová zmluva</button></div></div>
    ${vsetky.some((z) => !z.podpisana && z.stav !== 'ukoncena') ? `<div class="chyba-box">Zmluvy bez podpísaného PDF: ${vsetky.filter((z) => !z.podpisana && z.stav !== 'ukoncena').map((z) => `<b>${esc(z.cislo)}</b> (${esc(z.odberatel)}, ${Number(z.pocet_priloh) ? 'PDF je priložené, chýba označenie podpisu' : 'chýba PDF'})`).join(', ')}.</div>` : ''}
    <div class="filtre">${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filterZmluv ? 'zvoleny' : ''}">${n} (${vsetky.filter(f).length})</button>`).join('')}</div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Zmluva</th><th>Odberateľ</th><th>Autá</th><th>Termín</th><th>Fakturácia</th><th class="cislo">Mesačne bez DPH</th><th>Vyfakturované do</th><th>Zmluva (PDF)</th><th>Stav</th><th></th></tr></thead>
      <tbody>${riadky.map((z) => `<tr>
        <td><a href="#zmluvy" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a>${z.pocet_dodatkov ? `<div class="tlmene">${z.pocet_dodatkov} ${z.pocet_dodatkov === 1 ? 'dodatok' : z.pocet_dodatkov < 5 ? 'dodatky' : 'dodatkov'}</div>` : ''}</td>
        <td>${esc(z.odberatel)}${z.poznamka ? `<div class="tlmene">${esc(z.poznamka)}</div>` : ''}</td>
        <td>${esc(z.auta_text || '—')}<div class="tlmene">${z.pocet_aut} ${z.pocet_aut === 1 ? 'auto' : z.pocet_aut >= 2 && z.pocet_aut <= 4 ? 'autá' : 'áut'}</div></td>
        <td>${terminZmluvy(z)}</td>
        <td>${stitok(FAKTURACIA[z.fakturacia])}</td>
        <td class="cislo">${eur(z.mesacne_spolu)}</td>
        <td>${z.vyfakturovane_do ? mesiacKratko(z.vyfakturovane_do) : '<span class="tlmene">zatiaľ nič</span>'}</td>
        <td>${stavPodpisu(z)}</td>
        <td>${stavZmluvy(z)}</td>
        <td class="akcie"><button class="male" data-detail="${z.id}">Detail a dodatky</button></td></tr>`).join('')
        || '<tr><td colspan="10" class="prazdne">Žiadne zmluvy.</td></tr>'}</tbody>
    </table></div>`;
  $('#nova').onclick = () => novaZmluva();
  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filterZmluv = b.dataset.filter; zobraz(); }; });
  obsah.querySelectorAll('[data-detail]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); detailZmluvy(b.dataset.detail); }; });
};

// ---------- Nová zmluva ----------
async function novaZmluva() {
  if (!pracuje()) return;
  let odberatelia;
  try { odberatelia = await api('/odberatelia'); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const telo = `
    <div class="riadok">
      <div class="pole"><label>Odberateľ *</label><select name="odberatel_id"><option value="">— vyberte —</option>
        ${odberatelia.map((o) => `<option value="${o.id}">${esc(o.nazov)}</option>`).join('')}</select></div>
      <div class="pole"><label>Číslo zmluvy</label><input name="cislo" placeholder="pridelí sa automaticky (ZML-rok-poradie)"></div>
    </div>
    <div class="riadok3">
      <div class="pole"><label>Začiatok zmluvy *</label><input type="date" name="datum_od" value="${dnes()}"></div>
      <div class="pole"><label>Koniec zmluvy <span class="tlmene">(prázdne = neurčito)</span></label><input type="date" name="datum_do"></div>
      <div class="pole"><label>Fakturácia *</label><select name="fakturacia">
        <option value="vopred">Vopred – začiatkom mesiaca za aktuálny mesiac</option>
        <option value="pozadu">Pozadu – za uplynulý mesiac</option></select></div>
    </div>
    <div class="pole"><label>Autá na zmluve * <span class="tlmene" id="zm-volne"></span></label>
      <div id="zm-auta"></div>
      <button type="button" class="male" id="zm-pridat" style="margin-top:6px">+ Pridať ďalšie auto</button></div>
    <div class="pole"><label>Poznámka</label><input name="poznamka"></div>
    <div class="riadok">
      <div class="pole"><label>Zmluva v PDF <span class="tlmene">(dá sa priložiť aj neskôr)</span></label><input type="file" id="zm-pdf" accept="application/pdf,.pdf"></div>
      <div class="pole"><label>&nbsp;</label><label class="zaskrtnutie"><input type="checkbox" id="zm-podpisana"> Zmluva je kompletne podpísaná (oboma stranami)</label></div>
    </div>
    <div class="suhrn" id="zm-suhrn"></div>
    <p class="tlmene">Celý kalendárny mesiac sa fakturuje mesačnou cenou. Neúplný mesiac (začiatok, koniec, výmena auta) sa počíta pomerne: počet dní × mesačná cena / 30.</p>`;
  const promise = okno({
    nadpis: 'Nová zmluva', telo,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť zmluvu', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        const vozidla = [...ctx.el.querySelectorAll('.zm-riadok')].map((r) => ({
          auto_id: $('select', r).value, mesacna_cena: $('input', r).value,
        })).filter((v) => v.auto_id || v.mesacna_cena);
        if (!d.odberatel_id) throw new Error('Vyberte odberateľa.');
        if (!vozidla.length) throw new Error('Pridajte na zmluvu aspoň jedno auto.');
        const pdf = $('#zm-pdf', ctx.el).files[0];
        const podpisana = $('#zm-podpisana', ctx.el).checked;
        if (podpisana && !pdf) throw new Error('Ak je zmluva podpísaná, priložte jej PDF.');
        if (pdf && !/\.pdf$/i.test(pdf.name)) throw new Error('Priložiť je možné iba súbor PDF.');
        const z = await api('/zmluvy', { method: 'POST', body: { ...d, vozidla } });
        let upoz = '';
        try {
          if (pdf) await nahrajPdf(z.id, pdf);
          if (podpisana) await api(`/zmluvy/${z.id}/podpis`, { method: 'POST', body: { podpisana: true } });
        } catch (e) { upoz = ` PDF sa nepodarilo uložiť: ${e.message} Priložte ho v detaile zmluvy.`; }
        ctx.zavri(true);
        hlasenie(`Zmluva ${z.cislo} bola uložená.${upoz}`, upoz ? 'chyba' : 'ok');
        if (location.hash !== '#zmluvy') location.hash = '#zmluvy'; else zobraz();
      },
    }],
  });
  const el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  const od = $('[name=datum_od]', el), doo = $('[name=datum_do]', el), zoznam = $('#zm-auta', el);
  let volne = [];
  const suhrn = () => {
    const ceny = [...el.querySelectorAll('.zm-riadok input')].map((i) => Number(i.value || 0));
    const spolu = ceny.reduce((a, b) => a + b, 0);
    $('#zm-suhrn', el).innerHTML = `Mesačne spolu <b>${eur(spolu)}</b> bez DPH · denná sadzba pre neúplný mesiac = mesačná cena / 30`;
  };
  const moznosti = (zvolene) => '<option value="">— vyberte auto —</option>' + volne.map((a) =>
    `<option value="${a.id}" ${String(a.id) === String(zvolene) ? 'selected' : ''}>${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv || 'bez EČV')} · VIN …${esc(a.vin.slice(-6))}</option>`).join('');
  const pridajRiadok = () => {
    const r = document.createElement('div');
    r.className = 'zm-riadok';
    r.innerHTML = `<select>${moznosti('')}</select><input type="number" step="0.01" min="0" placeholder="mesačná cena bez DPH (€)"><button type="button" class="male nebezpecne" title="Odobrať">×</button>`;
    $('select', r).onchange = suhrn;
    $('input', r).oninput = suhrn;
    $('button', r).onclick = () => { r.remove(); suhrn(); };
    zoznam.appendChild(r);
  };
  const nacitaj = async () => {
    try { volne = await api(`/volne-auta?typ=zmluva&od=${od.value}${doo.value ? `&do=${doo.value}` : ''}`); } catch { volne = []; }
    $('#zm-volne', el).textContent = `– v tomto termíne je voľných ${volne.length} áut`;
    el.querySelectorAll('.zm-riadok select').forEach((s) => { const v = s.value; s.innerHTML = moznosti(v); });
  };
  od.onchange = nacitaj; doo.onchange = nacitaj;
  $('#zm-pridat', el).onclick = pridajRiadok;
  await nacitaj();
  pridajRiadok();
  suhrn();
  return promise;
}

// ---------- Detail zmluvy ----------
async function detailZmluvy(id) {
  let d;
  try { d = await api(`/zmluvy/${id}`); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const z = d.zmluva;
  const dnesD = dnes();
  const otvorene = d.auta.filter((u) => !u.datum_do || u.datum_do >= dnesD || u.datum_do >= (z.datum_do || u.datum_do));
  const rozpis = d.rozpis.slice().reverse();
  const telo = `
    <div class="zm-hlavicka">
      <div><div class="tlmene">Odberateľ</div><b>${esc(z.odberatel)}</b></div>
      <div><div class="tlmene">Termín</div><b>${terminZmluvy(z)}</b></div>
      <div><div class="tlmene">Fakturácia</div>${stitok(FAKTURACIA[z.fakturacia])}</div>
      <div><div class="tlmene">Mesačne</div><b>${eur(z.mesacne_spolu)}</b> <span class="tlmene">bez DPH</span></div>
      <div><div class="tlmene">Stav</div>${stavZmluvy(z)}</div>
    </div>
    ${z.poznamka ? `<p class="tlmene">${esc(z.poznamka)}</p>` : ''}
    <div class="zm-podpis ${z.podpisana ? 'ok' : 'chyba'}">
      <div class="zm-podpis-stav">
        <label class="zaskrtnutie"><input type="checkbox" id="zm-podpis" ${z.podpisana ? 'checked' : ''}> <b>Zmluva je kompletne podpísaná</b></label>
        <div class="tlmene">${z.podpisana ? `Označil(a) ${esc(z.podpisana_oznacil || '—')}, ${casText(z.podpisana_kedy)}` : d.prilohy.length ? 'PDF je priložené, účtovník ešte neoznačil podpis.' : 'Chýba PDF zmluvy. Pred fakturáciou sa zobrazí upozornenie.'}</div>
      </div>
      <div class="zm-pdf">
        ${d.prilohy.map((x) => `<div><a href="/api/prilohy/${x.id}" target="_blank">📄 ${esc(x.nazov_suboru)}</a> <span class="tlmene">${velkostText(x.velkost)} · ${datum(x.nahrane)}</span>
          <button class="male nebezpecne" data-zmaz-pdf="${x.id}" title="Zmazať PDF">×</button></div>`).join('') || '<div class="tlmene">Žiadne PDF</div>'}
        <label class="tlacidlo male" style="cursor:pointer">+ Priložiť PDF<input type="file" id="zm-pdf-novy" accept="application/pdf,.pdf" hidden></label>
      </div>
    </div>
    <div class="zm-akcie">
      <b>Pridať dodatok:</b>
      ${Object.entries(TYP_DODATKU).map(([k, n]) => `<button class="male" data-dodatok="${k}">${n}</button>`).join('')}
    </div>
    <h3>Autá na zmluve</h3>
    <div class="tabulka-obal"><table>
      <thead><tr><th>Auto</th><th>EČV / VIN</th><th>Od</th><th>Do</th><th class="cislo">Mesačne</th><th class="cislo">Denne (/30)</th><th>Zmeny</th></tr></thead>
      <tbody>${d.auta.map((u) => `<tr style="${u.datum_do && u.datum_do < dnesD ? 'opacity:.6' : ''}">
        <td>${esc(u.znacka)} ${esc(u.model)}</td><td>${esc(u.ecv_v_case || u.ecv_teraz || '—')}<div class="tlmene"><code>${esc(u.vin)}</code></div></td>
        <td>${datum(u.datum_od)}</td><td>${u.datum_do ? datum(u.datum_do) : 'neurčito'}</td>
        <td class="cislo">${eur(u.mesacna_cena)}</td><td class="cislo">${eur(Math.round(u.mesacna_cena / 30 * 100) / 100)}</td>
        <td class="tlmene">${[u.dodatok_poradie && `pridané dodatkom č. ${u.dodatok_poradie}`, u.zmena_dodatok_poradie && `zmenené dodatkom č. ${u.zmena_dodatok_poradie}`].filter(Boolean).join(', ') || 'pôvodná zmluva'}</td></tr>`).join('')}</tbody>
    </table></div>
    <h3>Dodatky</h3>
    ${d.dodatky.length ? `<ol class="zm-dodatky">${d.dodatky.map((x) => `<li><b>Dodatok č. ${x.poradie}</b> · ${esc(TYP_DODATKU[x.typ])} · účinnosť ${datum(x.ucinnost)}<div>${esc(x.popis)}</div><div class="tlmene">${casText(x.vytvorene)}</div></li>`).join('')}</ol>`
      : '<div class="prazdne">Zatiaľ bez dodatkov.</div>'}
    <h3>Fakturácia po mesiacoch <span class="tlmene" style="font-weight:400">(stav k dnešnému dňu)</span></h3>
    <div class="tabulka-obal"><table>
      <thead><tr><th>Mesiac</th><th>Auto</th><th>Obdobie</th><th class="cislo">Dni</th><th class="cislo">Nárok</th><th class="cislo">Vyfakturované</th><th class="cislo">Rozdiel</th><th>Stav</th></tr></thead>
      <tbody>${rozpis.map((r) => `<tr>
        <td>${mesiacKratko(r.mesiac)}</td><td>${esc(r.auto)} <span class="tlmene">${esc(r.ecv || '')}</span></td>
        <td>${r.obdobie_od ? `${datum(r.obdobie_od)} – ${datum(r.obdobie_do)}` : '—'}</td><td class="cislo">${r.cely_mesiac ? 'celý' : r.dni}</td>
        <td class="cislo">${eur(r.narok)}</td><td class="cislo">${eur(r.vyfakturovane)}</td>
        <td class="cislo" style="${Number(r.rozdiel) ? 'font-weight:700' : ''}">${Number(r.rozdiel) ? eur(r.rozdiel) : '—'}</td>
        <td>${Number(r.rozdiel) === 0 ? stitok(DRUH.vyfakturovane) : r.po_lehote ? stitok(['Po lehote', 's-cerveny']) : `${druhRiadku(r)} <span class="tlmene">v dávke</span>`}</td></tr>`).join('')
        || '<tr><td colspan="8" class="prazdne">Zatiaľ nie je čo fakturovať.</td></tr>'}</tbody>
    </table></div>
    <h3>Faktúry a dobropisy</h3>
    ${d.faktury.length ? `<div class="tabulka-obal"><table>
      <thead><tr><th>Interné č.</th><th>Druh</th><th>Obdobie</th><th>Vystavená</th><th class="cislo">Spolu</th><th>Stav</th></tr></thead>
      <tbody>${d.faktury.map((f) => `<tr style="${f.stav === 'stornovana' ? 'opacity:.6' : ''}">
        <td><a href="/faktura.html?id=${f.id}" target="_blank"><b>${esc(f.cislo)}</b></a></td>
        <td>${f.typ === 'dobropis' ? stitok(['Dobropis', 's-cerveny']) + (f.povodna_cislo ? `<div class="tlmene">k ${esc(f.povodna_cislo)}</div>` : '') : 'Faktúra'}</td>
        <td>${mesiacKratko(f.obdobie)}</td><td>${datum(f.datum_vystavenia)}</td><td class="cislo">${eur(f.spolu)}</td><td>${stavFaktury(f)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="prazdne">Zatiaľ žiadne faktúry.</div>'}`;
  okno({
    nadpis: `Zmluva ${z.cislo}`,
    telo,
    tlacidla: [
      ...(d.faktury.length ? [] : [{ text: 'Zmazať zmluvu', trieda: 'nebezpecne', akcia: async (ctx) => {
        if (!(await potvrd('Zmazať zmluvu', `Naozaj zmazať zmluvu <b>${esc(z.cislo)}</b>? Zmluva zatiaľ nemá žiadne faktúry.`, 'Zmazať', 'nebezpecne'))) return;
        await api(`/zmluvy/${z.id}`, { method: 'DELETE' });
        ctx.zavri(true); hlasenie(`Zmluva ${z.cislo} bola zmazaná.`, 'ok'); zobraz();
      } }]),
      { text: 'Upraviť číslo a poznámku', akcia: async (ctx) => { ctx.zavri(true); upravZmluvu(z); } },
      { text: 'História', akcia: async () => oknoHistorie('zmluvy', z.id) },
      { text: 'Zavrieť', trieda: 'hlavne' },
    ],
  });
  const el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  el.querySelectorAll('[data-dodatok]').forEach((b) => {
    b.onclick = () => formDodatok(d, b.dataset.dodatok, otvorene);
  });
  const obnov = () => { el.remove(); detailZmluvy(z.id); if (['#zmluvy', '#davka', '#prehlad', ''].includes(location.hash)) zobraz(); };
  $('#zm-podpis', el).onchange = async (e) => {
    if (!pracuje()) { e.target.checked = !e.target.checked; return; }
    try {
      await api(`/zmluvy/${z.id}/podpis`, { method: 'POST', body: { podpisana: e.target.checked } });
      hlasenie(e.target.checked ? `Zmluva ${z.cislo} je označená ako podpísaná.` : `Označenie podpisu zmluvy ${z.cislo} bolo zrušené.`, 'ok');
      obnov();
    } catch (err) { e.target.checked = !e.target.checked; hlasenie(err.message, 'chyba'); }
  };
  $('#zm-pdf-novy', el).onchange = async (e) => {
    if (!pracuje()) return;
    try { await nahrajPdf(z.id, e.target.files[0]); hlasenie('PDF bolo priložené.', 'ok'); obnov(); } catch (err) { hlasenie(err.message, 'chyba'); }
  };
  el.querySelectorAll('[data-zmaz-pdf]').forEach((b) => {
    b.onclick = async () => {
      if (!pracuje()) return;
      if (!(await potvrd('Zmazať PDF', 'Naozaj zmazať priložené PDF zmluvy?', 'Zmazať', 'nebezpecne'))) return;
      try { await api(`/prilohy/${b.dataset.zmazPdf}`, { method: 'DELETE' }); hlasenie('PDF bolo zmazané.', 'ok'); obnov(); } catch (err) { hlasenie(err.message, 'chyba'); }
    };
  });
}

function upravZmluvu(z) {
  okno({
    nadpis: `Upraviť zmluvu ${z.cislo}`,
    telo: `<div class="pole"><label>Číslo zmluvy</label><input name="cislo" value="${esc(z.cislo)}"></div>
      <div class="pole"><label>Poznámka</label><input name="poznamka" value="${esc(z.poznamka || '')}"></div>
      <p class="tlmene">Termín, autá a ceny sa menia iba dodatkom, aby bolo jasné, odkedy zmena platí a ako sa premietne do fakturácie.</p>`,
    tlacidla: [{ text: 'Späť' }, { text: 'Uložiť', trieda: 'hlavne', akcia: async (ctx) => {
      await api(`/zmluvy/${z.id}`, { method: 'PUT', body: formData(ctx.el) });
      ctx.zavri(true); hlasenie('Zmluva bola upravená.', 'ok'); detailZmluvy(z.id); if (location.hash === '#zmluvy') stranky.zmluvy();
    } }],
  });
}

// ---------- Dodatok ----------
async function formDodatok(d, typ, otvorene) {
  if (!pracuje()) return;
  const z = d.zmluva;
  const dnesD = dnes();
  const aktualne = d.auta.filter((u) => !u.datum_do || u.datum_do >= dnesD);
  const zoznamAut = (aktualne.length ? aktualne : d.auta);
  const autoMoznost = (u) => `<option value="${u.id}" data-cena="${u.mesacna_cena}" data-do="${u.datum_do || ''}">${esc(u.znacka)} ${esc(u.model)} · ${esc(u.ecv_v_case || u.ecv_teraz || 'bez EČV')} · ${eur(u.mesacna_cena)}/mes.</option>`;
  let telo = '';
  if (typ === 'predlzenie') {
    telo = `<p>Zmluva je teraz do <b>${z.datum_do ? datum(z.datum_do) : 'neurčito'}</b>. Predĺžia sa všetky autá, ktoré sú na zmluve až do jej konca.</p>
      <div class="pole"><label>Nový posledný deň zmluvy *</label><input type="date" name="datum" value="${z.datum_do ? pridajDni(z.datum_do, 30) : ''}"></div>`;
  } else if (typ === 'skorsie_vratenie') {
    telo = `<div class="pole"><label>Ktoré auto sa vracia</label><select name="usek_id"><option value="">Všetky autá na zmluve (ukončenie zmluvy)</option>${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="pole"><label>Deň vrátenia (posledný deň nájmu) *</label><input type="date" name="datum" value="${dnesD}"></div>
      <p class="tlmene">Ak bol mesiac už vyfakturovaný vopred, v najbližšej dávke sa vystaví <b>dobropis</b> v pomernej výške. Ak ešte vyfakturovaný nebol, faktúra sa vystaví iba za dni do vrátenia.</p>`;
  } else if (typ === 'vymena_vozidla') {
    telo = `<div class="pole"><label>Pôvodné auto *</label><select name="usek_id">${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="riadok">
        <div class="pole"><label>Nové auto od (prvý deň) *</label><input type="date" name="datum" value="${dnesD}"></div>
        <div class="pole"><label>Nová mesačná cena (€ bez DPH)</label><input type="number" step="0.01" min="0" name="cena"></div>
      </div>
      <div class="pole"><label>Nové auto * <span class="tlmene" id="dd-volne"></span></label><select name="auto_id"></select></div>
      <p class="tlmene">Pôvodné auto sa vyúčtuje do dňa pred výmenou, nové od dňa výmeny (pomerne, cena / 30). Ak bol mesiac vyfakturovaný vopred, rozdiel sa vyrovná dobropisom a faktúrou v najbližšej dávke.</p>`;
  } else {
    telo = `<div class="pole"><label>Auto *</label><select name="usek_id">${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="riadok">
        <div class="pole"><label>Nová cena platí od *</label><input type="date" name="datum" value="${posunMesiac(dnesD, 1)}"></div>
        <div class="pole"><label>Nová mesačná cena (€ bez DPH) *</label><input type="number" step="0.01" min="0" name="cena"></div>
      </div>`;
  }
  telo += `<div class="pole"><label>Poznámka (dôvod)</label><input name="poznamka"></div>`;
  okno({
    nadpis: `${TYP_DODATKU[typ]} – zmluva ${z.cislo}`,
    telo,
    tlacidla: [{ text: 'Späť' }, {
      text: 'Uložiť dodatok', trieda: 'hlavne',
      akcia: async (ctx) => {
        const body = { typ, ...formData(ctx.el) };
        await api(`/zmluvy/${z.id}/dodatok`, { method: 'POST', body });
        document.querySelectorAll('.prekrytie').forEach((p) => p.remove());
        hlasenie('Dodatok bol uložený. Rozdiel vo fakturácii sa vystaví v najbližšej fakturačnej dávke.', 'ok');
        if (location.hash === '#zmluvy' || location.hash === '#davka') zobraz();
        detailZmluvy(z.id);
      },
    }],
  });
  const el = posledneOkno();
  if (typ === 'vymena_vozidla' || typ === 'zmena_ceny') {
    const usek = $('[name=usek_id]', el), cena = $('[name=cena]', el);
    const nastavCenu = () => { if (typ === 'vymena_vozidla') cena.value = usek.selectedOptions[0] ? usek.selectedOptions[0].dataset.cena : ''; };
    usek.addEventListener('change', nastavCenu);
    nastavCenu();
  }
  if (typ === 'vymena_vozidla') {
    const usek = $('[name=usek_id]', el), datumI = $('[name=datum]', el), sel = $('[name=auto_id]', el);
    const nacitaj = async () => {
      const koniec = usek.selectedOptions[0] ? usek.selectedOptions[0].dataset.do : '';
      let volne = [];
      try { volne = await api(`/volne-auta?typ=zmluva&od=${datumI.value}${koniec ? `&do=${koniec}` : ''}`); } catch { volne = []; }
      $('#dd-volne', el).textContent = `– voľných ${volne.length} áut`;
      sel.innerHTML = '<option value="">— vyberte nové auto —</option>' + volne.map((a) =>
        `<option value="${a.id}">${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv || 'bez EČV')} · VIN …${esc(a.vin.slice(-6))}</option>`).join('');
    };
    usek.addEventListener('change', nacitaj);
    datumI.onchange = nacitaj;
    nacitaj();
  }
}

// ---------- Fakturačná dávka ----------
let davkaMesiac = null;
let davkaVyber = null;
stranky.davka = async () => {
  const dnesD = dnes();
  const tento = `${dnesD.slice(0, 7)}-01`;
  if (!davkaMesiac) davkaMesiac = tento;
  const d = await api(`/davka?mesiac=${davkaMesiac}`);
  const pripravene = d.doklady.filter((x) => x.polozky.length);
  if (!davkaVyber || davkaVyber.mesiac !== d.mesiac) davkaVyber = { mesiac: d.mesiac, zmluvy: new Set(pripravene.map((x) => String(x.zmluva_id))) };
  const vybrane = pripravene.filter((x) => davkaVyber.zmluvy.has(String(x.zmluva_id)));
  const fakt = vybrane.filter((x) => x.typ === 'faktura'), dobr = vybrane.filter((x) => x.typ === 'dobropis');
  const suma = (arr) => arr.reduce((s, x) => s + Number(x.faktura.spolu), 0);
  const blokovane = d.doklady.flatMap((x) => x.blokovane);
  const mesiace = [posunMesiac(tento, -1), tento, posunMesiac(tento, 1)];
  const predch = posunMesiac(d.mesiac, -1);
  const kpi = (nazov, hodnota, pozn, trieda = '') =>
    `<div class="karta ${trieda}"><div class="kpi-nazov">${nazov}</div><div class="kpi-hodnota">${hodnota}</div><div class="kpi-pozn">${pozn}</div></div>`;

  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Fakturačná dávka</h1><div class="podnadpis">Systém porovná zmluvy a dodatky s tým, čo už bolo vyfakturované, a navrhne faktúry a dobropisy. Dátum vystavenia je dnešný.</div></div>
      <a class="tlacidlo" href="#zmluvy">← Zmluvy</a></div>
    <div class="filtre">
      ${mesiace.map((m) => `<button data-mesiac="${m}" class="${m === d.mesiac ? 'zvoleny' : ''}">${mesiacText(m)}${m === tento ? ' (tento mesiac)' : ''}</button>`).join('')}
    </div>
    <div class="suhrn" style="margin-bottom:16px">Dávka za <b>${mesiacText(d.mesiac)}</b>: zmluvy fakturované <b>vopred</b> sa fakturujú za ${mesiacText(d.mesiac)},
      zmluvy fakturované <b>za uplynulý mesiac</b> za ${mesiacText(predch)}. Zahrnú sa aj rozdiely z dodatkov za skoršie mesiace.</div>
    <div class="mriezka kpi" style="grid-template-columns:repeat(4,1fr)">
      ${kpi('Faktúry', fakt.length, eur(suma(fakt)) + ' s DPH')}
      ${kpi('Dobropisy', dobr.length, eur(suma(dobr)) + ' s DPH', dobr.length ? 'varovanie' : '')}
      ${kpi('Spolu', eur(suma(vybrane)), 's DPH, po odpočítaní dobropisov')}
      ${kpi('Bez zmeny', d.vyfakturovane.length, 'zmlúv je už vyfakturovaných')}
    </div>
    ${d.bezPodpisu.length ? `<div class="chyba-box dv-podpis"><b>Pozor, týmto zmluvám chýba podpis:</b>
      <ul>${d.bezPodpisu.map((z) => `<li><a href="#davka" data-detail="${z.id}">${esc(z.cislo)}</a> · ${esc(z.odberatel)} · ${Number(z.pocet_priloh) ? 'PDF je priložené, nie je označené ako kompletne podpísané' : 'chýba PDF zmluvy'}${z.v_davke ? ' · <b>fakturuje sa v tejto dávke</b>' : ''}</li>`).join('')}</ul>
      <div class="tlmene">Fakturovať je možné aj tak, ale zmluvu treba čo najskôr doplniť. Kliknite na číslo zmluvy, priložte PDF a zaškrtnite podpis.</div></div>` : ''}
    ${blokovane.length ? `<div class="chyba-box">Tieto položky sa nevystavia, lebo uplynula lehota 15 dní od dodania (§ 73 zákona o DPH). Treba ich riešiť s účtovníčkou:<br>${blokovane.map((b) => `${esc(b.zmluva_cislo)} · ${esc(b.auto)} · ${mesiacKratko(b.mesiac)} · ${eur(b.rozdiel)}`).join('<br>')}</div>` : ''}
    <div class="karta">
      <div class="nv-toolbar"><h2 style="margin:0">Navrhnuté doklady (${pripravene.length})</h2><span class="spacer"></span>
        <button class="male" id="dv-vsetky">Vybrať všetky</button><button class="male" id="dv-ziadne">Zrušiť výber</button></div>
      ${pripravene.length ? pripravene.map((x) => `
        <div class="dv-doklad ${x.typ}">
          <div class="dv-hlava">
            <label><input type="checkbox" data-zmluva="${x.zmluva_id}" ${davkaVyber.zmluvy.has(String(x.zmluva_id)) ? 'checked' : ''} style="width:auto"></label>
            <div><b>${x.typ === 'dobropis' ? 'Dobropis' : 'Faktúra'}</b> · ${esc(x.odberatel)} · <a href="#davka" data-detail="${x.zmluva_id}">${esc(x.zmluva_cislo)}</a> ${stitok(FAKTURACIA[x.fakturacia])} ${x.bez_podpisu ? stitok([Number(x.bez_podpisu.pocet_priloh) ? 'Zmluva bez podpisu' : 'Chýba PDF zmluvy', 's-cerveny']) : ''}</div>
            <span class="spacer"></span>
            <div class="cislo"><b>${eur(x.faktura.spolu)}</b> <span class="tlmene">s DPH</span></div>
            <button class="male" data-nahlad="${esc(x.kluc)}">Náhľad</button>
          </div>
          <table><thead><tr><th>Auto</th><th>Obdobie</th><th>Druh</th><th>Prečo</th><th class="cislo">Nárok</th><th class="cislo">Už vyfakturované</th><th class="cislo">Bez DPH</th></tr></thead>
          <tbody>${x.polozky.map((p) => `<tr>
            <td>${esc(p.auto)}<div class="tlmene">${esc(p.ecv || '')}</div></td>
            <td>${mesiacKratko(p.mesiac)}<div class="tlmene">${p.obdobie_od ? `${datum(p.obdobie_od)} – ${datum(p.obdobie_do)}` : 'auto už nebolo prenajaté'}</div></td>
            <td>${druhRiadku(p)}</td>
            <td class="dv-preco">${p.dodatok_popis ? `Dodatok č. ${p.dodatok_poradie}: ${esc(p.dodatok_popis)}` : p.cely_mesiac ? 'Mesačný nájom podľa zmluvy' : `${p.dni} dní × ${eur(p.denna)} (cena/30)`}</td>
            <td class="cislo">${eur(p.narok)}</td><td class="cislo">${eur(p.vyfakturovane)}</td><td class="cislo"><b>${eur(p.zaklad)}</b></td></tr>`).join('')}</tbody></table>
          ${x.polozky.some((p) => p.fakturovat_do && p.fakturovat_do <= pridajDni(dnesD, 3)) ? `<div class="pohoda-chyby">⚠ Lehota na vystavenie končí ${datum(x.polozky.map((p) => p.fakturovat_do).filter(Boolean).sort()[0])}</div>` : ''}
        </div>`).join('')
        : `<div class="prazdne">Za ${mesiacText(d.mesiac)} nie je čo fakturovať. Všetky zmluvy sú vyfakturované.</div>`}
      <div class="suhrn" style="margin-top:12px; display:flex; align-items:center; gap:12px; flex-wrap:wrap">
        <div>Vybrané: <b>${fakt.length}</b> faktúr a <b>${dobr.length}</b> dobropisov, spolu <b>${eur(suma(vybrane))}</b></div><span class="spacer"></span>
        <button class="hlavne" id="dv-vystavit" ${vybrane.length ? '' : 'disabled'}>Vystaviť dávku</button>
      </div>
      <p class="tlmene">Vystavené doklady sa objavia vo Faktúrach a v Exporte do POHODY. Rovnaký mesiac sa nedá vyfakturovať dvakrát: systém vždy fakturuje iba rozdiel oproti tomu, čo už bolo vyfakturované.</p>
    </div>
    <div class="mriezka dve" style="margin-top:16px">
      <div class="karta"><h2>Už vyfakturované, bez zmeny</h2>
        ${d.vyfakturovane.length ? `<table><thead><tr><th>Zmluva</th><th>Odberateľ</th><th>Mesiac</th><th class="cislo">Bez DPH</th></tr></thead><tbody>
          ${d.vyfakturovane.map((v) => `<tr><td><a href="#davka" data-detail="${v.zmluva_id}">${esc(v.zmluva_cislo)}</a></td><td>${esc(v.odberatel)}<div class="tlmene">${esc(FAKTURACIA[v.fakturacia][0])}</div></td><td>${mesiacKratko(v.mesiac)}</td><td class="cislo">${eur(v.suma)}</td></tr>`).join('')}
        </tbody></table>` : '<div class="prazdne">—</div>'}
      </div>
      <div class="karta"><h2>Vystavené dávky</h2>
        ${d.davky.length ? `<table><thead><tr><th>Kedy</th><th>Mesiac</th><th>Kto</th><th class="cislo">Faktúry / dobropisy</th><th class="cislo">Spolu</th></tr></thead><tbody>
          ${d.davky.map((x) => `<tr><td>${casText(x.kedy)}</td><td>${mesiacKratko(x.mesiac)}</td><td>${esc(x.pouzivatel)}</td><td class="cislo">${x.pocet_faktur} / ${x.pocet_dobropisov}</td><td class="cislo">${eur(x.suma)}</td></tr>`).join('')}
        </tbody></table>` : '<div class="prazdne">Zatiaľ žiadna dávka.</div>'}
      </div>
    </div>`;

  obsah.querySelectorAll('[data-mesiac]').forEach((b) => { b.onclick = () => { davkaMesiac = b.dataset.mesiac; zobraz(); }; });
  obsah.querySelectorAll('[data-detail]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); detailZmluvy(a.dataset.detail); }; });
  obsah.querySelectorAll('input[data-zmluva]').forEach((c) => {
    c.onchange = () => { if (c.checked) davkaVyber.zmluvy.add(c.dataset.zmluva); else davkaVyber.zmluvy.delete(c.dataset.zmluva); stranky.davka(); };
  });
  const v = $('#dv-vsetky'); if (v) v.onclick = () => { davkaVyber.zmluvy = new Set(pripravene.map((x) => String(x.zmluva_id))); stranky.davka(); };
  const z = $('#dv-ziadne'); if (z) z.onclick = () => { davkaVyber.zmluvy = new Set(); stranky.davka(); };
  obsah.querySelectorAll('[data-nahlad]').forEach((b) => {
    b.onclick = () => {
      const x = d.doklady.find((k) => k.kluc === b.dataset.nahlad);
      x.nahlad.faktura.vystavil = menoPouzivatela();
      okno({ nadpis: `Náhľad – ${x.typ === 'dobropis' ? 'dobropis' : 'faktúra'} ${x.zmluva_cislo}`,
        telo: `<div class="inv-paper"><div class="nahlad-mini">${window.vykresliFakturu(x.nahlad, { navrh: true })}</div></div>`,
        tlacidla: [{ text: 'Zavrieť', trieda: 'hlavne' }] });
      posledneOkno().querySelector('.okno').classList.add('siroke');
    };
  });
  $('#dv-vystavit').onclick = async () => {
    if (!pracuje()) return;
    const nepodp = vybrane.filter((x) => x.bez_podpisu).map((x) => x.zmluva_cislo).filter((v, i, a) => a.indexOf(v) === i);
    const ok = await potvrd('Vystaviť dávku', `Vystaví sa <b>${fakt.length}</b> faktúr a <b>${dobr.length}</b> dobropisov s dnešným dátumom, spolu <b>${eur(suma(vybrane))}</b>. Vystavené doklady už nie je možné upravovať, iba stornovať.${nepodp.length ? `<br><br><span style="color:var(--cervena)"><b>Pozor:</b> zmluvy ${nepodp.map(esc).join(', ')} nemajú podpísané PDF.</span>` : ''}`, 'Vystaviť');
    if (!ok) return;
    try {
      const r = await api('/davka', { method: 'POST', body: { mesiac: d.mesiac, zmluvy: [...new Set(vybrane.map((x) => x.zmluva_id))] } });
      hlasenie(`Vystavené: ${r.faktury.map((f) => `${f.typ === 'dobropis' ? 'dobropis' : 'faktúra'} ${f.cislo}`).join(', ')}. Nájdete ich v Exporte do POHODY.`, 'ok');
      davkaVyber = null;
      zobraz();
    } catch (e) { hlasenie(e.message, 'chyba'); }
  };
};
