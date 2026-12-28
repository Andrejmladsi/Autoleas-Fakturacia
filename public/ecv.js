'use strict';
// =====================================================================
// Zmena EČV, prenos EČV medzi autami a história EČV (verzia 38)
// Pravidlá stráži databáza (funkcia zmen_ecv), tu je iba formulár a náhľad toho, čo sa zapíše.
// =====================================================================

const nazovAuta = (a) => `${a.znacka} ${a.model}`;
// Kde je auto dnes (zmluva, náhradné vozidlo alebo starší krátkodobý prenájom)
function kdeJeAuto(autoId, useky, prenajmy) {
  const d = dnes();
  const u = useky.find((x) => x.auto_id === autoId && x.datum_od <= d && (!x.datum_do || x.datum_do >= d));
  if (u) return { text: `${u.typ_zmluvy === 'nahradne' ? 'splátkový kalendár' : 'zmluva'} ${u.zmluva_cislo}, ${u.odberatel}` };
  const r = prenajmy.find((x) => x.auto_id === autoId && x.stav === 'aktivny');
  return r ? { text: `krátkodobý prenájom, ${r.odberatel}` } : null;
}

// Časť formulára „EČV má teraz iné auto“. nove = auto sa ešte len zakladá (nemá EČV, ktoré by sa dalo vymeniť).
function blokPrenosu({ drzitel, ecv, ecvTohtoAuta, kde }) {
  const predane = Boolean(drzitel.predane_dna);
  return `<div class="upozornenie-box ecv-prenos" data-drzitel="${drzitel.id}" data-pre="${esc(ecv)}">
    <b>EČV ${esc(ecv)} má teraz iné auto:</b> ${esc(nazovAuta(drzitel))}, VIN <code>${esc(drzitel.vin)}</code>${predane ? ` (predané ${datum(drzitel.predane_dna)})` : kde ? ` (${esc(kde.text)})` : ''}.
    Uložením sa presunie sem. Čo bude s pôvodným autom?
    <div class="ecv-volby">
      <label><input type="radio" name="ecv-povodne" value="nove"> dostalo nové EČV <input type="text" name="ecv-povodne-ecv" maxlength="9" placeholder="BL 123AB"></label>
      ${ecvTohtoAuta ? `<label><input type="radio" name="ecv-povodne" value="vymena"> autá si EČV vymenili, dostalo ${esc(ecvTohtoAuta)}</label>` : ''}
      <label><input type="radio" name="ecv-povodne" value="bez" ${predane ? 'checked' : ''}> zatiaľ ostáva bez EČV</label>
    </div>
    ${kde && !predane ? '<div class="ecv-bez-pozn" hidden>Auto je teraz v nájme. Kým mu nedoplníte EČV, na faktúrach za ďalšie obdobie bude namiesto EČV pomlčka.</div>' : ''}
  </div>`;
}
// Prečíta voľbu z blokPrenosu a skontroluje ju
function udajePrenosu(el) {
  const blok = $('.ecv-prenos', el);
  if (!blok) return {};
  const v = $('[name=ecv-povodne]:checked', blok);
  if (!v) throw new Error('Vyberte, čo bude s pôvodným autom, z ktorého sa EČV presúva.');
  if (v.value !== 'nove') return { povodne: v.value };
  const e = formatEcv($('[name=ecv-povodne-ecv]', blok).value);
  if (!jeEcv(e)) throw new Error('Zadajte nové EČV pôvodného auta (8 znakov, tretí je medzera, napr. BL 123AB).');
  return { povodne: 'nove', povodne_ecv: e };
}
// Zobrazí alebo schová blok podľa toho, či napísané EČV patrí inému autu. Vráti držiteľa.
function obnovPrenos(miesto, { ecv, autoId, ecvTohtoAuta, auta, useky, prenajmy, priZmene }) {
  const drzitel = jeEcv(ecv) ? auta.find((x) => x.ecv === ecv && x.id !== autoId) : null;
  const teraz = $('.ecv-prenos', miesto);
  if (!drzitel) { miesto.innerHTML = ''; return null; }
  if (!teraz || teraz.dataset.pre !== ecv) {
    miesto.innerHTML = blokPrenosu({ drzitel, ecv, ecvTohtoAuta, kde: kdeJeAuto(drzitel.id, useky, prenajmy) });
    const text = $('[name=ecv-povodne-ecv]', miesto);
    text.addEventListener('focus', () => { $('[value=nove]', miesto).checked = true; priZmene(); });
    text.addEventListener('blur', () => { text.value = formatEcv(text.value); priZmene(); });
    text.addEventListener('input', priZmene);
    miesto.querySelectorAll('[name=ecv-povodne]').forEach((r) => r.addEventListener('change', () => {
      const p = $('.ecv-bez-pozn', miesto); if (p) p.hidden = $('[name=ecv-povodne]:checked', miesto).value !== 'bez';
      priZmene();
    }));
  }
  return drzitel;
}

async function formZmenaEcv(autoId) {
  if (!pracuje()) return;
  let auta, useky, prenajmy, historia;
  try {
    [auta, useky, prenajmy, historia] = await Promise.all([api('/auta'), api('/zmluvy-auta'), api('/prenajmy'), api(`/ecv-historia?auto_id=${autoId}`)]);
  } catch (e) { return hlasenie(e.message, 'chyba'); }
  const a = auta.find((x) => String(x.id) === String(autoId));
  if (!a) return hlasenie('Auto sa nenašlo.', 'chyba');
  const d = dnes(), kde = kdeJeAuto(a.id, useky, prenajmy);
  const teraz = historia.find((h) => !h.platne_do);
  okno({
    nadpis: 'Zmena EČV',
    telo: `<div class="suhrn" style="margin-bottom:14px"><b>${esc(nazovAuta(a))}</b> · VIN <code>${esc(a.vin)}</code><br>
        Teraz: <b>${esc(a.ecv || 'bez EČV')}</b>${teraz && teraz.platne_od ? ` od ${datum(teraz.platne_od)}` : ''}${kde ? ` · ${esc(kde.text)}` : ' · auto nie je v nájme'}</div>
      ${a.ecv ? `<div class="ecv-volby" style="margin-bottom:14px">
        <label><input type="radio" name="druh" value="zmena" checked> Auto dostalo iné EČV <span class="tlmene">(nové tabuľky alebo EČV z iného auta)</span></label>
        <label><input type="radio" name="druh" value="oprava"> Oprava preklepu <span class="tlmene">(auto EČV ${esc(a.ecv)} v skutočnosti nemalo)</span></label></div>` : ''}
      <div class="riadok">
        <div class="pole"><label>${a.ecv ? 'Nové EČV' : 'EČV'} * <span class="tlmene">(napr. BL 123AB)</span></label><input type="text" name="ecv" maxlength="9" placeholder="BL 123AB" autocomplete="off" style="text-transform:uppercase"></div>
        <div class="pole" id="ecv-datum"><label>Dátum výmeny * <span class="tlmene">(prvý deň s novým EČV)</span></label><input type="date" name="datum" max="${d}" value="${d}"></div>
      </div>
      <div id="ecv-prenos"></div>
      <div class="pole" id="ecv-poznamka"><label>Poznámka <span class="tlmene">(nepovinná)</span></label><input type="text" name="poznamka" maxlength="200" placeholder="napr. strata tabuľky, presun na nové vozidlo"></div>
      <div id="ecv-nahlad"></div>`,
    tlacidla: [{ text: 'Zrušiť' }, {
      text: 'Uložiť zmenu EČV', trieda: 'hlavne',
      akcia: async (ctx) => {
        const v = hodnoty();
        if (!jeEcv(v.ecv)) throw new Error('Nové EČV musí mať 8 znakov, tretí je medzera (napr. BL 123AB). Zápis BL123AB sa upraví sám.');
        if (v.ecv === a.ecv) throw new Error(`Auto už má EČV ${a.ecv}.`);
        if (v.druh === 'zmena' && !v.datum) throw new Error('Zadajte dátum výmeny.');
        const prenos = v.druh === 'zmena' ? udajePrenosu(ctx.el) : {};
        await api(`/auta/${a.id}/ecv`, { method: 'POST', body: { ...v, ...prenos } });
        ctx.zavri(true);
        hlasenie(v.druh === 'oprava' ? `EČV opravené na ${v.ecv}.` : `Zmena EČV zapísaná: ${v.ecv} od ${datum(v.datum)}.`, 'ok');
        zobraz();
      },
    }],
  });
  const el = [...document.querySelectorAll('.prekrytie')].pop();
  const ecvI = $('[name=ecv]', el), datumI = $('[name=datum]', el), miesto = $('#ecv-prenos', el);
  const hodnoty = () => ({
    druh: ($('[name=druh]:checked', el) || { value: 'zmena' }).value, ecv: formatEcv(ecvI.value), datum: datumI.value, poznamka: $('[name=poznamka]', el).value.trim(),
  });
  // Najmy auta, ktoré bežia v deň výmeny alebo po ňom (kvôli EČV na faktúrach)
  const najmyOd = (id, od) => useky.filter((u) => u.auto_id === id && (!u.datum_do || u.datum_do >= od));
  function obnov() {
    const v = hodnoty(), oprava = v.druh === 'oprava';
    if (el._ctx) el._ctx.chyba('');
    $('#ecv-datum', el).hidden = $('#ecv-poznamka', el).hidden = oprava;
    const nahlad = $('#ecv-nahlad', el);
    const drzitel = oprava ? (miesto.innerHTML = '', null)
      : obnovPrenos(miesto, { ecv: v.ecv, autoId: a.id, ecvTohtoAuta: a.ecv, auta, useky, prenajmy, priZmene: obnov });
    if (!jeEcv(v.ecv) || v.ecv === a.ecv || (!oprava && !v.datum)) { nahlad.innerHTML = ''; return; }
    if (oprava) {
      nahlad.innerHTML = `<div class="suhrn"><b>Čo sa zapíše:</b> EČV ${esc(a.ecv)} sa v evidencii prepíše na ${esc(v.ecv)}, ako keby auto malo správne EČV od začiatku${teraz && teraz.platne_od ? ` (od ${datum(teraz.platne_od)})` : ''}. Oprava ostane v histórii zmien. Už vystavené faktúry sa nezmenia.</div>`;
      return;
    }
    const pred = pridajDni(v.datum, -1);
    const riadok = (x, stare, nove) => `<li><b>${esc(nazovAuta(x))}</b> (VIN …${esc(x.vin.slice(-6))}): ${stare ? `${esc(stare)} do ${datum(pred)}, ` : ''}${nove ? `<b>${esc(nove)}</b> od ${datum(v.datum)}` : `od ${datum(v.datum)} bez EČV`}</li>`;
    let riadky = riadok(a, a.ecv, v.ecv);
    const volba = drzitel && $('[name=ecv-povodne]:checked', miesto);
    if (volba) {
      const nove = volba.value === 'vymena' ? a.ecv : volba.value === 'nove' ? formatEcv($('[name=ecv-povodne-ecv]', miesto).value) || '…' : null;
      riadky += riadok(drzitel, drzitel.ecv, nove);
    }
    const najmy = [...najmyOd(a.id, v.datum), ...(drzitel ? najmyOd(drzitel.id, v.datum) : [])];
    const cisla = [...new Set(najmy.map((u) => u.zmluva_cislo))];
    nahlad.innerHTML = `<div class="suhrn"><b>Čo sa zapíše:</b><ul style="margin:6px 0 0;padding-left:18px">${riadky}</ul>
      ${cisla.length ? `<div style="margin-top:8px">Faktúry k ${cisla.length === 1 ? 'zmluve' : 'zmluvám'} <b>${esc(cisla.join(', '))}</b> budú mať EČV podľa fakturovaného obdobia. Ak sa EČV zmenilo počas obdobia, uvedú sa obe. Už vystavené faktúry sa nezmenia.</div>` : ''}</div>`;
  }
  ecvI.addEventListener('blur', () => { ecvI.value = formatEcv(ecvI.value); obnov(); });
  ecvI.addEventListener('input', obnov);
  datumI.addEventListener('change', obnov);
  el.querySelectorAll('[name=druh]').forEach((r) => r.addEventListener('change', obnov));
  ecvI.focus();
}

// Tabuľka „História EČV“ do okna s históriou auta
function tabulkaEcv(zaznamy) {
  if (!zaznamy.length) return '';
  const zrusit = zaznamy.find((h) => h.posledna_zmena_id);
  return `<h3 style="margin-top:0">EČV auta</h3>
    <div class="tabulka-obal"><table><thead><tr><th>EČV</th><th>Od</th><th>Do</th><th>Zapísané</th><th></th></tr></thead>
    <tbody>${zaznamy.map((h) => `<tr><td class="nowrap"><b>${esc(h.ecv)}</b></td><td class="nowrap">${h.platne_od ? datum(h.platne_od) : '<span class="tlmene">od začiatku evidencie</span>'}</td>
      <td class="nowrap">${h.platne_do ? datum(h.platne_do) : stitok(['platí dnes', 's-zeleny'])}</td>
      <td class="tlmene">${h.popis ? `${esc(h.popis)}<br>${esc(h.zapisal || '')}, ${casText(h.kedy)}` : ''}</td>
      <td class="akcie">${h === zrusit ? `<button class="male nebezpecne" data-zrusit-ecv="${h.posledna_zmena_id}">Zrušiť poslednú zmenu</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <h3>Všetky zmeny auta</h3>`;
}
function zapojZrusenieEcv(el) {
  el.querySelectorAll('[data-zrusit-ecv]').forEach((b) => {
    b.onclick = async () => {
      if (!pracuje()) return;
      if (!(await potvrd('Zrušiť zmenu EČV', 'Posledná zmena EČV sa zruší a auto dostane späť predošlé EČV. Ak sa EČV presúvalo medzi dvoma autami, vráti sa pri oboch. Zrušenie ostane v histórii zmien, už vystavené faktúry sa nezmenia.', 'Áno, zrušiť zmenu', 'nebezpecne'))) return;
      try {
        await api(`/ecv-zmeny/${b.dataset.zrusitEcv}/zrusit`, { method: 'POST' });
        el._ctx ? el._ctx.zavri(null) : el.remove();
        hlasenie('Zmena EČV bola zrušená.', 'ok'); zobraz();
      } catch (e) { hlasenie(e.message, 'chyba'); }
    };
  });
}
// „predtým BL 123AB (do 14.12.2026)“ pod aktuálnym EČV v zozname áut
function predosleEcv(zaznamy) {
  const s = zaznamy.filter((h) => h.platne_do);
  if (!s.length) return '';
  return `<div class="tlmene" title="${esc(s.map((h) => `${h.ecv} do ${datum(h.platne_do)}`).join('\n'))}">predtým ${esc(s[0].ecv)}<br>(do ${datum(s[0].platne_do)})${s.length > 1 ? ` +${s.length - 1}` : ''}</div>`;
}
