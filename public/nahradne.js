'use strict';
// =====================================================================
// Náhradné vozidlá (verzia 37): splátkové kalendáre pre pobočky
// Účtovník vloží PDF, stránka ho prečíta (citac-kalendara.js), ukáže na vizuálnu kontrolu vedľa obrázka PDF
// a až po potvrdení uloží. Splátky, ktoré sú už minulé, sa nikdy nefakturujú spätne.
// Používa pomocné funkcie z app.js a zmluvy.js (api, okno, esc, eur, datum, stitok, nahrajPdf, pracuje…).
// =====================================================================
(function () {
  const P = window.kalendarPravidla;
  const pocetSplatok = (n) => `${n} ${n === 1 ? 'splátka' : n >= 2 && n <= 4 ? 'splátky' : 'splátok'}`;
  const STAV_SPLATKY = {
    minula: ['Minulá, nefakturuje sa', 's-sivy'], vyfakturovana: ['Vyfakturovaná', 's-zeleny'], vratene: ['Auto vrátené, nefakturuje sa', 's-sivy'],
    na_vystavenie: ['V dávke tento mesiac', 's-modry'], buduca: ['Budúca', 's-modry'],
  };
  const stitokSplatky = (x) => (x.stav === 'buduca' ? stitok([`Dávka ${mesiacKratko(x.mesiac)}`, 's-modry']) : stitok(STAV_SPLATKY[x.stav]));
  const doklady = (x) => x.doklady.map((f) => `<a href="#nahlad" data-otvor-fakturu="${f.id}" title="Zobraziť náhľad">${esc(f.cislo)}</a>${f.typ === 'dobropis' ? ' <span class="tlmene">(dobropis)</span>' : ''}`).join(', ');

  // ---------- Zoznam ----------
  let filter = 'aktivne', hladat = '';
  stranky.nahradne = async () => {
    const vsetky = await api('/nahradne');
    const ukonceny = (z) => ['ukoncena', 'predcasne_ukoncena'].includes(z.stav);
    const filtre = { aktivne: ['Prebiehajúce', (z) => !ukonceny(z)], ukoncene: ['Ukončené', ukonceny], vsetky: ['Všetky', () => true] };
    const text = (z) => bezDiakritikyText(`${z.cislo} ${z.cislo.replace(/\s/g, '')} ${z.odberatel} ${z.auto.znacka} ${z.auto.model} ${z.auto.vin} ${z.auto.ecv_v_case || ''} ${String(z.auto.ecv_v_case || '').replace(/\s/g, '')}`);
    const riadky = vsetky.filter(filtre[filter][1]);
    const priebeh = (z) => {
      const n = (s) => z.splatky.filter((x) => s.includes(x.stav)).length;
      return [[n(['minula']), 'minulé'], [n(['vyfakturovana']), 'vyfakturované'], [n(['na_vystavenie', 'buduca']), 'do dávky'], [n(['vratene']), 'po vrátení auta']]
        .filter(([k]) => k).map(([k, t]) => `${k} ${t}`).join(' · ');
    };
    const dalsia = (z) => {
      const x = z.splatky.find((s) => ['na_vystavenie', 'buduca'].includes(s.stav));
      return x ? `${stitokSplatky(x)}<div class="tlmene">splátka č. ${x.poradie}, ${eur(x.zaklad)} bez DPH</div>` : '<span class="tlmene">už nie je čo fakturovať</span>';
    };
    obsah.innerHTML = `
      <div class="hlavicka"><div><h1>Náhradné vozidlá</h1><div class="podnadpis">Splátkové kalendáre pre pobočky. Každá splátka od januára 2027 je samostatná faktúra vo fakturačnej dávke.</div></div>
        <div><a class="tlacidlo" href="#davka">Fakturačná dávka →</a></div></div>
      <label class="nk-vloz" id="nk-vloz" tabindex="0"><input type="file" id="nk-subory" accept="application/pdf,.pdf" multiple data-drop="1" hidden>
        <span class="nk-vloz-ikona">📄</span><span><b>Pretiahnite sem PDF splátkových kalendárov</b> alebo kliknite a vyberte súbory.
        <span class="tlmene">Môže ich byť aj viac naraz a môžu byť naskenované. Údaje si pred uložením skontrolujete vedľa obrázka PDF.</span></span></label>
      <div class="filtre">${Object.entries(filtre).map(([k, [n, f]]) => `<button data-filter="${k}" class="${k === filter ? 'zvoleny' : ''}">${n} (${vsetky.filter(f).length})</button>`).join('')}
        <input id="nk-hladat" class="hladat" style="max-width:340px" placeholder="Hľadať: číslo, odberateľ, EČV, VIN…" value="${esc(hladat)}"></div>
      <div class="karta tabulka-obal"><table>
        <thead><tr><th>Kalendár</th><th>Odberateľ</th><th>Vozidlo</th><th>Obdobie</th><th class="cislo">Splátka bez DPH</th><th>Splátky</th><th>Najbližšia faktúra</th><th></th></tr></thead>
        <tbody>${riadky.map((z) => `<tr data-text="${esc(text(z))}">
          <td class="nowrap"><a href="#nahradne" data-detail="${z.id}"><b>${esc(z.cislo)}</b></a>${Number(z.pocet_priloh) ? '' : `<div>${stitok(['Chýba PDF', 's-cerveny'])}</div>`}</td>
          <td><b class="vaha-500">${esc(z.odberatel)}</b></td>
          <td>${esc(z.auto.znacka)} ${esc(z.auto.model)}<div class="tlmene">${esc(z.auto.ecv_v_case || z.auto.ecv_teraz || '—')}</div></td>
          <td class="nowrap">${datum(z.datum_od)}<div class="tlmene">${z.predcasne_ukoncena_k ? `<b style="color:var(--oranzova)">vrátené ${datum(z.predcasne_ukoncena_k)}</b>` : `do ${datum(z.datum_do)}`}</div></td>
          <td class="cislo">${eur((z.splatky.length ? P.najcastejsia(z.splatky.map((x) => Number(x.zaklad))) : 0))}</td>
          <td>${pocetSplatok(z.splatky.length)}<div class="tlmene">${priebeh(z)}</div></td>
          <td>${dalsia(z)}</td>
          <td class="akcie"><button class="male" data-detail="${z.id}">Detail</button></td></tr>`).join('')
          || `<tr><td colspan="8" class="prazdne">${vsetky.length ? 'Žiadne kalendáre v tomto zobrazení.' : 'Zatiaľ tu nie je žiadny splátkový kalendár. Vložte prvé PDF hore.'}</td></tr>`}</tbody>
      </table></div>`;
    obsah.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { filter = b.dataset.filter; zobraz(); }; });
    obsah.querySelectorAll('[data-detail]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); detailZmluvy(b.dataset.detail); }; });
    const hl = $('#nk-hladat');
    const filtruj = () => { hladat = hl.value; const q = bezDiakritikyText(hladat).split(/\s+/).filter(Boolean); obsah.querySelectorAll('tr[data-text]').forEach((r) => { r.hidden = !q.every((w) => r.dataset.text.includes(w)); }); };
    hl.oninput = filtruj; filtruj();
    const zona = $('#nk-vloz'), vstup = $('#nk-subory');
    vstup.onchange = () => { const s = [...vstup.files]; vstup.value = ''; spracuj(s); };
    zona.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); vstup.click(); } };
    ['dragenter', 'dragover'].forEach((t) => zona.addEventListener(t, (e) => { e.preventDefault(); zona.classList.add('drop-nad'); }));
    zona.addEventListener('dragleave', (e) => { if (!zona.contains(e.relatedTarget)) zona.classList.remove('drop-nad'); });
    zona.addEventListener('drop', (e) => { e.preventDefault(); zona.classList.remove('drop-nad'); spracuj([...e.dataTransfer.files]); });
  };

  // ---------- Spracovanie vložených súborov (jeden po druhom) ----------
  let bezi = false;
  async function spracuj(subory) {
    const pdf = subory.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdf.length) { if (subory.length) hlasenie('Vložte súbor vo formáte PDF.', 'chyba'); return; }
    if (bezi || !pracuje()) return;
    const velke = pdf.filter((f) => f.size > 10 * 1024 * 1024);
    if (velke.length) return hlasenie(`Súbor ${velke[0].name} je väčší ako 10 MB. Naskenujte ho v nižšom rozlíšení.`, 'chyba');
    bezi = true;
    const vysledky = { ulozene: 0, preskocene: 0 };
    try {
      for (let i = 0; i < pdf.length; i++) {
        const v = await jedenSubor(pdf[i], pdf.length > 1 ? `${i + 1} z ${pdf.length}` : '', i + 1 < pdf.length);
        if (v === 'ulozene') vysledky.ulozene++; else vysledky.preskocene++;
        if (v === 'koniec') break;
      }
    } finally { bezi = false; window.citacKalendara.uvolni(); }
    if (pdf.length > 1) hlasenie(`Uložené kalendáre: ${vysledky.ulozene} z ${pdf.length}.`, vysledky.ulozene ? 'ok' : '');
    if (location.hash === '#nahradne') zobraz(); else location.hash = '#nahradne';
  }

  async function jedenSubor(subor, poradie, dalsie) {
    const cakanie = document.createElement('div');
    cakanie.className = 'prekrytie';
    cakanie.innerHTML = `<div class="okno nk-citam" role="status"><div class="okno-telo"><h2>Čítam ${esc(subor.name)}${poradie ? ` <span class="tlmene">(${poradie})</span>` : ''}</h2>
      <div class="nk-pruh"><span></span></div><p class="tlmene nk-krok">Pripravujem čítanie…</p><p class="tlmene">PDF sa číta priamo vo vašom počítači, nikam na internet sa neposiela.</p></div></div>`;
    document.body.appendChild(cakanie);
    let vysledok = null, chyba = null;
    try {
      vysledok = await window.citacKalendara.nacitaj(subor, (text, podiel) => { $('.nk-krok', cakanie).textContent = text; $('.nk-pruh span', cakanie).style.width = `${Math.round(podiel * 100)}%`; });
    } catch (e) { chyba = e; } finally { cakanie.remove(); }
    if (chyba) {
      const rucne = await okno({ nadpis: `${subor.name}${poradie ? ` (${poradie})` : ''}`, telo: `<div class="nk-sprava chyba">${esc(chyba.message)}</div>
        ${chyba.obrazok ? '<p>Ak na obrázku kalendár vidíte, môžete údaje vyplniť ručne podľa neho.</p>' : ''}`,
      tlacidla: [{ text: dalsie ? 'Preskočiť súbor' : 'Zavrieť', hodnota: false }, ...(chyba.obrazok ? [{ text: 'Vyplniť ručne', trieda: 'hlavne', hodnota: true }] : [])] });
      if (!rucne) return 'preskocene';
      vysledok = { kalendar: { cislo: '', ico: '', ic_dph: '', vin: '', ecv: '', znacka: '', model: '', splatky: [] }, obrazok: chyba.obrazok, miesta: {}, istota: {}, pocet_stran: 1 };
    }
    return kontrola(subor, vysledok, poradie, dalsie);
  }

  // ---------- Kontrolné okno ----------
  const POLIA = [['cislo', 'Číslo kalendára *'], ['ico', 'IČO nájomcu *'], ['znacka', 'Značka *'], ['model', 'Model *'], ['vin', 'VIN *'], ['ecv', 'EČV *'],
    ['datum_prevzatia', 'Dátum prevzatia'], ['datum_ukoncenia', 'Predpokl. ukončenie']];
  const STLPCE = [['datum_dodania', 'Dodanie', 'd'], ['datum_splatnosti', 'Splatnosť', 'd'], ['obdobie_od', 'Obdobie od', 'd'], ['obdobie_do', 'Obdobie do', 'd'],
    ['zaklad', 'Bez DPH', 's'], ['dph_sadzba', '%', 'p'], ['dph', 'DPH', 's'], ['spolu', 'K úhrade', 's']];
  const jeDatumPole = (p) => p.startsWith('datum_') || p.startsWith('obdobie_');
  const doTextu = (p, v) => (v === null || v === undefined || v === '' || Number.isNaN(v) ? '' : jeDatumPole(p) ? P.sk(v) : ['zaklad', 'dph', 'spolu'].includes(p) ? Number(v).toFixed(2).replace('.', ',') : String(v));
  // Prečíta hodnotu z poľa. Suma sa dá zadať aj bez desatinných miest („250“).
  function zTextu(p, t) {
    t = String(t).trim();
    if (jeDatumPole(p)) return P.datumZTextu(t) || '';
    if (['zaklad', 'dph', 'spolu'].includes(p)) return P.sumaZTextu(/^\d+$/.test(t.replace(/\s/g, '')) ? `${t},00` : t.replace(/([.,]\d)$/, '$10'));
    if (p === 'dph_sadzba') return /^\d{1,2}$/.test(t) ? Number(t) : null;
    if (p === 'cislo') return P.upravCislo(t);
    if (p === 'ico') return P.cislice(t);
    if (p === 'vin') return P.upravVin(t);
    if (p === 'ecv') return P.upravEcv(t);
    return t;
  }
  function podobneNazvy(a, b) {
    const dvojice = (s) => { const z = P.nazovNaPorovnanie(s), v = new Set(); for (let i = 0; i + 1 < z.length; i++) v.add(z.slice(i, i + 2)); return v; };
    const x = dvojice(a), y = dvojice(b);
    if (!x.size || !y.size) return true;
    return 2 * [...x].filter((d) => y.has(d)).length / (x.size + y.size) > 0.6;
  }

  function kontrola(subor, { kalendar: k, obrazok, miesta, istota, pocet_stran: stran }, poradie, dalsie) {
    return new Promise((hotovo) => {
      const D = dnes();
      let sadzba = 23;
      let db = null; // porovnanie s databázou (duplicita, auto, odberateľ)
      let reg = { stav: 'caka' }; // výsledok z registrov: caka | ok | chyba
      let opravitOdberatela = true, ulozene = false, zavrete = false;
      // Polia, ktoré OCR neprečítalo s istotou. Účtovník ich musí aspoň raz otvoriť (kliknúť do nich), až potom sa dá uložiť.
      const pozriet = new Set();
      const MAPA = { auto: ['znacka', 'model'], vs: ['cislo'] };
      for (const p of Object.keys(istota)) for (const x of MAPA[p] || [p]) if (POLIA.some(([n]) => n === x)) pozriet.add(x);
      k.splatky.forEach((x, i) => { x._id = i; x.zaradit = false; (x._over || []).forEach((p) => pozriet.add(`s${i}:${p}`)); });
      let dalsieId = k.splatky.length;
      const zaradenie = (x) => (P.jeDatum(x.datum_dodania) ? P.zaradenie(x.datum_dodania, D) : 'neznama');

      const el = document.createElement('div');
      el.className = 'prekrytie';
      el.innerHTML = `<div class="okno nk-okno" role="dialog" aria-modal="true">
        <div class="okno-hlavicka"><h2>Kontrola splátkového kalendára <span class="tlmene">${esc(subor.name)}${poradie ? ` · ${poradie}` : ''}</span></h2><button class="zavriet" aria-label="Zavrieť">×</button></div>
        <div class="nk-telo">
          <div class="nk-pdf"><div class="nk-pdf-lista"><b>PDF</b><span class="tlmene">Kliknite do poľa vpravo a ukáže sa jeho miesto v PDF.</span><span class="spacer"></span>
            <button class="male" data-zoom="-">−</button><button class="male" data-zoom="+">+</button><button class="male" data-zoom="0">Celá strana</button></div>
            <div class="nk-pdf-okno"><div class="nk-strana"><div class="nk-ramik" hidden></div></div></div></div>
          <div class="nk-udaje">
            <div id="nk-suhrn"></div>
            <div class="nk-sekcia"><h3>Kalendár a vozidlo</h3><div class="nk-polia">${POLIA.map(([p, n]) => `<div class="nk-pole" data-obal="${p}"><label>${n}</label><input data-pole="${p}" autocomplete="off" spellcheck="false"></div>`).join('')}</div><div id="nk-auto"></div></div>
            <div class="nk-sekcia"><h3>Odberateľ <span class="tlmene">(podľa IČO z verejných registrov)</span></h3><div id="nk-odberatel"></div></div>
            <div class="nk-sekcia"><h3>Splátky</h3><div class="tabulka-obal"><table class="nk-tab"><thead><tr><th>Č.</th>${STLPCE.map(([, n]) => `<th>${n}</th>`).join('')}<th></th></tr></thead><tbody id="nk-splatky"></tbody></table></div>
              <button class="male" id="nk-pridat">+ Pridať splátku</button></div>
            <div id="nk-spravy"></div>
          </div>
        </div>
        <div class="okno-pata nk-pata"><div class="nk-potvrdenie"><button class="male" id="nk-dalsie"></button>
            <label class="zaskrtnutie"><input type="checkbox" id="nk-skontrolovane"> <b>Údaje som porovnal(a) s PDF a sú správne</b></label></div>
          <span class="spacer"></span><button id="nk-preskocit">${dalsie ? 'Preskočiť súbor' : 'Zrušiť'}</button><button class="hlavne" id="nk-ulozit">Uložiť kalendár</button></div></div>`;
      document.body.appendChild(el);

      // --- obrázok PDF ---
      const strana = $('.nk-strana', el), vyrez = $('.nk-pdf-okno', el), ramik = $('.nk-ramik', el);
      strana.prepend(obrazok);
      let mierka = 1;
      const celaStrana = () => Math.min((vyrez.clientWidth - 4) / obrazok.width, 1);
      const nastavMierku = (m) => { mierka = Math.max(0.1, Math.min(1.5, m)); obrazok.style.width = `${obrazok.width * mierka}px`; strana.style.width = `${obrazok.width * mierka}px`; umiestniRamik(); };
      let miesto = null;
      function umiestniRamik() {
        ramik.hidden = !miesto; if (!miesto) return;
        Object.assign(ramik.style, { left: `${miesto.x0 * mierka - 3}px`, top: `${miesto.y0 * mierka - 3}px`, width: `${(miesto.x1 - miesto.x0) * mierka + 6}px`, height: `${(miesto.y1 - miesto.y0) * mierka + 6}px` });
      }
      function ukazMiesto(kluc) {
        const ALT = { znacka: 'auto', model: 'auto' };
        miesto = miesta[kluc] || miesta[ALT[kluc]] || null;
        if (!miesto) return umiestniRamik();
        nastavMierku(Math.max(celaStrana() * 2.2, Math.min(0.75, vyrez.clientWidth / (miesto.x1 - miesto.x0 + 500))));
        vyrez.scrollTo({ left: (miesto.x0 + miesto.x1) / 2 * mierka - vyrez.clientWidth / 2, top: (miesto.y0 + miesto.y1) / 2 * mierka - vyrez.clientHeight / 2 });
      }
      el.querySelectorAll('[data-zoom]').forEach((b) => { b.onclick = () => (b.dataset.zoom === '0' ? (miesto = null, nastavMierku(celaStrana())) : nastavMierku(mierka * (b.dataset.zoom === '+' ? 1.3 : 1 / 1.3))); });
      nastavMierku(celaStrana());

      // --- vykreslenie údajov ---
      const poleSplatky = (kluc) => { const m = kluc.match(/^s(\d+):(\w+)$/); return m ? { x: k.splatky.find((s) => s._id === Number(m[1])), p: m[2] } : null; };
      const hodnota = (kluc) => { const s = poleSplatky(kluc); return s ? doTextu(s.p, s.x[s.p]) : doTextu(kluc, k[kluc]); };
      function riadok(x) {
        const z = zaradenie(x);
        return `<tr class="nk-${z}${x.zaradit && z === 'minula' ? ' nk-zaradena' : ''}" data-riadok="${x._id}"><td class="nk-por">${x.poradie}</td>
          ${STLPCE.map(([p, , typ]) => `<td><input data-pole="s${x._id}:${p}" class="nk-${typ}" value="${esc(doTextu(p, x[p]))}" autocomplete="off"></td>`).join('')}
          <td class="nk-akcia">${z === 'minula' ? `<label title="Zaradiť aj túto minulú splátku do fakturačnej dávky"><input type="checkbox" data-zaradit="${x._id}" ${x.zaradit ? 'checked' : ''}> zaradiť</label>` : ''}<button class="male" data-zmazat="${x._id}" title="Odstrániť riadok">×</button></td></tr>`;
      }
      function vykresliSplatky() {
        k.splatky.forEach((x, i) => { x.poradie = i + 1; });
        const minule = k.splatky.filter((x) => ['stara', 'minula'].includes(zaradenie(x)) && !x.zaradit);
        const davka = k.splatky.filter((x) => zaradenie(x) === 'davka' || (zaradenie(x) === 'minula' && x.zaradit));
        const nezname = k.splatky.filter((x) => zaradenie(x) === 'neznama');
        const skupina = (trieda, nadpis, r) => `<tr class="nk-skupina ${trieda}"><td colspan="10">${nadpis}</td></tr>${r.map(riadok).join('')}`;
        $('#nk-splatky', el).innerHTML = (nezname.length ? skupina('nk-sk-chyba', '<b>Nečitateľný dátum dodania</b>, doplňte ho podľa PDF', nezname) : '')
          + (minule.length ? skupina('nk-sk-minule', `<b>Minulé, nefakturujú sa: ${minule.length}</b>`, minule) : '')
          + skupina('nk-sk-davka', `<b>Do fakturačnej dávky: ${davka.length}</b>${davka.length ? ` · prvá v dávke za ${mesiacText(davka[0].datum_dodania)}` : ''}`, davka);
        const maMinule2027 = minule.some((x) => zaradenie(x) === 'minula');
        $('#nk-suhrn', el).innerHTML = `<div class="nk-suhrn">
          <div class="nk-karta nk-k-minule"><b>${minule.length}</b><span>${minule.length === 1 ? 'minulá splátka' : minule.length >= 2 && minule.length <= 4 ? 'minulé splátky' : 'minulých splátok'}<small>nefakturujú sa, kryje ich pôvodný kalendár</small></span></div>
          <div class="nk-karta nk-k-davka"><b>${davka.length}</b><span>do fakturačnej dávky<small>${davka.length ? `${mesiacKratko(davka[0].datum_dodania)} – ${mesiacKratko(davka[davka.length - 1].datum_dodania)}, spolu ${eur(davka.reduce((s, x) => s + Number(x.zaklad || 0), 0))} bez DPH` : 'všetky splátky sú už minulé, kalendár sa uloží iba do evidencie'}</small></span></div></div>
          <p class="tlmene nk-hranica">Do dávky idú splátky s dodaním od ${datum(P.hranica(D))}. Dnes je ${datum(D)}.${maMinule2027 ? ' <b>Splátky z minulých mesiacov roka 2027 a neskôr sa spätne nezaraďujú.</b> Ak ešte neboli vyfakturované, môžete ich zaradiť zaškrtnutím v riadku.' : ''}</p>`;
        el.querySelectorAll('[data-zaradit]').forEach((c) => { c.onchange = () => { k.splatky.find((x) => x._id === Number(c.dataset.zaradit)).zaradit = c.checked; vykresliSplatky(); obnov(); }; });
        el.querySelectorAll('[data-zmazat]').forEach((b) => { b.onclick = () => {
          const id = Number(b.dataset.zmazat);
          k.splatky = k.splatky.filter((x) => x._id !== id);
          for (const x of [...pozriet]) if (x.startsWith(`s${id}:`)) pozriet.delete(x);
          vykresliSplatky(); zmenene(); overDb();
        }; });
      }
      function vykresliOdberatela() {
        const b = $('#nk-odberatel', el), o = db && db.odberatel, f = reg.stav === 'ok' ? reg.data.firma : null;
        const zPdf = k.nazov_pdf ? `<div class="tlmene">V PDF: ${esc(k.nazov_pdf)}</div>` : '';
        const e = reg.stav === 'ok' ? reg.data.efaktura : null;
        let h = '';
        if (!P.platneIco(k.ico)) h = '<div class="nk-sprava chyba">Doplňte správne IČO nájomcu, odberateľ sa potom vyhľadá sám.</div>';
        else if (reg.stav === 'caka') h = `<div class="tlmene">Overujem IČO ${esc(k.ico)} v registroch…</div>`;
        else {
          if (f) {
            h = `<div class="nk-firma"><b>${esc(f.nazov)}</b> ${o ? stitok(['Už je v evidencii', 's-zeleny']) : stitok(['Založí sa nový odberateľ', 's-modry'])}
              <div>${esc([f.ulica, [f.psc, f.mesto].filter(Boolean).join(' ')].filter(Boolean).join(', '))}</div>
              <div class="tlmene">IČO ${esc(k.ico)} · DIČ ${esc(f.dic || 'nezistené')}${f.dic_z_pdf ? ' (z PDF, overené vo VIES)' : ''} · IČ DPH ${f.ic_dph ? `${esc(f.ic_dph)} (platné vo VIES)` : f.platca_dph === false ? 'nie je platiteľ DPH' : 'neoverené'}</div>
              <div>E-faktúra: ${e ? `${stitok(EFAKTURA[e.stav])} Peppol ID <code>${esc(e.peppol_id)}</code>` : stitok(['Peppol ID sa nepodarilo zistiť', 's-oranzovy'])}</div>${zPdf}</div>`;
            const rozdiely = rozdielyOdberatela();
            if (rozdiely.length) h += `<div class="nk-sprava over"><b>Údaje v evidencii sa líšia od registrov:</b><ul>${rozdiely.map(([n, a, z]) => `<li>${n}: ${esc(a || 'chýba')} → <b>${esc(z)}</b></li>`).join('')}</ul>
              <label class="zaskrtnutie"><input type="checkbox" id="nk-opravit" ${opravitOdberatela ? 'checked' : ''}> Pri uložení opraviť odberateľa podľa registrov</label></div>`;
          } else if (o) h = `<div class="nk-firma"><b>${esc(o.nazov)}</b> ${stitok(['Už je v evidencii', 's-zeleny'])}<div class="tlmene">${esc([o.ulica, [o.psc, o.mesto].filter(Boolean).join(' ')].filter(Boolean).join(', '))} · DIČ ${esc(o.dic || '—')} · IČ DPH ${esc(o.ic_dph || '—')}</div>
              <div>E-faktúra: ${stitok(EFAKTURA[o.efaktura])} ${o.peppol_id ? `<code>${esc(o.peppol_id)}</code>` : ''}</div>${zPdf}</div>
              <div class="nk-sprava over">Registre teraz neodpovedajú. Použijú sa údaje z evidencie. <button class="male" id="nk-znova">Skúsiť znova</button></div>`;
          else h = `<div class="nk-sprava chyba">${esc(reg.sprava || 'Firmu sa nepodarilo nájsť v registroch.')} <button class="male" id="nk-znova">Skúsiť znova</button> <button class="male" id="nk-rucne">Vyplniť odberateľa ručne</button></div>${zPdf}`;
          // výpadok jedného registra nevadí, ak sa DIČ, IČ DPH aj Peppol podarilo overiť inak
          if (f && (!f.dic || !e || e.stav === 'neovereny' || f.platca_dph === undefined)) h += `<div class="nk-sprava over">${esc((reg.data.chyby || []).join(' ') || 'Overenie nie je úplné.')} <button class="male" id="nk-znova">Skúsiť znova</button></div>`;
        }
        b.innerHTML = h;
        const zn = $('#nk-znova', b); if (zn) zn.onclick = () => overRegister();
        const op = $('#nk-opravit', b); if (op) op.onchange = () => { opravitOdberatela = op.checked; };
        const ru = $('#nk-rucne', b); if (ru) ru.onclick = async () => { const n = await formOdberatel({ typ: 'firma', ico: k.ico, ic_dph: k.ic_dph }, { vnorene: true }); if (n && n.id) overDb(); };
      }
      function rozdielyOdberatela() {
        const o = db && db.odberatel, f = reg.stav === 'ok' ? reg.data.firma : null;
        if (!o || !f) return [];
        const e = reg.data.efaktura;
        const z = (s) => bezDiakritikyText(s).replace(/[\s,.]/g, '');
        return [['Názov', o.nazov, f.nazov], ['DIČ', o.dic, f.dic], ['IČ DPH', o.ic_dph, f.ic_dph], ['Ulica', o.ulica, f.ulica], ['Mesto', o.mesto, f.mesto], ['PSČ', o.psc, f.psc], ['Peppol ID', o.peppol_id, e && e.peppol_id],
          ['E-faktúra', EFAKTURA[o.efaktura][0], e && e.stav !== 'neovereny' ? EFAKTURA[e.stav][0] : null]].filter(([, a, b]) => b && z(a) !== z(b));
      }
      // Hlásenia z porovnania s databázou
      function spravyDb() {
        const chyby = [], over = [];
        let html = '';
        if (db) {
          if (db.duplicita) chyby.push(`${db.duplicita.typ_zmluvy === 'nahradne' ? 'Splátkový kalendár' : 'Zmluva'} ${db.duplicita.cislo} už je v databáze (${db.duplicita.odberatel}). Druhýkrát sa uložiť nedá.`);
          for (const u of db.obsadene) if (!db.duplicita || u.zmluva_id !== db.duplicita.id) chyby.push(`Auto ${db.auto.ecv || db.auto.vin} je v tomto termíne už na ${u.typ_zmluvy === 'nahradne' ? 'kalendári' : 'zmluve'} ${u.zmluva_cislo} (${u.odberatel}, ${datum(u.datum_od)} – ${u.datum_do ? datum(u.datum_do) : 'neurčito'}).`);
          if (db.auto_ecv) {
            const a = db.auto_ecv;
            chyby.push(`EČV ${a.ecv} má v databáze iné auto: ${a.znacka} ${a.model}, VIN ${a.vin}. Skontrolujte VIN a EČV v PDF.`);
            html += `<div class="nk-sprava over">V databáze má EČV ${esc(a.ecv)} auto s VIN <code>${esc(a.vin)}</code>. Ak je to toto auto, VIN bol v PDF zle prečítaný. <button class="male" id="nk-vin-db">Použiť tento VIN</button></div>`;
          } else if (db.auto && P.platneEcv(k.ecv) && db.auto.ecv !== k.ecv) {
            const teraz = `Auto s týmto VIN má v databáze EČV ${db.auto.ecv || '—'}`;
            if (db.ecv_predtym) over.push(`${teraz}, EČV ${k.ecv} malo do ${datum(db.ecv_predtym.platne_do)}. V evidencii ostane aktuálne EČV.`);
            else if (db.ecv_novsie) over.push(`${teraz} (od ${datum(db.ecv_novsie.platne_od)}). EČV z PDF je staršie, v evidencii sa nič nezmení.`);
            else over.push(`${teraz}. Uložením sa zapíše zmena EČV na ${k.ecv}.`);
          }
          if (P.tvarVin(k.vin) && !db.auto_ecv) html += `<div class="tlmene">${db.auto ? `Auto už je v evidencii: ${esc(db.auto.znacka)} ${esc(db.auto.model)}, ${esc(db.auto.ecv || '')}.` : 'Auto zatiaľ nie je v evidencii, založí sa pri uložení.'}</div>`;
        }
        $('#nk-auto', el).innerHTML = html;
        const b = $('#nk-vin-db', el); if (b) b.onclick = () => { k.vin = db.auto_ecv.vin; pozriet.delete('vin'); $('[data-pole=vin]', el).value = k.vin; zmenene(); overDb(); };
        return { chyby, over };
      }
      let chyby = [];
      function obnov() {
        const v = P.skontroluj(k, { sadzba });
        const zDb = spravyDb();
        chyby = [...v.chyby, ...zDb.chyby];
        const over = [...v.upozornenia, ...zDb.over];
        if (reg.stav === 'ok' && k.nazov_pdf && !podobneNazvy(k.nazov_pdf, reg.data.firma.nazov)) over.push(`Názov nájomcu v PDF („${k.nazov_pdf}“) sa nepodobá na firmu z registra („${reg.data.firma.nazov}“). Skontrolujte IČO.`);
        if (reg.stav === 'ok' && reg.data.firma.dic_nesuhlasi) over.push(`IČ DPH v PDF (SK${reg.data.firma.dic_nesuhlasi}) nesedí s registrom (${reg.data.firma.dic}). Použije sa údaj z registra.`);
        if (reg.stav === 'ok' && reg.data.firma.zaniknuta) over.push('Firma je v registri vedená ako zaniknutá.');
        for (const i of Object.values(istota)) if (i.sprava) over.push(i.sprava);
        if (istota.tabulka) over.push('Čiary tabuľky sa na skene nenašli, splátky sú prečítané iba z textu. Skontrolujte každý riadok.');
        if (stran > 1) over.push(`PDF má ${stran} strany, prečítaná je tá s kalendárom. Skontrolujte, či splátky nepokračujú na ďalšej strane.`);
        const odberatelOk = (db && db.odberatel) || (reg.stav === 'ok' && reg.data.firma.nazov);
        if (!odberatelOk && reg.stav !== 'caka') chyby.push('Chýba odberateľ.');
        const info = v.riadky.flatMap((r, i) => r.spravy.filter((s) => s.stav === 'info').map((s) => `Splátka ${i + 1}: ${s.sprava}`));
        const zoznam = (trieda, nadpis, r) => (r.length ? `<div class="nk-sprava ${trieda}"><b>${nadpis}</b><ul>${r.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
        $('#nk-spravy', el).innerHTML = zoznam('chyba', 'Treba opraviť, inak sa kalendár neuloží', [...new Set(chyby)]) + zoznam('over', 'Skontrolujte', [...new Set(over)]) + zoznam('info', 'Na vedomie', info);
        // farby polí
        el.querySelectorAll('[data-pole]').forEach((i) => {
          const kluc = i.dataset.pole, s = poleSplatky(kluc);
          const st = s ? v.riadky[k.splatky.indexOf(s.x)].polia[s.p] : (v.polia[kluc] || {}).stav;
          i.classList.toggle('nk-chyba', st === 'chyba');
          i.classList.toggle('nk-over', st !== 'chyba' && (st === 'over' || pozriet.has(kluc)));
          i.title = st === 'chyba' ? 'Treba opraviť' : pozriet.has(kluc) ? 'Neisté čítanie, porovnajte s PDF' : '';
        });
        const n = pozriet.size, dal = $('#nk-dalsie', el), zas = $('#nk-skontrolovane', el);
        dal.hidden = !n; dal.textContent = `Ďalšie neisté pole → (ostáva ${n})`;
        zas.disabled = n > 0;
        zas.closest('label').title = n ? 'Najprv pozrite žlté polia, ktoré sa nepodarilo prečítať s istotou.' : '';
        if (n) zas.checked = false;
        $('#nk-ulozit', el).disabled = ulozene || !zas.checked || chyby.length > 0 || reg.stav === 'caka' || !db;
        $('#nk-ulozit', el).title = chyby.length ? 'Najprv opravte červené chyby.' : !zas.checked ? 'Najprv potvrďte, že ste údaje porovnali s PDF.' : '';
      }
      const zmenene = () => { $('#nk-skontrolovane', el).checked = false; obnov(); };

      // --- registre a databáza ---
      let dotazR = 0, dotazD = 0;
      async function overRegister() {
        const moj = ++dotazR;
        if (!P.platneIco(k.ico)) { reg = { stav: 'chyba' }; vykresliOdberatela(); return obnov(); }
        reg = { stav: 'caka' }; vykresliOdberatela(); obnov();
        let v;
        try {
          const r = await api(`/register?q=${k.ico}${P.platneIcDph(k.ic_dph) ? `&ic_dph=${k.ic_dph}` : ''}`);
          v = r.najdene && r.firma.nazov ? { stav: 'ok', data: r } : { stav: 'chyba', sprava: r.sprava };
        } catch (e) { v = { stav: 'chyba', sprava: e.message }; }
        if (moj !== dotazR || zavrete) return;
        reg = v; vykresliOdberatela(); obnov();
      }
      async function overDb() {
        const moj = ++dotazD;
        const od = k.splatky.map((x) => x.obdobie_od).filter(P.jeDatum).sort()[0] || '', doo = k.splatky.map((x) => x.obdobie_do).filter(P.jeDatum).sort().pop() || '';
        try {
          const r = await api(`/nahradne/kontrola?${new URLSearchParams({ cislo: k.cislo || '', vin: k.vin || '', ecv: k.ecv || '', ico: k.ico || '', od, do: doo })}`);
          if (moj !== dotazD || zavrete) return;
          db = r;
        } catch (e) { if (moj === dotazD) hlasenie(e.message, 'chyba'); return; }
        vykresliOdberatela(); obnov();
      }

      // --- úpravy polí ---
      POLIA.forEach(([p]) => { $(`[data-pole=${p}]`, el).value = hodnota(p); });
      el.addEventListener('focusin', (e) => { const kl = e.target.dataset && e.target.dataset.pole; if (kl) { ukazMiesto(kl); } });
      el.addEventListener('focusout', (e) => { const kl = e.target.dataset && e.target.dataset.pole; if (kl && pozriet.delete(kl)) obnov(); });
      el.addEventListener('change', (e) => {
        const kl = e.target.dataset && e.target.dataset.pole;
        if (!kl) return;
        const s = poleSplatky(kl);
        if (s) s.x[s.p] = zTextu(s.p, e.target.value); else k[kl] = zTextu(kl, e.target.value);
        pozriet.delete(kl);
        const h = hodnota(kl);
        if (h || !e.target.value.trim()) e.target.value = h; else hlasenie(jeDatumPole(s ? s.p : kl) ? 'Dátum napíšte v tvare 5.3.2027.' : 'Hodnota nemá správny tvar.', 'chyba');
        if (s && s.p === 'datum_dodania') { s.x.zaradit = false; setTimeout(() => { const a = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.pole : null; vykresliSplatky(); obnov(); const n = a && $(`[data-pole="${a}"]`, el); if (n) n.focus(); }, 0); }
        else if (s) { const t = $('.nk-k-davka', el); if (t && s.p === 'zaklad') setTimeout(() => { const a = document.activeElement.dataset.pole; vykresliSplatky(); obnov(); const n = a && $(`[data-pole="${a}"]`, el); if (n) n.focus(); }, 0); }
        zmenene();
        if (kl === 'ico') { overRegister(); overDb(); } else if (['cislo', 'vin', 'ecv'].includes(kl) || (s && s.p.startsWith('obdobie_'))) overDb();
      });
      const dalsieNeiste = () => { const p = [...el.querySelectorAll('[data-pole]')].find((i) => pozriet.has(i.dataset.pole) && i !== document.activeElement); if (p) { p.focus(); p.select(); p.scrollIntoView({ block: 'center' }); } else if (document.activeElement) document.activeElement.blur(); };
      $('#nk-dalsie', el).onmousedown = (e) => e.preventDefault(); // pole nestratí kurzor skôr, ako sa prejde na ďalšie
      $('#nk-dalsie', el).onclick = dalsieNeiste;
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.pole) { e.preventDefault(); dalsieNeiste(); } });
      $('#nk-skontrolovane', el).onchange = obnov;
      $('#nk-pridat', el).onclick = () => {
        const p = k.splatky[k.splatky.length - 1];
        const od = p && P.jeDatum(p.obdobie_do) ? P.pridajDni(p.obdobie_do, 1) : '';
        k.splatky.push({ _id: dalsieId++, zaradit: false, datum_dodania: od, datum_splatnosti: '', obdobie_od: od, obdobie_do: '', zaklad: null, dph_sadzba: sadzba, dph: null, spolu: null });
        vykresliSplatky(); zmenene();
      };

      // --- zatvorenie a uloženie ---
      const klaves = (e) => { if (e.key === 'Escape' && posledneOkno() === el) zrus('koniec'); };
      const zavri = (v) => { zavrete = true; el.remove(); document.removeEventListener('keydown', klaves); hotovo(v); };
      let pyta = false;
      async function zrus(v) {
        if (pyta) return;
        pyta = true;
        const ok = await potvrd('Zavrieť bez uloženia', `Kalendár ${esc(k.cislo || subor.name)} ešte nie je uložený. Zavrieť ho bez uloženia?`, 'Zavrieť bez uloženia', 'nebezpecne');
        pyta = false;
        if (ok) zavri(v);
      }
      document.addEventListener('keydown', klaves);
      $('.zavriet', el).onclick = () => zrus('koniec');
      $('#nk-preskocit', el).onclick = () => zrus('preskocene');
      $('#nk-ulozit', el).onclick = async () => {
        if (!pracuje()) return;
        const b = $('#nk-ulozit', el);
        b.disabled = true; b.textContent = 'Ukladám…'; ulozene = true;
        const f = reg.stav === 'ok' ? reg.data.firma : null, e = reg.stav === 'ok' ? reg.data.efaktura : null, existuje = db.odberatel;
        const zRegistra = f && { nazov: f.nazov, ico: k.ico, dic: f.dic, ic_dph: f.ic_dph, ulica: f.ulica, mesto: f.mesto, psc: f.psc, register: f.register, krajina: 'SK',
          peppol_id: e ? e.peppol_id : null, ...(e && e.stav !== 'neovereny' ? { efaktura: e.stav } : {}), zdroj_udajov: (reg.data.zdroje || []).join(', ') };
        const { _over, ...kal } = k;
        try {
          const r = await api('/nahradne', { method: 'POST', body: { kalendar: kal, odberatel_id: existuje ? existuje.id : null,
            odberatel: existuje ? (opravitOdberatela && rozdielyOdberatela().length ? zRegistra : null) : zRegistra } });
          let pdfChyba = '';
          try { await nahrajPdf(r.id, subor); } catch (x) { pdfChyba = x.message; }
          hlasenie(`Kalendár ${k.cislo} je uložený. Do fakturačnej dávky: ${r.fakturovat}, minulé: ${r.minule}.`, 'ok');
          if (pdfChyba) hlasenie(`PDF sa nepodarilo priložiť (${pdfChyba}). Priložte ho v detaile kalendára.`, 'chyba');
          zavri('ulozene');
        } catch (x) {
          ulozene = false; b.textContent = 'Uložiť kalendár';
          hlasenie(x.message, 'chyba');
          overDb(); obnov();
        }
      };

      vykresliSplatky(); vykresliOdberatela(); obnov();
      api('/nastavenia').then((n) => { sadzba = Number(n.dph_sadzba) || 23; if (!zavrete) obnov(); }).catch(() => {});
      overRegister(); overDb();
    });
  }

  // ---------- Detail uloženého kalendára (volá ho detailZmluvy) ----------
  window.detailNahradneho = (d) => {
    const z = d.zmluva, u = d.auta[0] || {}, vratenia = d.dodatky.filter((x) => x.typ === 'skorsie_vratenie');
    const pdf = (x) => `<div><a href="/api/prilohy/${x.id}" target="_blank">📄 ${esc(x.nazov_suboru)}</a> <span class="tlmene">${velkostText(x.velkost)} · ${datum(x.nahrane)}</span> <button class="male nebezpecne" data-zmaz-pdf="${x.id}" title="Zmazať PDF">×</button></div>`;
    const obnov = () => { el.remove(); detailZmluvy(z.id); if (['#nahradne', '#davka', '#prehlad', ''].includes(location.hash)) zobraz(); };
    okno({
      nadpis: `Splátkový kalendár ${z.cislo}`,
      telo: `<div class="zm-hlavicka">
          <div><div class="tlmene">Odberateľ</div><b>${esc(z.odberatel)}</b></div>
          <div><div class="tlmene">Vozidlo</div><b>${esc(u.znacka)} ${esc(u.model)}</b><div class="tlmene">${esc(u.ecv_v_case || '')} · <code>${esc(u.vin)}</code></div></div>
          <div><div class="tlmene">Termín</div><b>${terminZmluvy(z)}</b></div>
          <div><div class="tlmene">Stav</div>${stavZmluvy(z)}</div></div>
        ${z.stav === 'predcasne_ukoncena' ? `<div class="predcasne-banner"><b>Vozidlo bolo vrátené skôr (${datum(z.predcasne_ukoncena_k)}).</b> Ďalšie splátky sa nefakturujú. Ak bola splátka vyfakturovaná vopred, dávka pripraví dobropis za nevyužité dni.</div>` : ''}
        <div class="zm-akcie">${['ukoncena', 'predcasne_ukoncena'].includes(z.stav) ? '' : '<button class="tl-zmena" id="nk-vratenie">↩ Vrátenie vozidla</button>'}
          <span class="tlmene">Pri zmene sumy, auta alebo predĺžení zapíšte vrátenie a nahrajte nový splátkový kalendár.</span></div>
        <h3>PDF</h3><div class="zm-pdf">${d.prilohy.map(pdf).join('') || `<div>${stitok(['Chýba PDF', 's-cerveny'])}</div>`}
          <label class="tlacidlo male" style="cursor:pointer">+ Priložiť PDF<input type="file" id="nk-pdf" accept="application/pdf,.pdf" hidden></label></div>
        <h3>Splátky</h3><div class="tabulka-obal"><table><thead><tr><th>Č.</th><th>Dodanie</th><th>Splatnosť</th><th>Obdobie</th><th class="cislo">Bez DPH</th><th class="cislo">S DPH</th><th>Stav</th><th>Doklad</th></tr></thead>
          <tbody>${d.splatky.map((x) => `<tr style="${['minula', 'vratene'].includes(x.stav) ? 'opacity:.6' : ''}"><td>${x.poradie}</td><td>${datum(x.datum_dodania)}</td><td>${datum(x.datum_splatnosti)}</td><td>${datum(x.obdobie_od)} – ${datum(x.obdobie_do)}</td>
            <td class="cislo">${eur(x.zaklad)}</td><td class="cislo">${x.spolu == null ? '—' : eur(x.spolu)}</td><td>${stitokSplatky(x)}</td><td>${doklady(x) || '—'}</td></tr>`).join('')}</tbody></table></div>
        ${vratenia.length ? `<h3>Vrátenie vozidla</h3>${vratenia.map((x) => `<div>${esc(x.popis)} <span class="tlmene">${esc(x.vytvoril || '')}, ${casText(x.vytvorene)}</span>${x.prilohy.map(pdf).join('')}</div>`).join('')}` : ''}`,
      tlacidla: [
        ...(d.faktury.length ? [] : [{ text: 'Zmazať kalendár', trieda: 'nebezpecne', akcia: async (ctx) => {
          if (!(await potvrd('Zmazať kalendár', `Naozaj zmazať splátkový kalendár <b>${esc(z.cislo)}</b> aj s PDF? Zatiaľ z neho nie je žiadna faktúra, po zmazaní ho môžete nahrať znova.`, 'Zmazať', 'nebezpecne'))) return;
          await api(`/zmluvy/${z.id}`, { method: 'DELETE' });
          ctx.zavri(true); hlasenie(`Splátkový kalendár ${z.cislo} bol zmazaný.`, 'ok'); zobraz();
        } }]),
        { text: 'História', akcia: async () => oknoHistorie('zmluvy', z.id) }, { text: 'Zavrieť' }],
    });
    const el = posledneOkno();
    el.querySelector('.okno').classList.add('siroke');
    const v = $('#nk-vratenie', el); if (v) v.onclick = () => formDodatok(d, 'skorsie_vratenie', null, u.id);
    $('#nk-pdf', el).onchange = async (e) => { if (!pracuje()) return; try { await nahrajPdf(z.id, e.target.files[0]); hlasenie('PDF je priložené.', 'ok'); obnov(); } catch (x) { hlasenie(x.message, 'chyba'); } };
    el.querySelectorAll('[data-zmaz-pdf]').forEach((b) => { b.onclick = async () => {
      if (!pracuje() || !(await potvrd('Zmazať PDF', 'Naozaj zmazať priložené PDF?', 'Zmazať', 'nebezpecne'))) return;
      try { await api(`/prilohy/${b.dataset.zmazPdf}`, { method: 'DELETE' }); hlasenie('PDF bolo zmazané.', 'ok'); obnov(); } catch (x) { hlasenie(x.message, 'chyba'); }
    }; });
  };
})();
