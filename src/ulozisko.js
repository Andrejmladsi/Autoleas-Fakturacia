// PDF zmlúv a dodatkov v úložisku Supabase Storage (súkromný bucket „zmluvy-pdf“).
// Prehliadač so Supabase nikdy nekomunikuje: nahrávanie aj otváranie ide cez server aplikácie,
// ktorý používa tajný kľúč z .env. Ak úložisko nie je dostupné, PDF sa uloží do databázy ako doteraz.
const crypto = require('node:crypto');
const { konfiguracia, ChybaDb } = require('./supabase');

const BUCKET = 'zmluvy-pdf';
let bucketPripraveny = false;

function adresa() {
  const k = konfiguracia();
  const url = (process.env.SUPABASE_STORAGE_URL || (k.url ? `${k.url}/storage/v1` : '')).trim().replace(/\/+$/, '');
  return { url, kluc: k.kluc, nastavene: Boolean(url && k.kluc) };
}
function hlavicky(kluc, extra = {}) {
  const h = { apikey: kluc, ...extra };
  if (kluc.startsWith('eyJ')) h.Authorization = `Bearer ${kluc}`;
  return h;
}
async function volaj(cesta, moznosti = {}) {
  const a = adresa();
  if (!a.nastavene) throw new ChybaDb('Úložisko Supabase nie je nastavené.', 500);
  let r;
  try {
    r = await fetch(`${a.url}/${cesta}`, { ...moznosti, headers: hlavicky(a.kluc, moznosti.headers) });
  } catch (e) {
    throw new ChybaDb('Nepodarilo sa spojiť s úložiskom Supabase.', 502, e.message);
  }
  return r;
}
async function chybaZ(r, text) {
  let sprava = '';
  try { const t = await r.text(); sprava = (JSON.parse(t).message || t); } catch { /* bez textu */ }
  return new ChybaDb(`${text} (úložisko: ${sprava || 'HTTP ' + r.status})`, 502);
}

// Súkromný bucket sa vytvorí sám pri prvom použití.
async function pripravBucket() {
  if (bucketPripraveny) return;
  const r = await volaj(`bucket/${BUCKET}`);
  if (!r.ok) {
    const v = await volaj('bucket', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ['application/pdf'] }),
    });
    if (!v.ok && v.status !== 409) {
      const t = await v.text().catch(() => '');
      if (!/already exists|Duplicate/i.test(t)) throw new ChybaDb(`Úložisko PDF sa nepodarilo vytvoriť (${t || 'HTTP ' + v.status}).`, 502);
    }
  }
  bucketPripraveny = true;
}

const novaCesta = (zmluvaId) => `zmluva-${Number(zmluvaId)}/${crypto.randomUUID()}.pdf`;

async function nahraj(cesta, data) {
  await pripravBucket();
  const r = await volaj(`object/${BUCKET}/${cesta}`, {
    method: 'POST', headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'true', 'cache-control': 'no-cache' }, body: data,
  });
  if (!r.ok) throw await chybaZ(r, 'PDF sa nepodarilo uložiť');
}
async function stiahni(cesta) {
  const r = await volaj(`object/${BUCKET}/${cesta}`);
  if (!r.ok) throw await chybaZ(r, 'PDF sa nepodarilo načítať');
  return Buffer.from(await r.arrayBuffer());
}
async function zmaz(cesty) {
  const zoznam = (Array.isArray(cesty) ? cesty : [cesty]).filter(Boolean);
  if (!zoznam.length) return;
  const r = await volaj(`object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: zoznam }) });
  if (!r.ok) throw await chybaZ(r, 'PDF sa nepodarilo zmazať');
}

module.exports = { adresa, nahraj, stiahni, zmaz, novaCesta, BUCKET };
