// Automatická aktualizácia databázy pri štarte aplikácie.
//
// Súbory v priečinku supabase/ sa spustia v poradí podľa názvu, ale iba vtedy, keď sa ich obsah
// zmenil od posledného spustenia (kontrolný súčet je v tabuľke public.schema_verzie).
// Každý súbor beží v jednej transakcii: buď sa použije celý, alebo vôbec.
// Súbory sú napísané tak, aby sa dali spúšťať opakovane a nikdy nemazali dáta.
//
// Na pripojenie treba v .env:
//   SUPABASE_DB_URL       = pripojenie „Session pooler“ zo Supabase (tlačidlo Connect)
//   SUPABASE_DB_PASSWORD  = heslo k databáze (zadané pri zakladaní projektu)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PRIECINOK = path.join(__dirname, '..', 'supabase');
const ZAMOK = 424299;

function subory() {
  return fs.readdirSync(PRIECINOK).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
}

function konfiguraciaPripojenia() {
  const url = (process.env.SUPABASE_DB_URL || '').trim();
  const heslo = process.env.SUPABASE_DB_PASSWORD || '';
  if (!url) return null;
  // Supabase dáva do adresy zástupný text, napr. [YOUR-PASSWORD] alebo [YOUR-DATABASE-PASSWORD]
  const zastupny = /\[[^\]@\/]*\]/;
  const maZastupny = zastupny.test(url);
  let u;
  try {
    u = new URL(url.replace(zastupny, 'heslo'));
  } catch {
    throw new Error('SUPABASE_DB_URL v súbore .env nemá správny tvar. Skopírujte ho znova zo Supabase (Connect › Session pooler).');
  }
  const lokalne = ['localhost', '127.0.0.1', '::1'].includes(u.hostname) || u.hostname.startsWith('/');
  const hesloZUrl = maZastupny ? '' : decodeURIComponent(u.password || '');
  if (!heslo && !hesloZUrl) throw new Error('V súbore .env chýba SUPABASE_DB_PASSWORD (heslo k databáze).');
  return {
    host: u.hostname,
    port: Number(u.port) || 5432,
    user: decodeURIComponent(u.username || 'postgres'),
    password: heslo || hesloZUrl,
    database: decodeURIComponent(u.pathname.slice(1)) || 'postgres',
    // Supabase vyžaduje šifrované spojenie
    ssl: lokalne ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
    application_name: 'autoleas-fakturacia-migracie',
  };
}

function zrozumitelnaChyba(e) {
  const kod = e && e.code;
  if (kod === '28P01') return 'Nesprávne heslo k databáze (SUPABASE_DB_PASSWORD v súbore .env).';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(kod)) return 'Adresa databázy sa nenašla. Skontrolujte SUPABASE_DB_URL v súbore .env (Connect › Session pooler).';
  if (['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH'].includes(kod) || /timeout/i.test(e.message || '')) {
    return 'K databáze sa nedá pripojiť. Firemná sieť možno blokuje port 5432. Databázu môžete aktualizovať aj ručne v Supabase (SQL Editor), postup je v README.';
  }
  if (/Tenant or user not found/i.test(e.message || '')) return 'Používateľ v SUPABASE_DB_URL nesedí. Skopírujte pripojenie znova zo Supabase (Connect › Session pooler).';
  return e.message || String(e);
}

async function aktualizujDatabazu({ log = console.log } = {}) {
  let konf;
  try {
    konf = konfiguraciaPripojenia();
  } catch (e) {
    return { stav: 'chyba', sprava: e.message, pouzite: [] };
  }
  if (!konf) {
    return {
      stav: 'nenastavene', pouzite: [],
      sprava: 'Automatická aktualizácia databázy nie je nastavená (v .env chýba SUPABASE_DB_URL a SUPABASE_DB_PASSWORD).',
    };
  }
  const { Client } = require('pg');
  const klient = new Client(konf);
  const pouzite = [];
  try {
    await klient.connect();
    await klient.query('select pg_advisory_lock($1)', [ZAMOK]);
    await klient.query(`
      create table if not exists public.schema_verzie (
        subor            text primary key,
        kontrolny_sucet  text not null,
        kedy             timestamptz not null default now()
      );
      alter table public.schema_verzie enable row level security;
      do $$ begin
        if exists (select 1 from pg_roles where rolname = 'anon') then
          revoke all on public.schema_verzie from anon, authenticated;
        end if;
      end $$;`);
    const hotove = Object.fromEntries((await klient.query('select subor, kontrolny_sucet from public.schema_verzie')).rows
      .map((r) => [r.subor, r.kontrolny_sucet]));
    for (const subor of subory()) {
      const sql = fs.readFileSync(path.join(PRIECINOK, subor), 'utf8').replace(/\r\n/g, '\n');
      const sucet = crypto.createHash('sha256').update(sql).digest('hex');
      if (hotove[subor] === sucet) continue;
      log(`  Aktualizujem databázu: ${subor} …`);
      await klient.query('begin');
      try {
        await klient.query(sql);
        await klient.query(
          `insert into public.schema_verzie (subor, kontrolny_sucet) values ($1, $2)
           on conflict (subor) do update set kontrolny_sucet = excluded.kontrolny_sucet, kedy = now()`, [subor, sucet]);
        await klient.query('commit');
      } catch (e) {
        await klient.query('rollback').catch(() => {});
        e.subor = subor;
        throw e;
      }
      pouzite.push(subor);
    }
    // Supabase (PostgREST) si načíta novú štruktúru databázy
    if (pouzite.length) await klient.query("notify pgrst, 'reload schema'");
    await klient.query('select pg_advisory_unlock($1)', [ZAMOK]).catch(() => {});
    return {
      stav: 'ok', pouzite,
      sprava: pouzite.length ? `Databáza bola aktualizovaná (${pouzite.join(', ')}).` : 'Databáza je aktuálna.',
    };
  } catch (e) {
    const sprava = (e.subor ? `Chyba v súbore ${e.subor}: ` : '') + zrozumitelnaChyba(e);
    return { stav: 'chyba', sprava, pouzite };
  } finally {
    await klient.end().catch(() => {});
  }
}

module.exports = { aktualizujDatabazu, konfiguraciaPripojenia };
