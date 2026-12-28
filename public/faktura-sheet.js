'use strict';
// Vykreslenie faktúry v rozložení, ako ju vytlačí POHODA. Používa sa v náhľade aj pri tlači.
// data = { faktura, polozky, odberatel, dodavatel, nastavenia }, moznosti = { navrh, pata }
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => new Intl.NumberFormat('sk-SK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n || 0));
  const num = (n) => new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 2 }).format(Number(n || 0));
  const datum = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('.') : '');
  const dash = '—';

  // Text na faktúre bez slovenskej DPH (rovnaký ide do XML pre POHODU)
  const TEXT_REZIMU = {
    prenesenie_eu: 'Prenesenie daňovej povinnosti. Miesto dodania služby podľa § 15 ods. 1 zákona č. 222/2004 Z. z. o DPH (čl. 44 a 196 smernice 2006/112/ES), daň odvedie príjemca služby.',
    mimo_eu: 'Služba nepodlieha DPH v SR, miesto dodania je mimo SR podľa § 15 ods. 1 zákona č. 222/2004 Z. z. o DPH.',
  };
  window.vykresliFakturu = function (data, moznosti = {}) {
    const f = data.faktura, o = data.odberatel || {}, d = data.dodavatel || {}, n = data.nastavenia || {};
    const navrh = moznosti.navrh || !f.cislo;
    const dobropis = f.typ === 'dobropis';
    const sadzba = Number(f.dph_sadzba);
    const polozky = data.polozky || [];
    const recap = [0, 5, 19, 23].map((r) => {
      const on = r === sadzba;
      return `<tr><td></td><td class="n">${on ? money(f.zaklad) : '0,00'}</td><td class="n">${r}%</td><td class="n">${r === 0 ? '' : on ? money(f.dph) : '0,00'}</td><td class="n">${r === 0 ? '' : on ? money(f.spolu) : '0,00'}</td></tr>`;
    }).join('');
    const vodoznak = f.stav === 'stornovana' ? '<div class="inv-watermark storno">STORNO</div>' : f.stav === 'nahradena' ? '<div class="inv-watermark storno">NAHRADENÁ</div>' : navrh ? '<div class="inv-watermark">NÁHĽAD</div>' : '';
    // Číslo z číselného radu Autoleas (rovnaké ako v POHODE), variabilný symbol = číslice z čísla.
    const cisloPohody = /^[A-Za-z]/.test(f.cislo || '') ? f.cislo : '';
    const cislo = cisloPohody ? esc(cisloPohody) : '<span class="inv-num" title="Číslo sa pridelí pri vystavení">••••</span>';
    const vs = cisloPohody ? esc(cisloPohody.replace(/\D/g, '')) : '<span class="ph">z čísla faktúry</span>';
    const text = window.textFaktury ? window.textFaktury(f, polozky) : '';
    const register = d.dodavatel_register ? (/^obchodn|^OR /i.test(d.dodavatel_register) ? d.dodavatel_register : 'Obchodný register: ' + d.dodavatel_register) : '';
    return `<div class="inv-sheet">
      ${vodoznak}
      <div class="inv-head"><div class="inv-iname">${esc(d.dodavatel_nazov)}</div><div class="inv-title">${dobropis ? 'DOBROPIS' : 'FAKTÚRA'} č. ${cislo}</div></div>
      <div class="inv-frame">
        <div class="inv-row">
          <div class="inv-cell inv-sup"><div class="lbl">Dodávateľ:</div>
            <div class="b">${esc(d.dodavatel_nazov)}<br>${esc(d.dodavatel_ulica)}<br>${esc(`${d.dodavatel_psc || ''} ${d.dodavatel_mesto || ''}`)}</div>
            <div class="blue">IČO: ${esc(d.dodavatel_ico)}<br>DIČ: ${esc(d.dodavatel_dic)}<br>IČ DPH: ${esc(d.dodavatel_ic_dph || dash)}${d.dodavatel_peppol_id ? `<br>Peppol ID: ${esc(d.dodavatel_peppol_id)}` : ''}</div>
          </div>
          <div class="inv-cell inv-sym"><table>
            <tr><td>Variabilný symbol:</td><td class="n">${vs}</td></tr>
            <tr><td>Konštantný symbol:</td><td class="n">${esc(n.pohoda_konst_symbol || '')}</td></tr>
            ${f.zmluva_cislo ? `<tr><td>Zmluva č.:</td><td class="n">${esc(f.zmluva_cislo)}</td></tr>` : '<tr><td>Objednávka č.:</td><td class="n">zo dňa:</td></tr>'}
            ${dobropis ? `<tr><td>Pôvodný doklad:</td><td class="n">${esc(f.povodna_cislo || dash)}</td></tr>` : ''}
            ${cisloPohody ? '' : `<tr><td class="ph">Číslo faktúry:</td><td class="n ph">${f.cislo ? esc(f.cislo) : 'pridelí sa pri vystavení'}</td></tr>`}</table></div>
        </div>
        <div class="inv-row">
          <div class="inv-cell inv-bank"><table>
            <tr><td>IBAN:</td><td>${esc(d.dodavatel_iban || dash)}</td></tr>
            <tr><td>Forma úhrady:</td><td>príkazom</td></tr></table></div>
          <div class="inv-cell inv-cust">
            <div class="cust-ids"><span class="lbl">Odberateľ:</span><table>
              ${o.typ === 'osoba' ? '<tr><td class="ph">fyzická osoba</td></tr>' : `<tr><td>IČO:</td><td class="n">${esc(o.ico || dash)}</td></tr><tr><td>DIČ:</td><td class="n">${esc(o.dic || dash)}</td></tr><tr><td>IČ DPH:</td><td class="n">${esc(o.ic_dph || dash)}</td></tr>`}
            </table></div>
            <div class="b cust-name">${esc(o.nazov)}<br>${esc(o.ulica)}<br>${esc(`${o.psc || ''} ${o.mesto || ''}`)}${o.krajina && o.krajina !== 'SK' ? '<br>' + esc(o.krajina) : ''}</div>
            ${o.peppol_id ? `<div class="blue" style="font-size:11px">Peppol ID: ${esc(o.peppol_id)}</div>` : ''}
          </div>
        </div>
        <div class="inv-row">
          <div class="inv-cell inv-dates"><table>
            <tr><td>Dátum vyhotovenia:</td><td class="dbox">${datum(f.datum_vystavenia)}</td></tr>
            <tr><td>Dátum splatnosti:</td><td class="dbox">${datum(f.datum_splatnosti)}</td></tr>
            <tr class="blue"><td>Dátum dodania tovaru/služby:</td><td class="dbox">${datum(f.datum_dodania)}</td></tr></table>
            <div class="pay"><span>Forma úhrady:</span><span>príkazom</span></div></div>
          <div class="inv-cell"><span class="lbl">Konečný príjemca:</span></div>
        </div>
        ${text ? `<div class="inv-text">${esc(text)}</div>` : ''}
        <div class="inv-items"><table>
          <thead><tr><th>Označenie dodávky</th><th class="n">Množstvo</th><th>MJ</th><th class="n">Cena/MJ</th><th class="n">%DPH</th><th class="n">DPH</th><th class="n">€ Celkom</th></tr></thead>
          <tbody>${polozky.map((p) => { const t = window.textPolozky(p); return `<tr><td class="itext" title="Text položky, ako pôjde do POHODY (${t.text.length} z 90 znakov)">${esc(t.text)}${t.poznamka ? `<div class="ipozn">${esc(t.poznamka)}</div>` : ''}</td><td class="n">${num(p.mnozstvo)}</td><td>${esc(p.jednotka)}</td>
            <td class="n">${money(p.cena_jednotkova)}</td><td class="n">${num(sadzba)}%</td><td class="n">${money(p.dph)}</td><td class="n">${money(p.spolu)}</td></tr>`; }).join('')}</tbody>
        </table></div>
        ${TEXT_REZIMU[f.rezim_dph] ? `<div class="inv-rezim">${esc(TEXT_REZIMU[f.rezim_dph])}</div>` : ''}
        <div class="inv-sum"><table>
          <tr><td>Súčet</td><td class="n">${money(f.zaklad)}</td><td></td><td class="n">${money(f.dph)}</td><td class="n">${money(f.spolu)}</td></tr>
          <tr class="due"><td>${dobropis ? 'SPOLU NA VRÁTENIE' : 'SPOLU NA ÚHRADU'}</td><td></td><td></td><td></td><td class="n">${money(f.spolu)} €</td></tr></table></div>
        <div class="inv-sign"><div><span>Vystavil:</span> ${f.vystavil ? esc(f.vystavil) : '<span class="ph">doplní sa pri vystavení</span>'}</div><div class="qr ph">PAY by square<br>doplní POHODA</div></div>
        <div class="inv-reg">${esc(register)}</div>
        <div class="inv-recap"><table>
          <thead><tr><th>Rekapitulácia v €:</th><th class="n">Základ v €</th><th class="n">Sadzba</th><th class="n">DPH v €</th><th class="n">Spolu s DPH v €</th></tr></thead>
          <tbody>${recap}</tbody></table></div>
        <div class="inv-recv"><span>Prevzal:</span><span>Pečiatka :</span></div>
      </div>
      <div class="inv-foot">${esc(moznosti.pata || (navrh ? 'Náhľad z aplikácie Autoleas Fakturácia · nie je daňový doklad' : 'Autoleas Fakturácia (demo) · ukážkové fiktívne údaje'))}</div>
    </div>`;
  };
})();
