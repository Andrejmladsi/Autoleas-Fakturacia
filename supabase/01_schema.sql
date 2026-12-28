-- =====================================================================
-- AUTOLEAS FAKTURÁCIA – štruktúra databázy a obchodné pravidlá (verzia 4)
-- Aplikácia tento súbor spúšťa sama pri štarte, ak sa zmenil (pozri src/migracie.js).
-- Dá sa spustiť aj ručne v Supabase: SQL Editor -> vložiť celý súbor -> Run.
-- PRAVIDLO: súbor sa dá spustiť opakovane a nikdy nemaže dáta. Tabuľky sa iba vytvárajú
-- (create ... if not exists) a dopĺňajú (alter table ... add column if not exists);
-- funkcie, triggery a prehľady (views) sa nahrádzajú novou verziou.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;


-- =====================================================================
-- POUŽÍVATELIA A HISTÓRIA ZMIEN
-- Kto pracuje, posiela aplikácia v hlavičke požiadavky (x-pouzivatel-id).
-- Každá zmena v dôležitých tabuľkách sa automaticky zapíše do tabuľky historia.
-- =====================================================================

create table if not exists public.pouzivatelia (
  id       bigint generated always as identity primary key,
  meno     text not null unique,
  aktivny  boolean not null default true
);

insert into public.pouzivatelia (meno)
select x from unnest(array['Andrej', 'Jana – účtovníčka (demo)', 'Peter – predajca (demo)']) as x
where not exists (select 1 from public.pouzivatelia);

-- Aktuálny používateľ z hlavičky požiadavky (Supabase/PostgREST ju sprístupní v request.headers).
create or replace function public.aktualny_pouzivatel_id() returns bigint
language plpgsql stable set search_path = public as $$
declare
  v_hlavicky json;
  v_id text;
begin
  begin
    v_hlavicky := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    return null;
  end;
  v_id := v_hlavicky ->> 'x-pouzivatel-id';
  if v_id ~ '^\d{1,12}$' then
    return v_id::bigint;
  end if;
  return null;
end $$;

create table if not exists public.historia (
  id              bigint generated always as identity primary key,
  kedy            timestamptz not null default now(),
  pouzivatel_id   bigint references public.pouzivatelia(id),
  pouzivatel      text,
  tabulka         text not null,
  zaznam_id       bigint,
  akcia           text not null,
  popis           text,
  zmeny           jsonb
);
create index if not exists ix_historia_zaznam on public.historia(tabulka, zaznam_id, kedy desc);
create index if not exists ix_historia_kedy on public.historia(kedy desc);

-- Zápis udalosti do histórie (používa sa aj z fakturačných funkcií).
create or replace function public.zapis_historiu(p_tabulka text, p_id bigint, p_akcia text, p_popis text, p_zmeny jsonb default null)
returns void language plpgsql set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if current_setting('app.bez_historie', true) = '1' then return; end if;
  insert into public.historia (pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis, zmeny)
  values (v_uid, (select meno from public.pouzivatelia where id = v_uid), p_tabulka, p_id, p_akcia, p_popis, p_zmeny);
end $$;

-- Všeobecný trigger: zapíše vytvorenie, zmenu (iba zmenené stĺpce) a zmazanie.
create or replace function public.trg_historia() returns trigger
language plpgsql set search_path = public as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_zmeny jsonb;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_object('pred', v_old -> k, 'po', v_new -> k))
      into v_zmeny
      from jsonb_object_keys(v_new) k
     where v_new -> k is distinct from v_old -> k;
    if v_zmeny is null then return new; end if;
    perform public.zapis_historiu(tg_table_name, (v_new ->> 'id')::bigint, 'zmena', null, v_zmeny);
  elsif tg_op = 'INSERT' then
    perform public.zapis_historiu(tg_table_name, (v_new ->> 'id')::bigint, 'vytvorenie', null, v_new);
  else
    perform public.zapis_historiu(tg_table_name, (v_old ->> 'id')::bigint, 'zmazanie', null, v_old);
  end if;
  return coalesce(new, old);
end $$;

-- História sa nedá meniť ani mazať.
create or replace function public.ochrana_historie() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('app.bez_historie', true) = '1' then return coalesce(new, old); end if;
  raise exception 'Históriu zmien nie je možné upravovať ani mazať.';
end $$;
drop trigger if exists trg_ochrana_historie on public.historia;
create trigger trg_ochrana_historie before update or delete on public.historia
  for each row execute function public.ochrana_historie();

-- ---------- Nastavenia (údaje dodávateľa, DPH, splatnosť) -------------
create table if not exists public.nastavenia (
  kluc     text primary key,
  hodnota  text not null
);

insert into public.nastavenia (kluc, hodnota) values
  ('dodavatel_nazov',    'Autoleas s.r.o. (DEMO)'),
  ('dodavatel_ulica',    'Ukážková 1'),
  ('dodavatel_mesto',    'Bratislava'),
  ('dodavatel_psc',      '821 09'),
  ('dodavatel_ico',      '00000000'),
  ('dodavatel_dic',      '2000000000'),
  ('dodavatel_ic_dph',   'SK2000000000'),
  ('dodavatel_peppol_id','0245:2000000000'),
  ('dodavatel_iban',     'SK00 0000 0000 0000 0000 0000'),
  ('dodavatel_register', 'OR OS Bratislava I, oddiel: Sro, vložka č. 00000/B (fiktívne)'),
  ('dph_sadzba',         '23'),
  ('splatnost_dni',      '14'),
  ('lehota_fakturacie_dni', '15'),
  -- Číselný rad (verzia 15, podľa účtovníčky): VF + rok (2 číslice) + 6 číslic, napr. VF26001734.
  -- Faktúra má v aplikácii rovnaké číslo ako v POHODE (posiela sa v XML). cislo_od = prvé číslo v roku cislo_od_rok.
  ('cislo_prefix',       'VF'),
  ('cislo_od_rok',       to_char(current_date, 'YYYY')),
  ('cislo_od',           '1'),
  -- Nastavenia pre export do POHODY (skratky musia existovať v číselníkoch POHODY)
  ('pohoda_predkontacia', '311100/602210'),
  ('pohoda_ucet',         'TB'),
  ('pohoda_stredisko',    ''),
  ('pohoda_cinnost',      ''),
  ('pohoda_zakazka',      ''),
  ('pohoda_clenenie_dph',      'UD'),
  ('pohoda_kvdph_platca',      'A1'),
  ('pohoda_kvdph_neplatca',    'D2'),
  -- Faktúry bez DPH (verzia 10). Skratky treba potvrdiť s účtovníčkou podľa číselníka POHODY.
  ('pohoda_clenenie_prenesenie', 'UDzahrSl'),
  ('pohoda_clenenie_mimo_eu',    'UN'),
  ('pohoda_konst_symbol',      ''),
  ('pohoda_prepojit_adresar',  'nie')
on conflict (kluc) do nothing;
delete from public.nastavenia where kluc in ('ciselny_rad', 'pohoda_bankovy_ucet');
-- jednorazovo (verzia 15): konštantný symbol 0308 podľa vzorovej faktúry z POHODY, ak ešte nebol vyplnený
with prvy as (insert into public.nastavenia (kluc, hodnota) values ('_migracia_v15', '1') on conflict (kluc) do nothing returning 1)
update public.nastavenia set hodnota = '0308' where kluc = 'pohoda_konst_symbol' and hodnota = '' and exists (select 1 from prvy);

-- ---------- Odberatelia ----------------------------------------------
create table if not exists public.odberatelia (
  id              bigint generated always as identity primary key,
  typ             text not null default 'firma' check (typ in ('firma','osoba')),
  nazov           text not null check (length(trim(nazov)) > 0),
  meno            text,
  priezvisko      text,
  ico             text check (ico is null or ico ~ '^\d{8}$'),
  dic             text check (dic is null or dic ~ '^\d{10}$'),
  ic_dph          text check (ic_dph is null or ic_dph ~ '^[A-Z]{2}[0-9A-Z]{2,13}$'),
  ulica           text,
  mesto           text,
  psc             text,
  krajina         text not null default 'SK' check (krajina ~ '^[A-Z]{2}$'),
  email           text,
  telefon         text,
  register        text,
  peppol_id       text check (peppol_id is null or peppol_id ~ '^\d{4}:[0-9A-Za-z.\-]+$'),
  efaktura        text not null default 'neovereny' check (efaktura in ('prijima','neprijima','neovereny')),
  efaktura_overene timestamptz,
  zdroj_udajov    text,
  vytvorene       timestamptz not null default now(),
  -- PRAVIDLO: fyzická osoba musí mať meno a priezvisko, firma IČO.
  constraint odberatel_osoba check (typ <> 'osoba' or (length(trim(coalesce(meno,''))) > 0 and length(trim(coalesce(priezvisko,''))) > 0)),
  constraint odberatel_firma check (typ <> 'firma' or ico is not null)
);
create unique index if not exists odberatel_ico_unikatne on public.odberatelia(ico) where ico is not null;

-- Pri fyzickej osobe sa názov skladá z mena a priezviska.
create or replace function public.priprav_odberatela() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.typ = 'osoba' then
    new.nazov := trim(coalesce(new.meno, '') || ' ' || coalesce(new.priezvisko, ''));
    new.ico := null; new.dic := null; new.ic_dph := null; new.register := null;
  end if;
  if new.ic_dph is not null then new.ic_dph := upper(replace(new.ic_dph, ' ', '')); end if;
  return new;
end $$;
drop trigger if exists trg_priprav_odberatela on public.odberatelia;
create trigger trg_priprav_odberatela before insert or update on public.odberatelia
  for each row execute function public.priprav_odberatela();

-- ---------- Autá ------------------------------------------------------
-- Kľúčom auta je VIN. EČV sa môže meniť (tabuľky sa prekladajú medzi autami),
-- každá zmena EČV sa zapíše do histórie.
create table if not exists public.auta (
  id            bigint generated always as identity primary key,
  vin           text not null unique check (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  ecv           text,
  znacka        text not null,
  model         text not null,
  rok           int,
  palivo        text,
  denna_sadzba  numeric(10,2) not null check (denna_sadzba >= 0),
  stav          text not null default 'aktivne' check (stav in ('aktivne','servis','vyradene'))
);
-- Denná sadzba je potrebná iba pre krátkodobý prenájom (auto len na zmluvu ju mať nemusí).
alter table public.auta alter column denna_sadzba drop not null;
-- Jedno EČV môže byť v danej chvíli iba na jednom aute v prevádzke.
create unique index if not exists auta_ecv_aktualne on public.auta(ecv) where ecv is not null and stav <> 'vyradene';

create or replace function public.priprav_auto() returns trigger
language plpgsql set search_path = public as $$
begin
  new.vin := upper(replace(new.vin, ' ', ''));
  -- EČV má 8 znakov, tretí je medzera (napr. BL 123AB). Zápis bez medzery (BL123AB) alebo s pomlčkou (BL-123AB) sa upraví.
  if new.ecv is not null then
    new.ecv := nullif(upper(regexp_replace(new.ecv, '[\s-]', '', 'g')), '');
    if new.ecv ~ '^[A-Z0-9]{7}$' then new.ecv := substr(new.ecv, 1, 2) || ' ' || substr(new.ecv, 3); end if;
  end if;
  -- Bez EČV môže auto ostať iba po prenose tabuliek na iné vozidlo (zmen_ecv si zapne príznak app.ecv_zmena).
  if new.stav <> 'vyradene' and coalesce(current_setting('app.ecv_zmena', true), '') <> '1'
     and (tg_op = 'INSERT' or new.ecv is distinct from old.ecv or new.stav is distinct from old.stav)
     and (new.ecv is null or new.ecv !~ '^[A-Z0-9]{2} [A-Z0-9]{5}$') then
    raise exception 'EČV je povinné a musí mať 8 znakov, tretí je medzera (napr. BL 123AB).';
  end if;
  if tg_op = 'UPDATE' and new.vin is distinct from old.vin
     and (exists (select 1 from public.prenajmy where auto_id = old.id)
          or exists (select 1 from public.zmluvy_vozidla where auto_id = old.id)) then
    raise exception 'VIN auta s históriou prenájmov alebo zmlúv nie je možné zmeniť.';
  end if;
  return new;
end $$;
drop trigger if exists trg_priprav_auto on public.auta;
create trigger trg_priprav_auto before insert or update on public.auta
  for each row execute function public.priprav_auto();
-- Staršie záznamy (BL123AB) prepíšeme na jednotný tvar BL 123AB, bez zápisu do histórie.
select set_config('app.bez_historie', '1', true);
update public.auta set ecv = substr(ecv, 1, 2) || ' ' || substr(ecv, 3) where ecv ~ '^[A-Z0-9]{7}$';
update public.auta set ecv = substr(ecv, 1, 2) || ' ' || substr(ecv, 4) where ecv ~ '^[A-Z0-9]{2}-[A-Z0-9]{5}$';
-- Stav auta (servis/vyradené) sa v aplikácii už nezadáva: autá s EČV vrátime do prevádzky,
-- aby ich nič neblokovalo. Rok výroby, palivo a sadzba ostávajú v databáze, aplikácia ich nepoužíva.
update public.auta a set stav = 'aktivne'
 where a.stav <> 'aktivne' and a.ecv is not null
   and not exists (select 1 from public.auta b where b.ecv = a.ecv and b.id <> a.id and b.stav <> 'vyradene');
select set_config('app.bez_historie', '', true);

-- ---------- História EČV (verzia 38) ----------------------------------
-- Kto mal ktoré EČV a od kedy do kedy. platne_od = prvý deň s týmto EČV (prázdne = od začiatku evidencie),
-- platne_do = posledný deň (prázdne = platí dodnes). auta.ecv je vždy EČV z otvoreného záznamu.
-- Mení sa iba cez zmen_ecv, oprav_ecv, zrus_zmenu_ecv a nove_auto_s_ecv (Andrej 28.12.2026).
create table if not exists public.ecv_zmeny (
  id             bigint generated always as identity primary key,
  auto_id        bigint not null references public.auta(id) on delete cascade,
  datum          date not null,          -- prvý deň s novým EČV
  popis          text not null,
  pouzivatel_id  bigint references public.pouzivatelia(id),
  kedy           timestamptz not null default now(),
  zrusena_kedy   timestamptz
);
create table if not exists public.ecv_historia (
  id          bigint generated always as identity primary key,
  auto_id     bigint not null references public.auta(id) on delete cascade,
  ecv         text not null,
  platne_od   date,
  platne_do   date,
  zmena_id    bigint references public.ecv_zmeny(id) on delete set null,  -- zápis, ktorým EČV na aute začalo
  ukoncila_id bigint references public.ecv_zmeny(id) on delete set null,  -- zápis, ktorým EČV na aute skončilo
  constraint ecv_historia_datumy check (platne_od is null or platne_do is null or platne_do >= platne_od),
  -- PRAVIDLO: auto má v jeden deň iba jedno EČV a jedno EČV je v jeden deň iba na jednom aute.
  constraint ecv_historia_auto exclude using gist (auto_id with =, daterange(platne_od, platne_do, '[]') with &&),
  constraint ecv_historia_ecv exclude using gist (ecv with =, daterange(platne_od, platne_do, '[]') with &&)
);
create index if not exists ix_ecv_zmeny_auto on public.ecv_zmeny(auto_id);

create or replace function public._dnes() returns date language sql stable as $$
  select (now() at time zone 'Europe/Bratislava')::date;
$$;
create or replace function public._tvar_ecv(p text) returns text language sql immutable as $$
  select case when v ~ '^[A-Z0-9]{7}$' then substr(v, 1, 2) || ' ' || substr(v, 3) else nullif(v, '') end
    from (select upper(regexp_replace(coalesce(p, ''), '[\s-]', '', 'g')) as v) x;
$$;
-- EČV auta v daný deň
create or replace function public.ecv_k_dnu(p_auto_id bigint, p_den date) returns text
language sql stable set search_path = public as $$
  select h.ecv from public.ecv_historia h where h.auto_id = p_auto_id and daterange(h.platne_od, h.platne_do, '[]') @> p_den;
$$;
-- EČV auta za obdobie. Ak sa v ňom EČV menilo, vypíšu sa všetky v poradí: „BL 123AB / BL 456CD“.
create or replace function public.ecv_za_obdobie(p_auto_id bigint, p_od date, p_do date) returns text
language sql stable set search_path = public as $$
  select string_agg(x.ecv, ' / ' order by x.od nulls first)
    from (select h.ecv, min(coalesce(h.platne_od, '-infinity'::date)) as od from public.ecv_historia h
           where h.auto_id = p_auto_id and p_od is not null and daterange(h.platne_od, h.platne_do, '[]') && daterange(p_od, greatest(p_od, p_do), '[]')
           group by h.ecv) x;
$$;

-- Nové auto dostane záznam v histórii samo. Priama zmena stĺpca ecv mimo zmen_ecv sa berie ako oprava preklepu.
create or replace function public.trg_ecv_historia() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.ecv_zmena', true), '') = '1' then return new; end if;
  if tg_op = 'UPDATE' then
    if new.ecv is not distinct from old.ecv then return new; end if;
    if new.ecv is not null then
      update public.ecv_historia set ecv = new.ecv where auto_id = new.id and platne_do is null;
      if found then return new; end if;
    else
      delete from public.ecv_historia where auto_id = new.id and platne_do is null;
      return new;
    end if;
  end if;
  if new.ecv is not null then
    -- EČV, ktoré predtým malo iné auto, má nové auto až odo dňa po jeho uvoľnení
    insert into public.ecv_historia (auto_id, ecv, platne_od)
    values (new.id, new.ecv, (select max(x.d) + 1 from (
      select platne_do as d from public.ecv_historia where ecv = new.ecv
      union all select platne_do from public.ecv_historia where auto_id = new.id) x));
  end if;
  return new;
end $$;
drop trigger if exists trg_ecv_historia on public.auta;
create trigger trg_ecv_historia after insert or update on public.auta
  for each row execute function public.trg_ecv_historia();

-- Prvé naplnenie: aktuálne EČV všetkých áut a staršie zmeny, ktoré sú v histórii zmien (deň zmeny = deň zápisu).
do $$
declare
  a record; r record; v_od date; v_zaznamy jsonb; e jsonb; v_minule jsonb := '[]'::jsonb;
begin
  for a in select * from public.auta x where x.ecv is not null and not exists (select 1 from public.ecv_historia h where h.auto_id = x.id) loop
    v_od := null; v_zaznamy := '[]'::jsonb;
    for r in
      select d, (array_agg(pred order by kedy, id))[1] as pred, (array_agg(po order by kedy desc, id desc))[1] as po
        from (select h.id, h.kedy, (h.kedy at time zone 'Europe/Bratislava')::date as d,
                     public._tvar_ecv(h.zmeny -> 'ecv' ->> 'pred') as pred, public._tvar_ecv(h.zmeny -> 'ecv' ->> 'po') as po
                from public.historia h
               where h.tabulka = 'auta' and h.zaznam_id = a.id and h.akcia = 'zmena' and h.zmeny ? 'ecv') x
       where pred is distinct from po
       group by d order by d
    loop
      if r.pred is not distinct from r.po then continue; end if;
      if r.pred is not null then
        v_zaznamy := v_zaznamy || jsonb_build_object('auto_id', a.id, 'ecv', r.pred, 'od', v_od, 'do', r.d - 1);
      end if;
      v_od := r.d;
    end loop;
    begin
      insert into public.ecv_historia (auto_id, ecv, platne_od) values (a.id, a.ecv, v_od);
      v_minule := v_minule || v_zaznamy;
    exception when exclusion_violation then null; -- vyradené auto s rovnakým EČV ako auto v prevádzke
    end;
  end loop;
  for e in select * from jsonb_array_elements(v_minule) loop
    begin
      insert into public.ecv_historia (auto_id, ecv, platne_od, platne_do)
      values ((e ->> 'auto_id')::bigint, e ->> 'ecv', (e ->> 'od')::date, (e ->> 'do')::date);
    exception when exclusion_violation or check_violation then null; -- staré zápisy si odporujú, ostanú iba v histórii zmien
    end;
  end loop;
end $$;

-- EČV na zmluvách a prenájmoch (ecv_v_case) = EČV v posledný deň nájmu, pri bežiacich aktuálne.
create or replace function public._obnov_ecv_najmov(p_auto_id bigint, p_od date default null) returns void
language plpgsql set search_path = public as $$
declare v_d text := current_setting('app.dodatok', true); v_h text := current_setting('app.bez_historie', true);
begin
  perform set_config('app.dodatok', '1', true);
  perform set_config('app.bez_historie', '1', true);
  update public.zmluvy_vozidla u set ecv_v_case = public.ecv_k_dnu(u.auto_id, least(u.datum_do, public._dnes()))
   where u.auto_id = p_auto_id and (p_od is null or u.datum_do is null or u.datum_do >= p_od)
     and u.ecv_v_case is distinct from public.ecv_k_dnu(u.auto_id, least(u.datum_do, public._dnes()));
  update public.prenajmy p set ecv_v_case = public.ecv_k_dnu(p.auto_id, least(p.datum_do, public._dnes()))
   where p.auto_id = p_auto_id and p.stav <> 'zruseny' and (p_od is null or p.datum_do >= p_od)
     and p.ecv_v_case is distinct from public.ecv_k_dnu(p.auto_id, least(p.datum_do, public._dnes()));
  perform set_config('app.dodatok', coalesce(v_d, ''), true);
  perform set_config('app.bez_historie', coalesce(v_h, ''), true);
end $$;

-- Prepíše auta.ecv podľa otvorených záznamov (naraz pre všetky dotknuté autá, aby sa EČV dali aj vymeniť).
create or replace function public._nastav_ecv_aut(p_auta bigint[]) returns void
language plpgsql set search_path = public as $$
declare v_h text := current_setting('app.bez_historie', true);
begin
  perform set_config('app.ecv_zmena', '1', true);
  perform set_config('app.bez_historie', '1', true);
  update public.auta set ecv = null where id = any(p_auta) and ecv is not null;
  update public.auta a set ecv = h.ecv from public.ecv_historia h where a.id = any(p_auta) and h.auto_id = a.id and h.platne_do is null;
  perform set_config('app.bez_historie', coalesce(v_h, ''), true);
  perform set_config('app.ecv_zmena', '', true);
end $$;

-- Zmena EČV od dňa p_datum (prvý deň s novým EČV).
-- Ak má EČV teraz iné auto, p_povodne určí, čo dostane: 'nove' (p_povodne_ecv), 'vymena' (EČV tohto auta), 'bez' (zatiaľ nič).
create or replace function public._zmen_ecv(p_auto_id bigint, p_ecv text, p_datum date, p_povodne text, p_povodne_ecv text,
  p_poznamka text, p_uid bigint)
returns bigint language plpgsql set search_path = public as $$
declare
  a public.auta; b public.auta; k record;
  v_ecv text := public._tvar_ecv(p_ecv);
  v_ecv_b text;
  v_id bigint; v_popis text; v_dodatok text;
  fd text := 'DD.MM.YYYY';
begin
  perform pg_advisory_xact_lock(424244);
  select * into a from public.auta where id = p_auto_id for update;
  if not found then raise exception 'Auto neexistuje.'; end if;
  if coalesce(v_ecv, '') !~ '^[A-Z0-9]{2} [A-Z0-9]{5}$' then raise exception 'Nové EČV musí mať 8 znakov, tretí je medzera (napr. BL 123AB).'; end if;
  if v_ecv = a.ecv then raise exception 'Auto už má EČV %.', v_ecv; end if;
  if p_datum is null then raise exception 'Zadajte dátum, od ktorého má auto nové EČV.'; end if;
  if p_datum > public._dnes() then raise exception 'Dátum zmeny EČV nemôže byť v budúcnosti. Zmenu zapíšte v deň, keď sa EČV naozaj vymení.'; end if;

  select x.* into b from public.ecv_historia h join public.auta x on x.id = h.auto_id
   where h.ecv = v_ecv and h.platne_do is null and h.auto_id <> a.id for update of x;
  if found then
    if p_povodne = 'nove' then
      v_ecv_b := public._tvar_ecv(p_povodne_ecv);
      if coalesce(v_ecv_b, '') !~ '^[A-Z0-9]{2} [A-Z0-9]{5}$' then raise exception 'Zadajte nové EČV pre auto % % (8 znakov, tretí je medzera).', b.znacka, b.model; end if;
      if v_ecv_b = v_ecv then raise exception 'Pôvodné auto nemôže dostať to isté EČV, ktoré sa z neho presúva.'; end if;
    elsif p_povodne = 'vymena' then
      if a.ecv is null then raise exception 'Toto auto nemá EČV, ktoré by sa dalo vymeniť.'; end if;
      v_ecv_b := a.ecv;
    elsif p_povodne is distinct from 'bez' then
      raise exception 'EČV % má teraz auto % % (VIN %). Vyberte, čo bude s týmto autom.', v_ecv, b.znacka, b.model, b.vin;
    end if;
  end if;

  -- zmena musí byť neskôr ako začiatok doterajšieho EČV oboch áut
  for k in select h.ecv, h.platne_od, x.znacka, x.model from public.ecv_historia h join public.auta x on x.id = h.auto_id
            where h.auto_id in (a.id, b.id) and h.platne_do is null and h.platne_od >= p_datum loop
    raise exception 'Auto % % má EČV % až od %. Dátum zmeny musí byť neskorší. Ak bol predošlý zápis chybný, zrušte ho v histórii auta.',
      k.znacka, k.model, k.ecv, to_char(k.platne_od, fd);
  end loop;
  for k in select h.ecv, h.platne_do, x.znacka, x.model from public.ecv_historia h join public.auta x on x.id = h.auto_id
            where h.auto_id in (a.id, b.id) and h.platne_do >= p_datum loop
    raise exception 'Auto % % malo do % EČV %. Dátum zmeny musí byť neskorší.', k.znacka, k.model, to_char(k.platne_do, fd), k.ecv;
  end loop;
  -- nové EČV nesmie mať v tom čase iné auto
  for k in select h.ecv, h.platne_do, x.id, x.znacka, x.model, x.vin from public.ecv_historia h join public.auta x on x.id = h.auto_id
            where h.ecv in (v_ecv, v_ecv_b) and coalesce(h.platne_do, 'infinity'::date) >= p_datum
              and not (h.platne_do is null and x.id in (a.id, coalesce(b.id, 0))) loop
    if k.platne_do is null then
      raise exception 'EČV % má teraz auto % % (VIN %). Najprv zapíšte zmenu EČV tohto auta.', k.ecv, k.znacka, k.model, k.vin;
    end if;
    raise exception 'EČV % malo do % auto % % (VIN %). Zmena môže platiť najskôr od %.', k.ecv, to_char(k.platne_do, fd), k.znacka, k.model, k.vin, to_char(k.platne_do + 1, fd);
  end loop;

  v_dodatok := case when nullif(trim(coalesce(p_poznamka, '')), '') is not null then '. ' || trim(p_poznamka) else '' end;
  v_popis := format('EČV %s → %s od %s', coalesce(a.ecv, '—'), v_ecv, to_char(p_datum, fd))
    || case when b.id is null then ''
            when p_povodne = 'vymena' then format(' (vzájomná výmena s autom %s %s, VIN %s)', b.znacka, b.model, b.vin)
            else format(' (presunuté z auta %s %s, VIN %s)', b.znacka, b.model, b.vin) end || v_dodatok;
  insert into public.ecv_zmeny (auto_id, datum, popis, pouzivatel_id) values (a.id, p_datum, v_popis, p_uid) returning id into v_id;
  update public.ecv_historia set platne_do = p_datum - 1, ukoncila_id = v_id where auto_id in (a.id, b.id) and platne_do is null;
  insert into public.ecv_historia (auto_id, ecv, platne_od, zmena_id) values (a.id, v_ecv, p_datum, v_id);
  if v_ecv_b is not null then
    insert into public.ecv_historia (auto_id, ecv, platne_od, zmena_id) values (b.id, v_ecv_b, p_datum, v_id);
  end if;
  perform public._nastav_ecv_aut(array_remove(array[a.id, b.id], null));
  perform public._obnov_ecv_najmov(a.id, p_datum);
  perform public.zapis_historiu('auta', a.id, 'zmena EČV', v_popis);
  if b.id is not null then
    perform public._obnov_ecv_najmov(b.id, p_datum);
    perform public.zapis_historiu('auta', b.id, 'zmena EČV',
      format('EČV %s → %s od %s (EČV %s presunuté na auto %s %s, VIN %s)', v_ecv, coalesce(v_ecv_b, 'bez EČV'), to_char(p_datum, fd), v_ecv, a.znacka, a.model, a.vin) || v_dodatok);
  end if;
  return v_id;
end $$;

create or replace function public.zmen_ecv(p_auto_id bigint, p_ecv text, p_datum date, p_povodne text default null,
  p_povodne_ecv text default null, p_poznamka text default null)
returns bigint language plpgsql security definer set search_path = public as $$
begin
  return public._zmen_ecv(p_auto_id, p_ecv, p_datum, p_povodne, p_povodne_ecv, p_poznamka, public._overeny_pouzivatel());
end $$;

-- Nové auto, ktoré preberá EČV z iného auta.
create or replace function public.nove_auto_s_ecv(p_vin text, p_ecv text, p_znacka text, p_model text, p_datum date,
  p_povodne text, p_povodne_ecv text default null, p_poznamka text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_uid bigint := public._overeny_pouzivatel(); v_id bigint;
begin
  perform set_config('app.ecv_zmena', '1', true);
  insert into public.auta (vin, ecv, znacka, model) values (p_vin, null, p_znacka, p_model) returning id into v_id;
  perform set_config('app.ecv_zmena', '', true);
  perform public._zmen_ecv(v_id, p_ecv, p_datum, p_povodne, p_povodne_ecv, p_poznamka, v_uid);
  return v_id;
end $$;

-- Oprava preklepu: auto také EČV nikdy nemalo, opraví sa aktuálny záznam bez dátumu zmeny.
create or replace function public.oprav_ecv(p_auto_id bigint, p_ecv text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_ecv text := public._tvar_ecv(p_ecv);
  h public.ecv_historia; k record;
begin
  perform pg_advisory_xact_lock(424244);
  select * into h from public.ecv_historia where auto_id = p_auto_id and platne_do is null for update;
  if not found then raise exception 'Auto teraz nemá EČV. Zapíšte ho ako zmenu EČV s dátumom.'; end if;
  if coalesce(v_ecv, '') !~ '^[A-Z0-9]{2} [A-Z0-9]{5}$' then raise exception 'EČV musí mať 8 znakov, tretí je medzera (napr. BL 123AB).'; end if;
  if v_ecv = h.ecv then raise exception 'Auto už má EČV %.', v_ecv; end if;
  select x.znacka, x.model, x.vin into k from public.ecv_historia e join public.auta x on x.id = e.auto_id
   where e.ecv = v_ecv and daterange(e.platne_od, e.platne_do, '[]') && daterange(h.platne_od, null, '[]') limit 1;
  if found then
    raise exception 'EČV % má v tom čase v evidencii auto % % (VIN %). Ak sa tabuľky naozaj presunuli, zapíšte to ako zmenu EČV.', v_ecv, k.znacka, k.model, k.vin;
  end if;
  update public.ecv_historia set ecv = v_ecv where id = h.id;
  perform public._nastav_ecv_aut(array[p_auto_id]);
  perform public._obnov_ecv_najmov(p_auto_id, h.platne_od);
  perform public.zapis_historiu('auta', p_auto_id, 'zmena EČV', format('Oprava preklepu v EČV: %s → %s', h.ecv, v_ecv));
end $$;

-- Zruší posledný zápis zmeny EČV (zlý dátum, zlé auto…). Všetky autá, ktorých sa týkal, dostanú späť pôvodné EČV.
create or replace function public.zrus_zmenu_ecv(p_zmena_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  z public.ecv_zmeny; v_auta bigint[]; v_a bigint; k record;
begin
  perform pg_advisory_xact_lock(424244);
  select * into z from public.ecv_zmeny where id = p_zmena_id for update;
  if not found or z.zrusena_kedy is not null then raise exception 'Tento zápis zmeny EČV už neexistuje alebo bol zrušený.'; end if;
  select array_agg(distinct auto_id) into v_auta from public.ecv_historia where zmena_id = z.id or ukoncila_id = z.id;
  select x.znacka, x.model, h.ecv, h.platne_od into k from public.ecv_historia h join public.auta x on x.id = h.auto_id
   where h.zmena_id is distinct from z.id and h.platne_od >= z.datum
     and (h.auto_id = any(v_auta) or h.ecv in (select ecv from public.ecv_historia where ukoncila_id = z.id))
   order by h.platne_od desc limit 1;
  if found then
    raise exception 'Zápis nie je možné zrušiť, lebo po ňom nasledovala ďalšia zmena: % % má EČV % od %. Zrušte najprv tú.', k.znacka, k.model, k.ecv, to_char(k.platne_od, 'DD.MM.YYYY');
  end if;
  delete from public.ecv_historia where zmena_id = z.id;
  update public.ecv_historia set platne_do = null, ukoncila_id = null where ukoncila_id = z.id;
  update public.ecv_zmeny set zrusena_kedy = now() where id = z.id;
  perform public._nastav_ecv_aut(v_auta);
  foreach v_a in array v_auta loop
    perform public._obnov_ecv_najmov(v_a, z.datum);
    perform public.zapis_historiu('auta', v_a, 'zmena EČV', format('Zrušený zápis: %s. Auto má znova EČV %s', z.popis, coalesce((select ecv from public.auta where id = v_a), '—')));
  end loop;
end $$;

drop view if exists public.v_ecv_historia;
create view public.v_ecv_historia with (security_invoker = true) as
select h.*, a.znacka, a.model, a.vin, z.popis, z.kedy, pu.meno as zapisal,
       -- zápis, ktorý sa pri tomto aute dá zrušiť (iba posledný)
       case when h.platne_do is null then h.zmena_id
            when not exists (select 1 from public.ecv_historia n where n.auto_id = h.auto_id and n.platne_od > h.platne_do) then h.ukoncila_id end as posledna_zmena_id
  from public.ecv_historia h
  join public.auta a on a.id = h.auto_id
  left join public.ecv_zmeny z on z.id = h.zmena_id
  left join public.pouzivatelia pu on pu.id = z.pouzivatel_id;

-- ---------- Prenájmy --------------------------------------------------
-- Počet fakturovaných dní = vrátenie − prevzatie (v deň vrátenia môže auto
-- odísť ďalšiemu zákazníkovi). EČV sa k prenájmu ukladá tak, ako bolo v čase prenájmu.
create table if not exists public.prenajmy (
  id            bigint generated always as identity primary key,
  auto_id       bigint not null references public.auta(id),
  odberatel_id  bigint not null references public.odberatelia(id),
  ecv_v_case    text,
  datum_od      date not null,
  datum_do      date not null,
  denna_sadzba  numeric(10,2) not null check (denna_sadzba >= 0),
  poznamka      text,
  stav          text not null default 'rezervacia'
                check (stav in ('rezervacia','aktivny','ukonceny','zruseny')),
  vytvoril_id   bigint references public.pouzivatelia(id),
  vytvorene     timestamptz not null default now(),
  constraint prenajom_datumy check (datum_do > datum_od),
  -- PRAVIDLO 1: to isté auto nemôže byť prenajaté dvom zákazníkom naraz.
  constraint prenajom_bez_prekryvu exclude using gist (
    auto_id with =,
    daterange(datum_od, datum_do, '[)') with &&
  ) where (stav <> 'zruseny')
);

-- ---------- Faktúry ---------------------------------------------------
-- Faktúra si ukladá kópiu údajov odberateľa, dodávateľa a auta v čase vystavenia,
-- aby sa neskoršou zmenou v evidencii nezmenil vystavený doklad.
create table if not exists public.faktury (
  id                bigint generated always as identity primary key,
  cislo             text not null unique,
  rok               int not null,
  poradie           int not null,
  prenajom_id       bigint references public.prenajmy(id),
  odberatel_id      bigint not null references public.odberatelia(id),
  datum_vystavenia  date not null,
  datum_dodania     date not null,
  datum_splatnosti  date not null,
  zaklad            numeric(12,2) not null,
  dph_sadzba        numeric(5,2) not null,
  dph               numeric(12,2) not null,
  spolu             numeric(12,2) not null,
  odberatel_udaje   jsonb not null,
  dodavatel_udaje   jsonb not null,
  efaktura          boolean not null default false,
  -- Úhrady a splatnosti sa sledujú iba v POHODE. Splatnosť sa len posiela v XML.
  stav              text not null default 'vystavena' check (stav in ('vystavena','stornovana')),
  vystavil_id       bigint references public.pouzivatelia(id),
  vystavene_kedy    timestamptz not null default now(),
  pohoda_export_id  bigint,
  unique (rok, poradie)
);

-- Exporty do POHODY: každá stiahnutá dávka XML sa uloží, aby sa dala stiahnuť znova v rovnakom znení
-- a aby sa žiadna faktúra neexportovala dvakrát.
create table if not exists public.pohoda_exporty (
  id             bigint generated always as identity primary key,
  davka          text not null unique,
  nazov_suboru   text not null,
  kedy           timestamptz not null default now(),
  pouzivatel_id  bigint references public.pouzivatelia(id),
  pocet          int not null,
  suma           numeric(12,2) not null,
  xml            text not null
);
-- doplnenie stĺpca pri prechode z verzie 2
alter table public.faktury add column if not exists pohoda_export_id bigint;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'faktury_pohoda_export_fk') then
    alter table public.faktury add constraint faktury_pohoda_export_fk foreign key (pohoda_export_id) references public.pohoda_exporty(id);
  end if;
end $$;

create table if not exists public.polozky_faktury (
  id               bigint generated always as identity primary key,
  faktura_id       bigint not null references public.faktury(id),
  popis            text not null,
  mnozstvo         numeric(10,2) not null,
  jednotka         text not null,
  cena_jednotkova  numeric(12,2) not null,
  zaklad           numeric(12,2) not null,
  dph              numeric(12,2) not null,
  spolu            numeric(12,2) not null
);

-- PRAVIDLO (ochrana pred dvojitou fakturáciou): k jednému prenájmu iba jedna platná faktúra.
create unique index if not exists faktura_jedna_na_prenajom
  on public.faktury(prenajom_id) where (stav <> 'stornovana');

create index if not exists ix_prenajmy_odberatel on public.prenajmy(odberatel_id);
create index if not exists ix_faktury_odberatel on public.faktury(odberatel_id);
create index if not exists ix_polozky_faktura on public.polozky_faktury(faktura_id);

-- História zmien pre hlavné tabuľky
drop trigger if exists trg_historia on public.odberatelia;
create trigger trg_historia after insert or update or delete on public.odberatelia for each row execute function public.trg_historia();
drop trigger if exists trg_historia on public.auta;
create trigger trg_historia after insert or update or delete on public.auta for each row execute function public.trg_historia();
-- Predĺženie už vyfakturovaného prenájmu sa zapíše ako nadväzujúci prenájom (verzia 9).
alter table public.prenajmy add column if not exists predlzenie_z bigint references public.prenajmy(id);
drop trigger if exists trg_historia on public.prenajmy;
create trigger trg_historia after insert or update or delete on public.prenajmy for each row execute function public.trg_historia();
drop trigger if exists trg_historia on public.nastavenia;

-- =====================================================================
-- ZMLUVY – dlhodobý nájom s mesačnou fakturáciou (verzia 4)
-- Zmluva patrí jednému odberateľovi a má jedno alebo viac áut (úsekov).
-- Úsek = konkrétne auto na zmluve od – do za mesačnú cenu. Zmeny sa robia
-- iba dodatkami: predĺženie, skoršie vrátenie, výmena vozidla, zmena ceny.
-- =====================================================================
create table if not exists public.zmluvy (
  id            bigint generated always as identity primary key,
  cislo         text not null unique,
  odberatel_id  bigint not null references public.odberatelia(id),
  datum_od      date not null,
  datum_do      date,            -- prázdne = zmluva na dobu neurčitú
  -- vopred = začiatkom mesiaca za aktuálny mesiac, pozadu = za uplynulý mesiac
  fakturacia    text not null default 'vopred' check (fakturacia in ('vopred','pozadu')),
  poznamka      text,
  vytvoril_id   bigint references public.pouzivatelia(id),
  vytvorene     timestamptz not null default now(),
  constraint zmluva_datumy check (datum_do is null or datum_do >= datum_od)
);

create table if not exists public.dodatky (
  id            bigint generated always as identity primary key,
  zmluva_id     bigint not null references public.zmluvy(id),
  poradie       int not null,
  typ           text not null check (typ in ('predlzenie','skorsie_vratenie','vymena_vozidla','zmena_ceny')),
  ucinnost      date not null,
  popis         text not null,
  vytvoril_id   bigint references public.pouzivatelia(id),
  vytvorene     timestamptz not null default now(),
  unique (zmluva_id, poradie)
);

create table if not exists public.zmluvy_vozidla (
  id                bigint generated always as identity primary key,
  zmluva_id         bigint not null references public.zmluvy(id),
  auto_id           bigint not null references public.auta(id),
  ecv_v_case        text,
  datum_od          date not null,          -- prvý deň nájmu auta
  datum_do          date,                   -- posledný deň nájmu (deň vrátenia), prázdne = neurčito
  mesacna_cena      numeric(10,2) not null check (mesacna_cena >= 0),
  dodatok_id        bigint references public.dodatky(id),  -- dodatok, ktorým úsek vznikol
  zmena_dodatok_id  bigint references public.dodatky(id),  -- posledný dodatok, ktorý úsek zmenil
  constraint usek_datumy check (datum_do is null or datum_do >= datum_od),
  -- PRAVIDLO: to isté auto nemôže byť naraz na dvoch zmluvách.
  constraint usek_bez_prekryvu exclude using gist (
    auto_id with =,
    daterange(datum_od, datum_do, '[]') with &&
  )
);
create index if not exists ix_useky_zmluva on public.zmluvy_vozidla(zmluva_id);
-- Číslo dodatku je jedinečné iba medzi dodatkami; vrátenie vozidla (protokol) číslo dodatku nemá (verzia 22).
alter table public.dodatky drop constraint if exists dodatky_zmluva_id_poradie_key;
create unique index if not exists dodatky_poradie_unikatne on public.dodatky(zmluva_id, poradie) where typ <> 'skorsie_vratenie';
create index if not exists ix_zmluvy_odberatel on public.zmluvy(odberatel_id);

-- Podpis zmluvy: označí účtovník po kontrole priloženého PDF (verzia 5)
alter table public.zmluvy add column if not exists podpisana boolean not null default false;
alter table public.zmluvy add column if not exists podpisana_kedy timestamptz;
alter table public.zmluvy add column if not exists podpisana_oznacil_id bigint references public.pouzivatelia(id);

-- Naskenované / podpísané zmluvy a dodatky ako PDF (uložené v databáze, base64, najviac 10 MB)
create table if not exists public.zmluvy_prilohy (
  id             bigint generated always as identity primary key,
  zmluva_id      bigint not null references public.zmluvy(id),
  nazov_suboru   text not null,
  velkost        int not null,
  obsah          text not null,
  nahral_id      bigint references public.pouzivatelia(id),
  nahrane        timestamptz not null default now()
);
create index if not exists ix_prilohy_zmluva on public.zmluvy_prilohy(zmluva_id);
-- Verzia 18: fakturačné obdobie zmluvy. kalendarny = kalendárne mesiace (prvý a posledný mesiac pomerne),
-- od_zaciatku = mesačné obdobia od dňa začiatku zmluvy (napr. 12.11.–11.12.), každé za celú mesačnú sumu
-- bez ohľadu na počet dní (Andrej 17.12.2026).
alter table public.zmluvy add column if not exists obdobie text not null default 'kalendarny';
alter table public.zmluvy drop constraint if exists zmluvy_obdobie_check;
alter table public.zmluvy add constraint zmluvy_obdobie_check check (obdobie in ('kalendarny', 'od_zaciatku'));
-- Verzia 19: PDF sú v úložisku Supabase Storage (bucket zmluvy-pdf, cesta v stĺpci ulozisko).
-- Stĺpec obsah ostáva pre staršie PDF, kým ich server po štarte nepresunie (a ako záloha, keď úložisko nie je dostupné).
alter table public.zmluvy_prilohy add column if not exists ulozisko text;
alter table public.zmluvy_prilohy alter column obsah drop not null;
alter table public.zmluvy_prilohy drop constraint if exists prilohy_obsah_alebo_ulozisko;
alter table public.zmluvy_prilohy add constraint prilohy_obsah_alebo_ulozisko check (obsah is not null or ulozisko is not null);
-- Verzia 16: PDF dodatku (dodatok_id) a podpis dodatku. Chýbajúci podpis fakturáciu neblokuje, dávka iba upozorní.
alter table public.zmluvy_prilohy add column if not exists dodatok_id bigint references public.dodatky(id);
alter table public.dodatky add column if not exists podpisany boolean not null default false;
alter table public.dodatky add column if not exists podpisany_kedy timestamptz;
alter table public.dodatky add column if not exists podpisany_oznacil_id bigint references public.pouzivatelia(id);

-- Verzia 34 (Andrej 21.12.2026): krátkodobé prenájmy sú tiež zmluvy. Krátkodobá zmluva má známy koniec
-- a cenu za deň alebo dohodnutú sumu za celé obdobie. Fakturuje sa naraz za celé obdobie auta (nie po mesiacoch).
alter table public.zmluvy add column if not exists typ_zmluvy text not null default 'dlhodoba';
alter table public.zmluvy drop constraint if exists zmluvy_typ_check;
alter table public.zmluvy add constraint zmluvy_typ_check check (typ_zmluvy in ('dlhodoba', 'kratkodoba', 'nahradne') and (typ_zmluvy = 'dlhodoba' or datum_do is not null));
alter table public.zmluvy_vozidla add column if not exists cena_typ text not null default 'mesacna';
alter table public.zmluvy_vozidla add column if not exists denna_cena numeric(10,2);
alter table public.zmluvy_vozidla add column if not exists suma_spolu numeric(12,2);
alter table public.zmluvy_vozidla drop constraint if exists useky_cena_check;
alter table public.zmluvy_vozidla add constraint useky_cena_check check (
  (cena_typ = 'mesacna') or (cena_typ = 'denna' and denna_cena >= 0) or (cena_typ = 'spolu' and suma_spolu >= 0) or (cena_typ = 'kalendar'));

-- Verzia 37 (Andrej 28.12.2026): náhradné vozidlá pre pobočky. Namiesto zmluvy majú splátkový kalendár (PDF),
-- uložený ako zmluva typu 'nahradne' s jedným autom. Sumy a dátumy určuje kalendár, nie výpočet z mesačnej ceny.
--   mesiac      = prvý deň mesiaca dodania (v ktorej fakturačnej dávke sa splátka vystaví)
--   fakturovat  = false pri splátkach, ktoré boli pri nahratí kalendára už minulé (nikdy sa nefakturujú spätne)
create table if not exists public.splatky (
  id               bigint generated always as identity primary key,
  zmluva_id        bigint not null references public.zmluvy(id),
  usek_id          bigint not null references public.zmluvy_vozidla(id),
  poradie          int not null check (poradie > 0),
  mesiac           date not null,
  datum_dodania    date not null,
  datum_splatnosti date not null,
  obdobie_od       date not null,
  obdobie_do       date not null,
  zaklad           numeric(12,2) not null check (zaklad > 0),
  dph_sadzba       numeric(5,2) not null check (dph_sadzba >= 0),
  dph              numeric(12,2),   -- DPH a suma s DPH tak, ako sú vytlačené v PDF (faktúra si ich počíta sama)
  spolu            numeric(12,2),
  fakturovat       boolean not null,
  constraint splatky_obdobie check (obdobie_do >= obdobie_od),
  constraint splatky_mesiac check (mesiac = date_trunc('month', datum_dodania::timestamp)::date),
  -- PRAVIDLO: samostatná faktúra za každú splátku sa vystavuje až od 1.1.2027, staršie pokrýva pôvodný kalendár.
  constraint splatky_od_2027 check (not fakturovat or datum_dodania >= date '2027-01-01'),
  unique (zmluva_id, poradie),
  unique (usek_id, mesiac)
);

-- Verzia 39 (Andrej 28.12.2026): predaj vozidla. predane_dna = posledný deň, keď auto patrilo Autoleasu
-- (prázdne = auto je v evidencii). Po tomto dni sa nedá prenajať ani fakturovať. Stĺpec mení iba funkcia predaj_vozidla.
alter table public.auta add column if not exists predane_dna date;
-- Auto na zmluve, ktorého nájom sa mal začať až po predaji: nikdy sa neodovzdalo, nárok na nájom je 0.
alter table public.zmluvy_vozidla add column if not exists neodovzdane boolean not null default false;
create table if not exists public.predaje (
  id             bigint generated always as identity primary key,
  auto_id        bigint not null references public.auta(id),
  datum          date not null,
  poznamka       text,
  zapisal_id     bigint references public.pouzivatelia(id),
  zapisane       timestamptz not null default now(),
  -- pôvodný stav nájmov, ktoré predaj ukončil (aby sa dal omylom zapísaný predaj zrušiť)
  ukoncene       jsonb not null default '[]'::jsonb,
  zrusene        timestamptz,
  zrusil_id      bigint references public.pouzivatelia(id)
);
create unique index if not exists predaje_jeden_platny on public.predaje(auto_id) where zrusene is null;
-- ---------- Režim DPH (verzia 10) -------------------------------------
-- standard      = slovenská DPH (vždy pri slovenskom odberateľovi a pri krátkodobom nájme do 30 dní,
--                 lebo ten sa zdaňuje tam, kde sa auto odovzdá – § 16 ods. 2 zákona o DPH)
-- prenesenie_eu = dlhodobý nájom (viac ako 30 dní) firme registrovanej pre DPH v inom štáte EÚ:
--                 miesto dodania je u odberateľa (§ 15 ods. 1), faktúra bez DPH s textom
--                 „prenesenie daňovej povinnosti“ (§ 74 ods. 1 písm. m), uvádza sa v súhrnnom výkaze
-- mimo_eu       = dlhodobý nájom firme mimo EÚ: miesto dodania mimo SR (§ 15 ods. 1), bez DPH
-- Dlhodobý nájom zahraničnej FYZICKEJ osobe sa zdaňuje v jej štáte (§ 16 ods. 2) – aplikácia ho nepodporuje.
alter table public.zmluvy   add column if not exists rezim_dph text not null default 'standard';
-- Splatnosť podľa zmluvy / prenájmu (verzia 15). Prázdne = predvolená z Nastavení (14 dní).
alter table public.zmluvy   add column if not exists splatnost_dni int;
alter table public.prenajmy add column if not exists splatnost_dni int;
alter table public.zmluvy   drop constraint if exists zmluvy_splatnost_check;
alter table public.zmluvy   add constraint zmluvy_splatnost_check check (splatnost_dni is null or splatnost_dni between 0 and 365);
alter table public.prenajmy drop constraint if exists prenajmy_splatnost_check;
alter table public.prenajmy add constraint prenajmy_splatnost_check check (splatnost_dni is null or splatnost_dni between 0 and 365);
alter table public.prenajmy add column if not exists rezim_dph text not null default 'standard';
alter table public.zmluvy   drop constraint if exists zmluvy_rezim_dph_check;
alter table public.zmluvy   add constraint zmluvy_rezim_dph_check check (rezim_dph in ('standard','prenesenie_eu','mimo_eu'));
alter table public.prenajmy drop constraint if exists prenajmy_rezim_dph_check;
alter table public.prenajmy add constraint prenajmy_rezim_dph_check check (rezim_dph in ('standard','prenesenie_eu','mimo_eu'));
-- IČ DPH zahraničnej firmy overené vo VIES (kedy)
alter table public.odberatelia add column if not exists ic_dph_overene timestamptz;
-- Verzia 16: odberateľ, ktorému sa e-faktúra nesmie vyhotoviť alebo ju treba preveriť (§ 85o ods. 2 zákona o DPH).
-- Ručné označenie (napr. plnenie súvisí s utajovanou skutočnosťou). SIS, Vojenské spravodajstvo a MO SR sa rozpoznajú podľa názvu/IČO.
alter table public.odberatelia add column if not exists efaktura_preverit boolean not null default false;
-- true = e-faktúra sa neposiela (SIS, Vojenské spravodajstvo); rovnaké pravidlo je v public/efaktura-zakaz.js.
-- MO SR a ručne označení odberatelia sa iba upozornia na preverenie (p_ico, p_preverit sa tu nepoužívajú).
create or replace function public.efaktura_zakaz(p_nazov text, p_ico text, p_preverit boolean)
returns boolean language sql immutable set search_path = public as $$
  select translate(lower(coalesce(p_nazov, '')), 'áäčďéíĺľňóôŕšťúýž', 'aacdeillnoorstuyz') ~ '(informacna\s+sluzba|vojenske\s+spravodajstvo)'
$$;
alter table public.faktury  add column if not exists rezim_dph text not null default 'standard';
-- Krátkodobý prenájom: cena za deň (den) alebo celková dohodnutá suma (spolu), vždy bez DPH (verzia 11).
-- Pri celkovej sume sa denná sadzba dopočíta len pre informáciu (suma / dni).
-- Kontrola faktúry v náhľade pred exportom do POHODY (verzia 11): kto a kedy
alter table public.faktury add column if not exists skontrolovana_kedy timestamptz;
alter table public.faktury add column if not exists skontroloval_id bigint references public.pouzivatelia(id);
alter table public.prenajmy add column if not exists cena_typ text not null default 'den';
alter table public.prenajmy add column if not exists suma_spolu numeric(12,2);
alter table public.prenajmy drop constraint if exists prenajmy_cena_typ_check;
alter table public.prenajmy add constraint prenajmy_cena_typ_check check (cena_typ in ('den','spolu') and (cena_typ = 'den' or suma_spolu > 0));
-- Zahraničná firma nemá slovenské IČO ani DIČ.
alter table public.odberatelia drop constraint if exists odberatel_firma;
alter table public.odberatelia add constraint odberatel_firma check (typ <> 'firma' or ico is not null or krajina <> 'SK');

create or replace function public._krajina_eu(k text) returns boolean language sql immutable as $$
  select k = any (array['AT','BE','BG','CY','CZ','DE','DK','EE','GR','ES','FI','FR','HR','HU','IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK'])
$$;

-- PRAVIDLÁ režimu DPH. p_dni = dĺžka nájmu v dňoch (null = na dobu neurčitú).
create or replace function public._over_rezim_dph(p_rezim text, p_odberatel_id bigint, p_dni int)
returns void language plpgsql stable set search_path = public as $$
declare
  o public.odberatelia;
  v_pred text;
begin
  if coalesce(p_rezim, 'standard') = 'standard' then return; end if;
  select * into o from public.odberatelia where id = p_odberatel_id;
  if o.typ <> 'firma' then
    raise exception 'Bez DPH sa dá fakturovať iba firme (podnikateľovi). Fyzickej osobe sa fakturuje so slovenskou DPH; dlhodobý nájom zahraničnej fyzickej osobe treba riešiť s účtovníčkou.';
  end if;
  if o.krajina = 'SK' then
    raise exception 'Slovenskému odberateľovi sa nájom auta fakturuje vždy so slovenskou DPH.';
  end if;
  if p_dni is not null and p_dni <= 30 then
    raise exception 'Krátkodobý nájom (najviac 30 dní) sa zdaňuje tam, kde sa auto odovzdá, teda na Slovensku s DPH, aj keď je klient zo zahraničia (§ 16 ods. 2 zákona o DPH). Bez DPH sa dá fakturovať až nájom dlhší ako 30 dní.';
  end if;
  if p_rezim = 'prenesenie_eu' then
    if not public._krajina_eu(o.krajina) then
      raise exception 'Odberateľ nie je z krajiny EÚ (%). Zvoľte „Firma mimo EÚ“.', o.krajina;
    end if;
    v_pred := case o.krajina when 'GR' then 'EL' else o.krajina end;
    if o.ic_dph is null or left(o.ic_dph, 2) <> v_pred then
      raise exception 'Prenesenie daňovej povinnosti vyžaduje platné IČ DPH odberateľa z jeho krajiny (začína %). Doplňte a overte ho v karte odberateľa.', v_pred;
    end if;
  elsif p_rezim = 'mimo_eu' then
    if public._krajina_eu(o.krajina) then
      raise exception 'Odberateľ je z krajiny EÚ (%). Zvoľte „Prenesenie daňovej povinnosti (EÚ)“.', o.krajina;
    end if;
  end if;
end $$;

-- Dĺžka krátkodobého prenájmu vrátane predchádzajúcich predĺžení (nadväzujúce prenájmy)
create or replace function public._dni_prenajmu_spolu(p_id bigint) returns int
language sql stable set search_path = public as $$
  with recursive r as (
    select id, predlzenie_z, datum_do - datum_od as dni from public.prenajmy where id = p_id
    union all
    select p.id, p.predlzenie_z, p.datum_do - p.datum_od from public.prenajmy p join r on p.id = r.predlzenie_z
  ) select sum(dni)::int from r
$$;

-- Fakturačné dávky (hromadné vystavenie faktúr a dobropisov zo zmlúv)
create table if not exists public.fakturacne_davky (
  id                bigint generated always as identity primary key,
  mesiac            date not null,
  kedy              timestamptz not null default now(),
  pouzivatel_id     bigint references public.pouzivatelia(id),
  pocet_faktur      int not null default 0,
  pocet_dobropisov  int not null default 0,
  suma              numeric(12,2) not null default 0
);

-- Faktúry a dobropisy zo zmlúv (doplnenie stĺpcov pri prechode z verzie 3)
alter table public.faktury alter column prenajom_id drop not null;
alter table public.faktury add column if not exists typ text not null default 'faktura';
alter table public.faktury add column if not exists zmluva_id bigint references public.zmluvy(id);
alter table public.faktury add column if not exists obdobie date;
alter table public.faktury add column if not exists povodna_faktura_id bigint references public.faktury(id);
alter table public.faktury add column if not exists davka_id bigint references public.fakturacne_davky(id);
alter table public.faktury drop constraint if exists faktura_typ;
alter table public.faktury add constraint faktura_typ check (typ in ('faktura','dobropis'));
alter table public.faktury drop constraint if exists faktura_zdroj;
alter table public.faktury add constraint faktura_zdroj check ((prenajom_id is null) <> (zmluva_id is null));
-- PRAVIDLO: faktúra z krátkodobého prenájmu sa vystavuje až po vrátení auta. Faktúru zo zmluvy
-- fakturovanej vopred je možné vystaviť pred koncom mesiaca (dodanie = posledný deň obdobia, § 19 ods. 3).
alter table public.faktury drop constraint if exists faktura_dodanie_pred_vystavenim;
alter table public.faktury add constraint faktura_dodanie_pred_vystavenim
  check (prenajom_id is null or datum_dodania <= datum_vystavenia);

alter table public.polozky_faktury add column if not exists usek_id bigint references public.zmluvy_vozidla(id);
alter table public.polozky_faktury add column if not exists mesiac date;
alter table public.polozky_faktury add column if not exists obdobie_od date;
alter table public.polozky_faktury add column if not exists obdobie_do date;
create index if not exists ix_polozky_usek on public.polozky_faktury(usek_id, mesiac);
create index if not exists ix_faktury_zmluva on public.faktury(zmluva_id);

drop trigger if exists trg_historia on public.zmluvy;
create trigger trg_historia after update of cislo, poznamka, odberatel_id, fakturacia, obdobie, splatnost_dni on public.zmluvy for each row execute function public.trg_historia();

-- =====================================================================
-- PRAVIDLÁ (triggery) – zrozumiteľné chybové hlásenia po slovensky
-- =====================================================================

create or replace function public.kontrola_prenajmu() returns trigger
language plpgsql set search_path = public as $$
declare
  v_auto public.auta;
  v_konflikt record;
begin
  select * into v_auto from public.auta where id = new.auto_id;
  if not found then
    raise exception 'Vybrané auto neexistuje.';
  end if;

  if new.datum_do <= new.datum_od then
    raise exception 'Dátum vrátenia musí byť neskôr ako dátum prevzatia.';
  end if;

  -- Dohodnutá celková suma: denná sadzba sa dopočíta iba informatívne.
  if new.cena_typ = 'spolu' then
    if new.suma_spolu is null or new.suma_spolu <= 0 then raise exception 'Zadajte dohodnutú celkovú sumu prenájmu.'; end if;
    new.denna_sadzba := round(new.suma_spolu / (new.datum_do - new.datum_od), 2);
  else
    new.suma_spolu := null;
    if new.denna_sadzba is null or new.denna_sadzba <= 0 then raise exception 'Zadajte dennú sadzbu prenájmu.'; end if;
  end if;

  if tg_op = 'INSERT' then
    new.vytvoril_id := coalesce(new.vytvoril_id, public.aktualny_pouzivatel_id());
  end if;
  -- EČV platné v posledný deň prenájmu (pri bežiacom dnešné), nie to, ktoré má auto v čase zápisu
  if tg_op = 'INSERT' or (old.auto_id, old.datum_do) is distinct from (new.auto_id, new.datum_do) then
    new.ecv_v_case := public.ecv_k_dnu(new.auto_id, least(new.datum_do, public._dnes()));
  end if;

  -- PRAVIDLO 2: auto v servise alebo vyradené sa nedá prenajať.
  if new.stav in ('rezervacia','aktivny')
     and (tg_op = 'INSERT' or old.auto_id is distinct from new.auto_id)
     and v_auto.stav <> 'aktivne' then
    raise exception 'Auto % (VIN %) je momentálne v stave „%“ a nedá sa prenajať.',
      coalesce(v_auto.ecv, 'bez EČV'), v_auto.vin, case v_auto.stav when 'servis' then 'v servise' else 'vyradené' end;
  end if;

  -- PRAVIDLO 1 (zrozumiteľná verzia): kontrola prekrytia termínov.
  if new.stav <> 'zruseny' then
    select p.id, p.datum_od, p.datum_do, o.nazov into v_konflikt
      from public.prenajmy p join public.odberatelia o on o.id = p.odberatel_id
     where p.auto_id = new.auto_id
       and p.stav <> 'zruseny'
       and p.id is distinct from new.id
       and daterange(p.datum_od, p.datum_do, '[)') && daterange(new.datum_od, new.datum_do, '[)')
     limit 1;
    if found then
      raise exception 'Auto % je v tomto termíne už prenajaté (% – %, %).',
        coalesce(v_auto.ecv, v_auto.vin), to_char(v_konflikt.datum_od, 'DD.MM.YYYY'),
        to_char(v_konflikt.datum_do, 'DD.MM.YYYY'), v_konflikt.nazov;
    end if;
  end if;

  -- PRAVIDLO: auto nesmie byť v tom čase na zmluve (dlhodobý nájom).
  if new.stav <> 'zruseny' then
    select z.cislo, o.nazov into v_konflikt
      from public.zmluvy_vozidla u join public.zmluvy z on z.id = u.zmluva_id join public.odberatelia o on o.id = z.odberatel_id
     where u.auto_id = new.auto_id
       -- Odovzdanie v ten istý deň (verzia 16, účtovníčka): deň vrátenia platí pôvodný zákazník, nový až od ďalšieho dňa.
       -- Krátkodobý prenájom platí dni (prevzatie, vrátenie], zmluva dni [od, do].
       and daterange(u.datum_od, u.datum_do, '[]') && daterange(new.datum_od, new.datum_do, '(]')
     limit 1;
    if found then
      raise exception 'Auto % je v tomto termíne na zmluve % (%).', coalesce(v_auto.ecv, v_auto.vin), v_konflikt.cislo, v_konflikt.nazov;
    end if;
  end if;

  -- PRAVIDLO: vyfakturovaný prenájom sa už nedá meniť (opravuje sa dobropisom).
  if tg_op = 'UPDATE' and exists (
       select 1 from public.faktury f where f.prenajom_id = new.id and f.stav = 'vystavena')
     and (new.datum_od, new.datum_do, new.denna_sadzba, new.auto_id, new.odberatel_id, new.stav = 'zruseny', new.rezim_dph, new.cena_typ, new.suma_spolu)
         is distinct from (old.datum_od, old.datum_do, old.denna_sadzba, old.auto_id, old.odberatel_id, old.stav = 'zruseny', old.rezim_dph, old.cena_typ, old.suma_spolu) then
    raise exception 'Prenájom je už vyfakturovaný a nedá sa meniť. Opravu urobte dobropisom v POHODE.';
  end if;

  -- PRAVIDLO: režim DPH (bez DPH iba zahraničnej firme pri nájme dlhšom ako 30 dní).
  if new.stav <> 'zruseny' and new.rezim_dph <> 'standard'
     and (tg_op = 'INSERT' or (new.rezim_dph, new.odberatel_id, new.datum_od) is distinct from (old.rezim_dph, old.odberatel_id, old.datum_od)
          or (new.datum_do > old.datum_do)) then
    perform public._over_rezim_dph(new.rezim_dph, new.odberatel_id,
      (new.datum_do - new.datum_od) + coalesce(public._dni_prenajmu_spolu(new.predlzenie_z), 0));
  end if;

  return new;
end $$;

drop trigger if exists trg_kontrola_prenajmu on public.prenajmy;
create trigger trg_kontrola_prenajmu before insert or update on public.prenajmy
  for each row execute function public.kontrola_prenajmu();

-- PRAVIDLO: vystavená faktúra sa nedá prepísať, zmazať ani zneplatniť, opravuje sa dobropisom.
create or replace function public.ochrana_faktury() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('app.bez_historie', true) = '1' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    raise exception 'Faktúru nie je možné zmazať. Chyba sa opravuje dobropisom.';
  end if;
  -- Dátum dodania sa dá zmeniť iba funkciou zmen_datum_dodania (tá si zapne app.zmena_dodania a stráži pravidlá).
  if (to_jsonb(new) - 'stav' - 'pohoda_export_id' - 'skontrolovana_kedy' - 'skontroloval_id' - 'nahradena_fakturou_id'
        - case when current_setting('app.zmena_dodania', true) = '1' then 'datum_dodania' else '' end)
     is distinct from (to_jsonb(old) - 'stav' - 'pohoda_export_id' - 'skontrolovana_kedy' - 'skontroloval_id' - 'nahradena_fakturou_id'
        - case when current_setting('app.zmena_dodania', true) = '1' then 'datum_dodania' else '' end) then
    raise exception 'Vystavenú faktúru nie je možné upravovať.';
  end if;
  if old.pohoda_export_id is not null and new.pohoda_export_id is distinct from old.pohoda_export_id then
    raise exception 'Faktúra % už bola exportovaná do POHODY.', old.cislo;
  end if;
  if (old.stav = 'stornovana') is distinct from (new.stav = 'stornovana') then
    raise exception 'Stav vystavenej faktúry nie je možné zmeniť. Chyba sa opravuje dobropisom.';
  end if;
  if old.stav = 'nahradena' and (new.stav <> 'nahradena' or new.nahradena_fakturou_id is distinct from old.nahradena_fakturou_id) then
    raise exception 'Nahradenú faktúru nie je možné obnoviť.';
  end if;
  if new.stav = 'nahradena' and old.stav <> 'nahradena' and (old.pohoda_export_id is not null or new.nahradena_fakturou_id is null) then
    raise exception 'Nahradiť je možné iba faktúru, ktorá ešte nebola exportovaná do POHODY.';
  end if;
  return new;
end $$;

drop trigger if exists trg_ochrana_faktury on public.faktury;
create trigger trg_ochrana_faktury before update or delete on public.faktury
  for each row execute function public.ochrana_faktury();

create or replace function public.ochrana_polozky() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('app.bez_historie', true) = '1' then return coalesce(new, old); end if;
  raise exception 'Položky vystavenej faktúry nie je možné meniť ani mazať.';
end $$;
drop trigger if exists trg_ochrana_polozky on public.polozky_faktury;
create trigger trg_ochrana_polozky before update or delete on public.polozky_faktury
  for each row execute function public.ochrana_polozky();

-- PRAVIDLO: odberateľa ani auto s prenájmami nemožno zmazať.
create or replace function public.ochrana_odberatela() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.prenajmy where odberatel_id = old.id)
     or exists (select 1 from public.zmluvy where odberatel_id = old.id) then
    raise exception 'Odberateľ % má prenájmy alebo zmluvy, preto ho nemožno zmazať.', old.nazov;
  end if;
  return old;
end $$;
drop trigger if exists trg_ochrana_odberatela on public.odberatelia;
create trigger trg_ochrana_odberatela before delete on public.odberatelia
  for each row execute function public.ochrana_odberatela();

create or replace function public.ochrana_auta() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.prenajmy where auto_id = old.id)
     or exists (select 1 from public.zmluvy_vozidla where auto_id = old.id) then
    raise exception 'Auto % má prenájmy alebo zmluvy, preto ho nemožno zmazať. Môžete ho označiť ako vyradené.', old.vin;
  end if;
  return old;
end $$;
drop trigger if exists trg_ochrana_auta on public.auta;
create trigger trg_ochrana_auta before delete on public.auta
  for each row execute function public.ochrana_auta();

-- ---------- Pravidlá pre zmluvy ---------------------------------------
-- Úseky (autá na zmluve) a dodatky sa menia iba cez funkcie vytvor_zmluvu, pridaj_dodatok
-- a zmaz_zmluvu. Tie si na čas zmeny zapnú príznak app.dodatok.
create or replace function public._zmena_zmluvy_povolena() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.dodatok', true), '') = '1'
      or coalesce(current_setting('app.bez_historie', true), '') = '1';
$$;

create or replace function public.ochrana_useku() returns trigger
language plpgsql set search_path = public as $$
begin
  if public._zmena_zmluvy_povolena() then return coalesce(new, old); end if;
  raise exception 'Autá na zmluve sa menia iba dodatkom (predĺženie, skoršie vrátenie, výmena vozidla, zmena ceny).';
end $$;
drop trigger if exists trg_ochrana_useku on public.zmluvy_vozidla;
create trigger trg_ochrana_useku before insert or update or delete on public.zmluvy_vozidla
  for each row execute function public.ochrana_useku();

create or replace function public.ochrana_dodatku() returns trigger
language plpgsql set search_path = public as $$
begin
  if public._zmena_zmluvy_povolena() then return coalesce(new, old); end if;
  raise exception 'Dodatok k zmluve nie je možné upravovať ani mazať.';
end $$;
drop trigger if exists trg_ochrana_dodatku on public.dodatky;
create trigger trg_ochrana_dodatku before insert or update or delete on public.dodatky
  for each row execute function public.ochrana_dodatku();

create or replace function public.ochrana_zmluvy() returns trigger
language plpgsql set search_path = public as $$
begin
  if public._zmena_zmluvy_povolena() then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    raise exception 'Zmluvu je možné zmazať iba tlačidlom Zmazať (a iba ak k nej nie sú faktúry).';
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Zmluva sa zakladá formulárom Nová zmluva.';
  end if;
  if (new.datum_od, new.datum_do) is distinct from (old.datum_od, old.datum_do) then
    raise exception 'Termín zmluvy sa mení iba dodatkom (predĺženie alebo skoršie vrátenie).';
  end if;
  if (new.podpisana, new.podpisana_kedy, new.podpisana_oznacil_id) is distinct from (old.podpisana, old.podpisana_kedy, old.podpisana_oznacil_id) then
    raise exception 'Podpis zmluvy sa označuje zaškrtnutím v detaile zmluvy.';
  end if;
  if (new.odberatel_id, new.fakturacia, new.obdobie) is distinct from (old.odberatel_id, old.fakturacia, old.obdobie)
     and exists (select 1 from public.faktury where zmluva_id = old.id) then
    raise exception 'Zmluva už má faktúry, odberateľa, spôsob fakturácie ani fakturačné obdobie nie je možné zmeniť.';
  end if;
  if new.rezim_dph is distinct from old.rezim_dph then
    if exists (select 1 from public.faktury where zmluva_id = old.id and stav <> 'stornovana') then
      raise exception 'Zmluva už má faktúry, režim DPH nie je možné zmeniť.';
    end if;
    perform public._over_rezim_dph(new.rezim_dph, new.odberatel_id,
      case when new.datum_do is null then null else new.datum_do - new.datum_od + 1 end);
  end if;
  return new;
end $$;
drop trigger if exists trg_ochrana_zmluvy on public.zmluvy;
create trigger trg_ochrana_zmluvy before insert or update or delete on public.zmluvy
  for each row execute function public.ochrana_zmluvy();

create or replace function public.ochrana_splatky() returns trigger
language plpgsql set search_path = public as $$
begin
  if public._zmena_zmluvy_povolena() then return coalesce(new, old); end if;
  raise exception 'Splátky z kalendára nie je možné upravovať. Ak je v nich chyba, kalendár zmažte a nahrajte znova.';
end $$;
drop trigger if exists trg_ochrana_splatky on public.splatky;
create trigger trg_ochrana_splatky before insert or update or delete on public.splatky
  for each row execute function public.ochrana_splatky();

-- Kontrola auta na zmluve: auto musí byť v prevádzke a v danom čase voľné
-- (nesmie byť na inej zmluve ani krátkodobo prenajaté).
create or replace function public.kontrola_useku() returns trigger
language plpgsql set search_path = public as $$
declare
  v_auto public.auta;
  v_z public.zmluvy;
  v_k record;
begin
  select * into v_auto from public.auta where id = new.auto_id;
  if not found then raise exception 'Vybrané auto neexistuje.'; end if;
  select * into v_z from public.zmluvy where id = new.zmluva_id;
  if new.datum_do is not null and new.datum_do < new.datum_od then
    raise exception 'Posledný deň nájmu auta nemôže byť pred prvým dňom.';
  end if;
  if new.datum_od < v_z.datum_od then
    raise exception 'Auto nemôže byť na zmluve skôr, ako zmluva začína (%).', to_char(v_z.datum_od, 'DD.MM.YYYY');
  end if;
  -- EČV platné v posledný deň nájmu (pri bežiacom dnešné), nie to, ktoré má auto v čase zápisu
  if tg_op = 'INSERT' or (old.auto_id, old.datum_do) is distinct from (new.auto_id, new.datum_do) then
    new.ecv_v_case := public.ecv_k_dnu(new.auto_id, least(new.datum_do, public._dnes()));
  end if;
  if tg_op = 'INSERT' or old.auto_id is distinct from new.auto_id then
    if v_auto.stav <> 'aktivne' then
      raise exception 'Auto % (VIN %) je v stave „%“ a nedá sa dať na zmluvu.',
        coalesce(v_auto.ecv, 'bez EČV'), v_auto.vin, case v_auto.stav when 'servis' then 'v servise' else 'vyradené' end;
    end if;
  end if;

  select x.datum_od, x.datum_do, z.cislo, o.nazov into v_k
    from public.zmluvy_vozidla x join public.zmluvy z on z.id = x.zmluva_id join public.odberatelia o on o.id = z.odberatel_id
   where x.auto_id = new.auto_id and x.id is distinct from new.id
     and daterange(x.datum_od, x.datum_do, '[]') && daterange(new.datum_od, new.datum_do, '[]')
   limit 1;
  if found then
    raise exception 'Auto % je v tomto termíne už na zmluve % (%, od % %).',
      coalesce(v_auto.ecv, v_auto.vin), v_k.cislo, v_k.nazov, to_char(v_k.datum_od, 'DD.MM.YYYY'),
      coalesce('do ' || to_char(v_k.datum_do, 'DD.MM.YYYY'), 'na dobu neurčitú');
  end if;

  select p.datum_od, p.datum_do, o.nazov into v_k
    from public.prenajmy p join public.odberatelia o on o.id = p.odberatel_id
   where p.auto_id = new.auto_id and p.stav <> 'zruseny'
     -- krátkodobý prenájom platí dni (prevzatie, vrátenie]: zmluva môže začať až deň po vrátení auta
     and daterange(p.datum_od, p.datum_do, '(]') && daterange(new.datum_od, new.datum_do, '[]')
   limit 1;
  if found then
    raise exception 'Auto % je v tomto termíne krátkodobo prenajaté (% – %, %).',
      coalesce(v_auto.ecv, v_auto.vin), to_char(v_k.datum_od, 'DD.MM.YYYY'), to_char(v_k.datum_do, 'DD.MM.YYYY'), v_k.nazov;
  end if;
  return new;
end $$;
drop trigger if exists trg_kontrola_useku on public.zmluvy_vozidla;
create trigger trg_kontrola_useku before insert or update on public.zmluvy_vozidla
  for each row execute function public.kontrola_useku();

-- PRAVIDLO (verzia 39): po dni predaja už auto nesmie byť na zmluve ani v krátkodobom prenájme.
create or replace function public.kontrola_predaja() returns trigger
language plpgsql set search_path = public as $$
declare
  v_a public.auta;
begin
  if tg_op = 'UPDATE' and new.auto_id = old.auto_id and new.datum_do is not distinct from old.datum_do then return new; end if;
  select * into v_a from public.auta where id = new.auto_id;
  if v_a.predane_dna is null or new.datum_do <= v_a.predane_dna then return new; end if;
  raise exception 'Auto % % (VIN %) bolo predané %, po tomto dni ho nie je možné prenajať.',
    v_a.znacka, v_a.model, v_a.vin, to_char(v_a.predane_dna, 'DD.MM.YYYY');
end $$;
drop trigger if exists trg_kontrola_predaja on public.zmluvy_vozidla;
create trigger trg_kontrola_predaja before insert or update on public.zmluvy_vozidla
  for each row when (not new.neodovzdane) execute function public.kontrola_predaja();
drop trigger if exists trg_kontrola_predaja on public.prenajmy;
create trigger trg_kontrola_predaja before insert or update on public.prenajmy
  for each row when (new.stav <> 'zruseny') execute function public.kontrola_predaja();

-- =====================================================================
-- FAKTURÁCIA
-- =====================================================================

-- Vnútorná funkcia (aplikácia ju nevolá priamo): vystaví faktúru k zadanému dátumu.
-- Používa ju iba príprava ukážkových dát, aby vznikla história faktúr do minulosti.
-- Ďalšie číslo faktúry v číselnom rade POHODY (verzia 15): VF + rok (2 číslice) + 6 číslic, napr. VF26001734.
-- Volajúci musí držať zámok pg_advisory_xact_lock(424242, rok).
-- PRAVIDLO (Andrej 17.12.2026): ak je dodanie staršie ako lehota (15 dní), dátum dodania sa posunie
-- na (deň vystavenia − lehota), ale iba v rámci toho istého kalendárneho mesiaca (kvôli DPH sa hranica
-- mesiaca nesmie prekročiť). Ak by posun prešiel do ďalšieho mesiaca, vráti null = položka je zmeškaná.
create or replace function public.posun_dodania(p_dodanie date, p_den date, p_lehota int default 15)
returns date language sql immutable as $$
  select case when p_dodanie is null then null
              when p_den - p_dodanie <= p_lehota then p_dodanie
              when p_den - p_lehota <= (date_trunc('month', p_dodanie::timestamp) + interval '1 month - 1 day')::date then p_den - p_lehota
              else null end;
$$;
-- Posledný deň, keď sa ešte dá vystaviť faktúra s dodaním v danom mesiaci (koniec mesiaca dodania + lehota).
create or replace function public.fakturovat_najneskor(p_dodanie date, p_lehota int default 15)
returns date language sql immutable as $$
  select ((date_trunc('month', p_dodanie::timestamp) + interval '1 month - 1 day')::date + p_lehota);
$$;

create or replace function public._dalsie_cislo_faktury(p_rok int, out cislo text, out poradie int)
language plpgsql set search_path = public as $$
declare v_n jsonb;
begin
  select jsonb_object_agg(kluc, hodnota) into v_n from public.nastavenia where kluc in ('cislo_prefix', 'cislo_od', 'cislo_od_rok');
  select coalesce(max(f.poradie), 0) + 1 into poradie from public.faktury f where f.rok = p_rok;
  if p_rok::text = coalesce(v_n ->> 'cislo_od_rok', '') and coalesce(v_n ->> 'cislo_od', '') ~ '^\d+$' then
    poradie := greatest(poradie, (v_n ->> 'cislo_od')::int);
  end if;
  cislo := coalesce(nullif(trim(v_n ->> 'cislo_prefix'), ''), 'VF') || lpad((p_rok % 100)::text, 2, '0') || lpad(poradie::text, 6, '0');
  if exists (select 1 from public.faktury f where f.cislo = _dalsie_cislo_faktury.cislo) then
    raise exception 'Číslo faktúry % je už obsadené. Skontrolujte číselný rad v Nastaveniach.', cislo;
  end if;
end $$;
revoke all on function public._dalsie_cislo_faktury(int) from public, anon, authenticated;

create or replace function public._vystav_fakturu(p_prenajom_id bigint, p_datum date, p_pouzivatel_id bigint)
returns bigint language plpgsql set search_path = public as $$
declare
  v_p public.prenajmy;
  v_auto public.auta;
  v_o public.odberatelia;
  v_n jsonb;
  v_dph_sadzba numeric;
  v_splatnost int;
  v_lehota int;
  v_dodanie date;
  v_rok int := extract(year from p_datum)::int;
  v_poradie int;
  v_dni int;
  v_zaklad numeric(12,2);
  v_dph numeric(12,2);
  v_id bigint;
  v_cislo text;
begin
  select * into v_p from public.prenajmy where id = p_prenajom_id for update;
  if not found then raise exception 'Prenájom neexistuje.'; end if;
  if v_p.stav = 'zruseny' then raise exception 'Zrušený prenájom nie je možné fakturovať.'; end if;

  -- PRAVIDLO (dvojitá fakturácia): k prenájmu nesmie existovať platná faktúra.
  if exists (select 1 from public.faktury where prenajom_id = p_prenajom_id and stav = 'vystavena') then
    raise exception 'K tomuto prenájmu už existuje faktúra %. Dvojitá fakturácia nie je povolená.',
      (select cislo from public.faktury where prenajom_id = p_prenajom_id and stav = 'vystavena');
  end if;

  -- PRAVIDLO: faktúra sa vystavuje až po vrátení auta (dátum dodania = deň vrátenia).
  if v_p.datum_do > p_datum then
    raise exception 'Prenájom ešte neskončil (auto sa vracia %). Faktúru nie je možné vystaviť pred dátumom dodania.',
      to_char(v_p.datum_do, 'DD.MM.YYYY');
  end if;
  -- PRAVIDLO: fakturuje sa až vrátené auto, aby sa nevyfakturoval plánovaný termín,
  -- keď si zákazník auto nechal dlhšie (verzia 9, predpoklad).
  if v_p.stav <> 'ukonceny' then
    raise exception 'Auto ešte nie je zapísané ako vrátené. Najprv kliknite „Vrátenie auta“ (so skutočným dňom vrátenia), alebo prenájom predĺžte.';
  end if;

  select jsonb_object_agg(kluc, hodnota) into v_n from public.nastavenia;
  v_dph_sadzba := (v_n ->> 'dph_sadzba')::numeric;
  v_splatnost  := coalesce(v_p.splatnost_dni, (v_n ->> 'splatnost_dni')::int);
  v_lehota     := coalesce((v_n ->> 'lehota_fakturacie_dni')::int, 15);

  -- PRAVIDLO (§ 73 zákona o DPH): faktúru treba vyhotoviť najneskôr do 15 dní od dodania. Staršie dodanie sa
  -- posunie v rámci toho istého mesiaca (najviac na deň vystavenia − 15), hranica mesiaca sa prekročiť nesmie.
  v_dodanie := public.posun_dodania(v_p.datum_do, p_datum, v_lehota);
  if v_dodanie is null then
    raise exception 'Lehota na vystavenie faktúry uplynula. Dodanie bolo %, faktúru bolo treba vystaviť najneskôr % (dátum dodania je možné posunúť najviac do konca mesiaca dodania + % dní, § 73 zákona o DPH).',
      to_char(v_p.datum_do, 'DD.MM.YYYY'), to_char(public.fakturovat_najneskor(v_p.datum_do, v_lehota), 'DD.MM.YYYY'), v_lehota;
  end if;

  select * into v_auto from public.auta where id = v_p.auto_id;
  select * into v_o from public.odberatelia where id = v_p.odberatel_id;

  -- poradové číslo v rámci roka (zámok zabráni dvom rovnakým číslam naraz)
  perform pg_advisory_xact_lock(424242, v_rok);
  select c.cislo, c.poradie into v_cislo, v_poradie from public._dalsie_cislo_faktury(v_rok) c;

  -- režim DPH: kontrola znova pri vystavení (mohlo sa zmeniť vrátenie alebo údaje odberateľa)
  if v_p.rezim_dph <> 'standard' then
    begin
      perform public._over_rezim_dph(v_p.rezim_dph, v_p.odberatel_id, public._dni_prenajmu_spolu(v_p.id));
    exception when raise_exception then
      raise exception '% Upravte režim DPH prenájmu (Upraviť).', sqlerrm;
    end;
    v_dph_sadzba := 0;
  end if;

  v_dni    := v_p.datum_do - v_p.datum_od;
  v_zaklad := case when v_p.cena_typ = 'spolu' then v_p.suma_spolu else round(v_dni * v_p.denna_sadzba, 2) end;
  v_dph    := round(v_zaklad * v_dph_sadzba / 100, 2);

  insert into public.faktury (cislo, rok, poradie, prenajom_id, odberatel_id, datum_vystavenia,
       datum_dodania, datum_splatnosti, zaklad, dph_sadzba, dph, spolu,
       odberatel_udaje, dodavatel_udaje, efaktura, vystavil_id, vystavene_kedy, rezim_dph)
  values (v_cislo, v_rok, v_poradie, v_p.id, v_p.odberatel_id,
       p_datum, v_dodanie, p_datum + v_splatnost, v_zaklad, v_dph_sadzba, v_dph, v_zaklad + v_dph,
       to_jsonb(v_o) - 'vytvorene' - 'efaktura_overene' - 'zdroj_udajov',
       (select jsonb_object_agg(kluc, hodnota) from public.nastavenia where kluc like 'dodavatel_%'),
       (v_o.typ = 'firma' and v_o.efaktura = 'prijima' and v_o.peppol_id is not null
        and not public.efaktura_zakaz(v_o.nazov, v_o.ico, v_o.efaktura_preverit)),
       p_pouzivatel_id,
       case when p_datum = current_date then now() else p_datum + time '10:00' end, v_p.rezim_dph)
  returning id into v_id;

  insert into public.polozky_faktury (faktura_id, popis, mnozstvo, jednotka, cena_jednotkova, zaklad, dph, spolu)
  values (v_id,
          -- jednotné poradie textu položky: model, EČV, VIN, obdobie
          format('Prenájom vozidla %s %s, EČV %s, VIN %s, obdobie %s – %s',
                 v_auto.znacka, v_auto.model, coalesce(public.ecv_za_obdobie(v_auto.id, v_p.datum_od, v_p.datum_do), v_p.ecv_v_case, '—'), v_auto.vin,
                 to_char(v_p.datum_od, 'DD.MM.YYYY'), to_char(v_p.datum_do, 'DD.MM.YYYY'))
            || case when v_p.cena_typ = 'spolu' then format(' (%s, dohodnutá suma)', public._dni_text(v_dni)) else '' end,
          case when v_p.cena_typ = 'spolu' then 1 else v_dni end,
          case when v_p.cena_typ = 'spolu' then 'ks' else 'deň' end,
          case when v_p.cena_typ = 'spolu' then v_p.suma_spolu else v_p.denna_sadzba end,
          v_zaklad, v_dph, v_zaklad + v_dph);

  if v_p.stav <> 'ukonceny' then
    update public.prenajmy set stav = 'ukonceny' where id = v_p.id;
  end if;

  perform public.zapis_historiu('faktury', v_id, 'vystavenie',
    format('Vystavená faktúra %s na %s € (prenájom #%s, %s)%s', v_cislo, replace((v_zaklad + v_dph)::text, '.', ','), v_p.id, v_o.nazov,
      case when v_dodanie <> v_p.datum_do then format('. Dátum dodania posunutý z %s na %s (lehota 15 dní, v rámci mesiaca)', to_char(v_p.datum_do, 'DD.MM.YYYY'), to_char(v_dodanie, 'DD.MM.YYYY')) else '' end));
  return v_id;
end $$;

-- Funkcia, ktorú volá aplikácia. PRAVIDLO: dátum vystavenia je vždy dnešný deň
-- (e-faktúra sa musí odoslať v deň vystavenia), používateľ ho nemôže zmeniť.
create or replace function public.vystav_fakturu(p_prenajom_id bigint)
returns bigint language plpgsql
security definer -- faktúry sa dajú vytvoriť iba cez túto funkciu, nie priamym zápisom
set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto faktúru vystavuje (vľavo dole „Pracuje“).';
  end if;
  return public._vystav_fakturu(p_prenajom_id, current_date, v_uid);
end $$;

-- Úhrady sa v aplikácii nesledujú (zostávajú v POHODE).
drop function if exists public.uhrad_fakturu(bigint);

-- ---------- Vrátenie a predĺženie krátkodobého prenájmu (verzia 9) ----------
-- Nadväzujúci prenájom za dni navyše (keď je pôvodný už vyfakturovaný).
-- 1 deň, 2–4 dni, 5 dní
create or replace function public._dni_text(n integer) returns text language sql immutable as $$
  select n || case when n = 1 then ' deň' when n between 2 and 4 then ' dni' else ' dní' end
$$;

drop function if exists public._nadvazujuci_prenajom(public.prenajmy, date, text, bigint, text);
-- p_suma = cena za dni navyše pri prenájme za dohodnutú sumu (inak rovnaká denná sadzba)
create or replace function public._nadvazujuci_prenajom(v_p public.prenajmy, p_do date, p_stav text, p_uid bigint, p_dovod text, p_suma numeric default null)
returns bigint language plpgsql set search_path = public as $$
declare v_id bigint;
begin
  insert into public.prenajmy (auto_id, odberatel_id, datum_od, datum_do, denna_sadzba, cena_typ, suma_spolu, rezim_dph, poznamka, stav, vytvoril_id, predlzenie_z)
  values (v_p.auto_id, v_p.odberatel_id, v_p.datum_do, p_do, v_p.denna_sadzba,
          case when p_suma is not null then 'spolu' else 'den' end, p_suma, v_p.rezim_dph,
          format('Predĺženie prenájmu #%s (%s)', v_p.id, p_dovod), p_stav, p_uid, v_p.id)
  returning id into v_id;
  return v_id;
end $$;

drop function if exists public.vrat_auto(bigint, date);
-- p_cena_navyse: pri prenájme za dohodnutú sumu cena za dni po plánovanom vrátení (povinná pri neskoršom vrátení)
create or replace function public.vrat_auto(p_prenajom_id bigint, p_datum date, p_cena_navyse numeric default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_p public.prenajmy;
  v_fa text;
  v_novy bigint;
  v_popis text;
  fd text := 'DD.MM.YYYY';
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  select * into v_p from public.prenajmy where id = p_prenajom_id for update;
  if not found then raise exception 'Prenájom neexistuje.'; end if;
  if v_p.stav not in ('rezervacia', 'aktivny') then raise exception 'Vrátiť je možné iba prenájom, ktorý prebieha.'; end if;
  if p_datum is null or p_datum <= v_p.datum_od then
    raise exception 'Deň vrátenia musí byť neskôr ako deň prevzatia (%).', to_char(v_p.datum_od, fd);
  end if;
  if p_datum > current_date then raise exception 'Deň vrátenia nemôže byť v budúcnosti. Ak si zákazník auto nechá dlhšie, použite „Predĺžiť“.'; end if;
  if v_p.cena_typ = 'spolu' and p_datum > v_p.datum_do and (p_cena_navyse is null or p_cena_navyse < 0) then
    raise exception 'Prenájom je za dohodnutú sumu. Zadajte cenu za % navyše (bez DPH).', public._dni_text(p_datum - v_p.datum_do);
  end if;
  select cislo into v_fa from public.faktury where prenajom_id = v_p.id and stav = 'vystavena';

  v_popis := format('Auto vrátené %s (plánovaný návrat %s)', to_char(p_datum, fd), to_char(v_p.datum_do, fd))
          || case when p_datum > v_p.datum_do then ', o ' || public._dni_text(p_datum - v_p.datum_do) || ' neskôr'
                  when p_datum < v_p.datum_do then ', o ' || public._dni_text(v_p.datum_do - p_datum) || ' skôr' else '' end;
  perform set_config('app.bez_historie', '1', true);
  if v_p.cena_typ = 'spolu' and p_datum > v_p.datum_do then
    v_popis := v_popis || format(', za dni navyše %s € bez DPH', replace(p_cena_navyse::text, '.', ','));
  elsif v_p.cena_typ = 'spolu' and p_datum < v_p.datum_do then
    v_popis := v_popis || ', dohodnutá suma sa nemení';
  end if;
  if v_fa is null then
    update public.prenajmy set datum_do = p_datum, stav = 'ukonceny',
           suma_spolu = case when cena_typ = 'spolu' and p_datum > v_p.datum_do then suma_spolu + p_cena_navyse else suma_spolu end
     where id = v_p.id;
  elsif p_datum = v_p.datum_do then
    update public.prenajmy set stav = 'ukonceny' where id = v_p.id;
  elsif p_datum > v_p.datum_do then
    update public.prenajmy set stav = 'ukonceny' where id = v_p.id;
    v_novy := public._nadvazujuci_prenajom(v_p, p_datum, 'ukonceny', v_uid, 'auto vrátené neskôr',
                case when v_p.cena_typ = 'spolu' then p_cena_navyse end);
    v_popis := v_popis || format('. Prenájom bol už vyfakturovaný (%s), dni navyše sú v novom prenájme #%s.', v_fa, v_novy);
  else
    perform set_config('app.bez_historie', '', true);
    raise exception 'Prenájom je už vyfakturovaný (faktúra %) do %. Rozdiel za skoršie vrátenie riešte dobropisom v POHODE.', v_fa, to_char(v_p.datum_do, fd);
  end if;
  perform set_config('app.bez_historie', '', true);
  perform public.zapis_historiu('prenajmy', v_p.id, 'vrátenie', v_popis);
  return coalesce(v_novy, v_p.id);
end $$;

drop function if exists public.predlz_prenajom(bigint, date, text);
create or replace function public.predlz_prenajom(p_prenajom_id bigint, p_datum date, p_poznamka text default null, p_cena_navyse numeric default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_p public.prenajmy;
  v_fa text;
  v_novy bigint;
  v_popis text;
  fd text := 'DD.MM.YYYY';
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  select * into v_p from public.prenajmy where id = p_prenajom_id for update;
  if not found then raise exception 'Prenájom neexistuje.'; end if;
  if v_p.stav not in ('rezervacia', 'aktivny') then
    raise exception 'Predĺžiť je možné iba prenájom, ktorý ešte prebieha. Ak zákazník auto po vrátení potrebuje znova, založte nový prenájom.';
  end if;
  if p_datum is null or p_datum <= v_p.datum_do then
    raise exception 'Nový deň vrátenia musí byť neskôr ako doterajší (%).', to_char(v_p.datum_do, fd);
  end if;
  if v_p.cena_typ = 'spolu' and (p_cena_navyse is null or p_cena_navyse < 0) then
    raise exception 'Prenájom je za dohodnutú sumu. Zadajte cenu za % navyše (bez DPH).', public._dni_text(p_datum - v_p.datum_do);
  end if;
  select cislo into v_fa from public.faktury where prenajom_id = v_p.id and stav = 'vystavena';
  v_popis := format('Predĺženie prenájmu do %s (pôvodne do %s, +%s)', to_char(p_datum, fd), to_char(v_p.datum_do, fd), public._dni_text(p_datum - v_p.datum_do))
          || case when v_p.cena_typ = 'spolu' then format(', za dni navyše %s € bez DPH', replace(p_cena_navyse::text, '.', ',')) else '' end
          || coalesce('. ' || nullif(trim(p_poznamka), ''), '');
  perform set_config('app.bez_historie', '1', true);
  if v_fa is null then
    -- kontrola prenájmu (trigger) overí, či auto v novom termíne nie je rezervované alebo na zmluve
    update public.prenajmy set datum_do = p_datum,
           suma_spolu = case when cena_typ = 'spolu' then suma_spolu + p_cena_navyse else suma_spolu end
     where id = v_p.id;
  else
    v_novy := public._nadvazujuci_prenajom(v_p, p_datum, v_p.stav, v_uid, 'predĺženie',
                case when v_p.cena_typ = 'spolu' then p_cena_navyse end);
    v_popis := v_popis || format('. Pôvodný prenájom je už vyfakturovaný (%s), predĺženie je nový prenájom #%s.', v_fa, v_novy);
  end if;
  perform set_config('app.bez_historie', '', true);
  perform public.zapis_historiu('prenajmy', v_p.id, 'predĺženie', v_popis);
  return coalesce(v_novy, v_p.id);
end $$;

-- Faktúry sa nestornujú (Andrej 17.12.2026): funkcia storna bola odstránená. Staré stornované faktúry ostávajú v tabuľke (číslo je obsadené),
-- ale aplikácia ich nikde neukazuje: v_faktury, v_historia a hladaj_historiu ich vynechávajú (Andrej 28.12.2026).
drop function if exists public.stornuj_fakturu(bigint, text);
drop function if exists public.stornuj_fakturu(bigint);

-- PRAVIDLO: pred exportom do POHODY musí účtovník faktúru skontrolovať v náhľade a označiť (zapíše sa kto a kedy).
create or replace function public.oznac_kontrolu(p_faktura_id bigint, p_skontrolovana boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_f public.faktury;
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  select * into v_f from public.faktury where id = p_faktura_id for update;
  if not found then raise exception 'Faktúra neexistuje.'; end if;
  if v_f.stav = 'stornovana' then raise exception 'Faktúra neexistuje.'; end if;
  if v_f.stav = 'nahradena' then
    raise exception 'Faktúra % bola nahradená faktúrou % (nebola včas odoslaná do POHODY).', v_f.cislo, (select cislo from public.faktury where id = v_f.nahradena_fakturou_id);
  end if;
  if v_f.pohoda_export_id is not null then raise exception 'Faktúra % už bola exportovaná do POHODY.', v_f.cislo; end if;
  if p_skontrolovana and v_f.datum_dodania < current_date - 15 then
    raise exception 'Faktúra % má dátum dodania %, to je viac ako 15 dní pred dneškom (§ 73 zákona o DPH). Do POHODY ju už nie je možné poslať.%', v_f.cislo, to_char(v_f.datum_dodania, 'DD.MM.YYYY'),
      case when v_f.zmluva_id is not null then ' Jej suma sa pripočíta k najbližšej faktúre zmluvy vo fakturačnej dávke.' else '' end;
  end if;
  if p_skontrolovana and v_f.skontrolovana_kedy is not null then return; end if;
  if not p_skontrolovana and v_f.skontrolovana_kedy is null then return; end if;
  update public.faktury
     set skontrolovana_kedy = case when p_skontrolovana then now() end,
         skontroloval_id    = case when p_skontrolovana then v_uid end
   where id = p_faktura_id;
  perform public.zapis_historiu('faktury', p_faktura_id, 'kontrola',
    format('%s %s %s', case when v_f.typ = 'dobropis' then 'Dobropis' else 'Faktúra' end, v_f.cislo,
           case when p_skontrolovana then 'skontrolovaná v náhľade, pripravená na export do POHODY' else '– kontrola zrušená' end));
end $$;

-- Ručná zmena dátumu dodania (Andrej 21.12.2026). Účtovníčka ju môže upraviť pred exportom
-- do POHODY, ale platia rovnaké pravidlá ako pri automatickom posune:
--  * faktúra ešte nie je v POHODE a nie je nahradená,
--  * nový dátum ostáva v tom istom kalendárnom mesiaci (hranica mesiaca je kľúčová pre DPH),
--  * najviac 15 dní pred vystavením aj pred dneškom (§ 73 zákona o DPH, inak ju nepustí export),
--  * pri krátkodobom prenájme z archívu nie po dni vystavenia.
-- Zmena zruší kontrolu faktúry (treba ju skontrolovať znova) a zapíše sa do histórie.
create or replace function public.zmen_datum_dodania(p_faktura_id bigint, p_datum date, p_dovod text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_f public.faktury;
  v_lehota int := coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15);
  v_min date;
  v_druh text;
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  if p_datum is null then raise exception 'Zadajte nový dátum dodania.'; end if;
  select * into v_f from public.faktury where id = p_faktura_id for update;
  if not found then raise exception 'Faktúra neexistuje.'; end if;
  v_druh := case when v_f.typ = 'dobropis' then 'Dobropis' else 'Faktúra' end;
  if v_f.stav = 'nahradena' then raise exception '% % bola nahradená inou faktúrou, dátum už nie je možné meniť.', v_druh, v_f.cislo; end if;
  if v_f.stav <> 'vystavena' then raise exception '% % nie je platná.', v_druh, v_f.cislo; end if;
  if v_f.pohoda_export_id is not null then
    raise exception '% % už bola exportovaná do POHODY. Dátum dodania sa dá zmeniť iba v POHODE.', v_druh, v_f.cislo;
  end if;
  if p_datum = v_f.datum_dodania then return; end if;
  if date_trunc('month', p_datum) <> date_trunc('month', v_f.datum_dodania) then
    raise exception 'Dátum dodania je možné posunúť iba v rámci toho istého mesiaca (%). Prechod do iného mesiaca mení obdobie DPH, preto nie je povolený.',
      to_char(v_f.datum_dodania, 'MM/YYYY');
  end if;
  v_min := greatest(v_f.datum_vystavenia, current_date) - v_lehota;
  if p_datum < v_min then
    raise exception 'Dátum dodania môže byť najskôr % (najviac % dní pred vystavením a pred dneškom, § 73 zákona o DPH).',
      to_char(v_min, 'DD.MM.YYYY'), v_lehota;
  end if;
  if v_f.prenajom_id is not null and p_datum > v_f.datum_vystavenia then
    raise exception 'Pri prenájme nemôže byť dátum dodania po dni vystavenia (%).', to_char(v_f.datum_vystavenia, 'DD.MM.YYYY');
  end if;
  perform set_config('app.zmena_dodania', '1', true);
  update public.faktury set datum_dodania = p_datum, skontrolovana_kedy = null, skontroloval_id = null where id = p_faktura_id;
  perform set_config('app.zmena_dodania', '0', true);
  perform public.zapis_historiu('faktury', p_faktura_id, 'zmena dodania',
    format('%s %s: dátum dodania zmenený ručne %s → %s%s%s', v_druh, v_f.cislo,
           to_char(v_f.datum_dodania, 'DD.MM.YYYY'), to_char(p_datum, 'DD.MM.YYYY'),
           case when nullif(trim(p_dovod), '') is not null then '. Dôvod: ' || trim(p_dovod) else '' end,
           case when v_f.skontrolovana_kedy is not null then '. Kontrola zrušená, treba skontrolovať znova.' else '' end),
    jsonb_build_object('datum_dodania', jsonb_build_object('pred', v_f.datum_dodania, 'po', p_datum)));
end $$;

-- Zaznamená stiahnutie dávky XML pre POHODU a označí faktúry ako exportované.
create or replace function public.zaznamenaj_pohoda_export(p_davka text, p_nazov text, p_xml text, p_faktury bigint[])
returns bigint language plpgsql
security definer
set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_id bigint;
  v_zle text;
begin
  if coalesce(array_length(p_faktury, 1), 0) = 0 then raise exception 'Vyberte aspoň jednu faktúru.'; end if;
  select string_agg(cislo, ', ') into v_zle from public.faktury
   where id = any(p_faktury) and (pohoda_export_id is not null or stav <> 'vystavena');
  if v_zle is not null then
    raise exception 'Faktúry % už boli exportované alebo nahradené. Dvojitý export nie je povolený.', v_zle;
  end if;
  if (select count(*) from public.faktury where id = any(p_faktury)) <> array_length(p_faktury, 1) then
    raise exception 'Niektorá z vybraných faktúr neexistuje.';
  end if;
  select string_agg(cislo, ', ') into v_zle from public.faktury where id = any(p_faktury) and skontrolovana_kedy is null;
  if v_zle is not null then
    raise exception 'Faktúry % ešte nie sú skontrolované. Najprv ich skontrolujte v Náhľade faktúr a označte ako skontrolované.', v_zle;
  end if;
  -- PRAVIDLO: export (= odoslanie e-faktúry) najneskôr 15 dní po dátume dodania (§ 73 zákona o DPH)
  select string_agg(cislo || ' (dodanie ' || to_char(datum_dodania, 'DD.MM.YYYY') || ')', ', ') into v_zle
    from public.faktury where id = any(p_faktury) and datum_dodania < current_date - 15;
  if v_zle is not null then
    raise exception 'Faktúry % majú dátum dodania viac ako 15 dní pred dneškom (§ 73 zákona o DPH). Do POHODY ich už nie je možné poslať.', v_zle;
  end if;
  insert into public.pohoda_exporty (davka, nazov_suboru, pouzivatel_id, pocet, suma, xml)
  values (p_davka, p_nazov, v_uid, array_length(p_faktury, 1),
          (select sum(spolu) from public.faktury where id = any(p_faktury)), p_xml)
  returning id into v_id;
  update public.faktury set pohoda_export_id = v_id where id = any(p_faktury);
  perform public.zapis_historiu('faktury', f.id, 'export do POHODY', format('Faktúra %s exportovaná do POHODY (dávka %s)', f.cislo, p_davka))
     from public.faktury f where f.id = any(p_faktury);
  return v_id;
end $$;


-- =====================================================================
-- FAKTURÁCIA ZMLÚV
-- Systém pre každé auto na zmluve a každý mesiac vypočíta, koľko sa má
-- vyfakturovať (nárok), a porovná to s tým, čo už bolo vyfakturované
-- (faktúry mínus dobropisy, bez stornovaných). Rozdiel sa vystaví:
--   kladný  -> faktúra (bežný mesiac, pomerná časť alebo doúčtovanie),
--   záporný -> dobropis (napr. skoršie vrátenie po fakturácii vopred).
-- Celý kalendárny mesiac = mesačná cena. Časť mesiaca = mesačná cena × počet dní / 30 bez ohľadu na dĺžku
-- mesiaca, zaokrúhľuje sa až výsledná suma, najviac 30 dní (= mesačná cena). Potvrdené účtovníčkou 17.12.2026:
-- auto vrátené 30. v mesiaci s 31 dňami = celý mesiac, dobropis za jeden deň sa nevystavuje.
-- =====================================================================

-- Fakturačné obdobie, do ktorého patrí deň p_d: kalendárny mesiac, alebo mesiac od dňa začiatku zmluvy p_kotva
-- (12.11.–11.12., pri 31. dni napr. 31.01.–27.02., 28.02.–30.03.). Obdobie je určené mesiacom svojho začiatku.
create or replace function public.obdobie_fakturacie(p_typ text, p_kotva date, p_d date, out zaciatok date, out koniec date)
language plpgsql immutable as $$
declare k int;
begin
  if coalesce(p_typ, 'kalendarny') <> 'od_zaciatku' or p_kotva is null then
    zaciatok := date_trunc('month', p_d::timestamp)::date;
    koniec := (zaciatok + interval '1 month - 1 day')::date;
    return;
  end if;
  k := (extract(year from p_d)::int - extract(year from p_kotva)::int) * 12 + extract(month from p_d)::int - extract(month from p_kotva)::int;
  if (p_kotva + make_interval(months => k))::date > p_d then k := k - 1; end if;
  zaciatok := (p_kotva + make_interval(months => k))::date;
  koniec := ((p_kotva + make_interval(months => k + 1))::date - 1);
end $$;

-- Obdobie podľa mesiaca jeho začiatku (kľúč v položkách faktúr).
create or replace function public.obdobie_mesiaca(p_typ text, p_kotva date, p_mesiac date, out zaciatok date, out koniec date)
language plpgsql immutable as $$
declare k int;
begin
  if coalesce(p_typ, 'kalendarny') <> 'od_zaciatku' or p_kotva is null then
    zaciatok := p_mesiac; koniec := (p_mesiac + interval '1 month - 1 day')::date; return;
  end if;
  k := (extract(year from p_mesiac)::int - extract(year from p_kotva)::int) * 12 + extract(month from p_mesiac)::int - extract(month from p_kotva)::int;
  zaciatok := (p_kotva + make_interval(months => k))::date;
  koniec := ((p_kotva + make_interval(months => k + 1))::date - 1);
end $$;

-- Nárok auta za jedno fakturačné obdobie [p_zac, p_kon]: celé obdobie = mesačná cena, časť = cena / 30 × dni (najviac 30).
create or replace function public.narok_obdobia(p_od date, p_do date, p_cena numeric, p_zac date, p_kon date)
returns table (obdobie_od date, obdobie_do date, dni int, cely_mesiac boolean, denna numeric, suma numeric)
language sql immutable as $$
  with o as (select greatest(p_od, p_zac) as od, least(coalesce(p_do, p_kon), p_kon) as dd)
  select case when o.od <= o.dd then o.od end,
         case when o.od <= o.dd then o.dd end,
         greatest(o.dd - o.od + 1, 0),
         (o.od = p_zac and o.dd = p_kon),
         round(p_cena / 30, 2),
         case when o.od > o.dd then 0::numeric
              when o.od = p_zac and o.dd = p_kon then p_cena
              else round(p_cena * least(o.dd - o.od + 1, 30) / 30, 2) end
    from o;
$$;

create or replace function public.narok_useku(p_od date, p_do date, p_cena numeric, p_mesiac date)
returns table (obdobie_od date, obdobie_do date, dni int, cely_mesiac boolean, denna numeric, suma numeric)
language sql immutable as $$
  with o as (
    select greatest(p_od, p_mesiac) as od,
           least(coalesce(p_do, (p_mesiac + interval '1 month - 1 day')::date), (p_mesiac + interval '1 month - 1 day')::date) as dd,
           p_mesiac as zac, (p_mesiac + interval '1 month - 1 day')::date as kon
  )
  select case when o.od <= o.dd then o.od end,
         case when o.od <= o.dd then o.dd end,
         greatest(o.dd - o.od + 1, 0),
         (o.od = o.zac and o.dd = o.kon),
         round(p_cena / 30, 2),
         case when o.od > o.dd then 0::numeric
              when o.od = o.zac and o.dd = o.kon then p_cena
              else round(p_cena * least(o.dd - o.od + 1, 30) / 30, 2) end
    from o;
$$;

-- Nárok za jednu splátku kalendára náhradného vozidla (verzia 37). Auto vrátené až na konci obdobia alebo neskôr = celá
-- splátka. Skoršie vrátenie = pomerná časť podľa dňa vrátenia: celý mesiac cena / 30 × dni (najviac celá splátka),
-- kratšia posledná splátka podľa pomeru dní. Splátky po vrátení = 0.
create or replace function public.narok_splatky(p_koniec date, p_od date, p_do date, p_zaklad numeric)
returns table (obdobie_od date, obdobie_do date, dni int, cely_mesiac boolean, denna numeric, suma numeric)
language sql immutable as $$
  with o as (select least(coalesce(p_koniec, p_do), p_do) as dd)
  select case when o.dd >= p_od then p_od end, case when o.dd >= p_od then o.dd end,
         greatest(o.dd - p_od + 1, 0), o.dd = p_do, null::numeric,
         case when o.dd < p_od then 0::numeric
              when o.dd = p_do then p_zaklad
              when p_do - p_od + 1 >= 28 then least(p_zaklad, round(p_zaklad * (o.dd - p_od + 1) / 30, 2))
              else round(p_zaklad * (o.dd - p_od + 1) / (p_do - p_od + 1), 2) end
    from o;
$$;

-- Návrh fakturácie: čo treba vyfakturovať / dobropisovať k mesiacu p_mesiac.
-- Zmluvy fakturované vopred sa fakturujú do konca mesiaca p_mesiac,
-- zmluvy fakturované pozadu do konca predchádzajúceho mesiaca.
drop function if exists public.polozky_navrhu(date, date, bigint);
drop function if exists public.navrh_fakturacie(date, date, bigint);
create or replace function public.navrh_fakturacie(p_mesiac date, p_den date default current_date, p_zmluva_id bigint default null)
returns table (
  zmluva_id bigint, zmluva_cislo text, odberatel_id bigint, odberatel text, fakturacia text,
  usek_id bigint, auto_id bigint, auto text, ecv text, vin text, mesacna_cena numeric,
  mesiac date, obdobie_od date, obdobie_do date, dni int, cely_mesiac boolean, denna numeric,
  narok numeric, vyfakturovane numeric, rozdiel numeric, druh text,
  dodatok_poradie int, dodatok_popis text, datum_dodania date, fakturovat_do date, po_lehote boolean,
  dodanie_povodne date
)
language sql stable set search_path = public as $$
  with par as (
    select date_trunc('month', p_mesiac::timestamp)::date as m,
           coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15) as lehota
  ),
  z as (
    select z.*, o.nazov as odberatel_nazov,
           case z.fakturacia when 'vopred' then par.m else (par.m - interval '1 month')::date end as horizont
      from public.zmluvy z join public.odberatelia o on o.id = z.odberatel_id, par
     where p_zmluva_id is null or z.id = p_zmluva_id
  ),
  u as (select u.*, z.horizont, z.obdobie as typ_obdobia, z.datum_od as kotva, z.typ_zmluvy, z.fakturacia as z_fakturacia
          from public.zmluvy_vozidla u join z on z.id = u.zmluva_id),
  fakt as (
    -- Faktúra, ktorá sa nestihla odoslať do POHODY do 15 dní od dodania, sa nepočíta ako vyfakturovaná:
    -- jej položky sa ako zmeškané pripočítajú k najbližšej faktúre zmluvy (Andrej 17.12.2026).
    select pf.usek_id, pf.mesiac, sum(pf.zaklad) as suma
      from public.polozky_faktury pf join public.faktury f on f.id = pf.faktura_id, par
     where f.stav = 'vystavena' and not (f.pohoda_export_id is null and f.datum_dodania < p_den - par.lehota)
       and pf.usek_id in (select id from u)
     group by pf.usek_id, pf.mesiac
  ),
  mes as (
    -- kľúč obdobia = mesiac jeho začiatku (pri kalendárnom období to je ten istý mesiac)
    select u.id as usek_id, g::date as mesiac
      from (select * from u where u.typ_zmluvy = 'dlhodoba') u, generate_series(
             date_trunc('month', (public.obdobie_fakturacie(u.typ_obdobia, u.kotva, u.datum_od)).zaciatok::timestamp),
             least(u.horizont, coalesce(date_trunc('month', (public.obdobie_fakturacie(u.typ_obdobia, u.kotva, u.datum_do)).zaciatok::timestamp)::date, u.horizont))::timestamp,
             interval '1 month') g
    union
    -- krátkodobá zmluva: jedno obdobie za celý čas auta (kľúč = mesiac začiatku). Za uplynulé obdobie
    -- až po vrátení auta, vopred od mesiaca začiatku.
    select u.id, date_trunc('month', u.datum_od::timestamp)::date
      from u where u.typ_zmluvy = 'kratkodoba'
       and case when u.z_fakturacia = 'pozadu' then u.datum_do <= p_den
                else date_trunc('month', u.datum_od::timestamp)::date <= u.horizont end
    union
    -- náhradné vozidlo: splátky z kalendára, ktoré sa majú fakturovať
    select s.usek_id, s.mesiac from public.splatky s join u on u.id = s.usek_id
     where u.typ_zmluvy = 'nahradne' and s.fakturovat and s.mesiac <= u.horizont
    union
    select f.usek_id, f.mesiac from fakt f join u on u.id = f.usek_id where f.mesiac <= u.horizont or u.typ_zmluvy = 'kratkodoba'
  ),
  r as (
    select z.id as zmluva_id, z.cislo as zmluva_cislo, z.odberatel_id, z.odberatel_nazov as odberatel, z.fakturacia,
           u.id as usek_id, u.auto_id, a.znacka || ' ' || a.model as auto, 
           -- EČV, ktoré malo auto vo fakturovanom období (pri zmene počas obdobia všetky)
           coalesce(public.ecv_za_obdobie(u.auto_id, coalesce(n.obdobie_od, u.datum_do, u.datum_od), coalesce(n.obdobie_do, u.datum_do, u.datum_od)), u.ecv_v_case) as ecv, a.vin,
           u.mesacna_cena, mes.mesiac, n.obdobie_od, n.obdobie_do, n.dni, n.cely_mesiac, n.denna,
           n.suma as narok, coalesce(fakt.suma, 0) as vyfakturovane,
           -- Centový rozdiel zo zaokrúhlenia sa neopravuje: staršie faktúry sa počítali ako zaokrúhlená denná cena × dni
           -- (napr. 33,33 × 16 = 533,28 namiesto 533,33). Skutočná zmena je vždy aspoň jeden deň (cena / 30).
           case when fakt.suma is not null and abs(n.suma - fakt.suma) < least(0.16, u.mesacna_cena / 60)
                then 0 else n.suma - coalesce(fakt.suma, 0) end as rozdiel,
           d.poradie as dodatok_poradie, d.popis as dodatok_popis, ob.koniec as koniec_obdobia, u.typ_obdobia,
           case when sp.id is not null then least(sp.datum_dodania, n.obdobie_do) end as dodanie_splatky
      from mes
      join u on u.id = mes.usek_id
      join z on z.id = u.zmluva_id
      join public.auta a on a.id = u.auto_id
      cross join lateral public.obdobie_mesiaca(u.typ_obdobia, u.kotva, mes.mesiac) ob
      left join public.splatky sp on sp.usek_id = mes.usek_id and sp.mesiac = mes.mesiac
      cross join lateral (
        -- auto predané skôr, ako sa jeho nájom začal: nárok je 0, vyfakturované sa vráti dobropisom (verzia 39)
        select null::date as obdobie_od, null::date as obdobie_do, 0 as dni, false as cely_mesiac, null::numeric as denna, 0::numeric as suma where u.neodovzdane
        union all
        select * from public.narok_splatky(u.datum_do, sp.obdobie_od, sp.obdobie_do, sp.zaklad) where u.typ_zmluvy = 'nahradne' and not u.neodovzdane
        union all
        select * from public.narok_obdobia(u.datum_od, u.datum_do, u.mesacna_cena, ob.zaciatok, ob.koniec) where u.typ_zmluvy = 'dlhodoba' and not u.neodovzdane
        union all
        -- krátkodobá: dni vrátane prvého aj posledného dňa (deň vrátenia platí zákazník, PREDPOKLAD)
        select u.datum_od, u.datum_do, u.datum_do - u.datum_od + 1, false,
               case when u.cena_typ = 'denna' then u.denna_cena end,
               case u.cena_typ when 'denna' then round((u.datum_do - u.datum_od + 1) * u.denna_cena, 2)
                               when 'spolu' then u.suma_spolu else 0::numeric end
         where u.typ_zmluvy = 'kratkodoba' and not u.neodovzdane) n
      left join fakt on fakt.usek_id = mes.usek_id and fakt.mesiac = mes.mesiac
      left join public.dodatky d on d.id = coalesce(u.zmena_dodatok_id, u.dodatok_id)
  )
  select r.zmluva_id, r.zmluva_cislo, r.odberatel_id, r.odberatel, r.fakturacia,
         r.usek_id, r.auto_id, r.auto, r.ecv, r.vin, r.mesacna_cena,
         r.mesiac, r.obdobie_od, r.obdobie_do, r.dni, r.cely_mesiac, r.denna,
         r.narok, r.vyfakturovane, r.rozdiel,
         case when r.rozdiel > 0 and r.vyfakturovane = 0 then 'faktura'
              when r.rozdiel > 0 then 'douctovanie'
              when r.rozdiel < 0 then 'dobropis'
              else 'vyfakturovane' end as druh,
         r.dodatok_poradie, r.dodatok_popis,
         -- dátum dodania (účtovníčka 17.12.2026): vopred = prvý deň nájmu v mesiaci, za uplynulý mesiac = posledný
         -- staršie dodanie sa posunie v rámci mesiaca (najviac na dnes − 15), cez hranicu mesiaca = zmeškaná položka
         case when r.rozdiel < 0 then p_den
              else coalesce(public.posun_dodania(r.dod, p_den, par.lehota), r.dod) end as datum_dodania,
         case when r.rozdiel > 0 then public.fakturovat_najneskor(r.dod, par.lehota) end as fakturovat_do,
         (r.rozdiel > 0 and public.posun_dodania(r.dod, p_den, par.lehota) is null) as po_lehote,
         case when r.rozdiel < 0 then p_den else r.dod end as dodanie_povodne
    from (select r.*, coalesce(r.dodanie_splatky, case when r.fakturacia = 'vopred' then r.obdobie_od else r.obdobie_do end) as dod from r) r, par
   where not (r.narok = 0 and r.vyfakturovane = 0)
     -- obdobie od začiatku zmluvy fakturované pozadu sa ponúkne až po jeho skončení (dátum dodania = posledný deň)
     and not (r.typ_obdobia = 'od_zaciatku' and r.fakturacia = 'pozadu' and r.rozdiel > 0 and r.koniec_obdobia > p_den)
   order by r.zmluva_cislo, r.mesiac, r.usek_id;
$$;

-- Položky dokladov, ako ich vystaví dávka (používa sa na náhľad aj na vystavenie, texty sú rovnaké).
create or replace function public.polozky_navrhu(p_mesiac date, p_den date default current_date, p_zmluva_id bigint default null)
returns table (
  zmluva_id bigint, zmluva_cislo text, odberatel_id bigint, odberatel text, fakturacia text,
  usek_id bigint, auto text, ecv text, vin text, mesacna_cena numeric,
  mesiac date, obdobie_od date, obdobie_do date, dni int, cely_mesiac boolean, denna numeric,
  narok numeric, vyfakturovane numeric, rozdiel numeric, druh text,
  dodatok_poradie int, dodatok_popis text, datum_dodania date, fakturovat_do date, po_lehote boolean,
  popis text, mnozstvo numeric, jednotka text, cena_jednotkova numeric, dodanie_povodne date,
  vratene_od date, vratene_do date
)
language sql stable set search_path = public as $$
  with n as (
    select x.*, vr.od as vratene_od, vr.dd as vratene_do,
           format('nájom vozidla %s, EČV %s, VIN %s, obdobie %s', x.auto, coalesce(x.ecv, '—'), x.vin,
             case -- dobropis: dni, za ktoré sa peniaze vracajú (nie dni, za ktoré pôvodná faktúra ďalej platí), verzia 40
                  when vr.od = date_trunc('month', vr.od::timestamp)::date and vr.dd = (vr.od + interval '1 month - 1 day')::date then
                    to_char(vr.od, 'MM/YYYY')
                  when vr.od is not null then to_char(vr.od, 'DD.MM.YYYY') || ' – ' || to_char(vr.dd, 'DD.MM.YYYY')
                  when z.typ_zmluvy = 'kratkodoba' and uv.neodovzdane then 'od ' || to_char(uv.datum_od, 'DD.MM.YYYY')
                  when z.typ_zmluvy = 'kratkodoba' then
                    to_char(uv.datum_od, 'DD.MM.YYYY') || ' – ' || to_char(uv.datum_do, 'DD.MM.YYYY')
                  -- splátka kalendára, ktorá nie je presne kalendárny mesiac (napr. 17.02. – 16.03.)
                  when sp.id is not null and (x.cely_mesiac or x.dni = 0 or x.druh <> 'faktura')
                       and not (sp.obdobie_od = x.mesiac and sp.obdobie_do = (x.mesiac + interval '1 month - 1 day')::date) then
                    to_char(sp.obdobie_od, 'DD.MM.YYYY') || ' – ' || to_char(sp.obdobie_do, 'DD.MM.YYYY')
                  when (x.cely_mesiac or x.dni = 0 or x.druh <> 'faktura') and z.obdobie = 'od_zaciatku' then
                    to_char(ob.zaciatok, 'DD.MM.YYYY') || ' – ' || to_char(ob.koniec, 'DD.MM.YYYY')
                  when x.cely_mesiac or x.dni = 0 or x.druh <> 'faktura' then to_char(x.mesiac, 'MM/YYYY')
                  else to_char(x.obdobie_od, 'DD.MM.YYYY') || ' – ' || to_char(x.obdobie_do, 'DD.MM.YYYY') end) as zaklad_textu,
           (x.druh = 'faktura' and not x.cely_mesiac and x.dni > 0) as po_dnoch,
           z.typ_zmluvy, uv.cena_typ, uv.denna_cena,
           case when x.dodatok_poradie > 0 then format(', dodatok č. %s', x.dodatok_poradie) else '' end as dodatok_text,
           -- číslo pôvodnej faktúry za to isté auto a mesiac (dobropis a doúčtovanie ho majú v texte)
           (select string_agg(distinct f.cislo, ', ') from public.polozky_faktury pf join public.faktury f on f.id = pf.faktura_id
             where pf.usek_id = x.usek_id and pf.mesiac = x.mesiac and f.typ = 'faktura' and f.stav = 'vystavena') as povodna
      from public.navrh_fakturacie(p_mesiac, p_den, p_zmluva_id) x
      join public.zmluvy z on z.id = x.zmluva_id
      join public.zmluvy_vozidla uv on uv.id = x.usek_id
      left join public.splatky sp on sp.usek_id = x.usek_id and sp.mesiac = x.mesiac
      cross join lateral public.obdobie_mesiaca(z.obdobie, z.datum_od, x.mesiac) ob
      -- obdobie, za ktoré je auto vyfakturované teraz = podľa posledného platného dokladu za to isté auto a mesiac
      -- (neodoslané doklady po lehote sa nepočítajú, rovnako ako v navrh_fakturacie)
      left join lateral (
        select pf.obdobie_od as od, pf.obdobie_do as dd
          from public.polozky_faktury pf join public.faktury f on f.id = pf.faktura_id
         where x.rozdiel < 0 and pf.usek_id = x.usek_id and pf.mesiac = x.mesiac and f.stav = 'vystavena'
           and not (f.pohoda_export_id is null
                    and f.datum_dodania < p_den - coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15))
         order by f.id desc limit 1) pred on true
      -- dobropisované dni = vyfakturované obdobie mínus obdobie, ktoré zákazník naozaj platí.
      -- Prázdne, keď sa dni nemenia (znížila sa iba suma): v texte ostane celé obdobie.
      left join lateral (
        select case when x.obdobie_od is null or x.obdobie_od > pred.od then pred.od else x.obdobie_do + 1 end as od,
               case when x.obdobie_od > pred.od then x.obdobie_od - 1 else pred.dd end as dd
         where pred.od is not null
           and (x.obdobie_od is null
                or (x.obdobie_od <= pred.od and x.obdobie_do >= pred.od and x.obdobie_do < pred.dd)
                or (x.obdobie_od > pred.od and x.obdobie_od <= pred.dd and x.obdobie_do >= pred.dd))) vr on true
     where x.rozdiel <> 0
  )
  select n.zmluva_id, n.zmluva_cislo, n.odberatel_id, n.odberatel, n.fakturacia,
         n.usek_id, n.auto, n.ecv, n.vin, n.mesacna_cena,
         n.mesiac, n.obdobie_od, n.obdobie_do, n.dni, n.cely_mesiac, n.denna,
         n.narok, n.vyfakturovane, n.rozdiel, n.druh,
         n.dodatok_poradie, n.dodatok_popis, n.datum_dodania, n.fakturovat_do, n.po_lehote,
         case when n.druh = 'faktura' then
                -- bez výpočtu sumy (Andrej 17.12.: výpočet do textu faktúry nepatrí, je iba v dávke v stĺpci „Prečo“)
                upper(left(n.zaklad_textu, 1)) || substr(n.zaklad_textu, 2)
              else
                case n.druh when 'dobropis' then 'Dobropis' else 'Doúčtovanie' end
                || case when n.povodna is not null then ' k faktúre ' || n.povodna else '' end || ' – ' || n.zaklad_textu
                || case when n.druh = 'dobropis' then case when n.vratene_od is null then ' (zníženie fakturovanej sumy)' else '' end
                   else format(' (opravený nárok: %s)', case when n.cely_mesiac then case when n.typ_zmluvy = 'nahradne' then 'celá splátka' else 'celý mesiac' end when n.dni = 0 then '0 dní'
                   else n.dni || ' dní, ' || to_char(n.obdobie_od, 'DD.MM.') || '–' || to_char(n.obdobie_do, 'DD.MM.') end) end
         end || n.dodatok_text,
         -- suma = mesačná × dni / 30 zaokrúhlená až na konci, preto 1 ks za vypočítanú sumu (nie dni × denná cena)
         -- krátkodobá zmluva za deň: počet dní × denná cena (suma = dni × cena presne, zaokrúhlená na centy)
         case when n.typ_zmluvy = 'kratkodoba' and n.cena_typ = 'denna' and n.druh = 'faktura' then n.dni::numeric
              when n.druh = 'dobropis' then -1 else 1 end::numeric,
         case when n.typ_zmluvy = 'kratkodoba' and n.cena_typ = 'denna' and n.druh = 'faktura' then 'deň'
              when n.typ_zmluvy in ('kratkodoba', 'nahradne') then 'ks'
              when n.druh = 'faktura' and not n.po_dnoch then 'mes.' else 'ks' end,
         case when n.typ_zmluvy = 'kratkodoba' and n.cena_typ = 'denna' and n.druh = 'faktura' then n.denna_cena
              else abs(n.rozdiel) end,
         n.dodanie_povodne, n.vratene_od, n.vratene_do
    from n
   order by n.zmluva_cislo, (n.rozdiel < 0), n.mesiac, n.usek_id;
$$;

-- Vnútorná funkcia: vystaví dávku k zadanému dátumu (aplikácia ju nevolá priamo).
create or replace function public._vystav_davku(p_mesiac date, p_den date, p_pouzivatel_id bigint, p_zmluvy bigint[] default null)
returns bigint language plpgsql set search_path = public as $$
declare
  v_n jsonb;
  v_sadzba numeric;
  v_splatnost int;
  v_rok int := extract(year from p_den)::int;
  v_davka bigint;
  v_doc record;
  v_r record;
  v_fid bigint;
  v_poradie int;
  v_cislo text;
  v_o public.odberatelia;
  v_zak numeric; v_dph numeric;
  v_pf int := 0; v_pd int := 0;
  v_splatne date;
begin
  -- jedna dávka naraz (zabráni dvojitému vystaveniu pri súbežnom kliknutí)
  perform pg_advisory_xact_lock(424243, 1);
  perform pg_advisory_xact_lock(424242, v_rok);

  select jsonb_object_agg(kluc, hodnota) into v_n from public.nastavenia;
  v_sadzba := (v_n ->> 'dph_sadzba')::numeric;
  v_splatnost := (v_n ->> 'splatnost_dni')::int;

  if to_regclass('pg_temp._navrh') is not null then drop table pg_temp._navrh; end if;
  create temp table _navrh on commit drop as
    select * from public.polozky_navrhu(p_mesiac, p_den)
     where p_zmluvy is null or zmluva_id = any(p_zmluvy);
  -- Zmeškaná položka (po lehote 15 dní) sa nevystavuje so starým dátumom, ale pripočíta sa k najbližšej
  -- faktúre tej istej zmluvy (účtovníčka 17.12.2026). Bez ďalšej faktúry čaká na ďalšiu dávku.
  delete from _navrh x where x.po_lehote
     and not exists (select 1 from _navrh y where y.zmluva_id = x.zmluva_id and not y.po_lehote and y.rozdiel > 0);

  if not exists (select 1 from _navrh) then
    raise exception 'V tejto dávke nie je čo fakturovať. Všetko je už vyfakturované.';
  end if;

  insert into public.fakturacne_davky (mesiac, kedy, pouzivatel_id)
  values (date_trunc('month', p_mesiac::timestamp)::date,
          case when p_den = current_date then now() else p_den + time '08:00' end, p_pouzivatel_id)
  returning id into v_davka;

  -- jeden doklad na zmluvu a druh (faktúra / dobropis)
  for v_doc in
    select x.zmluva_id, x.zmluva_cislo, x.odberatel_id, (x.rozdiel < 0) as dobropis,
           -- jedna faktúra = jeden dátum dodania: podľa posledného fakturovaného mesiaca
           -- (vopred = najskorší začiatok nájmu v ňom, za uplynulý mesiac = posledný deň), dobropis = dnes
           case when (x.rozdiel < 0) or z.fakturacia <> 'vopred' then max(x.datum_dodania)
                else (array_agg(x.datum_dodania order by x.mesiac desc, x.datum_dodania asc))[1] end as dodanie,
           case when (x.rozdiel < 0) or z.fakturacia <> 'vopred' then max(x.dodanie_povodne) filter (where not x.po_lehote)
                else (array_agg(x.dodanie_povodne order by x.mesiac desc, x.datum_dodania asc))[1] end as dodanie_povodne,
           max(x.mesiac) as obdobie, coalesce(z.splatnost_dni, v_splatnost) as splatnost,
           sum(x.rozdiel) as zaklad, z.rezim_dph, z.datum_od as z_od, z.datum_do as z_do,
           case when z.rezim_dph = 'standard' then v_sadzba else 0 end as sadzba,
           -- DPH zo súčtu základov v sadzbe (ako POHODA „Zaokrúhliť súčet DPH v každej sadzbe“ a EN 16931)
           round(sum(x.rozdiel) * case when z.rezim_dph = 'standard' then v_sadzba else 0 end / 100, 2) as dph
      from _navrh x join public.zmluvy z on z.id = x.zmluva_id
     group by x.zmluva_id, x.zmluva_cislo, x.odberatel_id, (x.rozdiel < 0), z.rezim_dph, z.datum_od, z.datum_do, z.fakturacia, z.splatnost_dni
     order by x.zmluva_cislo, (x.rozdiel < 0)
  loop
    select * into v_o from public.odberatelia where id = v_doc.odberatel_id;
    if v_doc.rezim_dph <> 'standard' then
      begin
        perform public._over_rezim_dph(v_doc.rezim_dph, v_doc.odberatel_id,
          case when v_doc.z_do is null then null else v_doc.z_do - v_doc.z_od + 1 end);
      exception when raise_exception then
        raise exception 'Zmluva %: %', v_doc.zmluva_cislo, sqlerrm;
      end;
    end if;
    select c.cislo, c.poradie into v_cislo, v_poradie from public._dalsie_cislo_faktury(v_rok) c;
    -- náhradné vozidlo: splatnosť faktúry podľa kalendára, ak ešte neuplynula (inak ako pri ostatných faktúrach)
    v_splatne := p_den + v_doc.splatnost;
    if not v_doc.dobropis then
      select coalesce(max(s.datum_splatnosti), v_splatne) into v_splatne
        from public.splatky s join _navrh y on y.usek_id = s.usek_id and y.mesiac = s.mesiac
       where y.zmluva_id = v_doc.zmluva_id and y.rozdiel > 0 and s.datum_splatnosti >= p_den;
    end if;

    insert into public.faktury (cislo, rok, poradie, typ, zmluva_id, obdobie, davka_id, odberatel_id, datum_vystavenia,
         datum_dodania, datum_splatnosti, zaklad, dph_sadzba, dph, spolu,
         odberatel_udaje, dodavatel_udaje, efaktura, vystavil_id, vystavene_kedy, povodna_faktura_id, rezim_dph)
    values (v_cislo, v_rok, v_poradie, case when v_doc.dobropis then 'dobropis' else 'faktura' end,
         v_doc.zmluva_id, v_doc.obdobie, v_davka, v_doc.odberatel_id, p_den,
         v_doc.dodanie, v_splatne, v_doc.zaklad, v_doc.sadzba, v_doc.dph, v_doc.zaklad + v_doc.dph,
         to_jsonb(v_o) - 'vytvorene' - 'efaktura_overene' - 'zdroj_udajov',
         (select jsonb_object_agg(kluc, hodnota) from public.nastavenia where kluc like 'dodavatel_%'),
         (v_o.typ = 'firma' and v_o.efaktura = 'prijima' and v_o.peppol_id is not null
          and not public.efaktura_zakaz(v_o.nazov, v_o.ico, v_o.efaktura_preverit)),
         p_pouzivatel_id,
         case when p_den = current_date then now() else p_den + time '08:00' end,
         case when v_doc.dobropis then (
           select max(f.id) from public.faktury f join public.polozky_faktury pf on pf.faktura_id = f.id
            where f.typ = 'faktura' and f.stav = 'vystavena' and f.zmluva_id = v_doc.zmluva_id
              and (pf.usek_id, pf.mesiac) in (select usek_id, mesiac from _navrh where zmluva_id = v_doc.zmluva_id and rozdiel < 0))
         end, v_doc.rezim_dph)
    returning id into v_fid;

    for v_r in
      select * from _navrh x where x.zmluva_id = v_doc.zmluva_id and (x.rozdiel < 0) = v_doc.dobropis
       order by x.mesiac, x.usek_id
    loop
      v_zak := v_r.rozdiel;
      v_dph := round(v_zak * v_doc.sadzba / 100, 2);
      insert into public.polozky_faktury (faktura_id, popis, mnozstvo, jednotka, cena_jednotkova, zaklad, dph, spolu,
                                          usek_id, mesiac, obdobie_od, obdobie_do)
      values (v_fid, v_r.popis || case when v_r.po_lehote then format(' – nevyfakturované včas, pripočítané k faktúre za %s', to_char(v_doc.obdobie, 'MM/YYYY')) else '' end,
              v_r.mnozstvo, v_r.jednotka, v_r.cena_jednotkova, v_zak, v_dph, v_zak + v_dph,
              v_r.usek_id, v_r.mesiac, v_r.obdobie_od, v_r.obdobie_do);
    end loop;

    if v_doc.dobropis then v_pd := v_pd + 1; else v_pf := v_pf + 1; end if;
    perform public.zapis_historiu('faktury', v_fid, 'vystavenie',
      format('%s %s na %s € (zmluva %s, %s, dávka č. %s)%s',
        case when v_doc.dobropis then 'Vystavený dobropis' else 'Vystavená faktúra' end, v_cislo,
        replace((select spolu from public.faktury where id = v_fid)::text, '.', ','), v_doc.zmluva_cislo, v_o.nazov, v_davka,
        case when v_doc.dodanie_povodne is not null and v_doc.dodanie_povodne <> v_doc.dodanie
             then format('. Dátum dodania posunutý z %s na %s (lehota 15 dní, v rámci mesiaca)', to_char(v_doc.dodanie_povodne, 'DD.MM.YYYY'), to_char(v_doc.dodanie, 'DD.MM.YYYY')) else '' end));
  end loop;

  -- Neodoslané faktúry po lehote, ktorých všetky položky boli teraz vyfakturované znova, sa označia ako nahradené.
  for v_r in
    select f.id, f.cislo, f.zmluva_id,
           (select nf.id from public.faktury nf where nf.davka_id = v_davka and nf.zmluva_id = f.zmluva_id
             order by (nf.typ = f.typ) desc, nf.id limit 1) as nova_id
      from public.faktury f
     where f.stav = 'vystavena' and f.pohoda_export_id is null and f.zmluva_id is not null
       and f.datum_dodania < p_den - coalesce((v_n ->> 'lehota_fakturacie_dni')::int, 15)
       and exists (select 1 from public.faktury nf where nf.davka_id = v_davka and nf.zmluva_id = f.zmluva_id)
       and not exists (select 1 from public.polozky_faktury pf where pf.faktura_id = f.id
                        and not exists (select 1 from _navrh x where x.usek_id = pf.usek_id and x.mesiac = pf.mesiac))
  loop
    update public.faktury set stav = 'nahradena', nahradena_fakturou_id = v_r.nova_id where id = v_r.id;
    perform public.zapis_historiu('faktury', v_r.id, 'nahradenie',
      format('Faktúra %s nebola včas odoslaná do POHODY (viac ako 15 dní od dodania). Do POHODY nepôjde, jej položky sa pripočítali k faktúre %s (dávka č. %s).',
             v_r.cislo, (select cislo from public.faktury where id = v_r.nova_id), v_davka));
  end loop;

  update public.fakturacne_davky set pocet_faktur = v_pf, pocet_dobropisov = v_pd,
         suma = (select coalesce(sum(spolu), 0) from public.faktury where davka_id = v_davka)
   where id = v_davka;
  return v_davka;
end $$;

-- Funkcia, ktorú volá aplikácia. Dátum vystavenia je vždy dnešný deň.
create or replace function public.vystav_davku(p_mesiac date, p_zmluvy bigint[] default null)
returns bigint language plpgsql
security definer
set search_path = public as $$
declare
  v_uid bigint := public.aktualny_pouzivatel_id();
  v_m date := date_trunc('month', p_mesiac::timestamp)::date;
  v_dnes date := date_trunc('month', current_date::timestamp)::date;
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto faktúry vystavuje (vľavo dole „Pracuje“).';
  end if;
  if v_m < (v_dnes - interval '1 month') or v_m > (v_dnes + interval '1 month') then
    raise exception 'Fakturovať je možné iba za minulý, tento alebo budúci mesiac.';
  end if;
  return public._vystav_davku(v_m, current_date, v_uid, p_zmluvy);
end $$;

-- ---------- Zakladanie zmlúv a dodatky --------------------------------
-- p_vozidla = [{"auto_id": 1, "mesacna_cena": 520}, ...]
create or replace function public._vytvor_zmluvu(p_cislo text, p_odberatel_id bigint, p_datum_od date, p_datum_do date,
  p_fakturacia text, p_poznamka text, p_vozidla jsonb, p_pouzivatel_id bigint)
returns bigint language plpgsql set search_path = public as $$
declare
  v_id bigint;
  v_cislo text := nullif(trim(coalesce(p_cislo, '')), '');
  v_v jsonb;
  v_rok int := extract(year from p_datum_od)::int;
begin
  if p_odberatel_id is null then raise exception 'Vyberte odberateľa.'; end if;
  if p_datum_od is null then raise exception 'Zadajte začiatok zmluvy.'; end if;
  if p_datum_do is not null and p_datum_do < p_datum_od then raise exception 'Koniec zmluvy nemôže byť pred jej začiatkom.'; end if;
  if coalesce(p_fakturacia, '') not in ('vopred', 'pozadu') then raise exception 'Vyberte spôsob fakturácie (vopred alebo za uplynulý mesiac).'; end if;
  if jsonb_typeof(p_vozidla) <> 'array' or jsonb_array_length(p_vozidla) = 0 then raise exception 'Pridajte na zmluvu aspoň jedno auto.'; end if;
  if v_cislo is null then
    perform pg_advisory_xact_lock(424244, v_rok);
    -- ďalšie číslo za najvyšším použitým (po zmazaní zmluvy by počet mohol trafiť existujúce číslo)
    select format('ZML-%s-%s', v_rok, lpad((coalesce(max(substring(cislo from '(\d+)$')::int), 0) + 1)::text, 3, '0')) into v_cislo
      from public.zmluvy where cislo ~ format('^ZML-%s-\d+$', v_rok);
  end if;
  if exists (select 1 from public.zmluvy where cislo = v_cislo) then raise exception 'Zmluva s číslom % už existuje.', v_cislo; end if;

  perform set_config('app.dodatok', '1', true);
  insert into public.zmluvy (cislo, odberatel_id, datum_od, datum_do, fakturacia, poznamka, vytvoril_id)
  values (v_cislo, p_odberatel_id, p_datum_od, p_datum_do, p_fakturacia, nullif(trim(coalesce(p_poznamka, '')), ''), p_pouzivatel_id)
  returning id into v_id;
  for v_v in select * from jsonb_array_elements(p_vozidla) loop
    if coalesce((v_v ->> 'auto_id'), '') = '' then raise exception 'Pri každom riadku vyberte auto.'; end if;
    if coalesce((v_v ->> 'mesacna_cena'), '') = '' or (v_v ->> 'mesacna_cena')::numeric < 0 then
      raise exception 'Zadajte mesačnú cenu pri každom aute.';
    end if;
    insert into public.zmluvy_vozidla (zmluva_id, auto_id, datum_od, datum_do, mesacna_cena)
    values (v_id, (v_v ->> 'auto_id')::bigint, p_datum_od, p_datum_do, (v_v ->> 'mesacna_cena')::numeric);
  end loop;
  perform set_config('app.dodatok', '0', true);
  perform public.zapis_historiu('zmluvy', v_id, 'nová zmluva',
    format('Zmluva %s, %s áut, %s, fakturácia %s', v_cislo, jsonb_array_length(p_vozidla),
      to_char(p_datum_od, 'DD.MM.YYYY') || ' – ' || coalesce(to_char(p_datum_do, 'DD.MM.YYYY'), 'na dobu neurčitú'),
      case p_fakturacia when 'vopred' then 'vopred (začiatkom mesiaca)' else 'za uplynulý mesiac' end));
  return v_id;
end $$;

create or replace function public.vytvor_zmluvu(p_cislo text, p_odberatel_id bigint, p_datum_od date, p_datum_do date,
  p_fakturacia text, p_poznamka text, p_vozidla jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  return public._vytvor_zmluvu(p_cislo, p_odberatel_id, p_datum_od, p_datum_do, p_fakturacia, p_poznamka, p_vozidla, v_uid);
end $$;

-- Krátkodobá zmluva (verzia 34): p_vozidla = [{"auto_id": 1, "cena_typ": "denna"|"spolu", "cena": 45}, ...]
-- cena = cena za deň bez DPH alebo dohodnutá suma za celé obdobie bez DPH. Koniec (deň vrátenia) je povinný.
create or replace function public._vytvor_kratkodobu_zmluvu(p_cislo text, p_odberatel_id bigint, p_datum_od date, p_datum_do date,
  p_fakturacia text, p_poznamka text, p_vozidla jsonb, p_pouzivatel_id bigint)
returns bigint language plpgsql set search_path = public as $$
declare
  v_id bigint;
  v_v jsonb;
  v_n int := 0;
begin
  if p_datum_do is null then raise exception 'Pri krátkodobej zmluve zadajte deň vrátenia auta.'; end if;
  if jsonb_typeof(p_vozidla) <> 'array' or jsonb_array_length(p_vozidla) = 0 then raise exception 'Pridajte na zmluvu aspoň jedno auto.'; end if;
  for v_v in select * from jsonb_array_elements(p_vozidla) loop
    if coalesce(v_v ->> 'cena_typ', '') not in ('denna', 'spolu') then raise exception 'Pri každom aute vyberte cenu za deň alebo dohodnutú sumu.'; end if;
    if coalesce(v_v ->> 'cena', '') = '' or (v_v ->> 'cena')::numeric < 0 then
      raise exception 'Zadajte cenu pri každom aute (%).', case v_v ->> 'cena_typ' when 'denna' then 'za deň' else 'dohodnutá suma' end;
    end if;
  end loop;
  v_id := public._vytvor_zmluvu(p_cislo, p_odberatel_id, p_datum_od, p_datum_do, p_fakturacia, p_poznamka,
            (select jsonb_agg(jsonb_build_object('auto_id', e ->> 'auto_id', 'mesacna_cena', 0)) from jsonb_array_elements(p_vozidla) e),
            p_pouzivatel_id);
  perform set_config('app.dodatok', '1', true);
  update public.zmluvy set typ_zmluvy = 'kratkodoba' where id = v_id;
  for v_v in select * from jsonb_array_elements(p_vozidla) loop
    update public.zmluvy_vozidla
       set cena_typ = v_v ->> 'cena_typ',
           denna_cena = case when v_v ->> 'cena_typ' = 'denna' then (v_v ->> 'cena')::numeric end,
           suma_spolu = case when v_v ->> 'cena_typ' = 'spolu' then (v_v ->> 'cena')::numeric end
     where zmluva_id = v_id and auto_id = (v_v ->> 'auto_id')::bigint;
  end loop;
  perform set_config('app.dodatok', '0', true);
  return v_id;
end $$;

create or replace function public.vytvor_kratkodobu_zmluvu(p_cislo text, p_odberatel_id bigint, p_datum_od date, p_datum_do date,
  p_fakturacia text, p_poznamka text, p_vozidla jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  return public._vytvor_kratkodobu_zmluvu(p_cislo, p_odberatel_id, p_datum_od, p_datum_do, p_fakturacia, p_poznamka, p_vozidla, v_uid);
end $$;

-- Dodatok k zmluve.
--   predlzenie        p_datum = nový posledný deň zmluvy
--   skorsie_vratenie  p_datum = deň vrátenia (posledný deň nájmu); p_usek_id = auto, prázdne = všetky autá
--   vymena_vozidla    p_usek_id = pôvodné auto, p_auto_id = nové auto, p_datum = prvý deň s novým autom, p_cena = nová cena
--   zmena_ceny        p_usek_id = auto, p_datum = od kedy platí nová cena, p_cena = nová mesačná cena
create or replace function public._pridaj_dodatok(p_zmluva_id bigint, p_typ text, p_datum date, p_usek_id bigint,
  p_auto_id bigint, p_cena numeric, p_poznamka text, p_pouzivatel_id bigint, p_kedy timestamptz default now())
returns bigint language plpgsql set search_path = public as $$
declare
  v_z public.zmluvy;
  v_u public.zmluvy_vozidla;
  v_a public.auta;
  v_a2 public.auta;
  v_id bigint;
  v_poradie int;
  v_popis text;
  v_pocet int;
  v_text_auta text;
  fd text := 'DD.MM.YYYY';
begin
  select * into v_z from public.zmluvy where id = p_zmluva_id for update;
  if not found then raise exception 'Zmluva neexistuje.'; end if;
  if p_datum is null then raise exception 'Zadajte dátum dodatku.'; end if;
  if p_typ not in ('predlzenie','skorsie_vratenie','vymena_vozidla','zmena_ceny') then raise exception 'Neznámy typ dodatku.'; end if;
  if v_z.typ_zmluvy = 'nahradne' and p_typ <> 'skorsie_vratenie' then
    raise exception 'Splátkový kalendár sa nemení dodatkom. Zapíšte vrátenie vozidla a nahrajte nový splátkový kalendár.';
  end if;
  if p_usek_id is not null then
    select * into v_u from public.zmluvy_vozidla where id = p_usek_id and zmluva_id = p_zmluva_id;
    if not found then raise exception 'Vybrané auto nie je na tejto zmluve.'; end if;
    select * into v_a from public.auta where id = v_u.auto_id;
    if v_u.neodovzdane then raise exception 'Toto auto bolo predané ešte pred začiatkom nájmu, na zmluve sa už nemení.'; end if;
  end if;

  perform set_config('app.dodatok', '1', true);
  -- Skoršie vrátenie nie je dodatok, ale záznam o vrátení (protokol) – nemá číslo dodatku (verzia 22).
  if p_typ = 'skorsie_vratenie' then v_poradie := 0;
  else
    select coalesce(max(poradie), 0) + 1 into v_poradie from public.dodatky where zmluva_id = p_zmluva_id and typ <> 'skorsie_vratenie';
  end if;
  insert into public.dodatky (zmluva_id, poradie, typ, ucinnost, popis, vytvoril_id, vytvorene)
  values (p_zmluva_id, v_poradie, p_typ, p_datum, '-', p_pouzivatel_id, p_kedy) returning id into v_id;

  if p_typ = 'predlzenie' and p_usek_id is not null then
    -- predĺženie iba jedného auta (ostatné sa vracajú podľa zmluvy) – verzia 9
    if v_u.datum_do is null then raise exception 'Toto auto je na zmluve na dobu neurčitú, predĺženie nie je potrebné.'; end if;
    if p_datum <= v_u.datum_do then
      raise exception 'Nový posledný deň musí byť neskôr ako doterajší (%).', to_char(v_u.datum_do, fd);
    end if;
    if v_u.cena_typ = 'spolu' and (p_cena is null or p_cena < 0) then
      raise exception 'Auto je za dohodnutú sumu. Zadajte cenu za dni navyše (bez DPH).';
    end if;
    update public.zmluvy_vozidla set datum_do = p_datum, zmena_dodatok_id = v_id,
           -- krátkodobá zmluva za dohodnutú sumu: k sume sa pripočíta cena za dni navyše
           suma_spolu = case when cena_typ = 'spolu' then suma_spolu + coalesce(p_cena, 0) else suma_spolu end
     where id = v_u.id;
    if v_z.datum_do is not null and p_datum > v_z.datum_do then
      update public.zmluvy set datum_do = p_datum where id = p_zmluva_id;
    end if;
    v_popis := format('Predĺženie: %s %s (%s) do %s (pôvodne do %s)', v_a.znacka, v_a.model, coalesce(v_u.ecv_v_case, v_a.ecv, v_a.vin),
                      to_char(p_datum, fd), to_char(v_u.datum_do, fd))
               || case when v_u.cena_typ = 'spolu' then format(', za dni navyše %s € bez DPH', replace(p_cena::text, '.', ',')) else '' end;

  elsif p_typ = 'predlzenie' then
    if v_z.datum_do is null then raise exception 'Zmluva je na dobu neurčitú, predĺženie nie je potrebné.'; end if;
    if p_datum <= v_z.datum_do then
      raise exception 'Nový koniec zmluvy musí byť neskôr ako doterajší (%).', to_char(v_z.datum_do, fd);
    end if;
    if exists (select 1 from public.zmluvy_vozidla where zmluva_id = p_zmluva_id and datum_do = v_z.datum_do and cena_typ = 'spolu')
       and (p_cena is null or p_cena < 0) then
      raise exception 'Auto je za dohodnutú sumu. Zadajte cenu za dni navyše (bez DPH).';
    end if;
    if v_z.typ_zmluvy = 'kratkodoba' and p_cena is not null
       and (select count(*) from public.zmluvy_vozidla where zmluva_id = p_zmluva_id and datum_do = v_z.datum_do and cena_typ = 'spolu') > 1 then
      raise exception 'Pri viacerých autách za dohodnutú sumu predĺžte každé auto zvlášť (cena za dni navyše sa zadáva pri aute).';
    end if;
    update public.zmluvy_vozidla set datum_do = p_datum, zmena_dodatok_id = v_id,
           suma_spolu = case when cena_typ = 'spolu' then suma_spolu + coalesce(p_cena, 0) else suma_spolu end
     where zmluva_id = p_zmluva_id and datum_do = v_z.datum_do and not neodovzdane;
    get diagnostics v_pocet = row_count;
    if v_pocet = 0 then raise exception 'Na zmluve nie je žiadne auto až do konca zmluvy, nie je čo predĺžiť.'; end if;
    update public.zmluvy set datum_do = p_datum where id = p_zmluva_id;
    v_popis := format('Predĺženie zmluvy do %s (pôvodne do %s)', to_char(p_datum, fd), to_char(v_z.datum_do, fd))
               || case when p_cena is not null then format(', za dni navyše %s € bez DPH', replace(p_cena::text, '.', ',')) else '' end;

  elsif p_typ = 'skorsie_vratenie' then
    if exists (select 1 from public.zmluvy_vozidla where zmluva_id = p_zmluva_id and (p_usek_id is null or id = p_usek_id)
                and not neodovzdane and datum_od > p_datum and (datum_do is null or datum_do > p_datum)) then
      raise exception 'Auto nemôže byť vrátené skôr, ako ho zákazník prevzal.';
    end if;
    select string_agg(coalesce(u.ecv_v_case, a.ecv, a.vin), ', ') into v_text_auta
      from public.zmluvy_vozidla u join public.auta a on a.id = u.auto_id
     where u.zmluva_id = p_zmluva_id and (p_usek_id is null or u.id = p_usek_id) and not u.neodovzdane and (u.datum_do is null or u.datum_do > p_datum);
    update public.zmluvy_vozidla set datum_do = p_datum, zmena_dodatok_id = v_id
     where zmluva_id = p_zmluva_id and (p_usek_id is null or id = p_usek_id) and not neodovzdane and (datum_do is null or datum_do > p_datum);
    get diagnostics v_pocet = row_count;
    if v_pocet = 0 then raise exception 'Auto sa podľa zmluvy vracia skôr alebo v ten istý deň. Skoršie vrátenie musí byť pred doterajším koncom.'; end if;
    -- ak už žiadne auto nebeží dlhšie, skráti sa aj zmluva
    if not exists (select 1 from public.zmluvy_vozidla where zmluva_id = p_zmluva_id and not neodovzdane and (datum_do is null or datum_do > p_datum)) then
      update public.zmluvy set datum_do = (select max(datum_do) from public.zmluvy_vozidla where zmluva_id = p_zmluva_id and not neodovzdane) where id = p_zmluva_id;
    end if;
    v_popis := format('Vrátenie vozidla: %s, posledný deň nájmu %s', v_text_auta, to_char(p_datum, fd));

  else -- vymena_vozidla, zmena_ceny
    if p_usek_id is null then raise exception 'Vyberte auto na zmluve.'; end if;
    if p_datum <= v_u.datum_od then
      raise exception 'Dátum musí byť neskôr ako začiatok nájmu tohto auta (%).', to_char(v_u.datum_od, fd);
    end if;
    if v_u.datum_do is not null and p_datum > v_u.datum_do then
      raise exception 'Auto je na zmluve iba do %.', to_char(v_u.datum_do, fd);
    end if;
    if v_u.cena_typ = 'spolu' then
      raise exception 'Auto je na krátkodobej zmluve za dohodnutú sumu za celé obdobie. Výmenu auta alebo zmenu ceny tu nie je možné rozdeliť podľa dní. Dohodnite s účtovníčkou, ako ju vyfakturovať.';
    end if;
    if p_typ = 'vymena_vozidla' then
      if p_auto_id is null or p_auto_id = v_u.auto_id then raise exception 'Vyberte nové auto.'; end if;
      select * into v_a2 from public.auta where id = p_auto_id;
    else
      if p_cena is null or p_cena = (case when v_u.cena_typ = 'denna' then v_u.denna_cena else v_u.mesacna_cena end) then
        raise exception 'Zadajte novú %.', case when v_u.cena_typ = 'denna' then 'cenu za deň' else 'mesačnú cenu' end;
      end if;
    end if;
    if p_cena is not null and p_cena < 0 then raise exception 'Cena nemôže byť záporná.'; end if;
    update public.zmluvy_vozidla set datum_do = p_datum - 1, zmena_dodatok_id = v_id where id = v_u.id;
    if v_u.cena_typ = 'denna' then
      insert into public.zmluvy_vozidla (zmluva_id, auto_id, datum_od, datum_do, mesacna_cena, dodatok_id, cena_typ, denna_cena)
      values (p_zmluva_id, coalesce(p_auto_id, v_u.auto_id), p_datum, v_u.datum_do, 0, v_id, 'denna', coalesce(p_cena, v_u.denna_cena));
    else
      insert into public.zmluvy_vozidla (zmluva_id, auto_id, datum_od, datum_do, mesacna_cena, dodatok_id)
      values (p_zmluva_id, coalesce(p_auto_id, v_u.auto_id), p_datum, v_u.datum_do, coalesce(p_cena, v_u.mesacna_cena), v_id);
    end if;
    if v_u.cena_typ = 'denna' then
      v_popis := format('%s od %s: %s %s (%s)%s, za deň %s € → %s €',
        case p_typ when 'vymena_vozidla' then 'Výmena vozidla' else 'Zmena ceny' end, to_char(p_datum, fd), v_a.znacka, v_a.model,
        coalesce(v_u.ecv_v_case, v_a.ecv, v_a.vin),
        case when p_typ = 'vymena_vozidla' then format(' za %s %s (%s)', v_a2.znacka, v_a2.model, coalesce(v_a2.ecv, v_a2.vin)) else '' end,
        replace(v_u.denna_cena::text, '.', ','), replace(coalesce(p_cena, v_u.denna_cena)::text, '.', ','));
    elsif p_typ = 'vymena_vozidla' then
      v_popis := format('Výmena vozidla od %s: %s %s (%s) za %s %s (%s), mesačne %s € → %s €',
        to_char(p_datum, fd), v_a.znacka, v_a.model, coalesce(v_u.ecv_v_case, v_a.ecv, v_a.vin),
        v_a2.znacka, v_a2.model, coalesce(v_a2.ecv, v_a2.vin),
        replace(v_u.mesacna_cena::text, '.', ','), replace(coalesce(p_cena, v_u.mesacna_cena)::text, '.', ','));
    else
      v_popis := format('Zmena ceny od %s: %s %s (%s), mesačne %s € → %s €', to_char(p_datum, fd), v_a.znacka, v_a.model,
        coalesce(v_u.ecv_v_case, v_a.ecv, v_a.vin), replace(v_u.mesacna_cena::text, '.', ','), replace(p_cena::text, '.', ','));
    end if;
  end if;

  if nullif(trim(coalesce(p_poznamka, '')), '') is not null then v_popis := v_popis || '. ' || trim(p_poznamka); end if;
  update public.dodatky set popis = v_popis where id = v_id;
  perform set_config('app.dodatok', '0', true);
  if p_typ = 'skorsie_vratenie' then
    perform public.zapis_historiu('zmluvy', p_zmluva_id, 'vrátenie', format('Zmluva %s: %s', v_z.cislo, v_popis));
  else
    perform public.zapis_historiu('zmluvy', p_zmluva_id, 'dodatok', format('Zmluva %s, dodatok č. %s: %s', v_z.cislo, v_poradie, v_popis));
  end if;
  return v_id;
end $$;

create or replace function public.pridaj_dodatok(p_zmluva_id bigint, p_typ text, p_datum date, p_usek_id bigint default null,
  p_auto_id bigint default null, p_cena numeric default null, p_poznamka text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  return public._pridaj_dodatok(p_zmluva_id, p_typ, p_datum, p_usek_id, p_auto_id, p_cena, p_poznamka, v_uid);
end $$;

create or replace function public.zmaz_zmluvu(p_zmluva_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_cislo text;
begin
  select cislo into v_cislo from public.zmluvy where id = p_zmluva_id;
  if not found then raise exception 'Zmluva neexistuje.'; end if;
  if exists (select 1 from public.faktury where zmluva_id = p_zmluva_id) then
    raise exception 'Zmluva % už má faktúry, nie je možné ju zmazať. Ukončite ju dodatkom (skoršie vrátenie).', v_cislo;
  end if;
  perform set_config('app.dodatok', '1', true);
  update public.zmluvy_vozidla set dodatok_id = null, zmena_dodatok_id = null where zmluva_id = p_zmluva_id;
  delete from public.zmluvy_prilohy where zmluva_id = p_zmluva_id;
  delete from public.dodatky where zmluva_id = p_zmluva_id;
  delete from public.splatky where zmluva_id = p_zmluva_id;
  delete from public.zmluvy_vozidla where zmluva_id = p_zmluva_id;
  delete from public.zmluvy where id = p_zmluva_id;
  perform set_config('app.dodatok', '0', true);
  perform public.zapis_historiu('zmluvy', p_zmluva_id, 'zmazanie', format('Zmluva %s bola zmazaná (nemala faktúry).', v_cislo));
end $$;


-- ---------- Náhradné vozidlá: splátkový kalendár (verzia 37) ----------
-- Všetko sa uloží naraz alebo vôbec: odberateľ (podľa IČO), auto (podľa VIN), kalendár a splátky.
-- p = { cislo, poznamka, odberatel_id | odberatel: {…}, auto: { vin, ecv, znacka, model },
--       splatky: [{ poradie, datum_dodania, datum_splatnosti, obdobie_od, obdobie_do, zaklad, dph_sadzba, dph, spolu, fakturovat }] }
-- odberatel spolu s odberatel_id = účtovník potvrdil opravu údajov existujúceho odberateľa podľa registrov.
create or replace function public.vytvor_nahradne(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_cislo text := nullif(trim(coalesce(p ->> 'cislo', '')), '');
  v_o jsonb := p -> 'odberatel';
  v_oid bigint := (p ->> 'odberatel_id')::bigint;
  v_a public.auta;
  v_vin text := upper(replace(coalesce(p -> 'auto' ->> 'vin', ''), ' ', ''));
  v_ecv text := upper(regexp_replace(coalesce(p -> 'auto' ->> 'ecv', ''), '[\s-]', '', 'g'));
  v_ine public.auta;
  v_id bigint; v_usek bigint;
  v_od date; v_do date; v_cena numeric; v_n int; v_f int; v_medzera boolean;
begin
  if v_cislo is null then raise exception 'Zadajte číslo splátkového kalendára.'; end if;
  if exists (select 1 from public.zmluvy where cislo = v_cislo) then
    raise exception 'Splátkový kalendár alebo zmluva s číslom % už je v databáze.', v_cislo;
  end if;
  if coalesce(jsonb_typeof(p -> 'splatky'), '') <> 'array' or jsonb_array_length(p -> 'splatky') = 0 then
    raise exception 'V kalendári nie je žiadna splátka.';
  end if;

  if v_oid is null and v_o is not null then
    select id into v_oid from public.odberatelia where ico = v_o ->> 'ico';
    if v_oid is not null then v_o := null; end if;  -- medzitým ho už niekto založil, jeho údaje sa neprepisujú
  end if;
  if v_oid is null then
    if v_o is null then raise exception 'Chýba odberateľ.'; end if;
    insert into public.odberatelia (typ, nazov, ico, dic, ic_dph, ulica, mesto, psc, krajina, email, telefon, register, peppol_id, efaktura, efaktura_overene, zdroj_udajov)
    values ('firma', v_o ->> 'nazov', v_o ->> 'ico', v_o ->> 'dic', v_o ->> 'ic_dph', v_o ->> 'ulica', v_o ->> 'mesto', v_o ->> 'psc',
            coalesce(v_o ->> 'krajina', 'SK'), v_o ->> 'email', v_o ->> 'telefon', v_o ->> 'register', v_o ->> 'peppol_id',
            coalesce(v_o ->> 'efaktura', 'neovereny'), case when coalesce(v_o ->> 'efaktura', 'neovereny') <> 'neovereny' then now() end, v_o ->> 'zdroj_udajov')
    returning id into v_oid;
  elsif v_o is not null then
    update public.odberatelia
       set nazov = coalesce(v_o ->> 'nazov', nazov), dic = coalesce(v_o ->> 'dic', dic), ic_dph = coalesce(v_o ->> 'ic_dph', ic_dph),
           ulica = coalesce(v_o ->> 'ulica', ulica), mesto = coalesce(v_o ->> 'mesto', mesto), psc = coalesce(v_o ->> 'psc', psc),
           peppol_id = coalesce(v_o ->> 'peppol_id', peppol_id), efaktura = coalesce(v_o ->> 'efaktura', efaktura),
           efaktura_overene = case when v_o ->> 'efaktura' is not null then now() else efaktura_overene end
     where id = v_oid;
    if not found then raise exception 'Odberateľ neexistuje.'; end if;
  end if;

  v_ecv := case when v_ecv ~ '^[A-Z0-9]{7}$' then substr(v_ecv, 1, 2) || ' ' || substr(v_ecv, 3) else v_ecv end;
  select * into v_a from public.auta where vin = v_vin;
  select * into v_ine from public.auta where ecv = v_ecv and vin <> v_vin and stav <> 'vyradene' limit 1;
  -- staršie EČV toho istého auta (tabuľky už medzitým prešli inam) nevadí, údaje v evidencii sa nemenia
  if v_ine.id is not null and not exists (select 1 from public.ecv_historia where auto_id = v_a.id and ecv = v_ecv) then
    raise exception 'EČV % má v databáze iné auto (% %, VIN %). Skontrolujte VIN a EČV v PDF. Ak sa tabuľky naozaj presunuli, najprv zapíšte zmenu EČV v záložke Autá.',
      v_ecv, v_ine.znacka, v_ine.model, v_ine.vin;
  end if;
  select * into v_a from public.auta where vin = v_vin;
  if not found then
    if v_vin !~ '^[A-HJ-NPR-Z0-9]{17}$' then raise exception 'VIN musí mať 17 znakov bez písmen I, O a Q.'; end if;
    insert into public.auta (vin, ecv, znacka, model) values (v_vin, v_ecv, p -> 'auto' ->> 'znacka', p -> 'auto' ->> 'model') returning * into v_a;
  elsif not exists (select 1 from public.ecv_historia where auto_id = v_a.id and ecv = v_ecv) then
    -- iné EČV ako v evidencii: platí od začiatku kalendára. Ak je v evidencii EČV s novším dátumom, ostáva to z evidencie.
    select least(min((e ->> 'obdobie_od')::date), public._dnes()) into v_od from jsonb_array_elements(p -> 'splatky') e;
    if not exists (select 1 from public.ecv_historia where auto_id = v_a.id and platne_do is null and platne_od >= v_od) then
      select greatest(v_od, max(platne_do) + 1) into v_od from public.ecv_historia where auto_id = v_a.id or ecv = v_ecv;
      perform public._zmen_ecv(v_a.id, v_ecv, v_od, null, null, format('Podľa splátkového kalendára %s', v_cislo), v_uid);
    end if;
  end if;

  select min((e ->> 'obdobie_od')::date), max((e ->> 'obdobie_do')::date), count(*), count(*) filter (where (e ->> 'fakturovat')::boolean)
    into v_od, v_do, v_n, v_f from jsonb_array_elements(p -> 'splatky') e;
  select bool_or(od <= pred) into v_medzera
    from (select (e ->> 'obdobie_od')::date as od, lag((e ->> 'obdobie_do')::date) over (order by (e ->> 'obdobie_od')::date) as pred
            from jsonb_array_elements(p -> 'splatky') e) x;
  if v_medzera then raise exception 'Obdobia splátok sa prekrývajú.'; end if;
  -- obvyklá splátka = najčastejšia suma (iba na zobrazenie, fakturuje sa vždy suma z kalendára)
  select z into v_cena from (select (e ->> 'zaklad')::numeric as z from jsonb_array_elements(p -> 'splatky') e) x group by z order by count(*) desc, z desc limit 1;

  perform set_config('app.dodatok', '1', true);
  insert into public.zmluvy (cislo, odberatel_id, datum_od, datum_do, fakturacia, poznamka, vytvoril_id, typ_zmluvy)
  values (v_cislo, v_oid, v_od, v_do, 'vopred', nullif(trim(coalesce(p ->> 'poznamka', '')), ''), v_uid, 'nahradne') returning id into v_id;
  insert into public.zmluvy_vozidla (zmluva_id, auto_id, datum_od, datum_do, mesacna_cena, cena_typ)
  values (v_id, v_a.id, v_od, v_do, v_cena, 'kalendar') returning id into v_usek;
  insert into public.splatky (zmluva_id, usek_id, poradie, mesiac, datum_dodania, datum_splatnosti, obdobie_od, obdobie_do, zaklad, dph_sadzba, dph, spolu, fakturovat)
  select v_id, v_usek, (e ->> 'poradie')::int, date_trunc('month', (e ->> 'datum_dodania')::timestamp)::date, (e ->> 'datum_dodania')::date,
         (e ->> 'datum_splatnosti')::date, (e ->> 'obdobie_od')::date, (e ->> 'obdobie_do')::date, (e ->> 'zaklad')::numeric,
         (e ->> 'dph_sadzba')::numeric, (e ->> 'dph')::numeric, (e ->> 'spolu')::numeric, coalesce((e ->> 'fakturovat')::boolean, false)
    from jsonb_array_elements(p -> 'splatky') e;
  perform set_config('app.dodatok', '0', true);
  perform public.zapis_historiu('zmluvy', v_id, 'nová zmluva',
    format('Splátkový kalendár %s, %s %s (%s), %s – %s, splátok %s, z toho do fakturačnej dávky %s', v_cislo, v_a.znacka, v_a.model, v_ecv,
      to_char(v_od, 'DD.MM.YYYY'), to_char(v_do, 'DD.MM.YYYY'), v_n, v_f));
  return v_id;
end $$;

-- ---------- Predaj vozidla (verzia 39) --------------------------------
-- Deň predaja je posledný deň, keď auto patrilo Autoleasu, a teda aj posledný možný deň nájmu (rovnako ako deň
-- vrátenia ho platí doterajší zákazník). Predaj ukončí všetky nájmy, ktoré idú za tento deň: zmluvy, krátkodobé
-- zmluvy aj splátkové kalendáre náhradných vozidiel. Peniaze sa neriešia zvlášť: skrátením nájmu klesne nárok a
-- ak bolo obdobie po predaji už vyfakturované, fakturačná dávka navrhne dobropis rovnako ako pri vrátení vozidla.
--
-- p_najmy = [{ "usek_id": 1, "datum": "2026-12-10", "suma": 300 }]
--   datum = posledný deň nájmu, ak sa auto vrátilo skôr ako v deň predaja (prázdne = deň predaja)
--   suma  = nová dohodnutá suma, povinná iba pri krátkodobej zmluve za dohodnutú sumu
-- Vráti ID predaja.
create or replace function public._predaj_vozidla(p_auto_id bigint, p_datum date, p_najmy jsonb, p_poznamka text, p_uid bigint)
returns bigint language plpgsql set search_path = public as $$
declare
  v_a public.auta;
  v_u record;
  v_n jsonb;
  v_datum date;
  v_dod bigint;
  v_id bigint;
  v_ukoncene jsonb := '[]'::jsonb;
  v_zmluvy text[] := '{}';
  v_text text;
  fd text := 'DD.MM.YYYY';
begin
  select * into v_a from public.auta where id = p_auto_id for update;
  if not found then raise exception 'Auto neexistuje.'; end if;
  if v_a.predane_dna is not null then raise exception 'Auto už je zapísané ako predané (%).', to_char(v_a.predane_dna, fd); end if;
  if p_datum is null then raise exception 'Zadajte deň predaja.'; end if;
  if p_datum > current_date then raise exception 'Deň predaja nemôže byť v budúcnosti. Predaj zapíšte, až keď sa auto naozaj predá.'; end if;
  if exists (select 1 from public.prenajmy where auto_id = p_auto_id and stav in ('rezervacia', 'aktivny')) then
    raise exception 'Auto má otvorený prenájom v Archíve prenájmov. Najprv tam zapíšte Vrátenie auta alebo prenájom zrušte.';
  end if;

  perform set_config('app.dodatok', '1', true);
  for v_u in
    select u.*, z.cislo, z.datum_od as z_od, z.datum_do as z_do, coalesce(u.ecv_v_case, v_a.ecv, v_a.vin) as oznacenie
      from public.zmluvy_vozidla u join public.zmluvy z on z.id = u.zmluva_id
     where u.auto_id = p_auto_id and not u.neodovzdane and (u.datum_do is null or u.datum_do > p_datum)
     order by u.datum_od, u.id
       for update of u, z
  loop
    v_text := format('Predaj vozidla %s', to_char(p_datum, fd));
    select e into v_n from jsonb_array_elements(coalesce(p_najmy, '[]'::jsonb)) e where (e ->> 'usek_id')::bigint = v_u.id;
    if v_u.datum_od > p_datum then
      -- nájom sa mal začať až po predaji: auto sa zákazníkovi neodovzdá
      insert into public.dodatky (zmluva_id, poradie, typ, ucinnost, popis, vytvoril_id)
      values (v_u.zmluva_id, 0, 'skorsie_vratenie', p_datum,
              format('Vozidlo %s sa neodovzdá, nájom sa mal začať %s. %s', v_u.oznacenie, to_char(v_u.datum_od, fd), v_text), p_uid)
      returning id into v_dod;
      update public.zmluvy_vozidla set neodovzdane = true, datum_do = datum_od, zmena_dodatok_id = v_dod where id = v_u.id;
      perform public.zapis_historiu('zmluvy', v_u.zmluva_id, 'vrátenie', format('Zmluva %s: %s', v_u.cislo, (select popis from public.dodatky where id = v_dod)));
    else
      v_datum := coalesce(nullif(v_n ->> 'datum', '')::date, p_datum);
      if v_datum > p_datum then
        raise exception 'Zmluva %: posledný deň nájmu nemôže byť po dni predaja (%).', v_u.cislo, to_char(p_datum, fd);
      end if;
      if v_datum < v_u.datum_od then
        raise exception 'Zmluva %: posledný deň nájmu nemôže byť pred jeho začiatkom (%).', v_u.cislo, to_char(v_u.datum_od, fd);
      end if;
      if v_u.cena_typ = 'spolu' and coalesce((v_n ->> 'suma')::numeric, -1) not between 0 and v_u.suma_spolu then
        raise exception 'Zmluva % je za dohodnutú sumu. Zadajte sumu za skutočné dni nájmu (0 až % € bez DPH).', v_u.cislo, replace(v_u.suma_spolu::text, '.', ',');
      end if;
      if v_u.cena_typ = 'spolu' and round((v_n ->> 'suma')::numeric, 2) <> v_u.suma_spolu then
        v_text := v_text || format(', dohodnutá suma %s € → %s € bez DPH', replace(v_u.suma_spolu::text, '.', ','), replace(round((v_n ->> 'suma')::numeric, 2)::text, '.', ','));
      end if;
      v_dod := public._pridaj_dodatok(v_u.zmluva_id, 'skorsie_vratenie', v_datum, v_u.id, null, null, v_text, p_uid);
      perform set_config('app.dodatok', '1', true);
      if v_u.cena_typ = 'spolu' then
        update public.zmluvy_vozidla set suma_spolu = round((v_n ->> 'suma')::numeric, 2) where id = v_u.id;
      end if;
    end if;
    v_ukoncene := v_ukoncene || jsonb_build_object('usek_id', v_u.id, 'zmluva_id', v_u.zmluva_id, 'dodatok_id', v_dod,
      'datum_do', v_u.datum_do, 'suma_spolu', v_u.suma_spolu, 'zmena_dodatok_id', v_u.zmena_dodatok_id, 'zmluva_datum_do', v_u.z_do);
    if not v_u.cislo = any(v_zmluvy) then v_zmluvy := v_zmluvy || v_u.cislo; end if;
  end loop;
  -- zmluva, na ktorej po predaji nebeží žiadne auto, sa končí posledným dňom nájmu
  update public.zmluvy z
     set datum_do = coalesce((select max(u.datum_do) from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane), z.datum_od)
   where z.id in (select (e ->> 'zmluva_id')::bigint from jsonb_array_elements(v_ukoncene) e)
     and not exists (select 1 from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane and (u.datum_do is null or u.datum_do > p_datum));
  perform set_config('app.dodatok', '0', true);

  insert into public.predaje (auto_id, datum, poznamka, zapisal_id, ukoncene)
  values (p_auto_id, p_datum, nullif(trim(coalesce(p_poznamka, '')), ''), p_uid, v_ukoncene) returning id into v_id;
  perform set_config('app.bez_historie', '1', true);
  update public.auta set predane_dna = p_datum where id = p_auto_id;
  perform set_config('app.bez_historie', '', true);
  perform public.zapis_historiu('auta', p_auto_id, 'predaj', format('Vozidlo predané %s%s%s', to_char(p_datum, fd),
    case when cardinality(v_zmluvy) > 0 then '. Ukončený nájom na zmluvách: ' || array_to_string(v_zmluvy, ', ') else '' end,
    coalesce('. ' || nullif(trim(p_poznamka), ''), '')));
  return v_id;
end $$;

-- Kontrola pred predajom. Predaj sa v databáze naozaj vykoná a hneď vráti späť, takže náhľad ukazuje presne to,
-- čo by po uložení navrhla fakturačná dávka. Nič sa neuloží.
create or replace function public.predaj_vozidla_nahlad(p_auto_id bigint, p_datum date, p_najmy jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_najmy jsonb; v_prenajmy jsonb; v_faktury jsonb; v_doplnene jsonb;
  v_doklady jsonb := '[]'::jsonb;
  v_z record;
  v_tento date := date_trunc('month', current_date::timestamp)::date;
  v_mesiac date;
begin
  if p_datum is null then raise exception 'Zadajte deň predaja.'; end if;
  -- nájmy, ktoré idú za deň predaja
  select coalesce(jsonb_agg(jsonb_build_object('usek_id', u.id, 'zmluva_id', z.id, 'cislo', z.cislo, 'typ_zmluvy', z.typ_zmluvy,
           'odberatel', o.nazov, 'datum_od', u.datum_od, 'datum_do', u.datum_do, 'cena_typ', u.cena_typ, 'suma_spolu', u.suma_spolu,
           'buduci', u.datum_od > p_datum, 'prebieha', u.datum_do is null or u.datum_do >= current_date) order by u.datum_od, u.id), '[]'::jsonb)
    into v_najmy
    from public.zmluvy_vozidla u join public.zmluvy z on z.id = u.zmluva_id join public.odberatelia o on o.id = z.odberatel_id
   where u.auto_id = p_auto_id and not u.neodovzdane and (u.datum_do is null or u.datum_do > p_datum);
  -- staré krátkodobé prenájmy (archív): otvorené predaj blokujú, vyfakturované po dni predaja treba opraviť v POHODE
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'odberatel', o.nazov, 'datum_od', p.datum_od, 'datum_do', p.datum_do,
           'otvoreny', p.stav <> 'ukonceny', 'faktura', f.cislo) order by p.datum_od), '[]'::jsonb)
    into v_prenajmy
    from public.prenajmy p join public.odberatelia o on o.id = p.odberatel_id
    left join public.faktury f on f.prenajom_id = p.id and f.stav = 'vystavena'
   where p.auto_id = p_auto_id and (p.stav in ('rezervacia', 'aktivny') or (p.stav = 'ukonceny' and p.datum_do > p_datum));
  -- faktúry, v ktorých je toto auto vyfakturované aj za dni po predaji
  select coalesce(jsonb_agg(distinct jsonb_build_object('cislo', f.cislo, 'zmluva_cislo', z.cislo, 'obdobie_od', pf.obdobie_od, 'obdobie_do', pf.obdobie_do)), '[]'::jsonb)
    into v_faktury
    from public.polozky_faktury pf join public.faktury f on f.id = pf.faktura_id
    join public.zmluvy_vozidla u on u.id = pf.usek_id join public.zmluvy z on z.id = u.zmluva_id
   where u.auto_id = p_auto_id and f.typ = 'faktura' and f.stav = 'vystavena' and pf.obdobie_do > p_datum;

  if exists (select 1 from jsonb_array_elements(v_prenajmy) e where (e ->> 'otvoreny')::boolean) then
    return jsonb_build_object('najmy', v_najmy, 'prenajmy', v_prenajmy, 'faktury', v_faktury, 'doklady', v_doklady);
  end if;
  -- pri dohodnutej sume, ktorú používateľ ešte nezadal, sa počíta s doterajšou sumou
  select coalesce(jsonb_agg(jsonb_build_object('usek_id', n -> 'usek_id', 'datum', e ->> 'datum',
           'suma', coalesce(e ->> 'suma', n ->> 'suma_spolu'))), '[]'::jsonb) into v_doplnene
    from jsonb_array_elements(v_najmy) n
    left join jsonb_array_elements(coalesce(p_najmy, '[]'::jsonb)) e on (e ->> 'usek_id')::bigint = (n ->> 'usek_id')::bigint;
  begin
    perform public._predaj_vozidla(p_auto_id, p_datum, v_doplnene, null, v_uid);
    for v_z in select distinct z.id, z.fakturacia, z.typ_zmluvy from public.zmluvy z join public.zmluvy_vozidla u on u.zmluva_id = z.id where u.auto_id = p_auto_id loop
      -- až do poslednej dávky, v ktorej sa objaví dobropis za už vyfakturované mesiace
      select greatest(v_tento, (max(pf.mesiac) + case when v_z.fakturacia = 'pozadu' then interval '1 month' else interval '0' end)::date) into v_mesiac
        from public.polozky_faktury pf join public.zmluvy_vozidla u on u.id = pf.usek_id where u.zmluva_id = v_z.id and u.auto_id = p_auto_id;
      select v_doklady || coalesce(jsonb_agg(jsonb_build_object('zmluva_id', x.zmluva_id, 'zmluva_cislo', x.zmluva_cislo, 'odberatel', x.odberatel,
               'mesiac', x.mesiac, 'obdobie_od', x.obdobie_od, 'obdobie_do', x.obdobie_do, 'dni', x.dni, 'narok', x.narok,
               'vyfakturovane', x.vyfakturovane, 'rozdiel', x.rozdiel, 'po_lehote', x.po_lehote, 'popis', x.popis, 'davka', x.davka) order by x.mesiac), '[]'::jsonb)
        into v_doklady
        from (select n.*, greatest(v_tento, case when v_z.typ_zmluvy = 'kratkodoba' then v_tento
                       when v_z.fakturacia = 'pozadu' then (n.mesiac + interval '1 month')::date else n.mesiac end) as davka
                from public.polozky_navrhu(v_mesiac, current_date, v_z.id) n
                join public.zmluvy_vozidla u on u.id = n.usek_id and u.auto_id = p_auto_id) x
       where x.rozdiel < 0 or x.davka = v_tento;
    end loop;
    raise exception using errcode = 'ZZ039', message = 'iba náhľad';
  exception when sqlstate 'ZZ039' then
    null; -- všetky zmeny z tohto bloku sa vrátili späť
  end;
  return jsonb_build_object('najmy', v_najmy, 'prenajmy', v_prenajmy, 'faktury', v_faktury, 'doklady', v_doklady);
end $$;

-- Zápis predaja. p_najmy musí obsahovať každý nájom, ktorý sa predajom ukončí (používateľ ho videl a potvrdil).
create or replace function public.predaj_vozidla(p_auto_id bigint, p_datum date, p_najmy jsonb default '[]'::jsonb, p_poznamka text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
begin
  if exists (select 1 from public.zmluvy_vozidla u where u.auto_id = p_auto_id and not u.neodovzdane and (u.datum_do is null or u.datum_do > p_datum)
              and not exists (select 1 from jsonb_array_elements(coalesce(p_najmy, '[]'::jsonb)) e where (e ->> 'usek_id')::bigint = u.id)) then
    raise exception 'Zmluvy tohto auta sa medzitým zmenili. Zavrite okno a otvorte predaj znova.';
  end if;
  return public._predaj_vozidla(p_auto_id, p_datum, p_najmy, p_poznamka, v_uid);
end $$;

-- Zrušenie omylom zapísaného predaja: auto sa vráti do evidencie a nájmy, ktoré predaj ukončil, pokračujú ako predtým.
-- Ak medzitým vznikol dobropis, dávka navrhne doúčtovanie. Vráti čísla zmlúv, ktoré sa obnoviť nedali (medzitým sa zmenili).
create or replace function public.zrus_predaj(p_auto_id bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_p public.predaje;
  v_e jsonb;
  v_neobnovene text[] := '{}';
begin
  select * into v_p from public.predaje where auto_id = p_auto_id and zrusene is null for update;
  if not found then raise exception 'Auto nie je zapísané ako predané.'; end if;
  perform set_config('app.bez_historie', '1', true);
  update public.auta set predane_dna = null where id = p_auto_id;
  perform set_config('app.bez_historie', '', true);
  perform set_config('app.dodatok', '1', true);
  for v_e in select * from jsonb_array_elements(v_p.ukoncene) loop
    update public.zmluvy_vozidla
       set datum_do = (v_e ->> 'datum_do')::date, suma_spolu = (v_e ->> 'suma_spolu')::numeric,
           zmena_dodatok_id = (v_e ->> 'zmena_dodatok_id')::bigint, neodovzdane = false
     where id = (v_e ->> 'usek_id')::bigint and zmena_dodatok_id = (v_e ->> 'dodatok_id')::bigint;
    if not found then
      v_neobnovene := v_neobnovene || (select cislo from public.zmluvy where id = (v_e ->> 'zmluva_id')::bigint);
      continue;
    end if;
    update public.zmluvy z
       set datum_do = case when v_e ->> 'zmluva_datum_do' is null then null else greatest(z.datum_do, (v_e ->> 'zmluva_datum_do')::date) end
     where z.id = (v_e ->> 'zmluva_id')::bigint;
    update public.dodatky set popis = popis || format(' (ZRUŠENÉ %s, predaj bol zapísaný omylom)', to_char(current_date, 'DD.MM.YYYY'))
     where id = (v_e ->> 'dodatok_id')::bigint;
    perform public.zapis_historiu('zmluvy', (v_e ->> 'zmluva_id')::bigint, 'zrušenie predaja',
      format('Zmluva %s pokračuje ako pred predajom vozidla.', (select cislo from public.zmluvy where id = (v_e ->> 'zmluva_id')::bigint)));
  end loop;
  perform set_config('app.dodatok', '0', true);
  update public.predaje set zrusene = now(), zrusil_id = v_uid where id = v_p.id;
  perform public.zapis_historiu('auta', p_auto_id, 'zrušenie predaja', format('Predaj zo dňa %s zrušený, vozidlo je späť v evidencii', to_char(v_p.datum, 'DD.MM.YYYY')));
  return nullif(array_to_string(v_neobnovene, ', '), '');
end $$;

-- ---------- PDF zmluvy a stav podpisu ---------------------------------
create or replace function public._overeny_pouzivatel() returns bigint
language plpgsql stable set search_path = public as $$
declare v_uid bigint := public.aktualny_pouzivatel_id();
begin
  if v_uid is null or not exists (select 1 from public.pouzivatelia where id = v_uid and aktivny) then
    raise exception 'Vyberte, kto pracuje (vľavo dole „Pracuje“).';
  end if;
  return v_uid;
end $$;

drop function if exists public.pridaj_prilohu(bigint, text, text);
drop function if exists public.pridaj_prilohu(bigint, text, text, bigint);
-- PDF v úložisku: p_obsah = null, p_ulozisko = cesta, p_velkost = veľkosť (server PDF skontroloval pred nahraním).
create or replace function public.pridaj_prilohu(p_zmluva_id bigint, p_nazov text, p_obsah text, p_dodatok_id bigint default null,
  p_ulozisko text default null, p_velkost int default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_data bytea;
  v_id bigint;
  v_cislo text;
  v_dodatok int;
begin
  select cislo into v_cislo from public.zmluvy where id = p_zmluva_id;
  if not found then raise exception 'Zmluva neexistuje.'; end if;
  if p_dodatok_id is not null then
    select poradie into v_dodatok from public.dodatky where id = p_dodatok_id and zmluva_id = p_zmluva_id;
    if not found then raise exception 'Dodatok k tejto zmluve neexistuje.'; end if;
  end if;
  if p_ulozisko is not null then
    if coalesce(p_velkost, 0) <= 0 or p_velkost > 10 * 1024 * 1024 then raise exception 'Súbor je prázdny alebo väčší ako 10 MB.'; end if;
    insert into public.zmluvy_prilohy (zmluva_id, nazov_suboru, velkost, obsah, ulozisko, nahral_id, dodatok_id)
    values (p_zmluva_id, left(coalesce(nullif(trim(p_nazov), ''), 'zmluva.pdf'), 200), p_velkost, null, p_ulozisko, v_uid, p_dodatok_id)
    returning id into v_id;
    v_data := ''::bytea;
  else
    begin
      v_data := decode(regexp_replace(coalesce(p_obsah, ''), '\s', '', 'g'), 'base64');
    exception when others then
      raise exception 'Súbor sa nepodarilo načítať.';
    end;
    if length(v_data) = 0 then raise exception 'Súbor je prázdny.'; end if;
    if length(v_data) > 10 * 1024 * 1024 then raise exception 'Súbor je väčší ako 10 MB. Naskenujte zmluvu v nižšom rozlíšení.'; end if;
    -- PRAVIDLO: prikladá sa iba PDF (súbor musí začínať hlavičkou %PDF)
    if substring(v_data from 1 for 4) <> '\x25504446'::bytea then raise exception 'Priložiť je možné iba súbor PDF.'; end if;
    insert into public.zmluvy_prilohy (zmluva_id, nazov_suboru, velkost, obsah, nahral_id, dodatok_id)
    values (p_zmluva_id, left(coalesce(nullif(trim(p_nazov), ''), 'zmluva.pdf'), 200), length(v_data), encode(v_data, 'base64'), v_uid, p_dodatok_id)
    returning id into v_id;
  end if;
  perform public.zapis_historiu('zmluvy', p_zmluva_id, 'príloha', format('Zmluva %s%s: priložené PDF „%s“ (%s kB)', v_cislo,
    case when v_dodatok is not null then format(', dodatok č. %s', v_dodatok) else '' end, p_nazov, ceil(coalesce(p_velkost, length(v_data)) / 1024.0)));
  return v_id;
end $$;

drop function if exists public.zmaz_prilohu(bigint);
-- Vráti cestu PDF v úložisku (server ho po zmazaní záznamu zmaže z úložiska).
create or replace function public.zmaz_prilohu(p_priloha_id bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_p record;
begin
  select pr.id, pr.zmluva_id, pr.dodatok_id, pr.nazov_suboru, pr.ulozisko, z.cislo, z.podpisana, d.podpisany as dodatok_podpisany into v_p
    from public.zmluvy_prilohy pr join public.zmluvy z on z.id = pr.zmluva_id
    left join public.dodatky d on d.id = pr.dodatok_id where pr.id = p_priloha_id;
  if not found then raise exception 'Príloha neexistuje.'; end if;
  if v_p.dodatok_id is null and v_p.podpisana
     and (select count(*) from public.zmluvy_prilohy where zmluva_id = v_p.zmluva_id and dodatok_id is null) = 1 then
    raise exception 'Zmluva je označená ako podpísaná. Posledné PDF nie je možné zmazať, najprv zrušte označenie podpisu.';
  end if;
  if v_p.dodatok_id is not null and v_p.dodatok_podpisany
     and (select count(*) from public.zmluvy_prilohy where dodatok_id = v_p.dodatok_id) = 1 then
    raise exception 'Dodatok je označený ako podpísaný. Posledné PDF nie je možné zmazať, najprv zrušte označenie podpisu.';
  end if;
  delete from public.zmluvy_prilohy where id = p_priloha_id;
  perform public.zapis_historiu('zmluvy', v_p.zmluva_id, 'príloha', format('Zmluva %s: zmazané PDF „%s“', v_p.cislo, v_p.nazov_suboru));
  return v_p.ulozisko;
end $$;

-- Presun staršieho PDF z databázy do úložiska (volá server po overenom nahraní). Bez zápisu do histórie.
create or replace function public.presun_prilohu_do_uloziska(p_priloha_id bigint, p_cesta text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_cesta, '') = '' then raise exception 'Chýba cesta v úložisku.'; end if;
  update public.zmluvy_prilohy set ulozisko = p_cesta, obsah = null where id = p_priloha_id and ulozisko is null;
end $$;

-- Účtovník zaškrtne, že priložená zmluva je kompletne podpísaná (alebo označenie zruší).
create or replace function public.oznac_podpis(p_zmluva_id bigint, p_podpisana boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_z public.zmluvy;
begin
  select * into v_z from public.zmluvy where id = p_zmluva_id for update;
  if not found then raise exception 'Zmluva neexistuje.'; end if;
  if v_z.podpisana = p_podpisana then return; end if;
  -- PRAVIDLO: podpísanú zmluvu je možné označiť iba vtedy, keď je priložené PDF
  if p_podpisana and not exists (select 1 from public.zmluvy_prilohy where zmluva_id = p_zmluva_id and dodatok_id is null) then
    raise exception 'Najprv priložte PDF podpísanej zmluvy.';
  end if;
  perform set_config('app.dodatok', '1', true);
  update public.zmluvy set podpisana = p_podpisana,
         podpisana_kedy = case when p_podpisana then now() end,
         podpisana_oznacil_id = case when p_podpisana then v_uid end
   where id = p_zmluva_id;
  perform set_config('app.dodatok', '0', true);
  perform public.zapis_historiu('zmluvy', p_zmluva_id, 'podpis',
    format('Zmluva %s %s', v_z.cislo, case when p_podpisana then 'označená ako kompletne podpísaná' else 'už nie je označená ako podpísaná' end));
end $$;

-- Podpis dodatku (verzia 16): iba s priloženým PDF dodatku. Fakturáciu neblokuje.
create or replace function public.oznac_podpis_dodatku(p_dodatok_id bigint, p_podpisany boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid bigint := public._overeny_pouzivatel();
  v_d public.dodatky;
  v_cislo text;
begin
  select * into v_d from public.dodatky where id = p_dodatok_id for update;
  if not found then raise exception 'Dodatok neexistuje.'; end if;
  if v_d.podpisany = p_podpisany then return; end if;
  if p_podpisany and not exists (select 1 from public.zmluvy_prilohy where dodatok_id = p_dodatok_id) then
    raise exception 'Najprv priložte PDF podpísaného dodatku.';
  end if;
  select cislo into v_cislo from public.zmluvy where id = v_d.zmluva_id;
  perform set_config('app.dodatok', '1', true);
  update public.dodatky set podpisany = p_podpisany,
         podpisany_kedy = case when p_podpisany then now() end,
         podpisany_oznacil_id = case when p_podpisany then v_uid end
   where id = p_dodatok_id;
  perform set_config('app.dodatok', '0', true);
  perform public.zapis_historiu('zmluvy', v_d.zmluva_id, 'podpis',
    format('Zmluva %s, dodatok č. %s %s', v_cislo, v_d.poradie, case when p_podpisany then 'označený ako podpísaný' else 'už nie je označený ako podpísaný' end));
end $$;

-- =====================================================================
-- PREHĽADY (views) pre aplikáciu
-- =====================================================================

drop view if exists public.v_prehlad, public.v_faktury, public.v_prenajmy, public.v_historia, public.v_zmluvy, public.v_zmluvy_vozidla;

-- Verzia 8: aplikácia nesleduje úhrady ani splatnosti (to robí POHODA).
-- Staršie „uhradené“ faktúry sa vrátia na „vystavené“, stĺpec s dátumom úhrady sa odstráni.
select set_config('app.bez_historie', '1', true);
update public.faktury set stav = 'vystavena' where stav = 'uhradena';
delete from public.historia where akcia = 'úhrada';
select set_config('app.bez_historie', '', true);
alter table public.faktury drop constraint if exists faktury_stav_check;
-- 'nahradena' (verzia 30): faktúra zo zmluvy, ktorá sa nestihla odoslať do POHODY do 15 dní od dodania.
-- Do POHODY nejde, jej položky sa pripočítali k najbližšej faktúre zmluvy (nahradena_fakturou_id).
alter table public.faktury add constraint faktury_stav_check check (stav in ('vystavena','stornovana','nahradena'));
alter table public.faktury add column if not exists nahradena_fakturou_id bigint references public.faktury(id);
alter table public.faktury drop column if exists uhradena_dna;

create view public.v_prenajmy with (security_invoker = true) as
select p.*,
       a.vin, a.ecv, a.znacka, a.model,
       o.nazov as odberatel, o.typ as odberatel_typ,
       (p.datum_do - p.datum_od) as dni,
       case when p.cena_typ = 'spolu' then p.suma_spolu else round((p.datum_do - p.datum_od) * p.denna_sadzba, 2) end as suma_bez_dph,
       f.id as faktura_id, f.cislo as faktura_cislo, f.stav as faktura_stav,
       public.fakturovat_najneskor(p.datum_do, coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15)) as fakturovat_do,
       pu.meno as vytvoril,
       (p.stav = 'aktivny' and p.datum_do < current_date) as po_termine
  from public.prenajmy p
  join public.auta a on a.id = p.auto_id
  join public.odberatelia o on o.id = p.odberatel_id
  left join public.faktury f on f.prenajom_id = p.id and f.stav = 'vystavena'
  left join public.pouzivatelia pu on pu.id = p.vytvoril_id;

create view public.v_faktury with (security_invoker = true) as
select f.*,
       f.odberatel_udaje ->> 'nazov' as odberatel,
       coalesce(a.vin, (select string_agg(distinct av.vin, ', ') from public.polozky_faktury pf
                          join public.zmluvy_vozidla u on u.id = pf.usek_id join public.auta av on av.id = u.auto_id
                         where pf.faktura_id = f.id)) as vin,
       -- EČV z textu vystavenej faktúry, neskoršia zmena EČV ho neovplyvní
       coalesce((select string_agg(distinct substring(pf.popis from 'EČV ([^,]+),'), ', ') from public.polozky_faktury pf where pf.faktura_id = f.id),
                p.ecv_v_case, (select string_agg(distinct coalesce(u.ecv_v_case, '—'), ', ') from public.polozky_faktury pf
                          join public.zmluvy_vozidla u on u.id = pf.usek_id where pf.faktura_id = f.id)) as ecv,
       z.cislo as zmluva_cislo,
       pov.cislo as povodna_cislo,
       pu.meno as vystavil,
       pe.davka as pohoda_davka, pe.kedy as pohoda_export_kedy,
       pk.meno as skontroloval,
       nah.cislo as nahradena_cislo,
       (f.stav = 'vystavena' and f.pohoda_export_id is null and f.zmluva_id is not null
        and f.datum_dodania < current_date - coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15)) as prepadnuta
  from public.faktury f
  left join public.faktury nah on nah.id = f.nahradena_fakturou_id
  left join public.pouzivatelia pk on pk.id = f.skontroloval_id
  left join public.prenajmy p on p.id = f.prenajom_id
  left join public.auta a on a.id = p.auto_id
  left join public.zmluvy z on z.id = f.zmluva_id
  left join public.faktury pov on pov.id = f.povodna_faktura_id
  left join public.pouzivatelia pu on pu.id = f.vystavil_id
  left join public.pohoda_exporty pe on pe.id = f.pohoda_export_id
 where f.stav <> 'stornovana';

create view public.v_prehlad with (security_invoker = true) as
select
  (select count(*) from public.auta where stav = 'aktivne' and (predane_dna is null or predane_dna >= current_date)) as auta_aktivne,
  (select count(*) from public.auta where predane_dna is null) as auta_spolu,
  (select count(distinct x.auto_id) from (
     select auto_id from public.prenajmy where stav <> 'zruseny' and current_date >= datum_od and current_date < datum_do
     union all
     select auto_id from public.zmluvy_vozidla where not neodovzdane and current_date >= datum_od and (datum_do is null or current_date <= datum_do)) x) as auta_prenajate_dnes,
  (select count(distinct auto_id) from public.zmluvy_vozidla
     where not neodovzdane and current_date >= datum_od and (datum_do is null or current_date <= datum_do)) as auta_na_zmluvach_dnes,
  (select count(*) from public.zmluvy zz where datum_od <= current_date and (datum_do is null or datum_do >= current_date)
     -- bez predčasne ukončených (posledné auto vrátené skôr)
     and not exists (select 1 from public.dodatky d where d.zmluva_id = zz.id and d.typ = 'skorsie_vratenie' and d.ucinnost = zz.datum_do)) as zmluvy_aktivne,
  (select count(*) from public.zmluvy where not podpisana and typ_zmluvy <> 'nahradne' and (datum_do is null or datum_do >= current_date)) as zmluvy_bez_podpisu,
  (select count(*) from public.odberatelia) as odberatelia,
  (select count(*) from public.odberatelia where efaktura = 'prijima') as odberatelia_efaktura,
  (select count(*) from public.prenajmy where stav in ('rezervacia','aktivny')) as prenajmy_otvorene,
  (select count(*) from public.v_prenajmy where stav = 'ukonceny' and faktura_id is null) as prenajmy_na_fakturaciu,
  (select count(*) from public.prenajmy where stav = 'aktivny' and datum_do < current_date) as prenajmy_po_termine,
  (select count(*) from public.v_prenajmy where stav = 'ukonceny' and faktura_id is null
     and fakturovat_do - current_date <= 3) as prenajmy_lehota_konci,
  (select count(*) from public.faktury where stav = 'vystavena' and pohoda_export_id is null) as na_export_pohoda,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena' and pohoda_export_id is null) as na_export_suma,
  (select count(*) from public.faktury where stav = 'vystavena'
     and date_trunc('month', datum_vystavenia) = date_trunc('month', current_date)) as fakturovane_tento_mesiac_pocet,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena'
     and date_trunc('month', datum_vystavenia) = date_trunc('month', current_date)) as fakturovane_tento_mesiac;

create view public.v_zmluvy with (security_invoker = true) as
select z.*,
       o.nazov as odberatel, o.typ as odberatel_typ,
       case -- jediné auto (všetky autá) predané ešte pred začiatkom nájmu (verzia 39)
            when nu.vsetky then 'predcasne_ukoncena'
            when z.datum_od > current_date then 'pripravena'
            -- Predčasne ukončená (verzia 23): posledné auto zmluvy bolo vrátené skôr (zápis Vrátenie vozidla)
            when pk.datum is not null then 'predcasne_ukoncena'
            when z.datum_do is not null and z.datum_do < current_date then 'ukoncena'
            else 'aktivna' end as stav,
       pk.datum as predcasne_ukoncena_k,
       -- autá vrátené skôr, zmluva pokračuje s ostatnými
       (select string_agg(coalesce(u.ecv_v_case, a.ecv, a.vin) || ' (' || to_char(u.datum_do, 'DD.MM.YYYY') || ')', ', ' order by u.datum_do)
          from public.zmluvy_vozidla u join public.auta a on a.id = u.auto_id
          join public.dodatky d on d.id = u.zmena_dodatok_id and d.typ = 'skorsie_vratenie'
         where u.zmluva_id = z.id and pk.datum is null and not u.neodovzdane) as vratene_auta,
       (select count(*) from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane and (z.typ_zmluvy <> 'dlhodoba' or
          u.datum_od <= greatest(current_date, z.datum_od) and (u.datum_do is null or u.datum_do >= current_date))) as pocet_aut,
       (select coalesce(sum(u.mesacna_cena), 0) from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane
          and u.datum_od <= greatest(current_date, z.datum_od) and (u.datum_do is null or u.datum_do >= current_date)) as mesacne_spolu,
       (select string_agg(coalesce(u.ecv_v_case, a.ecv, a.vin), ', ' order by u.datum_od) from public.zmluvy_vozidla u
          join public.auta a on a.id = u.auto_id where u.zmluva_id = z.id and not u.neodovzdane and (z.typ_zmluvy <> 'dlhodoba' or
          u.datum_od <= greatest(current_date, z.datum_od) and (u.datum_do is null or u.datum_do >= current_date))) as auta_text,
       -- krátkodobá zmluva: cena za celé obdobie bez DPH (dni × cena za deň alebo dohodnuté sumy)
       (select sum(case u.cena_typ when 'denna' then round((u.datum_do - u.datum_od + 1) * u.denna_cena, 2) when 'spolu' then u.suma_spolu else 0 end)
          from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane and z.typ_zmluvy = 'kratkodoba') as kratkodoba_spolu,
       (select string_agg(case u.cena_typ when 'denna' then replace(u.denna_cena::text, '.', ',') || ' €/deň'
                                          else 'suma ' || replace(u.suma_spolu::text, '.', ',') || ' €' end, ', ' order by u.datum_od)
          from public.zmluvy_vozidla u where u.zmluva_id = z.id and not u.neodovzdane and z.typ_zmluvy = 'kratkodoba') as kratkodoba_ceny,
       (select count(*) from public.dodatky d where d.zmluva_id = z.id and d.typ <> 'skorsie_vratenie') as pocet_dodatkov,
       (select count(*) from public.zmluvy_prilohy pr where pr.zmluva_id = z.id and pr.dodatok_id is null) as pocet_priloh,
       (select count(*) from public.dodatky d where d.zmluva_id = z.id and not d.podpisany and d.typ <> 'skorsie_vratenie') as dodatky_bez_podpisu,
       -- predošlé EČV áut počas nájmu, aby sa zmluva dala nájsť aj podľa nich
       (select string_agg(distinct h.ecv, ', ') from public.zmluvy_vozidla u join public.ecv_historia h on h.auto_id = u.auto_id
         where u.zmluva_id = z.id and h.platne_do >= u.datum_od and h.platne_do < coalesce(u.datum_do, 'infinity'::date)) as ecv_predtym,
       (select meno from public.pouzivatelia where id = z.podpisana_oznacil_id) as podpisana_oznacil,
       (select max(pf.mesiac) from public.polozky_faktury pf join public.faktury f on f.id = pf.faktura_id
          where f.zmluva_id = z.id and f.stav = 'vystavena' and f.typ = 'faktura') as vyfakturovane_do,
       pu.meno as vytvoril
  from public.zmluvy z
  join public.odberatelia o on o.id = z.odberatel_id
  left join public.pouzivatelia pu on pu.id = z.vytvoril_id
  left join lateral (
    select coalesce(bool_and(u.neodovzdane), false) as vsetky from public.zmluvy_vozidla u where u.zmluva_id = z.id
  ) nu on true
  left join lateral (
    select max(u.datum_do) as datum from public.zmluvy_vozidla u
     where u.zmluva_id = z.id and (not u.neodovzdane or nu.vsetky)
    having count(*) > 0 and bool_and(u.datum_do is not null)
       and max(u.datum_do) = max(u.datum_do) filter (where exists (
             select 1 from public.dodatky d where d.id = u.zmena_dodatok_id and d.typ = 'skorsie_vratenie'))
  ) pk on true;

create view public.v_zmluvy_vozidla with (security_invoker = true) as
select u.*, a.vin, a.ecv as ecv_teraz, a.znacka, a.model,
       z.cislo as zmluva_cislo, o.nazov as odberatel,
       d1.poradie as dodatok_poradie, d2.poradie as zmena_dodatok_poradie, z.typ_zmluvy,
       -- predošlé EČV počas nájmu, napr. „BL 123AB (do 14.12.2026)“
       (select string_agg(h.ecv || ' (do ' || to_char(h.platne_do, 'DD.MM.YYYY') || ')', ', ' order by h.platne_do) from public.ecv_historia h
         where h.auto_id = u.auto_id and h.platne_do >= u.datum_od and h.platne_do < coalesce(u.datum_do, 'infinity'::date)) as ecv_predtym
  from public.zmluvy_vozidla u
  join public.auta a on a.id = u.auto_id
  join public.zmluvy z on z.id = u.zmluva_id
  join public.odberatelia o on o.id = z.odberatel_id
  left join public.dodatky d1 on d1.id = u.dodatok_id
  left join public.dodatky d2 on d2.id = u.zmena_dodatok_id;

-- Staré storná a celá história takých faktúr sa nikde neukazujú (Andrej 28.12.2026). Záznamy v tabuľke ostávajú.
create or replace function public.skryty_zaznam(p_tabulka text, p_id bigint, p_akcia text) returns boolean
language sql stable set search_path = public as $$
  select p_akcia = 'storno'
      or (p_tabulka = 'faktury' and exists (select 1 from public.faktury f where f.id = p_id and f.stav = 'stornovana'))
$$;

create view public.v_historia with (security_invoker = true) as
select h.*,
       coalesce(case h.tabulka
         when 'faktury' then (select case typ when 'dobropis' then 'Dobropis ' else 'Faktúra ' end || cislo from public.faktury where id = h.zaznam_id)
         when 'prenajmy' then (select 'Prenájom #' || p.id || ' – ' || o.nazov from public.prenajmy p join public.odberatelia o on o.id = p.odberatel_id where p.id = h.zaznam_id)
         when 'auta' then (select 'Auto ' || coalesce(ecv, '') || ' (VIN ' || vin || ')' from public.auta where id = h.zaznam_id)
         when 'odberatelia' then (select 'Odberateľ ' || nazov from public.odberatelia where id = h.zaznam_id)
         when 'zmluvy' then (select 'Zmluva ' || z.cislo || ' – ' || o.nazov from public.zmluvy z join public.odberatelia o on o.id = z.odberatel_id where z.id = h.zaznam_id)
       end,
       -- Zmazaný záznam už v tabuľke nie je – názov sa vezme z údajov uložených pri zmazaní.
       case s.udaje is not null or h.tabulka = 'prenajmy' when true then
         case h.tabulka
           when 'auta' then 'Auto ' || coalesce(s.udaje ->> 'ecv', '') || ' (VIN ' || coalesce(s.udaje ->> 'vin', '?') || ')'
           when 'odberatelia' then 'Odberateľ ' || (s.udaje ->> 'nazov')
           when 'prenajmy' then 'Prenájom #' || h.zaznam_id
           when 'zmluvy' then 'Zmluva ' || coalesce(s.udaje ->> 'cislo', '#' || h.zaznam_id)
         end
       end || case when h.akcia = 'zmazanie' then ' (zmazané)' else '' end
       ) as zaznam
  from public.historia h
  left join lateral (
    select case when h.akcia <> 'zmena' then h.zmeny
                else (select h2.zmeny from public.historia h2
                       where h2.tabulka = h.tabulka and h2.zaznam_id = h.zaznam_id and h2.akcia in ('zmazanie', 'vytvorenie')
                       order by h2.kedy desc, h2.id desc limit 1) end as udaje
  ) s on true
 where not public.skryty_zaznam(h.tabulka, h.zaznam_id, h.akcia);

-- Vyhľadávanie v histórii zmien (verzia 20): filtre podľa akcie, typu záznamu,
-- účtovníka, dátumu a fulltext cez číslo zmluvy/faktúry, EČV, VIN, firmu, meno FO, IČO.
create or replace function public.bez_diakritiky(p text) returns text
language sql immutable as $$
  select translate(lower(coalesce(p, '')), 'áäčďéěíĺľňóôŕřšťúůýž', 'aacdeeillnoorrstuuyz')
$$;

create index if not exists ix_historia_pouzivatel on public.historia(pouzivatel_id, kedy desc);
create index if not exists ix_historia_akcia on public.historia(akcia, kedy desc);

-- Text, podľa ktorého sa záznam dá nájsť (aktuálne údaje auta, odberateľa, zmluvy, faktúry).
create or replace function public.text_zaznamu(p_tabulka text, p_id bigint) returns text
language sql stable set search_path = public as $$
  select case p_tabulka
    when 'faktury' then (select concat_ws(' ', f.cislo, f.odberatel_udaje::text, zm.cislo,
                               (select string_agg(pf.popis, ' ') from public.polozky_faktury pf where pf.faktura_id = f.id))
                           from public.faktury f left join public.zmluvy zm on zm.id = f.zmluva_id where f.id = p_id)
    when 'prenajmy' then (select concat_ws(' ', 'prenajom', p.id, a.ecv, a.vin, a.znacka, a.model, o.nazov, o.ico, o.meno, o.priezvisko, f.cislo)
                            from public.prenajmy p join public.auta a on a.id = p.auto_id
                            join public.odberatelia o on o.id = p.odberatel_id
                            left join public.faktury f on f.prenajom_id = p.id and f.stav = 'vystavena' where p.id = p_id)
    when 'auta' then (select concat_ws(' ', a.ecv, a.vin, a.znacka, a.model,
                               (select string_agg(h.ecv, ' ') from public.ecv_historia h where h.auto_id = a.id)) from public.auta a where a.id = p_id)
    when 'odberatelia' then (select concat_ws(' ', o.nazov, o.ico, o.dic, o.ic_dph, o.meno, o.priezvisko)
                               from public.odberatelia o where o.id = p_id)
    when 'zmluvy' then (select concat_ws(' ', zm.cislo, o.nazov, o.ico, o.meno, o.priezvisko,
                               (select string_agg(concat_ws(' ', a.ecv, zv.ecv_v_case, a.vin, a.znacka, a.model), ' ')
                                  from public.zmluvy_vozidla zv join public.auta a on a.id = zv.auto_id where zv.zmluva_id = zm.id),
                               (select string_agg(d.popis, ' ') from public.dodatky d where d.zmluva_id = zm.id))
                          from public.zmluvy zm join public.odberatelia o on o.id = zm.odberatel_id where zm.id = p_id)
  end
$$;

-- Obsahuje text všetky hľadané slová? (aj bez medzier a pomlčiek: BL123AB nájde „BL 123AB“)
create or replace function public.obsahuje_slova(p_text text, p_slova text[]) returns boolean
language sql immutable as $$
  select coalesce(bool_and(strpos(p_text, x) > 0 or strpos(regexp_replace(p_text, '[\s-]', '', 'g'), x) > 0), true)
    from unnest(p_slova) x
$$;

create or replace function public.hladaj_historiu(
  p_hladat text default null, p_akcie text[] default null, p_tabulka text default null,
  p_pouzivatel_id bigint default null, p_od date default null, p_do date default null,
  p_zaznam_id bigint default null, p_limit int default 100, p_offset int default 0)
returns jsonb
language sql stable set search_path = public as $$
  with slova as (
    select array_agg(s) as s
      from regexp_split_to_table(public.bez_diakritiky(trim(coalesce(p_hladat, ''))), '\s+') s
     where s <> ''
  ),
  zaklad as materialized (
    select h.id, h.kedy, h.tabulka, h.zaznam_id, h.akcia, h.popis, h.zmeny
      from public.historia h
     where not public.skryty_zaznam(h.tabulka, h.zaznam_id, h.akcia)
       and (p_tabulka is null or h.tabulka = p_tabulka)
       and (p_zaznam_id is null or h.zaznam_id = p_zaznam_id)
       and (p_pouzivatel_id is null or h.pouzivatel_id = p_pouzivatel_id)
       and (p_od is null or h.kedy >= (p_od::timestamp at time zone 'Europe/Bratislava'))
       and (p_do is null or h.kedy < ((p_do + 1)::timestamp at time zone 'Europe/Bratislava'))
  ),
  -- Hľadá sa raz za každý záznam (auto, zmluva…): v jeho aktuálnych údajoch aj v celej jeho histórii
  -- (staré EČV, údaje zmazaného auta), takže sa nájde celá história záznamu.
  zaznamy as (
    select k.tabulka, k.zaznam_id,
           public.obsahuje_slova(public.bez_diakritiky(concat_ws(' ', public.text_zaznamu(k.tabulka, k.zaznam_id),
             (select string_agg(concat_ws(' ', h3.popis, h3.zmeny::text), ' ') from public.historia h3
               where h3.tabulka = k.tabulka and h3.zaznam_id = k.zaznam_id))), (select s from slova)) as zhoda
      from (select distinct tabulka, zaznam_id from zaklad where zaznam_id is not null and (select s from slova) is not null) k
  ),
  najdene as (
    select z.*
      from zaklad z
      left join zaznamy t on t.tabulka = z.tabulka and t.zaznam_id = z.zaznam_id
     where (select s from slova) is null
        or (z.zaznam_id is not null and t.zhoda)
        or (z.zaznam_id is null and public.obsahuje_slova(public.bez_diakritiky(concat_ws(' ', z.popis, z.zmeny::text)), (select s from slova)))
  ),
  vybrane as (
    select id, kedy from najdene where p_akcie is null or cardinality(p_akcie) = 0 or akcia = any(p_akcie)
  ),
  strana as (
    select id from vybrane order by kedy desc, id desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'pocet', (select count(*) from vybrane),
    'riadky', coalesce((select jsonb_agg(to_jsonb(v) order by v.kedy desc, v.id desc)
                          from public.v_historia v where v.id in (select id from strana)), '[]'::jsonb),
    -- Počty podľa akcie pri ostatných filtroch (aby bolo vidieť, koľko čoho je).
    'akcie', coalesce((select jsonb_object_agg(akcia, n) from (select akcia, count(*) n from najdene group by akcia) a), '{}'::jsonb),
    'pouzivatelia', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'meno', p.meno) order by p.meno)
                                from public.pouzivatelia p
                               where exists (select 1 from public.historia h where h.pouzivatel_id = p.id)), '[]'::jsonb)
  )
$$;

-- jednorazovo (verzia 38): bežiace zmluvy ukazujú aktuálne EČV auta (predtým EČV z času založenia zmluvy)
do $$
declare r record;
begin
  if exists (select 1 from public.nastavenia where kluc = '_migracia_v38') then return; end if;
  for r in select id from public.auta loop perform public._obnov_ecv_najmov(r.id, public._dnes()); end loop;
  insert into public.nastavenia (kluc, hodnota) values ('_migracia_v38', '1');
end $$;

-- =====================================================================
-- BEZPEČNOSŤ
-- Riadkové zabezpečenie (RLS) je zapnuté a pre verejný kľúč (anon) nie je
-- povolené nič. Aplikácia na vašom počítači používa tajný kľúč (secret),
-- ktorý je uložený iba v súbore .env a nikdy sa nedáva na GitHub.
-- =====================================================================

alter table public.pouzivatelia    enable row level security;
alter table public.historia        enable row level security;
alter table public.nastavenia      enable row level security;
alter table public.odberatelia     enable row level security;
alter table public.auta            enable row level security;
alter table public.prenajmy        enable row level security;
alter table public.faktury         enable row level security;
alter table public.polozky_faktury enable row level security;
alter table public.pohoda_exporty  enable row level security;
alter table public.zmluvy          enable row level security;
alter table public.zmluvy_vozidla  enable row level security;
alter table public.dodatky         enable row level security;
alter table public.fakturacne_davky enable row level security;
alter table public.zmluvy_prilohy  enable row level security;
alter table public.splatky         enable row level security;
alter table public.predaje         enable row level security;
alter table public.ecv_zmeny       enable row level security;
alter table public.ecv_historia    enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke execute on all functions in schema public from anon, authenticated, public';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant usage on schema public to service_role';
    execute 'grant all on all tables in schema public to service_role';
    execute 'grant all on all sequences in schema public to service_role';
    execute 'grant execute on all functions in schema public to service_role';
    -- vnútornú funkciu (vystavenie so starším dátumom) aplikácia volať nesmie
    execute 'revoke execute on function public._vystav_fakturu(bigint, date, bigint) from service_role';
    execute 'revoke execute on function public._nadvazujuci_prenajom(public.prenajmy, date, text, bigint, text, numeric) from service_role';
    execute 'revoke execute on function public._vystav_davku(date, date, bigint, bigint[]) from service_role';
    execute 'revoke execute on function public._vytvor_zmluvu(text, bigint, date, date, text, text, jsonb, bigint) from service_role';
    execute 'revoke execute on function public._vytvor_kratkodobu_zmluvu(text, bigint, date, date, text, text, jsonb, bigint) from service_role';
    execute 'revoke execute on function public._pridaj_dodatok(bigint, text, date, bigint, bigint, numeric, text, bigint, timestamptz) from service_role';
    -- zmluvy, autá na zmluve a dodatky sa menia iba cez funkcie (vytvor_zmluvu, pridaj_dodatok, zmaz_zmluvu)
    execute 'revoke insert, delete, truncate on public.zmluvy from service_role';
    execute 'revoke insert, update, delete, truncate on public.zmluvy_vozidla, public.dodatky, public.fakturacne_davky, public.zmluvy_prilohy, public.splatky from service_role';
    execute 'revoke execute on function public._predaj_vozidla(bigint, date, jsonb, text, bigint) from service_role';
    execute 'revoke insert, update, delete, truncate on public.predaje from service_role';
    -- EČV sa mení iba cez zmen_ecv, oprav_ecv, zrus_zmenu_ecv a nove_auto_s_ecv
    execute 'revoke insert, update, delete, truncate on public.ecv_zmeny, public.ecv_historia from service_role';
    execute 'revoke execute on function public._zmen_ecv(bigint, text, date, text, text, text, bigint) from service_role';
    execute 'revoke execute on function public._nastav_ecv_aut(bigint[]) from service_role';
    execute 'revoke execute on function public._obnov_ecv_najmov(bigint, date) from service_role';
    -- história a faktúry sa cez aplikáciu nedajú priamo prepisovať
    execute 'revoke update, delete, truncate on public.historia from service_role';
    -- obnovenie ukážkových dát maže aj históriu, appka ho spustiť nesmie (funkcia je v 02_demo_data.sql)
    if to_regprocedure('public.naplnit_demo_data()') is not null then
      execute 'revoke execute on function public.naplnit_demo_data() from service_role';
    end if;
    execute 'revoke insert, delete, truncate on public.faktury, public.polozky_faktury from service_role';
    execute 'revoke insert, update, delete, truncate on public.pohoda_exporty from service_role';
  end if;
end $$;
