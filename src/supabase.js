// Malý klient pre Supabase (REST API / PostgREST) bez externých knižníc.
// Tajný kľúč sa používa iba tu, na serveri vo vašom počítači – do prehliadača sa nikdy nedostane.

class ChybaDb extends Error {
  constructor(sprava, status = 400, detail) {
    super(sprava);
    this.status = status;
    this.detail = detail;
  }
}

function konfiguracia() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const kluc = (process.env.SUPABASE_SECRET_KEY || '').trim();
  const restUrl = (process.env.SUPABASE_REST_URL || (url ? `${url}/rest/v1` : '')).replace(/\/+$/, '');
  return { url, kluc, restUrl, nastavene: Boolean(restUrl && kluc) };
}

function hlavicky(kluc) {
  const h = { apikey: kluc, 'Content-Type': 'application/json', Accept: 'application/json' };
  // Starší typ kľúča (service_role JWT začínajúci "eyJ") sa posiela aj v Authorization.
  if (kluc.startsWith('eyJ')) h.Authorization = `Bearer ${kluc}`;
  return h;
}

// Preloží technické chyby databázy na zrozumiteľné slovenské vety.
function prelozChybu(status, telo) {
  const kod = telo && telo.code;
  const sprava = (telo && telo.message) || '';
  if (kod === 'P0001') return new ChybaDb(sprava, 400);
  if (kod === '23P01') return new ChybaDb('Auto je v tomto termíne už prenajaté.', 409);
  if (kod === '23505') {
    if (sprava.includes('ecv')) return new ChybaDb('Auto s týmto EČV už v evidencii existuje.', 409);
    if (sprava.includes('faktura_jedna_na_prenajom')) return new ChybaDb('K tomuto prenájmu už existuje faktúra.', 409);
    return new ChybaDb('Takýto záznam už existuje.', 409);
  }
  if (kod === '23514') return new ChybaDb('Niektorý údaj nemá povolenú hodnotu (skontrolujte dátumy a sumy).', 400);
  if (kod === '23502') return new ChybaDb('Chýba povinný údaj.', 400);
  if (kod === '23503') return new ChybaDb('Záznam je prepojený s inými údajmi, preto ho nemožno zmeniť ani zmazať.', 409);
  if (kod === '22P02' || kod === '22007' || kod === '22008') return new ChybaDb('Niektorý údaj má nesprávny formát (číslo alebo dátum).', 400);
  if (kod === '42501' || status === 401 || status === 403)
    return new ChybaDb('Prístup do databázy bol odmietnutý. Skontrolujte, či je v súbore .env správny tajný (secret) kľúč.', 500);
  if (kod === '42P01' || kod === 'PGRST205' || kod === 'PGRST202' || kod === '42883')
    return new ChybaDb('Databáza ešte nie je pripravená. V Supabase spustite súbory zo zložky supabase/ (pozri návod).', 500, sprava);
  return new ChybaDb('Chyba databázy: ' + (sprava || `HTTP ${status}`), 500);
}

async function dotaz(cesta, { method = 'GET', body, prefer } = {}) {
  const k = konfiguracia();
  if (!k.nastavene) throw new ChybaDb('Aplikácia nie je pripojená k Supabase. Vyplňte súbor .env (pozri návod).', 500);
  const h = hlavicky(k.kluc);
  if (prefer) h.Prefer = prefer;
  let odpoved;
  try {
    odpoved = await fetch(`${k.restUrl}/${cesta}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ChybaDb('Nepodarilo sa spojiť so Supabase. Skontrolujte internet a adresu SUPABASE_URL v súbore .env.', 502, e.message);
  }
  const text = await odpoved.text();
  let telo = null;
  if (text) {
    try { telo = JSON.parse(text); } catch { telo = { message: text }; }
  }
  if (!odpoved.ok) throw prelozChybu(odpoved.status, telo);
  return telo;
}

const db = {
  vyber: (tabulka, query = '') => dotaz(`${tabulka}${query ? '?' + query : ''}`),
  jeden: async (tabulka, query) => {
    const r = await dotaz(`${tabulka}?${query}&limit=1`);
    return r && r[0] ? r[0] : null;
  },
  vloz: async (tabulka, data) => (await dotaz(tabulka, { method: 'POST', body: data, prefer: 'return=representation' }))[0],
  uprav: async (tabulka, query, data) => {
    const r = await dotaz(`${tabulka}?${query}`, { method: 'PATCH', body: data, prefer: 'return=representation' });
    if (!r || r.length === 0) throw new ChybaDb('Záznam sa nenašiel.', 404);
    return r[0];
  },
  zmaz: async (tabulka, query) => {
    const r = await dotaz(`${tabulka}?${query}`, { method: 'DELETE', prefer: 'return=representation' });
    if (!r || r.length === 0) throw new ChybaDb('Záznam sa nenašiel.', 404);
  },
  funkcia: (nazov, parametre = {}) => dotaz(`rpc/${nazov}`, { method: 'POST', body: parametre }),
};

module.exports = { db, konfiguracia, ChybaDb };
