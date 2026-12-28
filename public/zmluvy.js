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
const FAKTURACIA_KRATKO = { vopred: ['Vopred', 's-modry'], pozadu: ['Za uplynulý mesiac', 's-oranzovy'] };
const STAV_ZMLUVY = { aktivna: ['Aktívna', 's-zeleny'], pripravena: ['Začne ' , 's-modry'], ukoncena: ['Ukončená', 's-sivy'], predcasne_ukoncena: ['Predčasne ukončená', 's-oranzovy'] };
const DRUH = {
  faktura: ['Nájom', 's-modry'],
  douctovanie: ['Doúčtovanie', 's-oranzovy'],
  dobropis: ['Dobropis', 's-cerveny'],
  vyfakturovane: ['Vyfakturované', 's-zeleny'],
};
const TYP_DODATKU = {
  predlzenie: 'Predĺženie zmluvy',
  skorsie_vratenie: 'Vrátenie vozidla',
  vymena_vozidla: 'Výmena vozidla',
  zmena_ceny: 'Zmena mesačnej ceny',
};
const terminZmluvy = (z) => `${datum(z.datum_od)} – ${z.datum_do ? datum(z.datum_do) : 'na dobu neurčitú'}`;
const stavZmluvy = (z) => z.stav === 'pripravena' ? stitok([`Začína ${datum(z.datum_od)}`, 's-modry']) : stitok(STAV_ZMLUVY[z.stav]);
const druhRiadku = (r, kratko = r.kratkodoba) => {
  if (r.druh === 'faktura' && r.splatka) return stitok([`Splátka č. ${r.splatka.poradie}`, 's-modry']);
  if (r.druh === 'faktura' && kratko) return stitok(['Krátkodobý prenájom', 's-modry']);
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
function nahrajPdf(zmluvaId, subor, dodatokId = null) {
  return new Promise((resolve, reject) => {
    if (!subor) return reject(new Error('Vyberte súbor PDF.'));
    if (subor.size > 10 * 1024 * 1024) return reject(new Error('Súbor je väčší ako 10 MB.'));
    const r = new FileReader();
    r.onload = () => api(`/zmluvy/${zmluvaId}/prilohy`, { method: 'POST', body: { nazov: subor.name, obsah: r.result, dodatok_id: dodatokId } }).then(resolve, reject);
    r.onerror = () => reject(new Error('Súbor sa nepodarilo načítať.'));
    r.readAsDataURL(subor);
  });
}

// ---------- Zoznam zmlúv ----------
let filterZmluv = 'aktivne';
let hladatZmluvy = '';
let typZmluv = ''; // '' = všetky, 'dlhodoba', 'kratkodoba'
// koniec zmluvy na porovnanie: na dobu neurčitú je vždy na konci
const koniecZmluvy = (z) => z.predcasne_ukoncena_k || z.datum_do || '9999-12-31';
const ZORADENIE_ZMLUV = {
  cislo_desc: ['číslo zmluvy (najnovšie)', (a, b) => porovnaj(b.cislo, a.cislo)],
  cislo_asc: ['číslo zmluvy (najstaršie)', (a, b) => porovnaj(a.cislo, b.cislo)],
  odberatel: ['odberateľ A–Z', (a, b) => porovnaj(a.odberatel, b.odberatel) || porovnaj(a.cislo, b.cislo)],
  odberatel_desc: ['odberateľ Z–A', (a, b) => porovnaj(b.odberatel, a.odberatel) || porovnaj(a.cislo, b.cislo)],
  zaciatok_desc: ['začiatok (najnovšie)', (a, b) => porovnaj(b.datum_od, a.datum_od) || porovnaj(b.cislo, a.cislo)],
  zaciatok_asc: ['začiatok (najstaršie)', (a, b) => porovnaj(a.datum_od, b.datum_od) || porovnaj(a.cislo, b.cislo)],
  koniec: ['najskôr končiace', (a, b) => porovnaj(koniecZmluvy(a), koniecZmluvy(b)) || porovnaj(a.cislo, b.cislo)],
  suma: ['suma (najvyššia)', (a, b) => Number(b.kratkodoba_spolu ?? b.mesacne_spolu) - Number(a.kratkodoba_spolu ?? a.mesacne_spolu) || porovnaj(a.cislo, b.cislo)],
  auta: ['počet áut (najviac)', (a, b) => Number(b.pocet_aut) - Number(a.pocet_aut) || porovnaj(a.cislo, b.cislo)],
  vyfakturovane: ['vyfakturované do (najstaršie)', (a, b) => porovnaj(a.vyfakturovane_do || '0000', b.vyfakturovane_do || '0000') || porovnaj(a.cislo, b.cislo)],
};
const textZmluvy = (z) => bezDiakritikyText(`${z.cislo} ${z.typ_zmluvy === 'kratkodoba' ? 'kratkodoby prenajom' : ''} ${z.odberatel} ${z.auta_text || ''} ${String(z.auta_text || '').replace(/\s/g, '')} ${z.vratene_auta || ''} ${z.ecv_predtym || ''} ${String(z.ecv_predtym || '').replace(/\s/g, '')} ${z.poznamka || ''}`);
stranky.zmluvy = async () => {
  const vsetky = (await api('/zmluvy')).filter((z) => z.typ_zmluvy !== 'nahradne'); // náhradné vozidlá majú vlastnú stránku
  const filtre = {
    aktivne: ['Aktívne', (z) => z.stav === 'aktivna'],
    pripravene: ['Začínajú neskôr', (z) => z.stav === 'pripravena'],
    predcasne: ['Predčasne ukončené', (z) => z.stav === 'predcasne_ukoncena'],
    ukoncene: ['Ukončené', (z) => z.stav === 'ukoncena'],
    vsetky: ['Všetky', () => true],
  };
  const sTypom = vsetky.filter((z) => !typZmluv || z.typ_zmluvy === typZmluv);
  const vStave = sTypom.filter(filtre[filterZmluv][1]);
  const vyfiltruj = () => {
    const slova = bezDiakritikyText(hladatZmluvy).split(/\s+/).filter(Boolean);
    return zorad(vStave.filter((z) => slova.every((w) => textZmluvy(z).includes(w))), 'zmluvy', ZORADENIE_ZMLUV);
  };
  const riadky = zorad(vStave, 'zmluvy', ZORADENIE_ZMLUV);
  obsah.innerHTML = `
    <div class="hlavicka"><div><h1>Zmluvy</h1><div class="podnadpis">Dlhodobý nájom s mesačnou fakturáciou aj krátkodobé prenájmy. Zmeny sa robia dodatkami a premietnu sa do najbližšej faktúry.</div></div>
      <div><button class="tl-zmena" id="zmena-vozidla">↩ Vrátenie / zmena vozidla</button> <button id="register-zmluv" title="Všetky PDF zmlúv v jednom ZIP súbore s jednotnými názvami">⬇ Stiahnuť register zmlúv</button> <a class="tlacidlo" href="#davka">Fakturačná dávka →</a> <button class="hlavne" id="nova">+ Nová zmluva</button> <button class="hlavne" id="nova-kratko">+ Krátkodobý prenájom</button></div></div>
    ${(() => {
      const bez = vsetky.filter((z) => !z.podpisana && z.stav !== 'ukoncena' && z.stav !== 'predcasne_ukoncena');
      if (!bez.length) return '';
      return upozornenie({
        text: `<b>${bez.length === 1 ? '1 zmluva' : `${bez.length} ${bez.length < 5 ? 'zmluvy' : 'zmlúv'}`} bez podpísaného PDF</b>`,
        polozky: bez.map((z) => `<a href="#zmluvy" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a> ${esc(z.odberatel)} <span class="tlmene">· ${Number(z.pocet_priloh) ? 'PDF je priložené, chýba označenie podpisu' : 'chýba PDF'}</span>`),
        pomoc: 'Kliknite na číslo zmluvy, priložte PDF a zaškrtnite „kompletne podpísaná“.',
      });
    })()}
    <div class="filtre"><span class="h-popis">Druh</span>${[['', 'Všetky'], ['dlhodoba', 'Dlhodobé'], ['kratkodoba', 'Krátkodobé prenájmy']].map(([k, n]) =>
      `<button data-typ-zmluv="${k}" class="${k === typZmluv ? 'zvoleny' : ''}">${n} (${vsetky.filter((z) => !k || z.typ_zmluvy === k).length})</button>`).join('')}</div>
    <div class="filtre"><span class="h-popis">Stav</span>${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filterZmluv ? 'zvoleny' : ''}">${n} (${sTypom.filter(f).length})</button>`).join('')}</div>
    <div class="filtre" style="align-items:center">
      <input id="zm-hladat" class="hladat" style="max-width:380px" placeholder="Hľadať: číslo zmluvy, odberateľ, EČV, poznámka…" value="${esc(hladatZmluvy)}">
      <span class="tlmene" id="zm-pocet">${riadky.length} ${riadky.length === 1 ? 'zmluva' : riadky.length >= 2 && riadky.length <= 4 ? 'zmluvy' : 'zmlúv'}</span>
      <span class="spacer"></span>${vyberZoradenia('zmluvy', ZORADENIE_ZMLUV)}</div>
    <div class="karta tabulka-obal"><table>
      <thead><tr><th>Zmluva</th><th>Odberateľ</th><th>Autá</th><th>Termín</th><th>Fakturácia</th><th class="cislo">Cena bez DPH</th><th>Stav a podpis</th><th></th></tr></thead>
      <tbody id="zm-telo">${riadky.map((z) => `<tr>
        <td><a href="#zmluvy" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a>${z.pocet_dodatkov ? `<div class="tlmene">${z.pocet_dodatkov} ${z.pocet_dodatkov === 1 ? 'dodatok' : z.pocet_dodatkov < 5 ? 'dodatky' : 'dodatkov'}</div>` : ''}</td>
        <td><b class="vaha-500">${esc(z.odberatel)}</b>${z.poznamka ? `<div class="tlmene orez" style="max-width:220px" title="${esc(z.poznamka)}">${esc(z.poznamka)}</div>` : ''}</td>
        <td class="nowrap">${esc(z.auta_text || '—')}<div class="tlmene">${z.pocet_aut} ${z.pocet_aut === 1 ? 'auto' : z.pocet_aut >= 2 && z.pocet_aut <= 4 ? 'autá' : 'áut'}</div>${z.vratene_auta ? `<div class="vratene-auta" title="Tieto autá boli vrátené skôr, zmluva pokračuje s ostatnými">↩ vrátené: ${esc(z.vratene_auta)}</div>` : ''}</td>
        <td class="nowrap">${datum(z.datum_od)}<div class="tlmene">${z.predcasne_ukoncena_k ? `<b style="color:var(--oranzova)">ukončená ${datum(z.predcasne_ukoncena_k)}</b>` : z.datum_do ? `do ${datum(z.datum_do)}` : 'na dobu neurčitú'}</div></td>
        <td>${jeKratkodoba(z) ? stitok(['Krátkodobý', 's-oranzovy']) + ' ' : ''}${stitok(FAKTURACIA_KRATKO[z.fakturacia])}${stavFakturacie(z)}</td>
        <td class="cislo">${jeKratkodoba(z) ? `${eur(z.kratkodoba_spolu)}<div class="tlmene">za prenájom</div>` : `${eur(z.mesacne_spolu)}<div class="tlmene">mesačne</div>`}</td>
        <td><div class="stitky">${stavZmluvy(z)}${stavPodpisu(z)}</div></td>
        <td class="akcie"><button class="male" data-detail="${z.id}">Detail</button></td></tr>`).join('')
        || '<tr><td colspan="8" class="prazdne">Žiadne zmluvy.</td></tr>'}</tbody>
    </table></div>`;
  $('#nova').onclick = () => novaZmluva();
  $('#nova-kratko').onclick = () => novaZmluva('kratkodoba');
  obsah.querySelectorAll('[data-typ-zmluv]').forEach((b) => { b.onclick = () => { typZmluv = b.dataset.typZmluv; zobraz(); }; });
  $('#register-zmluv').onclick = stiahniRegisterZmluv;
  $('#zmena-vozidla').onclick = () => zmenaVozidla();
  obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filterZmluv = b.dataset.filter; zobraz(); }; });
  obsah.querySelectorAll('[data-detail]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); detailZmluvy(b.dataset.detail); }; });
  // hľadanie bez prekreslenia celej stránky (ostane kurzor v poli): skryjú sa riadky, ktoré nevyhovujú
  $('#zm-hladat').oninput = (e) => {
    hladatZmluvy = e.target.value;
    const ok = new Set(vyfiltruj().map((z) => String(z.id)));
    let n = 0;
    $('#zm-telo').querySelectorAll('tr').forEach((tr) => {
      const a = tr.querySelector('[data-detail]');
      const vid = !a || ok.has(a.dataset.detail);
      tr.style.display = vid ? '' : 'none'; if (vid && a) n += 1;
    });
    $('#zm-pocet').textContent = `${n} ${n === 1 ? 'zmluva' : n >= 2 && n <= 4 ? 'zmluvy' : 'zmlúv'}`;
  };  if (hladatZmluvy) $('#zm-hladat').oninput({ target: $('#zm-hladat') });
};

// ---------- Nová zmluva ----------
// Pole na cenu: zadáva sa bez DPH alebo s DPH, druhá suma sa dopočíta.
// Do databázy ide vždy základ bez DPH (z neho počíta DPH aj POHODA).
function cenaZRiadku(input, sDph, sadzba) {
  const v = input.value.trim().replace(',', '.');
  if (v === '' || !(Number(v) >= 0)) return null;
  if (!sDph) { const z = centy(v) / 100; return { zaklad: z, sDph: Math.round(centy(z) + centy(dphZoZakladu(z, sadzba))) / 100, presne: true }; }
  const r = zakladZoSumySDph(v, sadzba);
  return { zaklad: r.zaklad, sDph: Math.round(centy(r.zaklad) + centy(dphZoZakladu(r.zaklad, sadzba))) / 100, zadane: centy(v) / 100, presne: r.presne };
}

// Všetky PDF zmlúv v jednom ZIP (názvy súborov: „EČV, odberateľ, do DD.MM.RRRR / neurčito, číslo zmluvy.pdf“)
async function stiahniRegisterZmluv(e) {
  const b = e.currentTarget;
  b.disabled = true;
  const text = b.textContent;
  b.textContent = 'Pripravujem ZIP…';
  try {
    const r = await fetch('/api/register-zmluv', { headers: { 'x-pouzivatel-id': localStorage.getItem('pouzivatel') || '' } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).chyba || 'ZIP sa nepodarilo pripraviť.');
    const m = (r.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await r.blob());
    a.download = m ? decodeURIComponent(m[1]) : 'Register zmlúv.zip';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    hlasenie(`Stiahnuté: ${a.download}. Rozbaľte ho (pravý klik → Extrahovať všetko).`, 'ok');
  } catch (err) { hlasenie(err.message, 'chyba'); } finally { b.disabled = false; b.textContent = text; }
}

async function novaZmluva(typ = 'dlhodoba') {
  if (!pracuje()) return;
  let odberatelia, nastavenia;
  try { [odberatelia, nastavenia] = await Promise.all([api('/odberatelia'), api('/nastavenia')]); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const sadzba = Number(nastavenia.dph_sadzba || 23);
  predvolenaSplatnost = Number(nastavenia.splatnost_dni || 14);
  const odbMoznosti = (zvoleny = '') => moznostiOdberatelov(odberatelia, zvoleny);
  const telo = `
    <div class="pole"><label>Druh zmluvy</label><div class="filtre" id="zm-typ" style="margin:0">
      <button type="button" data-typ="dlhodoba">Dlhodobá (mesačná fakturácia)</button>
      <button type="button" data-typ="kratkodoba">Krátkodobý prenájom (za deň alebo dohodnutá suma)</button></div>
      <div class="tlmene" id="zm-typ-info"></div></div>
    <div class="riadok">
      <div class="pole"><label>Odberateľ *</label><select name="odberatel_id">${odbMoznosti()}</select></div>
      <div class="pole"><label>Číslo zmluvy</label><input name="cislo" placeholder="pridelí sa automaticky (ZML-rok-poradie)"></div>
    </div>
    <div class="riadok3">
      <div class="pole"><label id="zm-l-od">Začiatok zmluvy *</label><input type="date" name="datum_od" value="${dnes()}"></div>
      <div class="pole"><label id="zm-l-do">Koniec zmluvy *</label>
        <div class="zm-koniec"><input type="date" name="datum_do"><button type="button" class="male" id="zm-neurcito" aria-pressed="false">Na neurčito</button></div>
        <div class="tlmene" id="zm-koniec-info">Zadajte dátum konca alebo kliknite na „Na neurčito“.</div></div>
      <div class="pole"><label>Fakturácia *</label><select name="fakturacia">
        <option value="vopred">Vopred – začiatkom mesiaca za aktuálny mesiac</option>
        <option value="pozadu">Pozadu – za uplynulý mesiac</option></select></div>
    </div>
    <div class="pole" id="zm-obdobie-pole"><label>Fakturačné obdobie</label><select name="obdobie">
      <option value="kalendarny">Kalendárny mesiac (prvý a posledný mesiac pomerne)</option>
      <option value="od_zaciatku">Mesiac od začiatku zmluvy (napr. 12.11. – 11.12.), vždy celá mesačná suma</option></select></div>
    <div class="riadok">${poleRezimuDph()}${poleSplatnosti()}</div>
    <div class="pole"><label>Autá na zmluve * <span class="tlmene" id="zm-volne"></span></label>
      <div class="zm-ceny-prepinac"><span id="zm-ceny-text">Mesačné ceny zadávam:</span>
        <label><input type="radio" name="zm-cena-typ" value="bez" checked> bez DPH</label>
        <label><input type="radio" name="zm-cena-typ" value="s"> s DPH (${sadzba} %)</label></div>
      <div id="zm-auta"></div>
      <button type="button" class="male" id="zm-pridat" style="margin-top:6px">+ Ďalšie auto na zmluvu</button></div>
    <div class="pole"><label>Poznámka</label><input name="poznamka"></div>
    <div class="riadok">
      <div class="pole"><label>Zmluva v PDF <span class="tlmene">(dá sa priložiť aj neskôr)</span></label><input type="file" id="zm-pdf" accept="application/pdf,.pdf"></div>
      <div class="pole"><label>&nbsp;</label><label class="zaskrtnutie"><input type="checkbox" id="zm-podpisana"> Zmluva je kompletne podpísaná (oboma stranami)</label></div>
    </div>
    <div class="suhrn" id="zm-suhrn"></div>
    <p class="tlmene" id="zm-pravidla-dlho">Celý kalendárny mesiac sa fakturuje mesačnou cenou. Neúplný mesiac (začiatok, koniec, výmena auta) sa počíta pomerne: počet dní × mesačná cena / 30.
      DPH sa na faktúre počíta zo súčtu základov a zaokrúhľuje na centy rovnako ako v POHODE.</p>
    <p class="tlmene" id="zm-pravidla-kratko" hidden>Krátkodobý prenájom sa fakturuje naraz za celé obdobie (nie po mesiacoch): cena za deň × počet dní vrátane dňa prevzatia aj vrátenia, alebo dohodnutá suma.
      Dá sa zadať aj spätne, keď prenájom už skončil. Faktúru vystavíte hneď v detaile zmluvy alebo vo fakturačnej dávke.</p>`;
  let neurcito = false;
  let kratkodoba = typ === 'kratkodoba';
  const sDph = () => $('[name=zm-cena-typ]:checked', el).value === 's';
  const promise = okno({
    nadpis: 'Nová zmluva', telo,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť zmluvu', trieda: 'hlavne',
      akcia: async (ctx) => {
        const d = formData(ctx.el);
        delete d['zm-cena-typ'];
        if (!d.odberatel_id || d.odberatel_id.startsWith('__')) throw new Error('Vyberte odberateľa (alebo založte nového).');
        if (kratkodoba && !d.datum_do) throw new Error('Zadajte deň vrátenia auta.');
        if (!neurcito && !d.datum_do) throw new Error('Zadajte dátum konca zmluvy, alebo kliknite na „Na neurčito“.');
        if (neurcito && !kratkodoba) d.datum_do = '';
        d.typ_zmluvy = kratkodoba ? 'kratkodoba' : 'dlhodoba';
        if (kratkodoba) d.obdobie = 'kalendarny';
        if (d.datum_do && d.datum_do < d.datum_od) throw new Error('Koniec zmluvy nemôže byť pred jej začiatkom.');
        const riadky = [...ctx.el.querySelectorAll('.zm-riadok')];
        const vozidla = [];
        for (const r of riadky) {
          const auto = $('select', r).value, cena = cenaZRiadku($('input', r), sDph(), sadzba);
          if (!auto && !cena) continue;
          if (!auto) throw new Error('V niektorom riadku chýba auto (vyberte ho alebo pridajte nové).');
          if (!cena) throw new Error(kratkodoba ? 'Pri každom aute zadajte cenu za deň alebo dohodnutú sumu.' : 'Pri každom aute zadajte mesačnú cenu.');
          vozidla.push(kratkodoba ? { auto_id: auto, cena_typ: $('.zm-cenatyp', r).value, cena: cena.zaklad } : { auto_id: auto, mesacna_cena: cena.zaklad });
        }
        if (!vozidla.length) throw new Error('Pridajte na zmluvu aspoň jedno auto.');
        if (new Set(vozidla.map((v) => v.auto_id)).size !== vozidla.length) throw new Error('To isté auto je na zmluve dvakrát.');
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
        hlasenie(`${kratkodoba ? 'Krátkodobá zmluva' : 'Zmluva'} ${z.cislo} bola uložená.${upoz}`, upoz ? 'chyba' : 'ok');
        if (location.hash !== '#zmluvy') location.hash = '#zmluvy'; else zobraz();
      },
    }],
  });
  const el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  const od = $('[name=datum_od]', el), doo = $('[name=datum_do]', el), zoznam = $('#zm-auta', el);
  const odbSel = $('[name=odberatel_id]', el);
  let volne = [];
  // po oprave údajov skryť staré chybové hlásenie
  el.addEventListener('change', () => { $('.okno-telo > .chyba-box', el).hidden = true; });

  // Nový odberateľ priamo z formulára zmluvy
  odbSel.onchange = async () => {
    if (odbSel.value.startsWith('__')) odberatelia = await novyOdberatelZVyberu(odbSel, odberatelia);
  };

  // Koniec zmluvy: dátum alebo výslovne „na neurčito“
  const nb = $('#zm-neurcito', el), info = $('#zm-koniec-info', el);
  const nastavNeurcito = (stav) => {
    neurcito = stav;
    nb.setAttribute('aria-pressed', String(stav));
    nb.classList.toggle('hlavne', stav);
    nb.textContent = stav ? '✓ Na neurčito' : 'Na neurčito';
    doo.disabled = stav;
    if (stav) doo.value = '';
    info.textContent = stav ? 'Zmluva je na dobu neurčitú. Ukončí sa neskôr dodatkom (skoršie vrátenie).'
      : 'Zadajte dátum konca alebo kliknite na „Na neurčito“.';
    nacitaj();
  };
  nb.onclick = () => nastavNeurcito(!neurcito);

  const dniKratko = () => (od.value && doo.value && doo.value >= od.value ? rozdielDni(od.value, doo.value) + 1 : 0);
  const suhrn = () => {
    const s = sDph();
    let zaklad = 0, nepresne = 0;
    el.querySelectorAll('.zm-riadok').forEach((r) => {
      const c = cenaZRiadku($('input', r), s, sadzba);
      const pozn = $('.zm-prepocet', r);
      if (!c) { pozn.textContent = ''; return; }
      zaklad += kratkodoba && $('.zm-cenatyp', r).value === 'denna' ? Math.round(centy(c.zaklad) * dniKratko()) : centy(c.zaklad);
      if (!s) pozn.textContent = `= ${eur(c.sDph)} s DPH`;
      else {
        pozn.textContent = `= základ ${eur(c.zaklad)} bez DPH${c.presne ? '' : ` (s DPH vyjde ${eur(c.sDph)})`}`;
        if (!c.presne) nepresne++;
      }
    });
    const z = zaklad / 100, dph = dphZoZakladu(z, sadzba);
    const rz = $('[name=rezim_dph]', el);
    const nazovSuctu = kratkodoba ? `Za celý prenájom (${dniKratko()} ${dniKratko() === 1 ? 'deň' : dniKratko() >= 2 && dniKratko() <= 4 ? 'dni' : 'dní'}):` : 'Mesačne spolu:';
    if (rz && rz.value !== 'standard') { $('#zm-suhrn', el).innerHTML = `${nazovSuctu} <b>${eur(z)}</b> bez DPH (faktúra bez DPH${s ? ', ceny zadajte radšej bez DPH' : ''})`; return; }
    $('#zm-suhrn', el).innerHTML = `${nazovSuctu} základ <b>${eur(z)}</b> + DPH ${sadzba} % <b>${eur(dph)}</b> = <b>${eur((zaklad + centy(dph)) / 100)}</b> s DPH
      ${nepresne ? '<div style="color:var(--cervena);margin-top:4px">Pri niektorej cene s DPH neexistuje základ v celých centoch, z ktorého by vyšla presne táto suma. Použije sa najbližší základ, suma s DPH sa preto líši o 1 cent.</div>' : ''}`;
  };
  const moznosti = (zvolene) => '<option value="">— vyberte auto —</option>' + MOZNOST_NOVE_AUTO + volne.map((a) =>
    `<option value="${a.id}" ${String(a.id) === String(zvolene) ? 'selected' : ''}>${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv || 'bez EČV')} · VIN …${esc(a.vin.slice(-6))}</option>`).join('');
  const pridajRiadok = () => {
    const r = document.createElement('div');
    r.className = 'zm-riadok';
    r.innerHTML = `<select class="zm-auto">${moznosti('')}</select>
      <select class="zm-cenatyp" ${kratkodoba ? '' : 'hidden'} title="Ako je dohodnutá cena"><option value="denna">cena za deň</option><option value="spolu">dohodnutá suma spolu</option></select>
      <div class="zm-cena"><input type="text" inputmode="decimal" placeholder="${kratkodoba ? 'cena (€)' : 'mesačná cena (€)'}"><div class="zm-prepocet tlmene"></div></div>
      <button type="button" class="male nebezpecne" title="Odobrať">×</button>`;
    const sel = $('select', r);
    $('.zm-cenatyp', r).onchange = suhrn;
    sel.onchange = async () => {
      if (sel.value === '__nove') {
        sel.value = '';
        const auto = await formAuto({}, { vnorene: true });
        if (auto && auto.id) { await nacitaj(); sel.innerHTML = moznosti(auto.id); }
      }
      suhrn();
    };
    $('input', r).oninput = suhrn;
    $('button', r).onclick = () => { r.remove(); suhrn(); };
    zoznam.appendChild(r);
  };
  async function nacitaj() {
    try { volne = await api(`/volne-auta?typ=zmluva&od=${od.value}${doo.value && !neurcito ? `&do=${doo.value}` : ''}`); } catch { volne = []; }
    $('#zm-volne', el).textContent = `– v tomto termíne je voľných ${volne.length} áut`;
    el.querySelectorAll('.zm-riadok select.zm-auto').forEach((s) => { const v = s.value; s.innerHTML = moznosti(v); });
  }
  od.onchange = nacitaj; doo.onchange = nacitaj;
  // režim DPH podľa odberateľa a dĺžky zmluvy (dni vrátane, null = na neurčito)
  const rezim = () => { obnovRezimDph(el, odberatelia.find((o) => String(o.id) === odbSel.value),
    neurcito ? null : doo.value && od.value ? rozdielDni(od.value, doo.value) + 1 : null); suhrn(); };
  el.addEventListener('change', rezim); el.addEventListener('click', () => setTimeout(rezim, 0));
  rezim();
  el.querySelectorAll('[name=zm-cena-typ]').forEach((r) => { r.onchange = suhrn; });
  $('#zm-pridat', el).onclick = pridajRiadok;
  // Druh zmluvy: krátkodobý prenájom má známy deň vrátenia, cenu za deň alebo dohodnutú sumu a fakturuje sa naraz
  const fakt = $('[name=fakturacia]', el);
  const nastavTyp = (k) => {
    kratkodoba = k;
    el.querySelectorAll('#zm-typ [data-typ]').forEach((b) => b.classList.toggle('zvoleny', (b.dataset.typ === 'kratkodoba') === k));
    $('.okno-hlavicka h2', el).textContent = k ? 'Nový krátkodobý prenájom (zmluva)' : 'Nová zmluva';
    $('#zm-typ-info', el).textContent = k ? 'Krátkodobý prenájom je tiež zmluva. Dá sa zadať aj spätne, keď už skončil.' : '';
    $('#zm-l-od', el).textContent = k ? 'Prevzatie auta *' : 'Začiatok zmluvy *';
    $('#zm-l-do', el).textContent = k ? 'Deň vrátenia auta *' : 'Koniec zmluvy *';
    if (k && neurcito) nastavNeurcito(false);
    nb.hidden = k;
    info.textContent = k ? 'Posledný deň prenájmu (deň vrátenia auta).' : 'Zadajte dátum konca alebo kliknite na „Na neurčito“.';
    fakt.options[0].textContent = k ? 'Vopred – na začiatku prenájmu' : 'Vopred – začiatkom mesiaca za aktuálny mesiac';
    fakt.options[1].textContent = k ? 'Po skončení – po vrátení auta (zvyčajne)' : 'Pozadu – za uplynulý mesiac';
    fakt.value = k ? 'pozadu' : 'vopred';
    $('#zm-obdobie-pole', el).hidden = k;
    $('#zm-ceny-text', el).textContent = k ? 'Ceny zadávam:' : 'Mesačné ceny zadávam:';
    $('#zm-pravidla-dlho', el).hidden = k; $('#zm-pravidla-kratko', el).hidden = !k;
    el.querySelectorAll('.zm-riadok').forEach((r) => { $('.zm-cenatyp', r).hidden = !k; $('input', r).placeholder = k ? 'cena (€)' : 'mesačná cena (€)'; });
    rezim();
  };
  el.querySelectorAll('#zm-typ [data-typ]').forEach((b) => { b.onclick = () => nastavTyp(b.dataset.typ === 'kratkodoba'); });
  await nacitaj();
  pridajRiadok();
  nastavTyp(kratkodoba);
  return promise;
}

// Cena auta na zmluve ako text (dlhodobá: mesačne, krátkodobá: za deň alebo dohodnutá suma)
function cenaUseku(u) {
  if (u.cena_typ === 'denna') return `${eur(u.denna_cena)}/deň`;
  if (u.cena_typ === 'spolu') return `suma ${eur(u.suma_spolu)}`;
  return `${eur(u.mesacna_cena)}/mes.`;
}
// Aktuálny stav fakturácie zmluvy v zozname (Andrej 21.12.2026): najprv to, čo na niečo čaká
// (vystavenie v dávke, kontrola, export), potom posledný doklad v POHODE. Každý riadok = jeden doklad.
const DOKLAD = (typ, pomerna) => (typ === 'dobropis' ? 'dobropis' : pomerna ? 'pomerná faktúra' : 'faktúra');
const mesiaceText = (m) => (m.length > 1 ? `${mesiacKratko(m[0] + '-01')}–${mesiacKratko(m[m.length - 1] + '-01')}` : mesiacKratko(m[0] + '-01'));
function stavFakturacie(z) {
  const s = z.fakt_stav || { na_vystavenie: [], vystavene: [], posledny: null };
  const riadok = (farba, text, title = '') => `<div class="fs-riadok fs-${farba}"${title ? ` title="${esc(title)}"` : ''}>${text}</div>`;
  const r = [];
  for (const d of s.vystavene) {
    const odkaz = `<a href="#nahlad" data-otvor-fakturu="${d.id}">${esc(d.cislo)}</a>`;
    r.push(d.faza === 'kontrola'
      ? riadok('oranzova', `Na kontrolu: ${DOKLAD(d.typ)} ${odkaz}`, 'Vystavené, čaká na kontrolu v Náhľade faktúr')
      : riadok('modra', `Na export: ${DOKLAD(d.typ)} ${odkaz}`, 'Skontrolované, čaká na export do POHODY'));
  }
  for (const v of s.na_vystavenie) {
    if (v.druh === 'zmeskane') r.push(riadok('cervena', `Zmeškané ${mesiaceText(v.mesiace)}: pripočíta sa k ďalšej faktúre (${eur(v.suma)} <span class="fs-bez">bez DPH</span>)`, 'Faktúra sa nestihla vystaviť do 15 dní, suma sa pridá k najbližšej faktúre zmluvy'));
    else {
      // Doplatok = mesiac je už vyfakturovaný a dodatok (napr. vyššia cena) pridal rozdiel.
      const doplatok = v.druh === 'faktura' && z.vyfakturovane_do && v.mesiace[0] <= String(z.vyfakturovane_do).slice(0, 7);
      const doklad = doplatok ? 'doplatok' : DOKLAD(v.druh, v.pomerna && !jeKratkodoba(z));
      r.push(riadok('modra', `Na vystavenie: ${doklad}${jeKratkodoba(z) ? '' : ` ${mesiaceText(v.mesiace)}`}, ${eur(v.suma)} <span class="fs-bez">bez DPH</span>`, 'Pripravené vo fakturačnej dávke tohto mesiaca'));
    }
  }
  if (!r.length) {
    if (s.posledny) {
      const ukoncena = z.stav === 'ukoncena' || z.stav === 'predcasne_ukoncena';
      r.push(riadok('zelena', ukoncena ? 'Vyúčtovaná, všetko v POHODE' : `Vyfakturované do ${mesiacKratko(z.vyfakturovane_do)}`));
      r.push(`<div class="tlmene fs-posledny">posledný: ${DOKLAD(s.posledny.typ)} ${esc(s.posledny.cislo)}</div>`);
    } else if (jeKratkodoba(z) && z.fakturacia === 'pozadu' && z.stav !== 'ukoncena') {
      r.push(riadok('siva', `Zatiaľ nefakturované, vyfakturuje sa po vrátení auta (${datum(z.datum_do)})`));
    } else r.push(riadok('siva', z.stav === 'pripravena' ? 'Zatiaľ nefakturované (zmluva ešte nezačala)' : 'Zatiaľ nefakturované'));
  }
  return `<div class="fs">${r.join('')}</div>`;
}
const jeKratkodoba = (z) => z.typ_zmluvy === 'kratkodoba';

// ---------- Detail zmluvy ----------
async function detailZmluvy(id) {
  let d;
  try { d = await api(`/zmluvy/${id}`); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const z = d.zmluva;
  if (z.typ_zmluvy === 'nahradne') return detailNahradneho(d);
  const dnesD = dnes();
  // Vrátenie vozidla nie je dodatok (verzia 22) – zobrazuje sa osobitne
  const dodatkyZ = d.dodatky.filter((x) => x.typ !== 'skorsie_vratenie');
  const vratenia = d.dodatky.filter((x) => x.typ === 'skorsie_vratenie');
  const otvorene = d.auta.filter((u) => !u.datum_do || u.datum_do >= dnesD || u.datum_do >= (z.datum_do || u.datum_do));
  const rozpis = d.rozpis.slice().reverse();
  const telo = `${z.stav === 'predcasne_ukoncena' ? `<div class="predcasne-banner"><b>Zmluva je predčasne ukončená ${z.predcasne_ukoncena_k >= dnesD ? 'k' : ''} ${datum(z.predcasne_ukoncena_k)}</b> – všetky autá boli vrátené. Ďalšie mesiace sa už fakturovať nebudú; ak bol mesiac vyfakturovaný vopred, dávka pripraví dobropis za nevyužité dni.</div>` : ''}
    <div class="zm-hlavicka">
      <div><div class="tlmene">Odberateľ</div><b>${esc(z.odberatel)}</b></div>
      <div><div class="tlmene">Termín</div><b>${terminZmluvy(z)}</b></div>
      ${jeKratkodoba(z) ? `<div><div class="tlmene">Druh</div>${stitok(['Krátkodobý prenájom', 's-oranzovy'])}</div>` : ''}
      <div><div class="tlmene">Fakturácia</div>${jeKratkodoba(z) ? stitok(z.fakturacia === 'vopred' ? ['Vopred, naraz za celé obdobie', 's-modry'] : ['Po vrátení, naraz za celé obdobie', 's-oranzovy']) : stitok(FAKTURACIA[z.fakturacia])}
        <div class="tlmene" ${jeKratkodoba(z) ? 'hidden' : ''}>${z.obdobie === 'od_zaciatku' ? `obdobia od ${datum(z.datum_od).slice(0, 3)} do ${datum(pridajDni(z.datum_od, -1)).slice(0, 3)}` : 'kalendárne mesiace'}
        ${d.faktury.some((f) => f.stav !== 'stornovana') ? '' : '<button class="male" id="zm-obdobie" style="margin-left:4px">Zmeniť</button>'}</div></div>
      <div><div class="tlmene">DPH</div>${stitok([REZIM_KRATKO[z.rezim_dph || 'standard'], (z.rezim_dph || 'standard') === 'standard' ? 's-sivy' : 's-modry'])}
        ${d.faktury.some((f) => f.stav !== 'stornovana') ? '' : '<button class="male" id="zm-rezim" style="margin-left:4px">Zmeniť</button>'}</div>
      <div><div class="tlmene">Splatnosť</div><b>${z.splatnost_dni != null ? `${z.splatnost_dni} dní` : 'predvolená'}</b> <button class="male" id="zm-splatnost" style="margin-left:4px">Zmeniť</button></div>
      ${jeKratkodoba(z) ? `<div><div class="tlmene">Za prenájom</div><b>${eur(z.kratkodoba_spolu)}</b> <span class="tlmene">bez DPH</span><div class="tlmene">${esc(z.kratkodoba_ceny || '')}</div></div>`
        : `<div><div class="tlmene">Mesačne</div><b>${eur(z.mesacne_spolu)}</b> <span class="tlmene">bez DPH</span></div>`}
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
    ${jeKratkodoba(z) && rozpis.some((r) => Number(r.rozdiel) !== 0 && !r.po_lehote) ? `<div class="zm-fakturovat"><b>Pripravené na fakturáciu:</b> ${eur(rozpis.filter((r) => !r.po_lehote).reduce((x, r) => x + Number(r.rozdiel), 0))} bez DPH
      <button class="hlavne" id="zm-vyfakturovat">Vyfakturovať hneď</button> <span class="tlmene">alebo počkať na fakturačnú dávku</span></div>` : ''}
    ${jeKratkodoba(z) && rozpis.some((r) => Number(r.rozdiel) > 0 && r.po_lehote) ? `<div class="zakaz-efaktury"><b>Zmluvu už nie je možné vyfakturovať so správnym dátumom dodania.</b> Od konca mesiaca, v ktorom bolo auto vrátené, uplynulo viac ako 15 dní a dátum dodania sa nesmie posunúť do ďalšieho mesiaca (DPH). Ku krátkodobej zmluve nebude ďalšia faktúra, ku ktorej by sa suma pripočítala. Dohodnite s účtovníčkou, ako ju vyfakturovať (napr. ručne v POHODE).</div>` : ''}
    <div class="zm-akcie">
      <button class="tl-zmena" data-dodatok="skorsie_vratenie" title="Auto sa vrátilo skôr – zapíše sa vrátenie, voliteľne s protokolom (PDF)">↩ Vrátenie vozidla</button>
      <b style="margin-left:12px">Dodatok:</b>
      ${Object.entries(TYP_DODATKU).filter(([k]) => k !== 'skorsie_vratenie').map(([k, n]) => `<button data-dodatok="${k}">${n}</button>`).join('')}
    </div>
    <h3>Autá na zmluve</h3>
    <div class="tabulka-obal"><table>
      <thead><tr><th>Auto</th><th>EČV / VIN</th><th>Od</th><th>Do</th>${jeKratkodoba(z) ? '<th class="cislo">Cena</th><th class="cislo">Za obdobie</th>' : '<th class="cislo">Mesačne</th><th class="cislo">Denne (/30)</th>'}<th>Zmeny</th></tr></thead>
      <tbody>${d.auta.map((u) => `<tr style="${u.datum_do && u.datum_do < dnesD ? 'opacity:.6' : ''}">
        <td>${esc(u.znacka)} ${esc(u.model)}</td><td>${esc(u.ecv_v_case || u.ecv_teraz || '—')}${u.ecv_predtym ? `<div class="tlmene">predtým ${esc(u.ecv_predtym)}</div>` : ''}<div class="tlmene"><code>${esc(u.vin)}</code></div></td>
        <td>${datum(u.datum_od)}</td><td>${u.neodovzdane ? '—' : u.datum_do ? datum(u.datum_do) : 'neurčito'}</td>
        ${u.cena_typ && u.cena_typ !== 'mesacna' ? `<td class="cislo">${cenaUseku(u)}</td><td class="cislo">${u.cena_typ === 'denna' ? `${rozdielDni(u.datum_od, u.datum_do) + 1} dní · ${eur(Math.round((rozdielDni(u.datum_od, u.datum_do) + 1) * u.denna_cena * 100) / 100)}` : eur(u.suma_spolu)}</td>`
          : `<td class="cislo">${eur(u.mesacna_cena)}</td><td class="cislo">${eur(Math.round(u.mesacna_cena / 30 * 100) / 100)}</td>`}
        <td class="tlmene">${[u.dodatok_poradie && `pridané dodatkom č. ${u.dodatok_poradie}`, u.neodovzdane ? 'predané pred začiatkom nájmu, neodovzdané' : u.zmena_dodatok_poradie === 0 ? `vrátené ${datum(u.datum_do)}` : u.zmena_dodatok_poradie && `zmenené dodatkom č. ${u.zmena_dodatok_poradie}`].filter(Boolean).join(', ') || 'pôvodná zmluva'}</td></tr>`).join('')}</tbody>
    </table></div>
    <h3>Dodatky</h3>
    ${dodatkyZ.length ? `<ol class="zm-dodatky">${dodatkyZ.map((x) => `<li><b>Dodatok č. ${x.poradie}</b> · ${esc(TYP_DODATKU[x.typ])} · účinnosť ${datum(x.ucinnost)}
        ${x.podpisany ? stitok(['Podpísaný', 's-zeleny']) : stitok([x.prilohy.length ? 'Chýba podpis' : 'Chýba PDF', 's-cerveny'])}
        <div>${esc(x.popis)}</div><div class="tlmene">${casText(x.vytvorene)}</div>
        <div class="zm-dodatok-pdf">
          ${x.prilohy.map((pr) => `<span><a href="/api/prilohy/${pr.id}" target="_blank">📄 ${esc(pr.nazov_suboru)}</a> <span class="tlmene">${velkostText(pr.velkost)}</span>
            <button class="male nebezpecne" data-zmaz-pdf="${pr.id}" title="Zmazať PDF">×</button></span>`).join(' ')}
          <label class="tlacidlo male" style="cursor:pointer">+ Priložiť PDF dodatku<input type="file" data-pdf-dodatku="${x.id}" accept="application/pdf,.pdf" hidden></label>
          <label class="zaskrtnutie" style="display:inline-flex;margin:0 0 0 8px"><input type="checkbox" data-podpis-dodatku="${x.id}" ${x.podpisany ? 'checked' : ''}> Dodatok je podpísaný</label>
          ${x.podpisany ? `<span class="tlmene">${esc(x.podpisany_oznacil || '—')}, ${casText(x.podpisany_kedy)}</span>` : ''}
        </div></li>`).join('')}</ol>
      <p class="tlmene">Dodatok má byť priložený a podpísaný. Fakturáciu to neblokuje, dávka iba upozorní.</p>`
      : '<div class="prazdne">Zatiaľ bez dodatkov.</div>'}
    ${vratenia.length ? `<h3>Vrátenia vozidiel</h3><ol class="zm-dodatky zm-vratenia">${vratenia.map((x) => `<li><b>Vrátenie vozidla</b> · posledný deň nájmu ${datum(x.ucinnost)}
        <div>${esc(x.popis)}</div><div class="tlmene">${esc(x.vytvoril || '')}${x.vytvoril ? ', ' : ''}${casText(x.vytvorene)}</div>
        <div class="zm-dodatok-pdf">
          ${x.prilohy.map((pr) => `<span><a href="/api/prilohy/${pr.id}" target="_blank">📄 ${esc(pr.nazov_suboru)}</a> <span class="tlmene">${velkostText(pr.velkost)}</span>
            <button class="male nebezpecne" data-zmaz-pdf="${pr.id}" title="Zmazať PDF">×</button></span>`).join(' ')}
          <label class="tlacidlo male" style="cursor:pointer">+ Priložiť protokol (PDF)<input type="file" data-pdf-dodatku="${x.id}" accept="application/pdf,.pdf" hidden></label>
          ${x.prilohy.length ? '' : '<span class="tlmene">protokol nie je povinný</span>'}
        </div></li>`).join('')}</ol>` : ''}
    <h3>${jeKratkodoba(z) ? 'Fakturácia' : 'Fakturácia po mesiacoch'} <span class="tlmene" style="font-weight:400">(stav k dnešnému dňu)</span></h3>
    <div class="tabulka-obal"><table>
      <thead><tr><th>Mesiac</th><th>Auto</th><th>Obdobie</th><th class="cislo">Dni</th><th class="cislo">Nárok</th><th class="cislo">Vyfakturované</th><th class="cislo">Rozdiel</th><th>Stav</th></tr></thead>
      <tbody>${rozpis.map((r) => `<tr>
        <td>${mesiacKratko(r.mesiac)}</td><td>${esc(r.auto)} <span class="tlmene">${esc(r.ecv || '')}</span></td>
        <td>${r.obdobie_od ? `${datum(r.obdobie_od)} – ${datum(r.obdobie_do)}` : '—'}</td><td class="cislo">${r.cely_mesiac ? 'celý' : r.dni}</td>
        <td class="cislo">${eur(r.narok)}</td><td class="cislo">${eur(r.vyfakturovane)}</td>
        <td class="cislo" style="${Number(r.rozdiel) ? 'font-weight:700' : ''}">${Number(r.rozdiel) ? eur(r.rozdiel) : '—'}</td>
        <td>${Number(r.rozdiel) === 0 ? stitok(DRUH.vyfakturovane) : r.po_lehote ? stitok(jeKratkodoba(z) ? ['Po lehote, riešiť s účtovníčkou', 's-cerveny'] : ['Zmeškané, pripočíta sa k ďalšej faktúre', 's-oranzovy']) : `${druhRiadku(r, jeKratkodoba(z))} <span class="tlmene">v dávke</span>`}</td></tr>`).join('')
        || '<tr><td colspan="8" class="prazdne">Zatiaľ nie je čo fakturovať.</td></tr>'}</tbody>
    </table></div>
    <h3>Faktúry a dobropisy</h3>
    ${d.faktury.length ? `<div class="tabulka-obal"><table>
      <thead><tr><th>Číslo</th><th>Druh</th><th>Obdobie</th><th>Vystavená</th><th class="cislo">Spolu</th><th>Stav</th></tr></thead>
      <tbody>${d.faktury.map((f) => `<tr style="${f.stav !== 'vystavena' ? 'opacity:.6' : ''}">
        <td><a href="#nahlad" data-otvor-fakturu="${f.id}" title="Zobraziť náhľad"><b>${esc(f.cislo)}</b></a></td>
        <td>${f.typ === 'dobropis' ? stitok(['Dobropis', 's-cerveny']) + (f.povodna_cislo ? `<div class="tlmene">k ${esc(f.povodna_cislo)}</div>` : '') : 'Faktúra'}</td>
        <td>${mesiacKratko(f.obdobie)}</td><td>${datum(f.datum_vystavenia)}</td><td class="cislo">${eur(f.spolu)}</td><td>${stavFaktury(f)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="prazdne">Zatiaľ žiadne faktúry.</div>'}`;
  okno({
    nadpis: `${jeKratkodoba(z) ? 'Krátkodobý prenájom' : 'Zmluva'} ${z.cislo}`,
    telo,
    tlacidla: [
      ...(d.faktury.length ? [] : [{ text: 'Zmazať zmluvu', trieda: 'nebezpecne', akcia: async (ctx) => {
        if (!(await potvrd('Zmazať zmluvu', `Naozaj zmazať zmluvu <b>${esc(z.cislo)}</b>? Zmluva zatiaľ nemá žiadne faktúry.`, 'Zmazať', 'nebezpecne'))) return;
        await api(`/zmluvy/${z.id}`, { method: 'DELETE' });
        ctx.zavri(true); hlasenie(`Zmluva ${z.cislo} bola zmazaná.`, 'ok'); zobraz();
      } }]),
      { text: 'Upraviť číslo a poznámku', akcia: async (ctx) => { ctx.zavri(true); upravZmluvu(z); } },
      { text: 'História', akcia: async () => oknoHistorie('zmluvy', z.id) },
      { text: 'Zavrieť' },
      { text: 'Uložiť zmeny', trieda: 'hlavne', akcia: async () => ulozZmeny() },
    ],
  });
  const el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  el.querySelectorAll('[data-dodatok]').forEach((b) => {
    b.onclick = () => formDodatok(d, b.dataset.dodatok, otvorene);
  });
  const bFakt = $('#zm-vyfakturovat', el);
  if (bFakt) bFakt.onclick = async () => {
    if (!pracuje()) return;
    if (!(await potvrd('Vyfakturovať hneď', `Vystaví sa faktúra (prípadne dobropis) k zmluve <b>${esc(z.cislo)}</b> s dnešným dátumom vystavenia. Kontroly sú rovnaké ako vo fakturačnej dávke a doklad sa objaví vo Faktúrach a v Exporte do POHODY.`, 'Vystaviť'))) return;
    try {
      const r = await api('/davka', { method: 'POST', body: { mesiac: `${dnesD.slice(0, 7)}-01`, zmluvy: [z.id] } });
      hlasenie(`Vystavené: ${r.faktury.map((f) => f.cislo).join(', ')}.`, 'ok');
      el.remove(); detailZmluvy(z.id); if (['#zmluvy', '#davka', '#prehlad', '#faktury'].includes(location.hash)) zobraz();
    } catch (e) { hlasenie(e.message, 'chyba'); }
  };
  const obnov = () => { el.remove(); detailZmluvy(z.id); if (['#zmluvy', '#davka', '#prehlad', ''].includes(location.hash)) zobraz(); };
  const bObd = $('#zm-obdobie', el);
  if (bObd) bObd.onclick = async () => {
    if (!pracuje()) return;
    const ok = await okno({ nadpis: `Fakturačné obdobie – zmluva ${z.cislo}`,
      telo: `<div class="pole"><label>Fakturačné obdobie</label><select name="obdobie">
        <option value="kalendarny" ${z.obdobie !== 'od_zaciatku' ? 'selected' : ''}>Kalendárny mesiac (prvý a posledný mesiac pomerne)</option>
        <option value="od_zaciatku" ${z.obdobie === 'od_zaciatku' ? 'selected' : ''}>Mesiac od začiatku zmluvy (${datum(z.datum_od).slice(0, 6)} – …), vždy celá mesačná suma</option></select></div>
        <p class="tlmene">Dá sa zmeniť, kým zmluva nemá faktúry.</p>`,
      tlacidla: [{ text: 'Späť' }, { text: 'Uložiť', trieda: 'hlavne', akcia: async (ctx) => {
        await api(`/zmluvy/${z.id}`, { method: 'PUT', body: { obdobie: $('[name=obdobie]', ctx.el).value } });
        ctx.zavri(true);
      } }] });
    if (ok) { hlasenie('Fakturačné obdobie zmluvy bolo zmenené.', 'ok'); obnov(); }
  };
  $('#zm-splatnost', el).onclick = async () => {
    if (!pracuje()) return;
    try { predvolenaSplatnost = Number((await api('/nastavenia')).splatnost_dni || 14); } catch { /* ostane posledná známa */ }
    const ok = await okno({ nadpis: `Splatnosť faktúr – zmluva ${z.cislo}`, telo: poleSplatnosti(z.splatnost_dni) + '<p class="tlmene">Zmena platí pre faktúry vystavené odteraz. Vystavené faktúry sa nemenia.</p>',
      tlacidla: [{ text: 'Späť' }, { text: 'Uložiť', trieda: 'hlavne', akcia: async (ctx) => {
        await api(`/zmluvy/${z.id}`, { method: 'PUT', body: { splatnost_dni: $('[name=splatnost_dni]', ctx.el).value } });
        ctx.zavri(true);
      } }] });
    if (ok) { hlasenie('Splatnosť zmluvy bola zmenená.', 'ok'); obnov(); }
  };
  const bRezim = $('#zm-rezim', el);
  if (bRezim) bRezim.onclick = async () => {
    if (!pracuje()) return;
    const ok = await okno({ nadpis: `Režim DPH – zmluva ${z.cislo}`, telo: poleRezimuDph(z.rezim_dph || 'standard'),
      tlacidla: [{ text: 'Späť' }, { text: 'Uložiť', trieda: 'hlavne', akcia: async (ctx) => {
        await api(`/zmluvy/${z.id}/rezim-dph`, { method: 'POST', body: { rezim_dph: $('[name=rezim_dph]', ctx.el).value } });
        ctx.zavri(true);
      } }] });
    if (ok) { hlasenie('Režim DPH zmluvy bol zmenený.', 'ok'); obnov(); }
  };
  // po otvorení okna ponúknuť iba režimy možné pre odberateľa
  if (bRezim) bRezim.addEventListener('click', () => setTimeout(() => {
    const w = posledneOkno(); if (!$('[name=rezim_dph]', w)) return;
    api('/odberatelia').then((zoz) => {
      const o = zoz.find((x) => x.id === z.odberatel_id);
      const dni = z.datum_do ? rozdielDni(z.datum_od, z.datum_do) + 1 : null;
      obnovRezimDph(w, o, dni); $('[name=rezim_dph]', w).onchange = () => obnovRezimDph(w, o, dni);
    });
  }, 50));
  // Podpis a PDF sa neukladajú hneď: zmeny sa zapíšu až tlačidlom „Uložiť zmeny“ (Andrej 17.12.2026).
  const zmeny = { podpis: null, podpisDodatkov: {}, pdfZmluvy: [], pdfDodatkov: {} };
  const tlUlozit = [...el.querySelectorAll('.okno-pata button')].find((x) => x.textContent === 'Uložiť zmeny');
  const info = document.createElement('span');
  info.className = 'neulozene-info';
  el.querySelector('.okno-pata').prepend(info);
  el._neulozene = () => pocetZmien() > 0;
  const pocetZmien = () => (zmeny.podpis !== null ? 1 : 0) + Object.keys(zmeny.podpisDodatkov).length + zmeny.pdfZmluvy.length
    + Object.values(zmeny.pdfDodatkov).reduce((s2, x) => s2 + x.length, 0);
  const oznacZmeny = () => {
    const n = pocetZmien();
    tlUlozit.disabled = !n;
    info.textContent = n ? `Neuložené zmeny: ${n}` : 'Podpis a PDF sa uložia až tlačidlom Uložiť zmeny.';
    info.classList.toggle('su-zmeny', Boolean(n));
    el.classList.toggle('ma-neulozene', Boolean(n));
  };
  const zoznamSuborov = (kam, subory) => {
    let box = kam.querySelector('.cakajuce-pdf');
    if (!box) { box = document.createElement('span'); box.className = 'cakajuce-pdf'; kam.appendChild(box); }
    box.innerHTML = subory.map((f) => `<span class="neulozene">📎 ${esc(f.name)} – čaká na uloženie</span>`).join(' ');
  };
  $('#zm-podpis', el).onchange = (e) => {
    zmeny.podpis = e.target.checked === Boolean(z.podpisana) ? null : e.target.checked;
    e.target.closest('label').classList.toggle('neulozene', zmeny.podpis !== null);
    oznacZmeny();
  };
  $('#zm-pdf-novy', el).onchange = (e) => {
    zmeny.pdfZmluvy.push(...e.target.files); e.target.value = '';
    zoznamSuborov(e.target.closest('.zm-pdf'), zmeny.pdfZmluvy); oznacZmeny();
  };
  el.querySelectorAll('[data-pdf-dodatku]').forEach((inp) => {
    inp.onchange = (e) => {
      const k = inp.dataset.pdfDodatku;
      (zmeny.pdfDodatkov[k] = zmeny.pdfDodatkov[k] || []).push(...e.target.files); e.target.value = '';
      zoznamSuborov(inp.closest('.zm-dodatok-pdf'), zmeny.pdfDodatkov[k]); oznacZmeny();
    };
  });
  el.querySelectorAll('[data-podpis-dodatku]').forEach((ch) => {
    const povodne = ch.checked;
    ch.onchange = (e) => {
      if (e.target.checked === povodne) delete zmeny.podpisDodatkov[ch.dataset.podpisDodatku];
      else zmeny.podpisDodatkov[ch.dataset.podpisDodatku] = e.target.checked;
      e.target.closest('label').classList.toggle('neulozene', e.target.checked !== povodne);
      oznacZmeny();
    };
  });
  async function ulozZmeny() {
    if (!pracuje()) return;
    if (!pocetZmien()) return;
    // najprv PDF (podpis sa dá označiť až s priloženým PDF), potom podpisy
    for (const f of zmeny.pdfZmluvy) await nahrajPdf(z.id, f);
    zmeny.pdfZmluvy = [];
    for (const [id, subory] of Object.entries(zmeny.pdfDodatkov)) { for (const f of subory) await nahrajPdf(z.id, f, id); delete zmeny.pdfDodatkov[id]; }
    if (zmeny.podpis !== null) { await api(`/zmluvy/${z.id}/podpis`, { method: 'POST', body: { podpisana: zmeny.podpis } }); zmeny.podpis = null; }
    for (const [id, v] of Object.entries(zmeny.podpisDodatkov)) { await api(`/dodatky/${id}/podpis`, { method: 'POST', body: { podpisany: v } }); delete zmeny.podpisDodatkov[id]; }
    hlasenie(`Zmeny zmluvy ${z.cislo} boli uložené.`, 'ok');
    obnov();
  }
  oznacZmeny();
  el.querySelectorAll('[data-zmaz-pdf]').forEach((b) => {
    b.onclick = async () => {
      if (!pracuje()) return;
      if (pocetZmien()) return hlasenie('Najprv uložte alebo zrušte neuložené zmeny (tlačidlo Uložiť zmeny).', 'chyba');
      if (!(await potvrd('Zmazať PDF', 'Naozaj zmazať priložené PDF?', 'Zmazať', 'nebezpecne'))) return;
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
async function formDodatok(d, typ, otvorene, usekId) {
  if (!pracuje()) return;
  const z = d.zmluva;
  const dnesD = dnes();
  let sadzba = 23;
  try { sadzba = Number((await api('/nastavenia')).dph_sadzba || 23); } catch { /* predvolená sadzba */ }
  const kratko = jeKratkodoba(z);
  const cenaPole = (povinne, nazov = kratko ? 'Nová cena za deň (€)' : 'Nová mesačná cena (€)') => `<div class="pole"><label>${nazov}${povinne ? ' *' : ''}</label>
    <div class="zm-cena"><input type="text" inputmode="decimal" name="cena"><div class="zm-prepocet tlmene"></div></div>
    <div class="zm-ceny-prepinac"><label><input type="radio" name="cena_typ" value="bez" checked> bez DPH</label><label><input type="radio" name="cena_typ" value="s"> s DPH (${sadzba} %)</label></div></div>`;
  const aktualne = d.auta.filter((u) => !u.datum_do || u.datum_do >= dnesD);
  const zoznamAut = (aktualne.length ? aktualne : d.auta);
  const autoMoznost = (u) => `<option value="${u.id}" data-cena="${u.cena_typ === 'denna' ? u.denna_cena : u.mesacna_cena}" data-typ="${u.cena_typ || 'mesacna'}" data-do="${u.datum_do || ''}">${esc(u.znacka)} ${esc(u.model)} · ${esc(u.ecv_v_case || u.ecv_teraz || 'bez EČV')} · ${cenaUseku(u)}</option>`;
  const maSumu = d.auta.some((u) => u.cena_typ === 'spolu');
  let telo = '';
  if (typ === 'predlzenie') {
    const sKoncom = zoznamAut.filter((u) => u.datum_do);
    telo = `<p>Zmluva je teraz do <b>${z.datum_do ? datum(z.datum_do) : 'neurčito'}</b>.</p>
      <div class="pole"><label>Čo sa predlžuje</label><select name="usek_id"><option value="">Celá zmluva (všetky autá, ktoré sú na zmluve až do jej konca)</option>${sKoncom.map(autoMoznost).join('')}</select></div>
      <div class="pole"><label>Nový posledný deň *</label><input type="date" name="datum" value="${z.datum_do ? pridajDni(z.datum_do, kratko ? 1 : 30) : ''}"></div>
      ${kratko && maSumu ? `<div id="dd-navyse">${cenaPole(false, 'Cena za dni navyše (€) – pri aute za dohodnutú sumu')}</div>` : ''}
      ${kratko ? '<p class="tlmene">Pri cene za deň sa dni navyše dopočítajú samy. Pri dohodnutej sume zadajte cenu za dni navyše, pripočíta sa k sume. Ak už bol prenájom vyfakturovaný, rozdiel sa doúčtuje (tlačidlom Vyfakturovať hneď alebo v dávke).</p>' : ''}
      <p class="tlmene" ${kratko ? 'hidden' : ''}>Auto ostáva za rovnakú mesačnú cenu. Dni navyše vyfakturuje najbližšia mesačná dávka (pri fakturácii vopred v ďalšom mesiaci, pri fakturácii za uplynulý mesiac po jeho skončení). Ak bol posledný mesiac už vyfakturovaný len pomerne, dávka doúčtuje rozdiel (cena / 30 × dni). Pri jednom aute sa ostatné autá na zmluve nemenia; ak nový dátum presiahne koniec zmluvy, zmluva sa predĺži tiež.</p>`;
  } else if (typ === 'skorsie_vratenie') {
    telo = `<div class="pole"><label>Ktoré auto sa vracia</label><select name="usek_id"><option value="">Všetky autá na zmluve (ukončenie zmluvy)</option>${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="pole"><label>Deň vrátenia (posledný deň nájmu) *</label><input type="date" name="datum" value="${dnesD}"></div>
      <div class="pole"><label>Protokol o vrátení (PDF, nepovinné)</label><input type="file" id="dd-protokol" accept="application/pdf,.pdf"></div>
      ${kratko ? '<p class="tlmene">Pri cene za deň sa nevyužité dni vrátia dobropisom (ak už bolo vyfakturované). Pri dohodnutej sume sa suma nemení (PREDPOKLAD).</p>' : ''}
      <p class="tlmene" ${kratko ? 'hidden' : ''}>Vrátenie sa zapíše k zmluve (nie je to dodatok). Ak bol mesiac už vyfakturovaný vopred, v najbližšej dávke sa vystaví <b>dobropis</b> v pomernej výške. Ak ešte vyfakturovaný nebol, faktúra sa vystaví iba za dni do vrátenia.</p>`;
  } else if (typ === 'vymena_vozidla') {
    telo = `<div class="pole"><label>Pôvodné auto *</label><select name="usek_id">${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="riadok">
        <div class="pole"><label>Nové auto od (prvý deň) *</label><input type="date" name="datum" value="${dnesD}"></div>
        ${cenaPole(false)}
      </div>
      <div class="pole"><label>Nové auto * <span class="tlmene" id="dd-volne"></span></label><select name="auto_id"></select></div>
      <p class="tlmene">Pôvodné auto sa vyúčtuje do dňa pred výmenou, nové od dňa výmeny (pomerne, cena / 30). Ak bol mesiac vyfakturovaný vopred, rozdiel sa vyrovná dobropisom a faktúrou v najbližšej dávke.</p>`;
  } else {
    telo = `<div class="pole"><label>Auto *</label><select name="usek_id">${zoznamAut.map(autoMoznost).join('')}</select></div>
      <div class="riadok">
        <div class="pole"><label>Nová cena platí od *</label><input type="date" name="datum" value="${posunMesiac(dnesD, 1)}"></div>
        ${cenaPole(true)}
      </div>`;
  }
  telo += `<div class="pole"><label>Poznámka (dôvod)</label><input name="poznamka"></div>`;
  okno({
    nadpis: `${TYP_DODATKU[typ]} – zmluva ${z.cislo}`,
    telo,
    tlacidla: [{ text: 'Späť' }, {
      text: typ === 'skorsie_vratenie' ? 'Uložiť vrátenie' : 'Uložiť dodatok', trieda: 'hlavne',
      akcia: async (ctx) => {
        const body = { typ, ...formData(ctx.el) };
        delete body.cena_typ;
        const cenaI = $('[name=cena]', ctx.el);
        if (cenaI) {
          const c = cenaZRiadku(cenaI, $('[name=cena_typ]:checked', ctx.el).value === 's', sadzba);
          if (cenaI.value.trim() && !c) throw new Error('Cena musí byť kladné číslo.');
          body.cena = c ? c.zaklad : '';
        }
        const protokol = typ === 'skorsie_vratenie' ? $('#dd-protokol', ctx.el).files[0] : null;
        if (protokol && !/\.pdf$/i.test(protokol.name) && protokol.type !== 'application/pdf') throw new Error('Protokol musí byť PDF.');
        const { id } = await api(`/zmluvy/${z.id}/dodatok`, { method: 'POST', body });
        document.querySelectorAll('.prekrytie').forEach((p) => p.remove());
        let chybaPdf = '';
        if (protokol) { try { await nahrajPdf(z.id, protokol, id); } catch (e) { chybaPdf = ` Protokol sa nepodarilo priložiť (${e.message}), skúste to znova v detaile zmluvy.`; } }
        hlasenie(`${typ === 'skorsie_vratenie' ? 'Vrátenie vozidla bolo uložené' : 'Dodatok bol uložený'}. Rozdiel vo fakturácii sa vystaví v najbližšej fakturačnej dávke.${chybaPdf}`, chybaPdf ? 'chyba' : 'ok');
        if (['#zmluvy', '#davka', '#nahradne'].includes(location.hash)) zobraz();
        detailZmluvy(z.id);
      },
    }],
  });
  const el = posledneOkno();
  if (typ === 'predlzenie') {
    const usek = $('[name=usek_id]', el), datumI = $('[name=datum]', el);
    usek.addEventListener('change', () => {
      const koniec = usek.value ? usek.selectedOptions[0].dataset.do : z.datum_do;
      if (koniec) datumI.value = pridajDni(koniec, 30);
    });
  }
  if (typ === 'vymena_vozidla' || typ === 'zmena_ceny') {
    const usek = $('[name=usek_id]', el), cena = $('[name=cena]', el);
    const prepocet = () => {
      const s = $('[name=cena_typ]:checked', el).value === 's', c = cenaZRiadku(cena, s, sadzba);
      $('.zm-prepocet', el).textContent = !c ? '' : s ? `= základ ${eur(c.zaklad)} bez DPH${c.presne ? '' : ` (s DPH vyjde ${eur(c.sDph)})`}` : `= ${eur(c.sDph)} s DPH`;
    };
    const nastavCenu = () => {
      if (typ === 'vymena_vozidla') { cena.value = usek.selectedOptions[0] ? usek.selectedOptions[0].dataset.cena : ''; $('[name=cena_typ][value=bez]', el).checked = true; }
      prepocet();
    };
    usek.addEventListener('change', nastavCenu);
    cena.addEventListener('input', prepocet);
    el.querySelectorAll('[name=cena_typ]').forEach((r) => { r.onchange = prepocet; });
    nastavCenu();
  }
  if (typ === 'vymena_vozidla') {
    const usek = $('[name=usek_id]', el), datumI = $('[name=datum]', el), sel = $('[name=auto_id]', el);
    const nacitaj = async () => {
      const koniec = usek.selectedOptions[0] ? usek.selectedOptions[0].dataset.do : '';
      let volne = [];
      try { volne = await api(`/volne-auta?typ=zmluva&od=${datumI.value}${koniec ? `&do=${koniec}` : ''}`); } catch { volne = []; }
      $('#dd-volne', el).textContent = `– voľných ${volne.length} áut`;
      sel.innerHTML = '<option value="">— vyberte nové auto —</option>' + MOZNOST_NOVE_AUTO + volne.map((a) =>
        `<option value="${a.id}">${esc(a.znacka)} ${esc(a.model)} · ${esc(a.ecv || 'bez EČV')} · VIN …${esc(a.vin.slice(-6))}</option>`).join('');
    };
    sel.addEventListener('change', async () => {
      if (sel.value !== '__nove') return;
      sel.value = '';
      const auto = await formAuto({}, { vnorene: true });
      if (auto && auto.id) { await nacitaj(); sel.value = String(auto.id); }
    });
    usek.addEventListener('change', nacitaj);
    datumI.onchange = nacitaj;
    nacitaj();
  }
  // Otvorené z „Vrátenie / zmena vozidla“: auto je už vybrané
  const vyberAuta = $('[name=usek_id]', el);
  if (usekId && vyberAuta && [...vyberAuta.options].some((o) => o.value === String(usekId))) {
    vyberAuta.value = String(usekId);
    vyberAuta.dispatchEvent(new Event('change'));
  }
}

// ---------- Vrátenie / zmena vozidla (jedno miesto pre zmeny pri aute) ----------
// Nájde auto (EČV, model, odberateľ) a ponúkne zmeny podľa toho, či je na zmluve alebo v krátkodobom prenájme.
async function zmenaVozidla(autoId) {
  if (!pracuje()) return;
  let auta, prenajmy, useky;
  try { [auta, prenajmy, useky] = await Promise.all([api('/auta'), api('/prenajmy'), api('/zmluvy-auta')]); } catch (e) { return hlasenie(e.message, 'chyba'); }
  const d = dnes();
  const riadky = [];
  for (const u of useky) {
    if (u.datum_do && u.datum_do < d) continue;
    const a = auta.find((x) => x.id === u.auto_id); if (!a) continue;
    riadky.push({ a, typ: 'zmluva', u, odberatel: u.odberatel, text: `${u.typ_zmluvy === 'nahradne' ? 'Náhradné vozidlo' : 'Zmluva'} ${u.zmluva_cislo}`, od: u.datum_od, do: u.datum_do });
  }
  for (const r of prenajmy) {
    if (r.stav !== 'aktivny') continue;
    const a = auta.find((x) => x.id === r.auto_id); if (!a) continue;
    riadky.push({ a, typ: 'prenajom', r, odberatel: r.odberatel, text: 'Krátkodobý prenájom', od: r.datum_od, do: r.datum_do });
  }
  const zoznam = riadky.filter((x) => !autoId || String(x.a.id) === String(autoId))
    .sort((x, y) => String(x.a.ecv || '').localeCompare(String(y.a.ecv || '')));
  const html = (x, i) => `<div class="zv-riadok" data-hladat="${esc(bezDiakritikyText(`${x.a.ecv} ${String(x.a.ecv || '').replace(/\s/g, '')} ${x.a.vin} ${x.a.znacka} ${x.a.model} ${x.odberatel} ${x.text}`))}">
      <div class="zv-auto"><b>${esc(x.a.ecv || '—')}</b> ${esc(x.a.znacka)} ${esc(x.a.model)}
        <div class="tlmene">${esc(x.odberatel)} · ${esc(x.text)} · ${datum(x.od)} – ${x.do ? datum(x.do) : 'neurčito'}${x.r && x.r.po_termine ? ' · <b style="color:var(--cervena)">po termíne vrátenia</b>' : ''}</div></div>
      <div class="zv-tlacidla">${x.typ === 'zmluva'
        ? x.u.typ_zmluvy === 'nahradne' ? `<button class="hlavne" data-zv="${i}:skorsie_vratenie">Skoršie vrátenie</button>`
        : `<button class="hlavne" data-zv="${i}:skorsie_vratenie">Skoršie vrátenie</button><button data-zv="${i}:predlzenie">Predĺženie</button><button data-zv="${i}:vymena_vozidla">Výmena auta</button><button data-zv="${i}:zmena_ceny">Zmena ceny</button>`
        : `<button class="hlavne" data-zv="${i}:vratenie">Vrátenie auta</button><button data-zv="${i}:predlzit">Predĺžiť</button>`}<button data-zv="${i}:ecv">Zmena EČV</button></div></div>`;
  const telo = zoznam.length
    ? `${autoId ? '' : '<input class="hladat zv-hladat" placeholder="Hľadať EČV, VIN, auto alebo odberateľa…" autofocus>'}
       <div class="zv-zoznam">${zoznam.map(html).join('')}</div>
       <p class="tlmene"><b>Skoršie vrátenie</b> sa zapíše ako vrátenie vozidla (protokol PDF je nepovinný). Predĺženie, výmena auta a zmena ceny sa ukladajú ako <b>dodatok</b>. Rozdiel vo fakturácii, napríklad dobropis pri skoršom vrátení, pripraví najbližšia fakturačná dávka.</p>`
    : '<div class="prazdne">Toto auto teraz nie je na zmluve ani v krátkodobom prenájme.</div>';
  okno({ nadpis: 'Vrátenie / zmena vozidla', telo, tlacidla: [{ text: 'Zavrieť' }] });
  const el = posledneOkno();
  el.querySelector('.okno').classList.add('siroke');
  const hl = $('.zv-hladat', el);
  if (hl) {
    hl.focus();
    hl.oninput = () => {
      const q = bezDiakritikyText(hl.value).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
      el.querySelectorAll('.zv-riadok').forEach((r) => { r.hidden = !q.every((w) => r.dataset.hladat.includes(w)); });
    };
  }
  el.querySelectorAll('[data-zv]').forEach((b) => {
    b.onclick = async () => {
      const [i, akcia] = b.dataset.zv.split(':');
      const x = zoznam[Number(i)];
      el.remove();
      if (akcia === 'ecv') return formZmenaEcv(x.a.id);
      if (x.typ === 'prenajom') return akcia === 'vratenie' ? vratenieAuta(x.r) : predlzeniePrenajmu(x.r);
      let dz;
      try { dz = await api(`/zmluvy/${x.u.zmluva_id}`); } catch (e) { return hlasenie(e.message, 'chyba'); }
      formDodatok(dz, akcia, null, x.u.id);
    };
  });
}
const bezDiakritikyText = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ---------- Fakturačná dávka ----------
let davkaMesiac = null;
let davkaVyber = null;
let davkaDruh = ''; // zobrazenie v dávke: '' = faktúry aj dobropisy, 'faktura', 'dobropis'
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
  const zakazane = d.doklady.filter((x) => x.efaktura_zakaz && x.efaktura_zakaz.zakaz && x.polozky.length);
  const preverit = d.doklady.filter((x) => x.efaktura_zakaz && !x.efaktura_zakaz.zakaz && x.polozky.length);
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
    ${d.bezPodpisu.length ? upozornenie({
      text: `<b>${d.bezPodpisu.length === 1 ? '1 zmluve' : `${d.bezPodpisu.length} zmluvám`} chýba podpis</b>${d.bezPodpisu.some((z) => z.v_davke) ? ` <span class="upoz-pozn">· ${d.bezPodpisu.filter((z) => z.v_davke).length} z nich sa fakturuje v tejto dávke</span>` : ''}`,
      polozky: d.bezPodpisu.map((z) => `<a href="#davka" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a> ${esc(z.odberatel)} <span class="tlmene">· ${Number(z.pocet_priloh) ? 'PDF je priložené, nie je označené ako podpísané' : 'chýba PDF zmluvy'}</span>${z.v_davke ? ' <b>· fakturuje sa v tejto dávke</b>' : ''}`),
      pomoc: 'Fakturovať je možné aj tak, ale zmluvu treba čo najskôr doplniť. Kliknite na číslo zmluvy, priložte PDF a zaškrtnite podpis.',
    }) : ''}
    ${(d.dodatkyBezPodpisu || []).length ? upozornenie({
      text: `<b>${((n) => (n === 1 ? '1 dodatok nie je podpísaný' : n < 5 ? `${n} dodatky nie sú podpísané` : `${n} dodatkov nie je podpísaných`))(d.dodatkyBezPodpisu.reduce((s, z) => s + Number(z.dodatky_bez_podpisu), 0))}</b> <span class="upoz-pozn">· ${d.dodatkyBezPodpisu.length === 1 ? 'pri 1 zmluve' : `pri ${d.dodatkyBezPodpisu.length} zmluvách`}</span>`,
      polozky: d.dodatkyBezPodpisu.map((z) => `<a href="#davka" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a> ${esc(z.odberatel)} <span class="tlmene">· ${z.dodatky_bez_podpisu} bez podpisu</span>${z.v_davke ? ' <b>· fakturuje sa v tejto dávke</b>' : ''}`),
      pomoc: 'Fakturovať je možné aj tak. Kliknite na číslo zmluvy, pri dodatku priložte PDF a zaškrtnite podpis.',
    }) : ''}
    ${zakazane.length ? `<div class="zakaz-efaktury"><b>Pozor: e-faktúra sa neposiela – ${zakazane.length === 1 ? '1 doklad' : `${zakazane.length} doklady`} v dávke.</b>
      ${zakazane.map((x) => `${esc(x.zmluva_cislo)} · ${esc(x.efaktura_zakaz.text)}`).join('<br>')}</div>` : ''}
    ${preverit.length ? upozornenie({
      text: `<b>Preveriť e-faktúru</b> <span class="upoz-pozn">· ${preverit.map((x) => esc(x.odberatel)).filter((v, i, a) => a.indexOf(v) === i).join(', ')}</span>`,
      polozky: preverit.map((x) => `<b>${esc(x.zmluva_cislo)}</b> ${esc(x.efaktura_zakaz.text)}`),
      pomoc: 'Faktúru vystavte bežne. Pred odoslaním preverte, či sa má poslať ako e-faktúra.',
    }) : ''}
    ${(d.neodoslane || []).length ? upozornenie({ typ: 'cervena',
      text: `<b>${d.neodoslane.length === 1 ? '1 faktúra nebola odoslaná' : `${d.neodoslane.length} faktúry neboli odoslané`} do POHODY včas</b> <span class="upoz-pozn">· ich suma sa pripočíta k najbližšej faktúre zmluvy</span>`,
      polozky: d.neodoslane.map((f) => `<b>${esc(f.cislo)}</b> <a href="#davka" data-detail="${f.zmluva_id}">${esc(f.zmluva_cislo || '')}</a> ${esc(f.odberatel)} <span class="tlmene">· dodanie ${datum(f.datum_dodania)} · ${eur(f.spolu)} s DPH</span>`),
      pomoc: 'Od dátumu dodania uplynulo viac ako 15 dní a faktúra ešte nebola exportovaná do POHODY, preto ju už poslať nemožno. Jej položky sú v návrhu znova (pri položke je „nahrádza neodoslanú …“) a vyfakturujú sa spolu s najbližšou faktúrou zmluvy, ak je zmeškaných viac mesiacov, tak všetky. Po vystavení dávky sa pôvodná faktúra označí ako nahradená a do POHODY nepôjde.',
    }) : ''}
    ${blokovane.length ? upozornenie({ typ: 'cervena',
      text: `<b>${blokovane.length === 1 ? '1 zmeškaná položka čaká' : `${blokovane.length} zmeškané položky čakajú`} na najbližšiu faktúru</b> <span class="upoz-pozn">· ${(() => { const m = [...new Set(blokovane.map((b) => b.dalsia_davka))]; return m.length === 1 && m[0] ? `pripočíta sa sama v dávke za ${mesiacText(m[0])}, teraz netreba nič robiť` : 'uplynula lehota 15 dní od dodania'; })()}</span>`,
      polozky: blokovane.map((b) => `<a href="#davka" data-detail="${b.zmluva_id}" title="Otvoriť detail zmluvy"><b>${esc(b.zmluva_cislo)}</b></a> ${esc(b.odberatel)} · ${esc(b.auto)} ${esc(b.ecv || '')}
        <span class="tlmene">· za ${mesiacKratko(b.mesiac)} · ${eur(b.rozdiel)} bez DPH${b.nahradza ? ` · z neodoslanej faktúry ${esc(b.nahradza)}` : ''}</span>
        <div class="zmeskana-co">${b.dalsia_davka
          ? `<b>Teraz netreba nič robiť.</b> Položka sa sama pridá k faktúre tejto zmluvy za ${mesiacKratko(b.dalsie_obdobie)} v <b>dávke za ${mesiacText(b.dalsia_davka)}</b> (jedna faktúra za ${mesiacKratko(b.mesiac)} aj ${mesiacKratko(b.dalsie_obdobie)}). Potom toto upozornenie zmizne.
             ${b.dalsia_davka !== d.mesiac ? `<button class="male" data-mesiac="${b.dalsia_davka}">Pozrieť dávku za ${mesiacText(b.dalsia_davka)} →</button>` : ''}`
          : '<b>Zmluva už ďalšiu faktúru mať nebude.</b> Dohodnite s účtovníčkou, ako túto sumu vyfakturovať (napr. ručne v POHODE).'}</div>`),
      pomoc: 'Ak od dodania uplynulo viac ako 15 dní, dátum dodania sa posunie, ale iba v rámci toho istého mesiaca. Keď by posun prešiel do ďalšieho mesiaca (kvôli DPH nesmie), faktúra sa už vystaviť nedá. Preto sa zmeškaná položka pripočíta k najbližšej faktúre tej istej zmluvy a v texte faktúry bude uvedené, za ktoré mesiace je.',
    }) : ''}
    <div class="karta">
      <div class="nv-toolbar"><h2 style="margin:0">Navrhnuté doklady (${pripravene.length})</h2>
        <div class="filtre" id="dv-druh" style="margin:0 0 0 12px">${[['', 'Faktúry aj dobropisy', pripravene.length], ['faktura', 'Iba faktúry', pripravene.filter((x) => x.typ === 'faktura').length], ['dobropis', 'Iba dobropisy', pripravene.filter((x) => x.typ === 'dobropis').length]]
          .map(([k, n, c]) => `<button data-druh="${k}" class="${k === davkaDruh ? 'zvoleny' : ''}">${n} <span class="h-pocet">${c}</span></button>`).join('')}</div>
        <span class="spacer"></span>
        <button class="male" id="dv-vsetky">Vybrať všetky</button><button class="male" id="dv-ziadne">Zrušiť výber</button></div>
      ${davkaDruh && pripravene.some((x) => x.typ !== davkaDruh && davkaVyber.zmluvy.has(String(x.zmluva_id))) ? `<div class="tlmene" style="margin:4px 0 8px">Zobrazené sú iba ${davkaDruh === 'faktura' ? 'faktúry' : 'dobropisy'}. Vystaví sa však všetko, čo je vybrané, aj skryté ${davkaDruh === 'faktura' ? 'dobropisy' : 'faktúry'} (súčet dole platí pre celý výber).</div>` : ''}
      ${pripravene.filter((x) => !davkaDruh || x.typ === davkaDruh).length ? pripravene.filter((x) => !davkaDruh || x.typ === davkaDruh).map((x) => `
        <div class="dv-doklad ${x.typ}">
          <div class="dv-hlava">
            <label><input type="checkbox" data-zmluva="${x.zmluva_id}" ${davkaVyber.zmluvy.has(String(x.zmluva_id)) ? 'checked' : ''} style="width:auto"></label>
            <div><b>${x.typ === 'dobropis' ? 'Dobropis' : 'Faktúra'}</b> · ${esc(x.odberatel)} · <a href="#davka" data-detail="${x.zmluva_id}">${esc(x.zmluva_cislo)}</a> ${stitok(x.nahradne ? ['Náhradné vozidlo', 's-modry'] : FAKTURACIA[x.fakturacia])}${x.faktura.dodanie_povodne && x.faktura.datum_dodania && x.faktura.dodanie_povodne !== x.faktura.datum_dodania ? ` <span title="Od dňa dodania uplynulo viac ako 15 dní. Dátum dodania sa posúva v rámci toho istého mesiaca (hranica mesiaca sa kvôli DPH nesmie prekročiť).">${stitok([`Dodanie posunuté ${datum(x.faktura.dodanie_povodne)} → ${datum(x.faktura.datum_dodania)}`, 's-oranzovy'])}</span>` : ''} ${x.bez_podpisu ? stitok([Number(x.bez_podpisu.pocet_priloh) ? 'Zmluva bez podpisu' : 'Chýba PDF zmluvy', 's-cerveny']) : ''} ${x.efaktura_zakaz ? stitok(x.efaktura_zakaz.zakaz ? ['Neposielať e-faktúru', 's-cerveny'] : ['E-faktúru preveriť', 's-oranzovy']) : ''}</div>
            <span class="spacer"></span>
            <div class="cislo"><b>${eur(x.faktura.spolu)}</b> <span class="tlmene">s DPH</span></div>
            <button class="male" data-nahlad="${esc(x.kluc)}">Náhľad</button>
          </div>
          <table><thead><tr><th>Auto</th><th>Obdobie</th><th>Druh</th><th>Prečo</th><th class="cislo">Nárok</th><th class="cislo">Už vyfakturované</th><th class="cislo">Bez DPH</th></tr></thead>
          <tbody>${x.polozky.map((p) => `<tr>
            <td>${esc(p.auto)}<div class="tlmene">${esc(p.ecv || '')}</div></td>
            <td>${mesiacKratko(p.mesiac)}${p.vratene_od ? `<div>vracia sa ${datum(p.vratene_od)} – ${datum(p.vratene_do)}</div>` : ''}<div class="tlmene">${p.vratene_od && p.obdobie_od ? 'ostáva ' : ''}${p.obdobie_od ? `${datum(p.obdobie_od)} – ${datum(p.obdobie_do)}` : 'auto už nebolo prenajaté'}</div></td>
            <td>${druhRiadku(p)}${p.pripocitana ? `<div>${stitok(['Zmeškaná, pripočítaná', 's-oranzovy'])}</div>` : ''}${p.nahradza ? `<div class="tlmene" title="Táto faktúra nebola včas odoslaná do POHODY. Po vystavení dávky sa označí ako nahradená.">nahrádza neodoslanú ${esc(p.nahradza)}</div>` : ''}</td>
            <td class="dv-preco">${p.dodatok_popis ? (p.dodatok_poradie ? `Dodatok č. ${p.dodatok_poradie}: ${esc(p.dodatok_popis)}` : esc(p.dodatok_popis)) : p.splatka ? `Splátka č. ${p.splatka.poradie} podľa splátkového kalendára` : p.cely_mesiac ? 'Mesačný nájom podľa zmluvy' : `${eur(p.mesacna_cena)} × ${Math.min(p.dni, 30)} dní / 30`}</td>
            <td class="cislo">${eur(p.narok)}</td><td class="cislo">${eur(p.vyfakturovane)}</td><td class="cislo"><b>${eur(p.zaklad)}</b></td></tr>`).join('')}</tbody></table>
          ${x.polozky.some((p) => !p.pripocitana && p.fakturovat_do && p.fakturovat_do <= pridajDni(dnesD, 3)) ? `<div class="pohoda-chyby">⚠ Lehota na vystavenie končí ${datum(x.polozky.filter((p) => !p.pripocitana).map((p) => p.fakturovat_do).filter(Boolean).sort()[0])}</div>` : ''}
        </div>`).join('')
        : `<div class="prazdne">${davkaDruh && pripravene.length ? `V tejto dávke nie sú žiadne ${davkaDruh === 'faktura' ? 'faktúry' : 'dobropisy'}.` : `Za ${mesiacText(d.mesiac)} nie je čo fakturovať. Všetky zmluvy sú vyfakturované.`}</div>`}
      <div class="suhrn" style="margin-top:12px; display:flex; align-items:center; gap:12px; flex-wrap:wrap">
        <div>Vybrané: <b>${fakt.length}</b> faktúr a <b>${dobr.length}</b> dobropisov, spolu <b>${eur(suma(vybrane))}</b></div><span class="spacer"></span>
        <button class="hlavne" id="dv-vystavit" ${vybrane.length ? '' : 'disabled'}>Vystaviť dávku</button>
      </div>
      <p class="tlmene">Vystavené doklady sa objavia vo Faktúrach a v Exporte do POHODY. Rovnaký mesiac sa nedá vyfakturovať dvakrát: systém vždy fakturuje iba rozdiel oproti tomu, čo už bolo vyfakturované.</p>
    </div>
    <div class="mriezka dve" style="margin-top:16px">
      <div class="karta"><h2>Už vyfakturované, bez zmeny</h2>
        ${d.vyfakturovane.length ? `<table><thead><tr><th>Zmluva</th><th>Odberateľ</th><th>Mesiac</th><th class="cislo">Bez DPH</th></tr></thead><tbody>
          ${d.vyfakturovane.map((v) => `<tr><td><a href="#davka" data-detail="${v.zmluva_id}">${esc(v.zmluva_cislo)}</a></td><td>${esc(v.odberatel)}<div class="tlmene">${v.nahradne ? 'Náhradné vozidlo' : esc(FAKTURACIA[v.fakturacia][0])}</div></td><td>${mesiacKratko(v.mesiac)}</td><td class="cislo">${eur(v.suma)}</td></tr>`).join('')}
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
  obsah.querySelectorAll('#dv-druh [data-druh]').forEach((b) => { b.onclick = () => { davkaDruh = b.dataset.druh; stranky.davka(); }; });
  const v = $('#dv-vsetky'); if (v) v.onclick = () => { davkaVyber.zmluvy = new Set(pripravene.map((x) => String(x.zmluva_id))); stranky.davka(); };
  const z = $('#dv-ziadne'); if (z) z.onclick = () => { davkaVyber.zmluvy = new Set(); stranky.davka(); };
  obsah.querySelectorAll('[data-nahlad]').forEach((b) => {
    b.onclick = () => {
      const x = d.doklady.find((k) => k.kluc === b.dataset.nahlad);
      x.nahlad.faktura.vystavil = menoPouzivatela();
      okno({ nadpis: `Náhľad – ${x.typ === 'dobropis' ? 'dobropis' : 'faktúra'} ${x.zmluva_cislo}`,
        telo: `${upozornenieZakazu(x.nahlad.odberatel)}<div class="inv-paper"><div class="nahlad-mini">${window.vykresliFakturu(x.nahlad, { navrh: true })}</div></div>`,
        tlacidla: [{ text: 'Zavrieť', trieda: 'hlavne' }] });
      posledneOkno().querySelector('.okno').classList.add('siroke');
    };
  });
  const vystavDavku = async (sXml) => {
    if (!pracuje()) return;
    const nepodp = vybrane.filter((x) => x.bez_podpisu).map((x) => x.zmluva_cislo).filter((v, i, a) => a.indexOf(v) === i);
    const ok = await potvrd(sXml ? 'Vystaviť dávku a stiahnuť XML' : 'Vystaviť dávku', `Vystaví sa <b>${fakt.length}</b> faktúr a <b>${dobr.length}</b> dobropisov s dnešným dátumom, spolu <b>${eur(suma(vybrane))}</b>. Vystavené doklady už nie je možné upravovať ani stornovať.${nepodp.length ? `<br><br><span style="color:var(--cervena)"><b>Pozor:</b> zmluvy ${nepodp.map(esc).join(', ')} nemajú podpísané PDF.</span>` : ''}${vybrane.some((x) => x.efaktura_zakaz && x.efaktura_zakaz.zakaz) ? `<br><br><span style="color:var(--cervena)"><b>Pozor:</b> ${vybrane.filter((x) => x.efaktura_zakaz && x.efaktura_zakaz.zakaz).map((x) => esc(x.odberatel)).filter((v, i, a) => a.indexOf(v) === i).join(', ')} – e-faktúra sa neposiela.</span>` : ''}${sXml ? '<br><br>Vystavené doklady sa hneď uložia do XML súboru pre POHODU (rovnako ako v Exporte do POHODY).' : ''}`, sXml ? 'Vystaviť a stiahnuť' : 'Vystaviť');
    if (!ok) return;
    try {
      const r = await api('/davka', { method: 'POST', body: { mesiac: d.mesiac, zmluvy: [...new Set(vybrane.map((x) => x.zmluva_id))] } });
      const vystavene = `Vystavené: ${r.faktury.map((f) => `${f.typ === 'dobropis' ? 'dobropis' : 'faktúra'} ${f.cislo}`).join(', ')}.`;
      davkaVyber = null;
      if (sXml) return exportujAStiahni(r.faktury.map((f) => f.id), vystavene);
      hlasenie(`${vystavene} Pred exportom do POHODY ich skontrolujte v Náhľade faktúr.`, 'ok');
      zobraz();
    } catch (e) { hlasenie(e.message, 'chyba'); }
  };
  $('#dv-vystavit').onclick = () => vystavDavku(false);
};
