'use strict';
// =====================================================================
// Čítanie splátkového kalendára z PDF (aj naskenovaného).
// Všetko prebieha v tomto prehliadači: PDF sa nikam na internet neposiela.
//   1. strana sa vykreslí (pdf.js), narovná a vyčistí
//   2. celá strana sa prečíta naraz (Tesseract OCR, slovenčina) – podľa nadpisov sa nájdu polia
//   3. nájdu sa čiary tabuľky a každé políčko sa prečíta samostatne, dvoma rôznymi spôsobmi
//   4. čítania sa porovnajú medzi sebou aj s výpočtom (DPH, súčet, nadväznosť dátumov);
//      kde sa nezhodujú, pole sa označí na kontrolu účtovníkom
// =====================================================================
(function () {
  const P = window.kalendarPravidla;
  const ZAKLAD = '/kniznice';
  const DPI = 300;
  const POCET_CITACOV = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
  let pdfjsP = null, citaceP = null;

  function skript(src) {
    return new Promise((ok, zle) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => zle(new Error('Nepodarilo sa načítať súčasť na čítanie PDF. Spustite AKTUALIZOVAT.bat a skúste to znova.'));
      document.head.appendChild(s);
    });
  }
  function pdfjs() {
    if (!pdfjsP) {
      pdfjsP = import(`${ZAKLAD}/pdfjs/pdf.min.mjs`).then((m) => { m.GlobalWorkerOptions.workerSrc = `${ZAKLAD}/pdfjs/pdf.worker.min.mjs`; return m; });
      pdfjsP.catch(() => { pdfjsP = null; });
    }
    return pdfjsP;
  }
  function citace() {
    if (!citaceP) {
      citaceP = (async () => {
        if (!window.Tesseract) await skript(`${ZAKLAD}/tesseract/tesseract.min.js`);
        return Promise.all([...Array(POCET_CITACOV).fill('slk'), 'eng'].map(async (jazyk) => {
          const w = await window.Tesseract.createWorker(jazyk, 1, {
            workerPath: `${ZAKLAD}/tesseract/worker.min.js`, corePath: `${ZAKLAD}/tesseract/tesseract-core-simd-lstm.wasm.js`,
            langPath: `${ZAKLAD}/tesseract`, workerBlobURL: false, cacheMethod: 'none',
          });
          return { w, jazyk, nastavenie: '' };
        }));
      })();
      citaceP.catch(() => { citaceP = null; });
    }
    return citaceP;
  }
  async function uvolni() {
    const p = citaceP; citaceP = null;
    if (p) for (const c of await p.catch(() => [])) c.w.terminate();
  }
  // Rozdelí úlohy medzi čítače. uloha = { platno, znaky, jazyk } → text (druhý, anglický čítač sa používa iba na VIN a EČV)
  async function precitaj(ulohy, priebeh) {
    const zoznam = await citace();
    let hotovo = 0;
    const cakaju = { slk: ulohy.filter((u) => u.jazyk !== 'eng'), eng: ulohy.filter((u) => u.jazyk === 'eng') };
    await Promise.all(zoznam.map(async (c) => {
      let u;
      while ((u = cakaju[c.jazyk].shift())) {
        const nast = `${u.cela ? '3' : '7'}|${u.znaky || ''}`;
        if (c.nastavenie !== nast) {
          await c.w.setParameters({ tessedit_pageseg_mode: u.cela ? '3' : '7', tessedit_char_whitelist: u.znaky || '', user_defined_dpi: String(DPI) });
          c.nastavenie = nast;
        }
        const r = await c.w.recognize(u.platno, {}, { text: true, blocks: Boolean(u.cela) });
        u.text = r.data.text.trim();
        u.istota = r.data.confidence;
        if (u.cela) u.slova = slovaZ(r.data.blocks);
        hotovo++;
        if (priebeh) priebeh(hotovo / ulohy.length);
      }
    }));
    return ulohy;
  }
  function slovaZ(bloky) {
    const v = [];
    for (const b of bloky || []) for (const o of b.paragraphs || []) for (const r of o.lines || []) for (const w of r.words || [])
      v.push({ t: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
    return v;
  }

  // ---------- obraz ----------
  const novePlatno = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  function otoc(platno, stupne) {
    if (!stupne) return platno;
    const r = stupne * Math.PI / 180, pravy = Math.abs(stupne) % 180 === 90;
    const c = novePlatno(pravy ? platno.height : platno.width, pravy ? platno.width : platno.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate(r); g.drawImage(platno, -platno.width / 2, -platno.height / 2);
    return c;
  }
  // Čierno-biely obraz s miestnym prahom (zvládne sivé pozadie aj slabšiu tlač). 1 = tmavý bod
  function ciernobiely(platno) {
    const W = platno.width, H = platno.height, d = platno.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const s = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < s.length; i++, j += 4) s[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let r = 0; for (let x = 0; x < W; x++) { r += s[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + r; } }
    const b = new Uint8Array(W * H), R = 40;
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1);
        const priemer = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        const v = s[y * W + x];
        if (v < 215 && v < priemer * 0.86) b[y * W + x] = 1;
      }
    }
    return { b, s, W, H };
  }
  // Sklon strany podľa vodorovných riadkov a čiar (−4° až 4°)
  function sklon({ b, W, H }) {
    const body = [];
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 5) if (b[y * W + x]) body.push(x, y);
    const skore = (uhol) => {
      const t = Math.tan(uhol * Math.PI / 180), n = new Float64Array(Math.ceil((H + 2 * W * 0.08) / 2) + 4);
      for (let i = 0; i < body.length; i += 2) { const k = Math.round((body[i + 1] - body[i] * t + W * 0.08) / 2); if (k >= 0 && k < n.length) n[k]++; }
      let v = 0; for (const x of n) v += x * x; return v;
    };
    let naj = 0, najS = skore(0);
    for (let u = -4; u <= 4.001; u += 0.25) { const v = skore(u); if (v > najS * 1.002) { najS = v; naj = u; } }
    const stred = naj;
    for (let u = stred - 0.25; u <= stred + 0.2501; u += 0.05) { const v = skore(u); if (v > najS * 1.0005) { najS = v; naj = u; } }
    return naj;
  }
  // Dlhé rovné čiary (rámčeky tabuľky). Vráti masku čiar.
  function ciary({ b, W, H }) {
    const maska = new Uint8Array(W * H);
    const beh = (dlzka, zaciatok, krok, min, hodnota) => {
      let od = -1, posledny = -9;
      for (let i = 0; i <= dlzka; i++) {
        const tma = i < dlzka && b[zaciatok + i * krok];
        if (tma) { if (od < 0) od = i; posledny = i; } else if (od >= 0 && (i - posledny > 3 || i === dlzka)) {
          if (posledny - od >= min) for (let j = od; j <= posledny; j++) maska[zaciatok + j * krok] |= hodnota;
          od = -1;
        }
      }
    };
    for (let y = 0; y < H; y++) beh(W, y * W, 1, 140, 1);
    for (let x = 0; x < W; x++) beh(H, x, W, 85, 2);
    return maska;
  }
  function zhluky(hodnoty, medzera) {
    const v = [];
    for (const h of hodnoty) { const p = v[v.length - 1]; if (p && h - p.do <= medzera) p.do = h; else v.push({ od: h, do: h }); }
    return v;
  }
  // Riadky tabuľky splátok: pásy medzi vodorovnými čiarami, ktorými prechádza 10 zvislých čiar (9 stĺpcov)
  function mriezka(obraz, maska) {
    const { W, H } = obraz;
    const plneY = [];
    for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (maska[y * W + x] & 1) n++; if (n > W * 0.45) plneY.push(y); }
    const vodorovne = zhluky(plneY, 6);
    const pasy = [];
    for (let i = 0; i + 1 < vodorovne.length; i++) {
      const y0 = vodorovne[i].do + 1, y1 = vodorovne[i + 1].od - 1, v = y1 - y0;
      if (v < 28 || v > 130) continue;
      const xs = [];
      for (let x = 2; x < W - 2; x++) {
        let n = 0;
        for (let y = y0; y <= y1; y++) if ((maska[y * W + x] | maska[y * W + x - 1] | maska[y * W + x + 1] | maska[y * W + x - 2] | maska[y * W + x + 2]) & 2) n++;
        if (n > v * 0.75) xs.push(x);
      }
      pasy.push({ y0, y1, x: zhluky(xs, 8).map((z) => (z.od + z.do) / 2) });
    }
    const dobre = pasy.filter((p) => p.x.length === 10);
    if (!dobre.length) return null;
    // spoločné polohy stĺpcov (medián), aby jeden pokazený riadok neprekážal
    const stlpce = Array.from({ length: 10 }, (_, k) => { const a = dobre.map((p) => p.x[k]).sort((x, y) => x - y); return a[a.length >> 1]; });
    const riadky = pasy.filter((p) => { const zhodne = stlpce.filter((s) => p.x.some((x) => Math.abs(x - s) < 14)).length; return zhodne >= 7; });
    return { stlpce, riadky };
  }
  // Výrez pre čítanie: bez čiar tabuľky, s bielym okrajom
  function vyrez(platno, obraz, maska, o, { cisty = true, mierka = 1 } = {}) {
    const x0 = Math.max(0, Math.round(o.x0)), y0 = Math.max(0, Math.round(o.y0)), x1 = Math.min(platno.width, Math.round(o.x1)), y1 = Math.min(platno.height, Math.round(o.y1));
    const w = Math.max(2, x1 - x0), h = Math.max(2, y1 - y0);
    const c1 = novePlatno(w, h), g1 = c1.getContext('2d', { willReadFrequently: true });
    g1.drawImage(platno, x0, y0, w, h, 0, 0, w, h);
    const id = g1.getImageData(0, 0, w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y0 + y) * obraz.W + x0 + x, j = (y * w + x) * 4;
      let ciara = 0;
      for (let k = -1; k <= 1 && !ciara; k++) { if (maska[i + k]) ciara = 1; const n = i + k * obraz.W; if (n >= 0 && n < maska.length && maska[n]) ciara = 1; }
      const v = ciara ? 255 : cisty ? (obraz.b[i] ? 0 : 255) : obraz.s[i];
      id.data[j] = id.data[j + 1] = id.data[j + 2] = v; id.data[j + 3] = 255;
    }
    g1.putImageData(id, 0, 0);
    const okraj = 24, c = novePlatno(w * mierka + 2 * okraj, h * mierka + 2 * okraj), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high'; g.drawImage(c1, okraj, okraj, w * mierka, h * mierka);
    return c;
  }

  // ---------- hľadanie nadpisov ----------
  const zjednodus = (t) => P.bezDiakritiky(t).toLowerCase().replace(/[^a-z0-9]/g, '');
  function vzdialenost(a, b) {
    const d = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { let l = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, l + (a[i - 1] === b[j - 1] ? 0 : 1)); l = t; } }
    return d[b.length];
  }
  // Nájde slovo podobné hľadanému (toleruje chyby čítania); voliteľná podmienka na polohu
  function najdi(slova, hladane, podmienka = () => true) {
    const tol = hladane.length <= 3 ? 1 : hladane.length <= 6 ? 1 : 2;
    let naj = null, najV = 99;
    for (const s of slova) { const z = zjednodus(s.t); if (!z || !podmienka(s)) continue; const v = vzdialenost(z, hladane); if (v <= tol && v < najV) { naj = s; najV = v; } }
    return naj;
  }

  // Najlepšia hodnota z viacerých čítaní: platná a čo najčastejšia
  function vyber(texty, uprav, plati = (x) => x !== null && x !== '') {
    const h = new Map();
    for (const t of texty) { const v = uprav(t); if (v === null || v === undefined || !plati(v)) continue; const k = String(v); h.set(k, { v, n: (h.get(k) || { n: 0 }).n + 1 }); }
    const z = [...h.values()].sort((a, b) => b.n - a.n);
    return { hodnota: z.length ? z[0].v : null, hlasy: z.length ? z[0].n : 0, moznosti: z.map((x) => x.v), jednoznacne: z.length === 1 && z[0].n >= 2 };
  }
  const POLIA_TABULKY = [
    ['poradie', '0123456789', (t) => { const c = P.cislice(t); return c && c.length <= 2 ? Number(c) : null; }],
    ['datum_dodania', '0123456789.', P.datumZTextu], ['datum_splatnosti', '0123456789.', P.datumZTextu],
    ['obdobie_od', '0123456789.', P.datumZTextu], ['obdobie_do', '0123456789.', P.datumZTextu],
    ['zaklad', '0123456789,. ', P.sumaZTextu],
    ['dph_sadzba', '0123456789', (t) => { const m = String(t).replace(',', '.').match(/^\s*(\d{1,2})(?:\.0+)?\s*%?\s*$/); return m ? Number(m[1]) : null; }],
    ['dph', '0123456789,. ', P.sumaZTextu], ['spolu', '0123456789,. ', P.sumaZTextu],
  ];

  async function vykresli(subor) {
    const lib = await pdfjs();
    const data = new Uint8Array(await subor.arrayBuffer());
    let doc;
    try { doc = await lib.getDocument({ data, wasmUrl: `${ZAKLAD}/pdfjs/wasm/`, isEvalSupported: false }).promise; } catch (e) {
      throw new Error(/password/i.test(e.name + e.message) ? 'PDF je chránené heslom.' : 'Súbor sa nedá otvoriť ako PDF.');
    }
    const strany = [];
    for (let i = 1; i <= Math.min(doc.numPages, 5); i++) {
      const s = await doc.getPage(i), zakladny = s.getViewport({ scale: 1 });
      const mierka = Math.min(DPI / 72, 4600 / Math.max(zakladny.width, zakladny.height)), v = s.getViewport({ scale: mierka });
      const c = novePlatno(v.width, v.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await s.render({ canvasContext: g, canvas: c, viewport: v }).promise;
      strany.push(c);
    }
    const pocet = doc.numPages;
    await doc.loadingTask.destroy();
    return { strany, pocet };
  }
  // OCR prečíta aj text naležato, preto musia byť nájdené slová širšie ako vyššie
  const lezi = (s) => s.x1 - s.x0 > (s.y1 - s.y0) * 1.8;
  const jeKalendar = (slova) => Boolean(najdi(slova, 'splatkovy', lezi) && (najdi(slova, 'kalendar', lezi) || najdi(slova, 'najomca', lezi)));

  async function pripravStranu(platno) {
    const uhol = sklon(ciernobiely(platno));
    const rovne = Math.abs(uhol) >= 0.1 ? otoc(platno, -uhol) : platno;
    const obraz = ciernobiely(rovne), maska = ciary(obraz);
    return { platno: rovne, obraz, maska };
  }
  async function precitajStranu(str) {
    const cela = vyrez(str.platno, str.obraz, str.maska, { x0: 0, y0: 0, x1: str.platno.width, y1: str.platno.height }, { cisty: false });
    const [u] = await precitaj([{ platno: cela, cela: true }]);
    str.slova = u.slova.map((s) => ({ ...s, x0: s.x0 - 24, x1: s.x1 - 24, y0: s.y0 - 24, y1: s.y1 - 24 }));
    str.text = u.text;
    return str;
  }

  // Hlavná funkcia: súbor PDF → { kalendar, obrazok, miesta, istota }
  async function nacitaj(subor, priebeh = () => {}) {
    priebeh('Otváram PDF…', 0.03);
    const { strany, pocet } = await vykresli(subor);
    let str = null;
    hladanie:
    for (const uhol of [0, 180, 90, 270]) { // naskenované naležato alebo hore nohami
      for (const p of strany) {
        priebeh(uhol ? 'Otáčam stranu a skúšam znova…' : 'Čítam stranu…', 0.1);
        const s = await precitajStranu(await pripravStranu(uhol ? otoc(p, uhol) : p));
        if (jeKalendar(s.slova)) { str = s; break hladanie; }
      }
    }
    if (!str) { const e = new Error('V PDF som nenašiel splátkový kalendár. Skontrolujte, či je to správny súbor a či je sken čitateľný.'); e.obrazok = strany[0]; throw e; }
    priebeh('Čítam tabuľku splátok po políčkach…', 0.3);

    const { platno, obraz, maska, slova } = str;
    const W = platno.width, H = platno.height, ulohy = [], miesta = {};
    // každé pole sa číta dvakrát: z vyčisteného čierno-bieleho a z pôvodného sivého zväčšeného obrazu
    const pridaj = (kluc, o, znaky) => {
      miesta[kluc] = o;
      ulohy.push({ kluc, platno: vyrez(platno, obraz, maska, o), znaky }, { kluc, platno: vyrez(platno, obraz, maska, o, { cisty: false, mierka: 1.4 }), znaky });
    };
    const texty = (kluc) => ulohy.filter((u) => u.kluc === kluc).map((u) => u.text);

    // --- hlavička: polohy podľa nadpisov ---
    const riadokOd = (s, x0, x1, pred = 0.35, po = 0.45) => { const v = Math.max(26, Math.min(48, s.y1 - s.y0)); return { x0, x1, y0: s.y0 - v * pred, y1: s.y1 + v * po }; };
    const stredY = (s) => (s.y0 + s.y1) / 2;
    const najomca = najdi(slova, 'najomca');
    const vyst = najdi(slova, 'vystavenia');
    const pravyStlpec = najomca ? najomca.x0 : vyst ? najdi(slova, 'datum', (s) => Math.abs(stredY(s) - stredY(vyst)) < 20)?.x0 : W * 0.57;
    const tab = mriezka(obraz, maska);
    const pravyOkraj = tab ? tab.stlpce[9] - 5 : W - 40;
    const vPravo = (s) => s.x0 > pravyStlpec - 25;
    const vozidla = najdi(slova, 'vozidla', (s) => s.y0 < H * 0.5 && (!najomca || s.y0 < najomca.y0));
    if (vozidla) pridaj('cislo', riadokOd(vozidla, vozidla.x1 + 25, Math.min(W, pravyOkraj)), 'SGK0123456789 ');
    const symbol = najdi(slova, 'symbol');
    const zmluvy = symbol && najdi(slova, 'zmluvy', (s) => Math.abs(stredY(s) - stredY(symbol)) < 25);
    if (zmluvy) pridaj('vs', riadokOd(zmluvy, zmluvy.x1 + 12, pravyOkraj), 'SGK0123456789 ');
    const zaNadpis = (s, posun = 12) => s.x1 + posun;
    const ico = najomca && najdi(slova, 'ico', (s) => vPravo(s) && s.y0 > najomca.y1 && s.x0 < pravyStlpec + 60);
    // hodnoty nájomcu začínajú tam, kde jeho názov
    const hodnotyX = najomca ? Math.min(...slova.filter((s) => Math.abs(stredY(s) - stredY(najomca)) < 25 && s.x0 > najomca.x1 + 20).map((s) => s.x0), W) - 12 : W * 0.72;
    if (ico) pridaj('ico', riadokOd(ico, Math.max(zaNadpis(ico), Math.min(hodnotyX, pravyOkraj - 200)), pravyOkraj), '0123456789 ');
    const dphP = slova.filter((s) => vPravo(s) && zjednodus(s.t) === 'dph' && ico && s.y0 > ico.y1 - 5 && s.y0 < ico.y1 + 120).sort((a, b) => a.y0 - b.y0)[0];
    if (dphP) pridaj('ic_dph', riadokOd(dphP, Math.max(zaNadpis(dphP), Math.min(hodnotyX, pravyOkraj - 250)), pravyOkraj), 'SK0123456789 ');
    const icoL = najdi(slova, 'ico', (s) => s.x0 < W * 0.25 && (!ico || Math.abs(stredY(s) - stredY(ico)) < 25));
    if (icoL && najomca) pridaj('ico_prenajimatela', riadokOd(icoL, icoL.x1 + 40, pravyStlpec - 15), '0123456789 ');

    const vin = najdi(slova, 'vin', (s) => s.x0 < W * 0.3 && s.y0 > H * 0.1);
    const ecvN = najdi(slova, 'ecv');
    const prevz = najdi(slova, 'prevzatia');
    const vozidlo = najdi(slova, 'vozidlo');
    const ecvX = ecvN ? ecvN.x0 : (najdi(slova, 'doba') || {}).x0 || W * 0.31;
    const yVin = vin || (ecvN && prevz ? { x0: 0, x1: W * 0.1, y0: (stredY(ecvN) + stredY(prevz)) / 2 - 16, y1: (stredY(ecvN) + stredY(prevz)) / 2 + 16 } : null);
    if (yVin) {
      miesta.vin = riadokOd(yVin, yVin.x1 + 10, ecvX - 10);
      for (const jazyk of ['slk', 'eng']) for (const uprava of [{}, { cisty: false, mierka: 1.4 }, { cisty: false, mierka: 2 }])
        ulohy.push({ kluc: 'vin', jazyk, platno: vyrez(platno, obraz, maska, miesta.vin, uprava), znaky: 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789' });
      const o = riadokOd(yVin, ecvX - 8, Math.min(ecvX + 420, pravyStlpec - 12));
      for (const uprava of [{}, { cisty: false, mierka: 1.4 }]) ulohy.push({ kluc: 'ecv', jazyk: 'eng', platno: vyrez(platno, obraz, maska, o, uprava), znaky: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' });
      pridaj('ecv', riadokOd(yVin, ecvX - 8, Math.min(ecvX + 420, pravyStlpec - 12)), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
    }
    const doba = najdi(slova, 'splacania', (s) => !prevz || Math.abs(stredY(s) - stredY(prevz)) < 25);
    if (prevz) pridaj('datum_prevzatia', riadokOd(prevz, prevz.x1 + 12, ecvX - 4), '0123456789.');
    if (doba) pridaj('doba_splacania', riadokOd(doba, doba.x1 + 12, pravyStlpec - 12), '0123456789');
    if (vyst) pridaj('datum_vystavenia', riadokOd(vyst, vyst.x1 + 12, pravyOkraj), '0123456789.');
    const ukonc = najdi(slova, 'ukonc', (s) => vPravo(s));
    if (ukonc) pridaj('datum_ukoncenia', riadokOd(ukonc, ukonc.x1 + 12, pravyOkraj), '0123456789.');
    if (vozidlo) {
      miesta.auto = riadokOd(vozidlo, vozidlo.x1 + 8, ecvX - 8);
      ulohy.push({ kluc: 'auto', platno: vyrez(platno, obraz, maska, miesta.auto) }, { kluc: 'auto', platno: vyrez(platno, obraz, maska, miesta.auto, { cisty: false, mierka: 1.4 }) });
    }
    if (najomca) miesta.najomca = { x0: hodnotyX, x1: pravyOkraj, y0: najomca.y0 - 12, y1: najomca.y1 + 12 };

    // --- tabuľka ---
    const riadkyT = tab ? tab.riadky : [];
    riadkyT.forEach((r, i) => POLIA_TABULKY.forEach(([pole, znaky], k) => pridaj(`${i}:${pole}`, { x0: tab.stlpce[k] + 5, x1: tab.stlpce[k + 1] - 5, y0: r.y0 + 1, y1: r.y1 - 1 }, znaky)));
    await precitaj(ulohy, (p) => priebeh('Čítam políčka a porovnávam čítania…', 0.3 + p * 0.65));

    // tretie čítanie = slová z celej strany, ktoré ležia v danom mieste
    const zoStrany = (o) => slova.filter((s) => { const x = (s.x0 + s.x1) / 2, y = stredY(s); return x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1; }).sort((a, b) => a.x0 - b.x0).map((s) => s.t).join(' ').replace(/[|[\]]/g, '').trim();
    const vsetky = (kluc) => (miesta[kluc] ? [...texty(kluc), zoStrany(miesta[kluc])] : []);
    const istota = {}; // pole → 'over', ak sa čítania nezhodli
    const nacitajPole = (kluc, uprav, plati) => { const v = vyber(vsetky(kluc), uprav, plati); if (!v.jednoznacne) istota[kluc] = v; return v.hodnota; };

    const upravCis = (t) => { const m = String(t).toUpperCase().replace(/\$/g, 'S').replace(/\s/g, '').match(/([A-Z]{1,3})?(\d{5})$/); return m ? `SG ${m[2]}` : null; };
    const k = {
      cislo: nacitajPole('cislo', upravCis) || '', vs: nacitajPole('vs', upravCis),
      ico: nacitajPole('ico', (t) => P.cislice(t), (x) => P.platneIco(x)) || vyber(vsetky('ico'), (t) => P.cislice(t)).hodnota || '',
      ic_dph: nacitajPole('ic_dph', (t) => { const c = P.cislice(t.replace(/^\s*SK/i, '')); return c.length === 10 ? `SK${c}` : null; }, P.platneIcDph) || '',
      ico_prenajimatela: vyber(vsetky('ico_prenajimatela'), (t) => P.cislice(t), P.platneIco).hodnota || '',
      datum_prevzatia: nacitajPole('datum_prevzatia', P.datumZTextu) || '', datum_vystavenia: nacitajPole('datum_vystavenia', P.datumZTextu) || '',
      datum_ukoncenia: nacitajPole('datum_ukoncenia', P.datumZTextu) || '',
      doba_splacania: nacitajPole('doba_splacania', (t) => { const c = P.cislice(t); return c && c.length <= 2 ? Number(c) : null; }),
    };
    if (k.doba_splacania === null) delete istota.doba_splacania; // iba informácia z hlavičky, porovnáva sa s počtom riadkov
    if (vozidla && !k.cislo) istota.cislo = { moznosti: [] };
    // VIN: porovná všetky čítania a vyberie najbližší VIN so správnou kontrolnou číslicou
    const viny = texty('vin').map(P.upravVin).filter(Boolean);
    const v = najlepsiVin(viny);
    k.vin = v ? v.vin : P.najcastejsia(viny.filter(P.tvarVin)) || viny[0] || '';
    if (!v || !v.iste) istota.vin = { moznosti: [...new Set([k.vin, ...viny.filter(P.tvarVin)])], sprava: 'VIN je na skene ťažko čitateľný. Porovnajte ho s PDF znak po znaku.' };
    // EČV: porovnáva sa aj s názvom súboru (napr. „SK 26999 BL123AB.pdf“)
    const zNazvu = (String(subor.name || '').toUpperCase().match(/(?:^|[^A-Z0-9])([A-Z]{2})[\s_-]?(\d{3}[A-Z]{2})(?=[^A-Z0-9]|$)/) || []).slice(1).join('');
    const nazovEcv = zNazvu ? opravEcv(zNazvu) : '';
    const ecvCit = texty('ecv').concat(zoStrany(miesta.ecv || { x0: 0, x1: 0, y0: 0, y1: 0 })).map((t) => opravEcv(t)).filter(Boolean);
    // hlavné čítanie = porovnanie so vzorom písma, ostatné čítania ho potvrdzujú
    const tvar = miesta.ecv ? await vzorEcv(obraz, maska, miesta.ecv, ecvCit.map((x) => x.replace(/\s/g, ''))) : null;
    if (tvar && tvar.zhoda >= 0.55) {
      k.ecv = P.upravEcv(tvar.ecv);
      const iste = nazovEcv ? nazovEcv === k.ecv : tvar.zhoda >= 0.7 && tvar.odstup >= 0.12;
      if (!iste) istota.ecv = { moznosti: [...new Set([k.ecv, nazovEcv, ...ecvCit])].filter(Boolean) };
    } else {
      const e = vyber(nazovEcv ? [...ecvCit, nazovEcv] : ecvCit, (x) => x);
      k.ecv = e.hodnota || P.upravEcv(texty('ecv')[0] || '');
      // istá je iba EČV, ktorá sa zhoduje s názvom súboru, alebo ju rovnako prečítali aspoň štyri z piatich čítaní
      if (!(nazovEcv ? e.hodnota === nazovEcv && e.hlasy >= 3 : e.hlasy >= 4)) istota.ecv = e;
    }
    const cisloNazvu = (String(subor.name || '').match(/(?:^|\D)(\d{5})(?=\D|$)/) || [])[1];
    if (cisloNazvu && k.cislo && !k.cislo.endsWith(cisloNazvu)) istota.cislo = { moznosti: [k.cislo, `SG ${cisloNazvu}`], sprava: `V názve súboru je číslo ${cisloNazvu}, v PDF som prečítal ${k.cislo}.` };
    else if (cisloNazvu && k.cislo) delete istota.cislo;
    Object.assign(k, auto(vsetky('auto'), istota));

    // --- splátky ---
    k.splatky = [];
    riadkyT.forEach((_, i) => {
      const v = Object.fromEntries(POLIA_TABULKY.map(([pole, , uprav]) => [pole, vyber(vsetky(`${i}:${pole}`), uprav)]));
      const datumov = ['datum_dodania', 'datum_splatnosti', 'obdobie_od', 'obdobie_do'].filter((p) => v[p].hodnota).length;
      const sum = ['zaklad', 'dph', 'spolu'].filter((p) => v[p].hodnota !== null).length;
      const plnyText = POLIA_TABULKY.slice(1).filter(([p]) => vsetky(`${i}:${p}`).some((t) => P.cislice(t).length >= 2)).length;
      if (datumov + sum < 2 && plnyText < 5) return; // hlavička tabuľky alebo prázdny riadok
      k.splatky.push({ v, i });
    });
    // tabuľka bez rozpoznaných čiar: riadky podľa textu celej strany
    let bezCiar = false;
    if (!k.splatky.length) { k.splatky = zTextu(str.text); bezCiar = k.splatky.length > 0; }
    k.splatky = zosulad(k.splatky, istota, miesta);
    if (bezCiar) istota.tabulka = { moznosti: [] };
    k.nazov_pdf = miesta.najomca ? zoStrany(miesta.najomca) : '';
    priebeh('Hotovo', 1);
    return { kalendar: k, obrazok: platno, miesta, istota, pocet_stran: pocet };
  }

  // Znaky, ktoré si OCR na skene bežne pomýli
  const ZAMENY = ['G6', 'Z72', 'S58', '59', '53', 'B8', 'T17', 'J1', 'D0', 'KX', 'A4', 'E6', 'P9', 'U0', 'Y7', '38'];
  // OCR číta v slove s písmenami číslicu skôr ako písmeno (5 → S, 7 → Z, 6 → G, 8 → B), opačne len zriedka
  const LACNE = new Set(['S5', 'Z7', 'G6', 'B8', 'S8', 'T7', '1T', '5S']);
  const podobne = (a, b) => ZAMENY.some((z) => z.includes(a) && z.includes(b));
  function cenaCitania(citanie, vin) {
    let p = Array.from({ length: vin.length + 1 }, (_, j) => j * 1.1);
    for (let i = 1; i <= citanie.length; i++) {
      const c = citanie[i - 1], r = [p[0] + 0.9];
      for (let j = 1; j <= vin.length; j++) {
        const v = vin[j - 1];
        r[j] = Math.min(p[j - 1] + (c === v ? 0 : LACNE.has(c + v) ? 0.25 : podobne(c, v) ? 0.6 : 1.2), r[j - 1] + 1.1, p[j] + (podobne(c, v) || c === v ? 0.4 : 0.9));
      }
      p = r;
    }
    return p[vin.length];
  }
  // Obvyklá stavba VIN: posledných 6 znakov sú číslice; Škoda (TMB): 4.–5. písmená, 6. číslica, 7.–8. písmená, 10. písmeno (rok)
  function cenaTvaru(v) {
    let c = 0;
    for (let i = 11; i < 17; i++) if (!/\d/.test(v[i])) c += 3;
    if (v[2] === 'B' || v.startsWith('TM')) [[0, /T/], [1, /M/], [2, /B/], [3, /[A-Z]/], [4, /[A-Z]/], [5, /\d/], [6, /[A-Z]/], [7, /[A-Z]/], [9, /[A-Z]/]].forEach(([i, r]) => { if (!r.test(v[i])) c += 4; });
    return c;
  }
  // Hľadá VIN, ktorý sa najmenej líši od všetkých čítaní naraz a má správnu kontrolnú číslicu.
  // Vráti { vin, iste }; iste = aspoň dve čítania sú úplne rovnaké a žiadny iný VIN nie je blízko.
  function najlepsiVin(citania) {
    const cit = citania.map(P.upravVin).filter((t) => t.length >= 14 && t.length <= 20);
    if (!cit.length) return null;
    const cena = (v) => cenaTvaru(v) + cit.reduce((s, t) => s + Math.min(6, cenaCitania(t, v)), 0);
    const mozne = (z) => [...new Set(ZAMENY.filter((x) => x.includes(z)).join(''))].filter((x) => x !== z);
    let luc = new Map();
    const pridaj = (m, v) => { if (P.tvarVin(v) && !m.has(v)) m.set(v, cena(v)); };
    for (const t of new Set(cit)) {
      const d = t.length - 17;
      if (d === 0) pridaj(luc, t);
      else if (d === 1) for (let i = 0; i < t.length; i++) pridaj(luc, t.slice(0, i) + t.slice(i + 1));
      else if (d === -1) for (let i = 0; i <= t.length; i++) for (const x of new Set([...(mozne(t[i] || '0')), t[i] || '0', '0', '1', '7', '5'])) pridaj(luc, t.slice(0, i) + x + t.slice(i));
      else if (d === 2) for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) pridaj(luc, t.slice(0, i) + t.slice(i + 1, j) + t.slice(j + 1));
    }
    const vsetky = new Map(luc);
    const najlepsie = (m, n) => new Map([...m].sort((a, b) => a[1] - b[1]).slice(0, n));
    luc = najlepsie(luc, 15);
    for (let k = 0; k < 4; k++) {
      const dalsie = new Map();
      for (const v of luc.keys()) for (let i = 0; i < 17; i++) for (const x of mozne(v[i])) { const n = v.slice(0, i) + x + v.slice(i + 1); if (!vsetky.has(n)) { pridaj(dalsie, n); vsetky.set(n, dalsie.get(n)); } }
      luc = najlepsie(new Map([...luc, ...dalsie]), 15);
    }
    const z = [...vsetky]
      .filter(([v, c]) => c !== undefined && P.kontrolnaCislicaVin(v)).sort((a, b) => a[1] - b[1]);
    if (!z.length) return null;
    const [vin, c] = z[0];
    const zhodne = cit.filter((t) => t === vin).length;
    return { vin, iste: zhodne >= 2 && cenaTvaru(vin) === 0 && (!z[1] || z[1][1] - c > 2) };
  }

  // ---------- EČV podľa tvaru znakov ----------
  // Kalendáre sú písané písmom Calibri. Každý znak sa porovná so vzorom písmena (na 1., 2., 6. a 7. mieste)
  // alebo číslice (na 3. až 5. mieste) a vyberie sa sedem znakov, ktoré spolu najlepšie kryjú obraz v PDF.
  const PISMENA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', CISLICE = '0123456789';
  let pismoP = null;
  const vzory = new Map();
  function pismo() {
    if (!pismoP) {
      const f = new FontFace('VzorEcv', `url(${ZAKLAD}/pismo-ecv/carlito-bold-ecv.woff2)`);
      pismoP = f.load().then((x) => { document.fonts.add(x); return true; }).catch(() => { pismoP = null; return false; });
    }
    return pismoP;
  }
  // Vzory znakov vo veľkosti em (v bodoch obrazu): { sirka, w, h, d } – d je krytie 0 až 1, mierne rozmazané ako na skene
  // hrubka = o koľko bodov je tlač hrubšia (kópie a čiernobiele skeny písmo zhrubnú)
  function vzorPisma(em, hrubka) {
    const kluc = `${em}|${hrubka}`;
    if (vzory.has(kluc)) return vzory.get(kluc);
    const v = {}, h = Math.ceil(em * 0.64) + 6, zaklad = h - 3;
    for (const z of PISMENA + CISLICE) {
      const c = novePlatno(em + 8, h), g = c.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#000'; g.font = `${em}px VzorEcv`; g.filter = 'blur(0.9px)';
      const sirka = g.measureText(z).width, w = Math.round(sirka);
      g.fillText(z, 0, zaklad);
      if (hrubka) { g.lineWidth = hrubka; g.lineJoin = 'round'; g.strokeText(z, 0, zaklad); }
      const px = g.getImageData(0, 0, w, h).data, d = new Float32Array(w * h);
      for (let i = 0; i < d.length; i++) d[i] = 1 - px[i * 4] / 255;
      v[z] = { sirka, w, h, d };
    }
    vzory.set(kluc, v);
    return v;
  }
  async function vzorEcv(obraz, maska, o, citania = []) {
    if (!(await pismo())) return null;
    const x0 = Math.max(0, Math.round(o.x0)), y0 = Math.max(0, Math.round(o.y0)), y1 = Math.min(obraz.H, Math.round(o.y1));
    const w = Math.min(obraz.W, Math.round(o.x1), x0 + 270) - x0, h = y1 - y0;
    if (w < 80 || h < 24) return null;
    // krytie 0 (papier) až 1 (tlač) podľa najsvetlejších a najtmavších bodov výrezu
    const hod = new Float32Array(w * h), hist = new Uint32Array(256);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) hist[obraz.s[(y0 + y) * obraz.W + x0 + x]]++;
    const kvantil = (q) => { let n = 0; for (let i = 0; i < 256; i++) { n += hist[i]; if (n >= q * w * h) return i; } return 255; };
    const papier = kvantil(0.7), tlac = Math.min(kvantil(0.02), papier - 30);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y0 + y) * obraz.W + x0 + x;
      hod[y * w + x] = maska[i] ? 0 : Math.max(0, Math.min(1, (papier - obraz.s[i]) / (papier - tlac)));
    }
    // Najlepšia cesta cez sedem znakov; medzi znakmi smie byť odchýlka 2 body.
    // znaky v zakaz sa na danom mieste nesmú použiť (na zistenie, o koľko horšia je ďalšia možnosť)
    const cesta = (V, cena, prazdne, miesto = -1, zakaz = []) => {
      let vrstva = Array.from({ length: w }, (_, x) => ({ c: x < 60 ? prazdne(0, x) : 1e9, p: null, z: '' }));
      for (let i = 0; i < 7; i++) {
        const nova = Array.from({ length: w }, () => ({ c: 1e9, p: null }));
        for (const z of (i >= 2 && i <= 4 ? CISLICE : PISMENA)) {
          if (miesto === i && zakaz.includes(z)) continue;
          for (let x = 0; x < w; x++) {
            const n = vrstva[x].c + cena[z][x];
            if (n > 1e8) continue;
            const k0 = Math.round(x + V[z].sirka);
            for (let d = -2; d <= 2; d++) {
              const k = k0 + d, c = n + Math.abs(d) * 0.6;
              if (k >= 0 && k < w && c < nova[k].c) nova[k] = { c, p: vrstva[x], z, od: x };
            }
          }
        }
        vrstva = nova;
      }
      let naj = null;
      for (let x = 0; x < w; x++) { const c = vrstva[x].c + prazdne(x, x + 14); if (c < 1e8 && (!naj || c < naj.c)) naj = { c, koniec: vrstva[x] }; }
      return naj;
    };
    let naj = null;
    const skus = (em, hrubka, posunyY, krok) => {
      const V = vzorPisma(em, hrubka), vh = V.A.h;
      for (const dy of posunyY) {
        if (dy < 0 || dy + vh > h) continue;
        // tmavosť stĺpcov (prázdne miesto pred a za EČV musí byť naozaj prázdne)
        const st = new Float32Array(w + 1);
        for (let x = 0; x < w; x++) { let n = 0; for (let y = 0; y < vh; y++) { const q = hod[(dy + y) * w + x]; n += q * q; } st[x + 1] = st[x] + n; }
        const prazdne = (a, b) => st[Math.max(0, Math.min(w, b))] - st[Math.max(0, Math.min(w, a))];
        const cena = {};
        for (const z of PISMENA + CISLICE) {
          const t = V[z], c = cena[z] = new Float32Array(w).fill(1e9);
          for (let x = 0; x + t.w <= w; x++) {
            let n = 0;
            for (let y = 0; y < vh; y += krok) { const r = (dy + y) * w + x, q = y * t.w; for (let i = 0; i < t.w; i += krok) { const e = hod[r + i] - t.d[q + i]; n += e * e; } }
            c[x] = n * krok * krok;
          }
        }
        const c = cesta(V, cena, prazdne);
        if (c && (!naj || c.c < naj.c)) naj = { ...c, em, hrubka, V, cena, dy, prazdne };
      }
    };
    // hrubé hľadanie veľkosti a polohy (každý druhý bod), potom hrúbka tlače a presná veľkosť a poloha
    for (let em = 34; em <= 46; em += 2) skus(em, 1.5, Array.from({ length: Math.ceil(h / 2) }, (_, i) => i * 2), 2);
    if (!naj) return null;
    let { em, dy } = naj;
    naj = null;
    for (const hr of [0, 1.5, 3, 4.5]) skus(em, hr, [dy], 1);
    const { hrubka } = naj;
    for (const e of [em - 1, em, em + 1]) skus(e, hrubka, [dy - 1, dy, dy + 1], 1);
    const znaky = [];
    for (let u = naj.koniec; u && u.z; u = u.p) znaky.unshift(u);
    const tlac1 = (z) => naj.V[z].d.reduce((n, x) => n + x * x, 0);
    const tlaceneho = znaky.reduce((n, u) => n + tlac1(u.z), 0);
    // Pre každé miesto: o koľko horšie sedia iné znaky (v podiele tlače jedného znaku). Pri tesnom výsledku rozhodnú
    // ostatné čítania (citania = EČV prečítané inými spôsobmi), každé zhodné čítanie váži 0,03.
    const text = znaky.map((u) => u.z);
    const hlasy = (i, z) => citania.filter((t) => t.length === 7 && t[i] === z).length;
    let odstup = 9;
    const vysledok = text.map((z, i) => {
      const moznosti = [{ z, o: 0 }], zakaz = [z];
      for (let n = 0; n < 3; n++) {
        const d = cesta(naj.V, naj.cena, naj.prazdne, i, zakaz);
        if (!d) break;
        let u = d.koniec; for (let j = 6; j > i; j--) u = u.p;
        moznosti.push({ z: u.z, o: (d.c - naj.c) / (tlaceneho / 7) }); zakaz.push(u.z);
      }
      for (const m of moznosti) m.o -= hlasy(i, m.z) * 0.03;
      moznosti.sort((a, b) => a.o - b.o);
      odstup = Math.min(odstup, moznosti[1].o - moznosti[0].o);
      return moznosti[0].z;
    });
    return { ecv: vysledok.join(''), zhoda: 1 - naj.c / tlaceneho, odstup };
  }

  // Zámeny podobných znakov podľa tvaru EČV: 2 písmená, 3 číslice, 2 písmená
  function opravEcv(t) {
    const z = String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (z.length !== 7) return null;
    const naCislo = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6', T: '7' }, naPismeno = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G' };
    const v = [...z].map((x, i) => (i >= 2 && i <= 4 ? naCislo[x] || x : naPismeno[x] || x)).join('');
    return /^[A-Z]{2}\d{3}[A-Z]{2}$/.test(v) ? P.upravEcv(v) : P.upravEcv(z);
  }
  // Značka a model. Bežné modely sa opravia na správny názov (Karog → Karoq); iné ostanú, ako sú v PDF.
  const MODELY = { 'Škoda': ['Fabia', 'Scala', 'Kamiq', 'Karoq', 'Kodiaq', 'Octavia', 'Superb', 'Enyaq', 'Elroq', 'Rapid', 'Citigo', 'Epiq'],
    Volkswagen: ['Golf', 'Polo', 'Passat', 'Tiguan', 'Touran', 'Caddy', 'Transporter', 'T-Roc', 'T-Cross', 'Taigo', 'Arteon', 'Touareg', 'Crafter', 'Multivan'],
    Seat: ['Leon', 'Ibiza', 'Arona', 'Ateca', 'Tarraco'], Cupra: ['Formentor', 'Born', 'Leon', 'Terramar', 'Tavascan'], Audi: ['A1', 'A3', 'A4', 'A5', 'A6', 'Q2', 'Q3', 'Q5', 'Q7', 'Q8'] };
  function auto(citania, istota) {
    const zname = [], ostatne = [];
    for (const t of citania) {
      const s = String(t).replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().split(/\s+/).filter((x) => x.length > 1 || /\d/.test(x));
      if (s.length < 2) continue;
      const znacka = Object.keys(MODELY).find((z) => vzdialenost(zjednodus(z), zjednodus(s[0])) <= 1);
      const model = znacka && MODELY[znacka].find((m) => { const a = zjednodus(m), b = zjednodus(s[1]); return vzdialenost(a, b) <= (a.length > 3 ? 1 : 0); });
      (znacka && model ? zname : ostatne).push(`${znacka || s[0]}|${[model || s[1], ...s.slice(2)].join(' ')}`);
    }
    // najčastejšie čítanie, pri zhode najkratšie (šum na okraji pridáva znaky navyše)
    const [znacka, model] = (P.najcastejsia(zname.sort((a, b) => a.length - b.length)) || ostatne[0] || '|').split('|');
    if (new Set(zname).size !== 1) istota.auto = { moznosti: [] };
    return { znacka, model };
  }
  function zTextu(text) {
    const v = [], D = '(\\d{1,2}\\.\\d{1,2}\\.20\\d\\d)', S = '(\\d[\\d ]*,\\d{2})';
    const re = new RegExp(`(\\d{1,2})?[\\s|]*${D}[\\s|]+${D}[\\s|]+${D}[\\s|]+${D}[\\s|]+${S}[\\s|]+(\\d{1,2})[\\s|]+${S}[\\s|]+${S}`);
    for (const r of String(text).split('\n')) {
      const m = r.match(re);
      if (m) v.push({ i: null, v: Object.fromEntries(POLIA_TABULKY.map(([p, , uprav], j) => { const h = uprav(m[j + 1] || ''); return [p, { hodnota: h, hlasy: 1, moznosti: h === null ? [] : [h], jednoznacne: false }]; })) });
    }
    return v;
  }
  // Pri nezhode čítaní vyberie hodnotu, ktorá sedí s výpočtom a so susednými splátkami. Také pole ostane označené na kontrolu.
  function zosulad(riadky, istota, miesta) {
    const c = (n) => Math.round(n * 100);
    const vysledok = [];
    const bezna = P.najcastejsia(riadky.map((r) => r.v.dph_sadzba.hodnota).filter((x) => x !== null));
    riadky.forEach((r, n) => {
      const v = r.v, x = Object.fromEntries(Object.keys(v).map((p) => [p, v[p].hodnota]));
      const kand = (p) => (v[p].moznosti.length ? v[p].moznosti : [null]);
      // sumy: hľadá sa trojica, pre ktorú platí základ × sadzba = DPH a základ + DPH = spolu
      // (nečitateľná sadzba sa berie z ostatných splátok, nečitateľná DPH alebo suma sa dopočíta a označí na kontrolu)
      let naj = -1;
      const sadzby = [...new Set([...v.dph_sadzba.moznosti, bezna])];
      for (const s of sadzby) for (const z of kand('zaklad')) for (const d of kand('dph')) for (const u of kand('spolu')) {
        let b = 0;
        if (z !== null && s !== null && d !== null && Math.abs(c(z) * s / 100 - c(d)) <= 1.01) b += 4;
        if (z !== null && d !== null && u !== null && Math.abs(c(z) + c(d) - c(u)) <= 1) b += 4;
        if (z !== null && s !== null && u !== null && Math.abs(c(z) * (1 + s / 100) - c(u)) <= 1.01) b += 2;
        if (b > naj) { naj = b; Object.assign(x, { dph_sadzba: s, zaklad: z, dph: d, spolu: u }); }
      }
      const sumyOk = naj >= 10;
      const dopocitane = [];
      if (x.dph === null && naj >= 2 && x.zaklad !== null && x.spolu !== null) { x.dph = (c(x.spolu) - c(x.zaklad)) / 100; dopocitane.push('dph'); }
      else if (x.spolu === null && naj >= 4) { x.spolu = (c(x.zaklad) + c(x.dph)) / 100; dopocitane.push('spolu'); }
      // dátumy: začiatok = deň po konci predchádzajúcej splátky, dodanie = začiatok alebo koniec obdobia
      const pred = vysledok[n - 1], cakany = pred && P.jeDatum(pred.obdobie_do) ? P.pridajDni(pred.obdobie_do, 1) : null;
      if (cakany && kand('obdobie_od').includes(cakany)) x.obdobie_od = cakany;
      if (x.obdobie_od && kand('datum_dodania').includes(x.obdobie_od)) x.datum_dodania = x.obdobie_od;
      const nasl = riadky[n + 1];
      const dalsi = nasl && nasl.v.obdobie_od.jednoznacne ? P.pridajDni(nasl.v.obdobie_od.hodnota, -1) : null;
      if (dalsi && kand('obdobie_do').includes(dalsi)) x.obdobie_do = dalsi;
      const overene = {
        zaklad: sumyOk, dph: sumyOk, spolu: sumyOk, dph_sadzba: sumyOk,
        obdobie_od: x.obdobie_od !== null && (x.obdobie_od === cakany || x.obdobie_od === x.datum_dodania) && v.obdobie_od.hlasy >= 1,
        datum_dodania: x.datum_dodania !== null && x.datum_dodania === x.obdobie_od,
        obdobie_do: x.obdobie_do !== null && x.obdobie_do === dalsi,
      };
      const riadok = { ...x, poradie: n + 1, _miesto: r.i };
      riadok._over = Object.keys(v).filter((p) => p !== 'poradie' && ((!v[p].jednoznacne && !overene[p]) || dopocitane.includes(p)));
      if (v.poradie.hodnota && v.poradie.jednoznacne && v.poradie.hodnota !== n + 1) istota.poradie = { sprava: `V PDF má ${n + 1}. riadok tabuľky poradové číslo ${v.poradie.hodnota}. Možno sa niektorý riadok nenačítal.` };
      if (r.i !== null) for (const [p] of POLIA_TABULKY) miesta[`s${n}:${p}`] = miesta[`${r.i}:${p}`];
      vysledok.push(riadok);
    });
    return vysledok;
  }

  window.citacKalendara = { nacitaj, uvolni, vykresli };
})();
