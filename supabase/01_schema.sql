-- =====================================================================
-- AUTOLEAS FAKTURÁCIA – štruktúra databázy a obchodné pravidlá
-- Spúšťa sa v Supabase: SQL Editor -> vložiť -> Run.
-- Dá sa spustiť aj opakovane (tabuľky sa iba doplnia, nič sa nezmaže).
-- =====================================================================

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- ---------- Nastavenia (údaje dodávateľa, DPH, splatnosť) -------------
create table if not exists public.nastavenia (
  kluc     text primary key,
  hodnota  text not null
);

insert into public.nastavenia (kluc, hodnota) values
  ('dodavatel_nazov',   'Autoleas s.r.o. (DEMO)'),
  ('dodavatel_ulica',   'Ukážková 1'),
  ('dodavatel_mesto',   'Bratislava'),
  ('dodavatel_psc',     '821 09'),
  ('dodavatel_ico',     '00000000'),
  ('dodavatel_dic',     '2000000000'),
  ('dodavatel_ic_dph',  'SK2000000000'),
  ('dodavatel_iban',    'SK00 0000 0000 0000 0000 0000'),
  ('dodavatel_register','OR OS Bratislava I, oddiel: Sro, vložka č. 00000/B (fiktívne)'),
  ('dph_sadzba',        '23'),
  ('splatnost_dni',     '14')
on conflict (kluc) do nothing;

-- ---------- Odberatelia ----------------------------------------------
create table if not exists public.odberatelia (
  id         bigint generated always as identity primary key,
  nazov      text not null check (length(trim(nazov)) > 0),
  typ        text not null default 'firma' check (typ in ('firma','osoba')),
  ico        text,
  dic        text,
  ic_dph     text,
  ulica      text,
  mesto      text,
  psc        text,
  email      text,
  telefon    text,
  vytvorene  timestamptz not null default now()
);

-- ---------- Autá ------------------------------------------------------
create table if not exists public.auta (
  id            bigint generated always as identity primary key,
  ecv           text not null unique,
  znacka        text not null,
  model         text not null,
  rok           int,
  palivo        text,
  denna_sadzba  numeric(10,2) not null check (denna_sadzba >= 0),
  stav          text not null default 'aktivne' check (stav in ('aktivne','servis','vyradene'))
);

-- ---------- Prenájmy --------------------------------------------------
-- Prenájom trvá od dátumu prevzatia do dátumu vrátenia.
-- Počet fakturovaných dní = vrátenie − prevzatie (v deň vrátenia môže auto
-- odísť ďalšiemu zákazníkovi).
create table if not exists public.prenajmy (
  id            bigint generated always as identity primary key,
  auto_id       bigint not null references public.auta(id),
  odberatel_id  bigint not null references public.odberatelia(id),
  datum_od      date not null,
  datum_do      date not null,
  denna_sadzba  numeric(10,2) not null check (denna_sadzba >= 0),
  poznamka      text,
  stav          text not null default 'rezervacia'
                check (stav in ('rezervacia','aktivny','ukonceny','zruseny')),
  vytvorene     timestamptz not null default now(),
  constraint prenajom_datumy check (datum_do > datum_od),
  -- PRAVIDLO 1: to isté auto nemôže byť prenajaté dvom zákazníkom naraz.
  constraint prenajom_bez_prekryvu exclude using gist (
    auto_id with =,
    daterange(datum_od, datum_do, '[)') with &&
  ) where (stav <> 'zruseny')
);

-- ---------- Faktúry ---------------------------------------------------
create table if not exists public.faktury (
  id                bigint generated always as identity primary key,
  cislo             text not null unique,
  rok               int not null,
  poradie           int not null,
  prenajom_id       bigint not null references public.prenajmy(id),
  odberatel_id      bigint not null references public.odberatelia(id),
  datum_vystavenia  date not null,
  datum_dodania     date not null,
  datum_splatnosti  date not null,
  zaklad            numeric(12,2) not null,
  dph_sadzba        numeric(5,2) not null,
  dph               numeric(12,2) not null,
  spolu             numeric(12,2) not null,
  stav              text not null default 'vystavena' check (stav in ('vystavena','uhradena','stornovana')),
  uhradena_dna      date,
  unique (rok, poradie)
);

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

-- PRAVIDLO: k jednému prenájmu môže existovať iba jedna platná (nestornovaná) faktúra.
create unique index if not exists faktura_jedna_na_prenajom
  on public.faktury(prenajom_id) where (stav <> 'stornovana');

create index if not exists ix_prenajmy_odberatel on public.prenajmy(odberatel_id);
create index if not exists ix_faktury_odberatel on public.faktury(odberatel_id);
create index if not exists ix_polozky_faktura on public.polozky_faktury(faktura_id);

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

  -- PRAVIDLO 2: auto v servise alebo vyradené sa nedá prenajať.
  if new.stav in ('rezervacia','aktivny')
     and (tg_op = 'INSERT' or old.auto_id is distinct from new.auto_id)
     and v_auto.stav <> 'aktivne' then
    raise exception 'Auto % je momentálne v stave „%“ a nedá sa prenajať.',
      v_auto.ecv, case v_auto.stav when 'servis' then 'v servise' else 'vyradené' end;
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
        v_auto.ecv, to_char(v_konflikt.datum_od, 'DD.MM.YYYY'),
        to_char(v_konflikt.datum_do, 'DD.MM.YYYY'), v_konflikt.nazov;
    end if;
  end if;

  -- PRAVIDLO: vyfakturovaný prenájom sa už nedá meniť (iba po stornovaní faktúry).
  if tg_op = 'UPDATE' and exists (
       select 1 from public.faktury f where f.prenajom_id = new.id and f.stav <> 'stornovana')
     and (new.datum_od, new.datum_do, new.denna_sadzba, new.auto_id, new.odberatel_id, new.stav = 'zruseny')
         is distinct from (old.datum_od, old.datum_do, old.denna_sadzba, old.auto_id, old.odberatel_id, old.stav = 'zruseny') then
    raise exception 'Prenájom je už vyfakturovaný. Najprv stornujte faktúru.';
  end if;

  return new;
end $$;

drop trigger if exists trg_kontrola_prenajmu on public.prenajmy;
create trigger trg_kontrola_prenajmu before insert or update on public.prenajmy
  for each row execute function public.kontrola_prenajmu();

-- PRAVIDLO: vystavená faktúra sa nedá prepísať ani zmazať (iba uhradiť / stornovať).
create or replace function public.ochrana_faktury() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Faktúru nie je možné zmazať. Použite storno.';
  end if;
  if (new.cislo, new.rok, new.poradie, new.prenajom_id, new.odberatel_id, new.datum_vystavenia,
      new.datum_dodania, new.datum_splatnosti, new.zaklad, new.dph_sadzba, new.dph, new.spolu)
     is distinct from
     (old.cislo, old.rok, old.poradie, old.prenajom_id, old.odberatel_id, old.datum_vystavenia,
      old.datum_dodania, old.datum_splatnosti, old.zaklad, old.dph_sadzba, old.dph, old.spolu) then
    raise exception 'Vystavenú faktúru nie je možné upravovať.';
  end if;
  if old.stav = 'stornovana' and new.stav <> 'stornovana' then
    raise exception 'Stornovanú faktúru nie je možné obnoviť.';
  end if;
  return new;
end $$;

drop trigger if exists trg_ochrana_faktury on public.faktury;
create trigger trg_ochrana_faktury before update or delete on public.faktury
  for each row execute function public.ochrana_faktury();

-- PRAVIDLO: odberateľa s prenájmami nemožno zmazať.
create or replace function public.ochrana_odberatela() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.prenajmy where odberatel_id = old.id) then
    raise exception 'Odberateľ % má prenájmy, preto ho nemožno zmazať.', old.nazov;
  end if;
  return old;
end $$;

drop trigger if exists trg_ochrana_odberatela on public.odberatelia;
create trigger trg_ochrana_odberatela before delete on public.odberatelia
  for each row execute function public.ochrana_odberatela();

create or replace function public.ochrana_auta() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.prenajmy where auto_id = old.id) then
    raise exception 'Auto % má prenájmy, preto ho nemožno zmazať. Môžete ho označiť ako vyradené.', old.ecv;
  end if;
  return old;
end $$;

drop trigger if exists trg_ochrana_auta on public.auta;
create trigger trg_ochrana_auta before delete on public.auta
  for each row execute function public.ochrana_auta();

-- =====================================================================
-- FAKTURÁCIA
-- =====================================================================

-- Vystaví faktúru z prenájmu:
--  * číslo faktúry RRRR + 4-miestne poradie (napr. 20260001), od 1. januára znova od 0001
--  * DPH podľa nastavení (predvolene 23 %)
--  * splatnosť podľa nastavení (predvolene 14 dní)
--  * dátum dodania = dátum vrátenia auta
create or replace function public.vystav_fakturu(p_prenajom_id bigint, p_datum date default current_date)
returns bigint language plpgsql set search_path = public as $$
declare
  v_p public.prenajmy;
  v_auto public.auta;
  v_dph_sadzba numeric;
  v_splatnost int;
  v_rok int := extract(year from p_datum)::int;
  v_poradie int;
  v_dni int;
  v_zaklad numeric(12,2);
  v_dph numeric(12,2);
  v_id bigint;
begin
  select * into v_p from public.prenajmy where id = p_prenajom_id for update;
  if not found then raise exception 'Prenájom neexistuje.'; end if;
  if v_p.stav = 'zruseny' then raise exception 'Zrušený prenájom nie je možné fakturovať.'; end if;
  -- PRAVIDLO: faktúra sa vystavuje až po vrátení auta (prenájom je ukončený).
  if v_p.stav <> 'ukonceny' and v_p.datum_do > p_datum then
    raise exception 'Prenájom ešte neskončil (auto sa vracia %). Ak už bolo auto vrátené, prenájom najprv ukončite.',
      to_char(v_p.datum_do, 'DD.MM.YYYY');
  end if;
  if exists (select 1 from public.faktury where prenajom_id = p_prenajom_id and stav <> 'stornovana') then
    raise exception 'K tomuto prenájmu už existuje faktúra.';
  end if;

  select * into v_auto from public.auta where id = v_p.auto_id;
  v_dph_sadzba := (select hodnota::numeric from public.nastavenia where kluc = 'dph_sadzba');
  v_splatnost  := (select hodnota::int from public.nastavenia where kluc = 'splatnost_dni');

  -- poradové číslo v rámci roka (zámok zabráni dvom rovnakým číslam naraz)
  perform pg_advisory_xact_lock(424242, v_rok);
  select coalesce(max(poradie), 0) + 1 into v_poradie from public.faktury where rok = v_rok;

  v_dni    := v_p.datum_do - v_p.datum_od;
  v_zaklad := round(v_dni * v_p.denna_sadzba, 2);
  v_dph    := round(v_zaklad * v_dph_sadzba / 100, 2);

  insert into public.faktury (cislo, rok, poradie, prenajom_id, odberatel_id, datum_vystavenia,
       datum_dodania, datum_splatnosti, zaklad, dph_sadzba, dph, spolu)
  values (v_rok::text || lpad(v_poradie::text, 4, '0'), v_rok, v_poradie, v_p.id, v_p.odberatel_id,
       p_datum, v_p.datum_do, p_datum + v_splatnost, v_zaklad, v_dph_sadzba, v_dph, v_zaklad + v_dph)
  returning id into v_id;

  insert into public.polozky_faktury (faktura_id, popis, mnozstvo, jednotka, cena_jednotkova, zaklad, dph, spolu)
  values (v_id,
          format('Prenájom vozidla %s %s, EČV %s, obdobie %s – %s',
                 v_auto.znacka, v_auto.model, v_auto.ecv,
                 to_char(v_p.datum_od, 'DD.MM.YYYY'), to_char(v_p.datum_do, 'DD.MM.YYYY')),
          v_dni, 'deň', v_p.denna_sadzba, v_zaklad, v_dph, v_zaklad + v_dph);

  -- prenájom, ktorý už skončil, sa pri fakturácii označí ako ukončený
  if v_p.stav <> 'ukonceny' and v_p.datum_do <= p_datum then
    update public.prenajmy set stav = 'ukonceny' where id = v_p.id;
  end if;

  return v_id;
end $$;

create or replace function public.uhrad_fakturu(p_faktura_id bigint, p_datum date default current_date)
returns void language plpgsql set search_path = public as $$
begin
  update public.faktury set stav = 'uhradena', uhradena_dna = p_datum
   where id = p_faktura_id and stav = 'vystavena';
  if not found then raise exception 'Uhradiť je možné iba vystavenú (neuhradenú) faktúru.'; end if;
end $$;

create or replace function public.stornuj_fakturu(p_faktura_id bigint)
returns void language plpgsql set search_path = public as $$
begin
  update public.faktury set stav = 'stornovana' where id = p_faktura_id and stav = 'vystavena';
  if not found then raise exception 'Stornovať je možné iba vystavenú a neuhradenú faktúru.'; end if;
end $$;

-- =====================================================================
-- PREHĽADY (views) pre aplikáciu
-- =====================================================================

create or replace view public.v_prenajmy with (security_invoker = true) as
select p.*,
       a.ecv, a.znacka, a.model,
       o.nazov as odberatel,
       (p.datum_do - p.datum_od) as dni,
       round((p.datum_do - p.datum_od) * p.denna_sadzba, 2) as suma_bez_dph,
       f.id as faktura_id, f.cislo as faktura_cislo, f.stav as faktura_stav
  from public.prenajmy p
  join public.auta a on a.id = p.auto_id
  join public.odberatelia o on o.id = p.odberatel_id
  left join public.faktury f on f.prenajom_id = p.id and f.stav <> 'stornovana';

create or replace view public.v_faktury with (security_invoker = true) as
select f.*,
       o.nazov as odberatel,
       a.ecv,
       (f.stav = 'vystavena' and f.datum_splatnosti < current_date) as po_splatnosti,
       case when f.stav = 'vystavena' and f.datum_splatnosti < current_date
            then current_date - f.datum_splatnosti else 0 end as dni_po_splatnosti
  from public.faktury f
  join public.odberatelia o on o.id = f.odberatel_id
  join public.prenajmy p on p.id = f.prenajom_id
  join public.auta a on a.id = p.auto_id;

create or replace view public.v_prehlad with (security_invoker = true) as
select
  (select count(*) from public.auta where stav = 'aktivne') as auta_aktivne,
  (select count(*) from public.auta) as auta_spolu,
  (select count(distinct auto_id) from public.prenajmy
     where stav <> 'zruseny' and current_date >= datum_od and current_date < datum_do) as auta_prenajate_dnes,
  (select count(*) from public.odberatelia) as odberatelia,
  (select count(*) from public.prenajmy where stav in ('rezervacia','aktivny')) as prenajmy_otvorene,
  (select count(*) from public.prenajmy p where p.stav = 'ukonceny'
     and not exists (select 1 from public.faktury f where f.prenajom_id = p.id and f.stav <> 'stornovana')) as prenajmy_na_fakturaciu,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena') as neuhradene_suma,
  (select count(*) from public.faktury where stav = 'vystavena') as neuhradene_pocet,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena' and datum_splatnosti < current_date) as po_splatnosti_suma,
  (select count(*) from public.faktury where stav = 'vystavena' and datum_splatnosti < current_date) as po_splatnosti_pocet,
  (select coalesce(sum(spolu),0) from public.faktury where stav <> 'stornovana'
     and date_trunc('month', datum_vystavenia) = date_trunc('month', current_date)) as fakturovane_tento_mesiac;

-- =====================================================================
-- BEZPEČNOSŤ
-- Riadkové zabezpečenie (RLS) je zapnuté a pre verejný kľúč (anon) nie je
-- povolené nič. Aplikácia na vašom počítači používa tajný kľúč (secret),
-- ktorý je uložený iba v súbore .env a nikdy sa nedáva na GitHub.
-- =====================================================================

alter table public.nastavenia      enable row level security;
alter table public.odberatelia     enable row level security;
alter table public.auta            enable row level security;
alter table public.prenajmy        enable row level security;
alter table public.faktury         enable row level security;
alter table public.polozky_faktury enable row level security;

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
  end if;
end $$;
