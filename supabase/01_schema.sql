-- =====================================================================
-- AUTOLEAS FAKTURÁCIA – štruktúra databázy a obchodné pravidlá (verzia 2)
-- Spúšťa sa v Supabase: SQL Editor -> vložiť celý súbor -> Run.
-- Skript sa dá spustiť opakovane. Ak ste spustili prvú verziu (autá bez VIN),
-- staré tabuľky sa nahradia novými (ide iba o ukážkové dáta).
-- =====================================================================

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- Prechod z verzie 1: v starej schéme nemali autá VIN.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'auta')
     and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'auta' and column_name = 'vin') then
    drop table if exists public.polozky_faktury, public.faktury, public.prenajmy, public.auta, public.odberatelia cascade;
    drop view if exists public.v_prenajmy, public.v_faktury, public.v_prehlad cascade;
    drop function if exists public.vystav_fakturu(bigint, date);
    drop function if exists public.uhrad_fakturu(bigint, date);
  end if;
end $$;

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
  -- Nastavenia pre export do POHODY. Číselný rad ani predkontácia sa zatiaľ neposielajú:
  -- číslo faktúry a predkontáciu určí POHODA podľa nastavení účtovnej jednotky Autoleas.
  ('pohoda_clenenie_dph',      'UD'),
  ('pohoda_kvdph_platca',      'A1'),
  ('pohoda_kvdph_neplatca',    'D2'),
  ('pohoda_konst_symbol',      ''),
  ('pohoda_prepojit_adresar',  'nie')
on conflict (kluc) do nothing;
delete from public.nastavenia where kluc in ('ciselny_rad', 'pohoda_predkontacia', 'pohoda_bankovy_ucet', 'pohoda_stredisko');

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
-- Jedno EČV môže byť v danej chvíli iba na jednom aute v prevádzke.
create unique index if not exists auta_ecv_aktualne on public.auta(ecv) where ecv is not null and stav <> 'vyradene';

create or replace function public.priprav_auto() returns trigger
language plpgsql set search_path = public as $$
begin
  new.vin := upper(replace(new.vin, ' ', ''));
  if new.ecv is not null then new.ecv := nullif(upper(replace(new.ecv, ' ', '')), ''); end if;
  if tg_op = 'UPDATE' and new.vin is distinct from old.vin
     and exists (select 1 from public.prenajmy where auto_id = old.id) then
    raise exception 'VIN auta s históriou prenájmov nie je možné zmeniť.';
  end if;
  return new;
end $$;
drop trigger if exists trg_priprav_auto on public.auta;
create trigger trg_priprav_auto before insert or update on public.auta
  for each row execute function public.priprav_auto();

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
  prenajom_id       bigint not null references public.prenajmy(id),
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
  stav              text not null default 'vystavena' check (stav in ('vystavena','uhradena','stornovana')),
  uhradena_dna      date,
  vystavil_id       bigint references public.pouzivatelia(id),
  vystavene_kedy    timestamptz not null default now(),
  pohoda_export_id  bigint,
  unique (rok, poradie),
  -- PRAVIDLO: dátum dodania nesmie byť po dátume vystavenia.
  constraint faktura_dodanie_pred_vystavenim check (datum_dodania <= datum_vystavenia)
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
drop trigger if exists trg_historia on public.prenajmy;
create trigger trg_historia after insert or update or delete on public.prenajmy for each row execute function public.trg_historia();
drop trigger if exists trg_historia on public.nastavenia;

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

  if tg_op = 'INSERT' then
    new.vytvoril_id := coalesce(new.vytvoril_id, public.aktualny_pouzivatel_id());
  end if;
  if tg_op = 'INSERT' or old.auto_id is distinct from new.auto_id then
    new.ecv_v_case := v_auto.ecv;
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
  if current_setting('app.bez_historie', true) = '1' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    raise exception 'Faktúru nie je možné zmazať. Použite storno.';
  end if;
  if (to_jsonb(new) - 'stav' - 'uhradena_dna' - 'pohoda_export_id') is distinct from (to_jsonb(old) - 'stav' - 'uhradena_dna' - 'pohoda_export_id') then
    raise exception 'Vystavenú faktúru nie je možné upravovať.';
  end if;
  if old.pohoda_export_id is not null and new.pohoda_export_id is distinct from old.pohoda_export_id then
    raise exception 'Faktúra % už bola exportovaná do POHODY.', old.cislo;
  end if;
  if old.stav = 'stornovana' and new.stav <> 'stornovana' then
    raise exception 'Stornovanú faktúru nie je možné obnoviť.';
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
    raise exception 'Auto % má prenájmy, preto ho nemožno zmazať. Môžete ho označiť ako vyradené.', old.vin;
  end if;
  return old;
end $$;
drop trigger if exists trg_ochrana_auta on public.auta;
create trigger trg_ochrana_auta before delete on public.auta
  for each row execute function public.ochrana_auta();

-- =====================================================================
-- FAKTURÁCIA
-- =====================================================================

-- Vnútorná funkcia (aplikácia ju nevolá priamo): vystaví faktúru k zadanému dátumu.
-- Používa ju iba príprava ukážkových dát, aby vznikla história faktúr do minulosti.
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
  if exists (select 1 from public.faktury where prenajom_id = p_prenajom_id and stav <> 'stornovana') then
    raise exception 'K tomuto prenájmu už existuje faktúra %. Dvojitá fakturácia nie je povolená.',
      (select cislo from public.faktury where prenajom_id = p_prenajom_id and stav <> 'stornovana');
  end if;

  -- PRAVIDLO: faktúra sa vystavuje až po vrátení auta (dátum dodania = deň vrátenia).
  if v_p.datum_do > p_datum then
    raise exception 'Prenájom ešte neskončil (auto sa vracia %). Faktúru nie je možné vystaviť pred dátumom dodania.',
      to_char(v_p.datum_do, 'DD.MM.YYYY');
  end if;

  select jsonb_object_agg(kluc, hodnota) into v_n from public.nastavenia;
  v_dph_sadzba := (v_n ->> 'dph_sadzba')::numeric;
  v_splatnost  := (v_n ->> 'splatnost_dni')::int;
  v_lehota     := coalesce((v_n ->> 'lehota_fakturacie_dni')::int, 15);

  -- PRAVIDLO (§ 73 zákona o DPH): faktúru treba vyhotoviť najneskôr do 15 dní od dodania.
  if p_datum - v_p.datum_do > v_lehota then
    raise exception 'Lehota na vystavenie faktúry uplynula. Dodanie bolo %, faktúru bolo treba vystaviť najneskôr % (§ 73 zákona o DPH: do % dní od dodania).',
      to_char(v_p.datum_do, 'DD.MM.YYYY'), to_char(v_p.datum_do + v_lehota, 'DD.MM.YYYY'), v_lehota;
  end if;

  select * into v_auto from public.auta where id = v_p.auto_id;
  select * into v_o from public.odberatelia where id = v_p.odberatel_id;

  -- poradové číslo v rámci roka (zámok zabráni dvom rovnakým číslam naraz)
  perform pg_advisory_xact_lock(424242, v_rok);
  select coalesce(max(poradie), 0) + 1 into v_poradie from public.faktury where rok = v_rok;
  v_cislo := v_rok::text || lpad(v_poradie::text, 4, '0');

  v_dni    := v_p.datum_do - v_p.datum_od;
  v_zaklad := round(v_dni * v_p.denna_sadzba, 2);
  v_dph    := round(v_zaklad * v_dph_sadzba / 100, 2);

  insert into public.faktury (cislo, rok, poradie, prenajom_id, odberatel_id, datum_vystavenia,
       datum_dodania, datum_splatnosti, zaklad, dph_sadzba, dph, spolu,
       odberatel_udaje, dodavatel_udaje, efaktura, vystavil_id, vystavene_kedy)
  values (v_cislo, v_rok, v_poradie, v_p.id, v_p.odberatel_id,
       p_datum, v_p.datum_do, p_datum + v_splatnost, v_zaklad, v_dph_sadzba, v_dph, v_zaklad + v_dph,
       to_jsonb(v_o) - 'vytvorene' - 'efaktura_overene' - 'zdroj_udajov',
       (select jsonb_object_agg(kluc, hodnota) from public.nastavenia where kluc like 'dodavatel_%'),
       (v_o.typ = 'firma' and v_o.efaktura = 'prijima' and v_o.peppol_id is not null),
       p_pouzivatel_id,
       case when p_datum = current_date then now() else p_datum + time '10:00' end)
  returning id into v_id;

  insert into public.polozky_faktury (faktura_id, popis, mnozstvo, jednotka, cena_jednotkova, zaklad, dph, spolu)
  values (v_id,
          format('Prenájom vozidla %s %s, VIN %s, EČV %s, obdobie %s – %s',
                 v_auto.znacka, v_auto.model, v_auto.vin, coalesce(v_p.ecv_v_case, v_auto.ecv, '—'),
                 to_char(v_p.datum_od, 'DD.MM.YYYY'), to_char(v_p.datum_do, 'DD.MM.YYYY')),
          v_dni, 'deň', v_p.denna_sadzba, v_zaklad, v_dph, v_zaklad + v_dph);

  if v_p.stav <> 'ukonceny' then
    update public.prenajmy set stav = 'ukonceny' where id = v_p.id;
  end if;

  perform public.zapis_historiu('faktury', v_id, 'vystavenie',
    format('Vystavená faktúra %s na %s € (prenájom #%s, %s)', v_cislo, replace((v_zaklad + v_dph)::text, '.', ','), v_p.id, v_o.nazov));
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

create or replace function public.uhrad_fakturu(p_faktura_id bigint)
returns void language plpgsql set search_path = public as $$
declare v_cislo text;
begin
  update public.faktury set stav = 'uhradena', uhradena_dna = current_date
   where id = p_faktura_id and stav = 'vystavena' returning cislo into v_cislo;
  if not found then raise exception 'Uhradiť je možné iba vystavenú (neuhradenú) faktúru.'; end if;
  perform public.zapis_historiu('faktury', p_faktura_id, 'úhrada', format('Faktúra %s označená ako uhradená', v_cislo));
end $$;

create or replace function public.stornuj_fakturu(p_faktura_id bigint, p_dovod text default null)
returns void language plpgsql set search_path = public as $$
declare v_cislo text;
begin
  if length(trim(coalesce(p_dovod, ''))) < 3 then
    raise exception 'Zadajte dôvod storna.';
  end if;
  update public.faktury set stav = 'stornovana' where id = p_faktura_id and stav = 'vystavena' returning cislo into v_cislo;
  if not found then raise exception 'Stornovať je možné iba vystavenú a neuhradenú faktúru.'; end if;
  perform public.zapis_historiu('faktury', p_faktura_id, 'storno', format('Faktúra %s stornovaná. Dôvod: %s', v_cislo, trim(p_dovod)));
end $$;

drop function if exists public.stornuj_fakturu(bigint);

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
   where id = any(p_faktury) and (pohoda_export_id is not null or stav = 'stornovana');
  if v_zle is not null then
    raise exception 'Faktúry % už boli exportované alebo sú stornované. Dvojitý export nie je povolený.', v_zle;
  end if;
  if (select count(*) from public.faktury where id = any(p_faktury)) <> array_length(p_faktury, 1) then
    raise exception 'Niektorá z vybraných faktúr neexistuje.';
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
-- PREHĽADY (views) pre aplikáciu
-- =====================================================================

drop view if exists public.v_prehlad, public.v_faktury, public.v_prenajmy, public.v_historia;

create view public.v_prenajmy with (security_invoker = true) as
select p.*,
       a.vin, a.ecv, a.znacka, a.model,
       o.nazov as odberatel, o.typ as odberatel_typ,
       (p.datum_do - p.datum_od) as dni,
       round((p.datum_do - p.datum_od) * p.denna_sadzba, 2) as suma_bez_dph,
       f.id as faktura_id, f.cislo as faktura_cislo, f.stav as faktura_stav,
       (p.datum_do + coalesce((select hodnota::int from public.nastavenia where kluc = 'lehota_fakturacie_dni'), 15)) as fakturovat_do,
       pu.meno as vytvoril
  from public.prenajmy p
  join public.auta a on a.id = p.auto_id
  join public.odberatelia o on o.id = p.odberatel_id
  left join public.faktury f on f.prenajom_id = p.id and f.stav <> 'stornovana'
  left join public.pouzivatelia pu on pu.id = p.vytvoril_id;

create view public.v_faktury with (security_invoker = true) as
select f.*,
       f.odberatel_udaje ->> 'nazov' as odberatel,
       a.vin, p.ecv_v_case as ecv,
       pu.meno as vystavil,
       pe.davka as pohoda_davka, pe.kedy as pohoda_export_kedy,
       (f.stav = 'vystavena' and f.datum_splatnosti < current_date) as po_splatnosti,
       case when f.stav = 'vystavena' and f.datum_splatnosti < current_date
            then current_date - f.datum_splatnosti else 0 end as dni_po_splatnosti
  from public.faktury f
  join public.prenajmy p on p.id = f.prenajom_id
  join public.auta a on a.id = p.auto_id
  left join public.pouzivatelia pu on pu.id = f.vystavil_id
  left join public.pohoda_exporty pe on pe.id = f.pohoda_export_id;

create view public.v_prehlad with (security_invoker = true) as
select
  (select count(*) from public.auta where stav = 'aktivne') as auta_aktivne,
  (select count(*) from public.auta) as auta_spolu,
  (select count(distinct auto_id) from public.prenajmy
     where stav <> 'zruseny' and current_date >= datum_od and current_date < datum_do) as auta_prenajate_dnes,
  (select count(*) from public.odberatelia) as odberatelia,
  (select count(*) from public.odberatelia where efaktura = 'prijima') as odberatelia_efaktura,
  (select count(*) from public.prenajmy where stav in ('rezervacia','aktivny')) as prenajmy_otvorene,
  (select count(*) from public.v_prenajmy where stav <> 'zruseny' and faktura_id is null
     and datum_do <= current_date) as prenajmy_na_fakturaciu,
  (select count(*) from public.v_prenajmy where stav <> 'zruseny' and faktura_id is null
     and datum_do <= current_date and fakturovat_do - current_date <= 3) as prenajmy_lehota_konci,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena') as neuhradene_suma,
  (select count(*) from public.faktury where stav = 'vystavena') as neuhradene_pocet,
  (select coalesce(sum(spolu),0) from public.faktury where stav = 'vystavena' and datum_splatnosti < current_date) as po_splatnosti_suma,
  (select count(*) from public.faktury where stav = 'vystavena' and datum_splatnosti < current_date) as po_splatnosti_pocet,
  (select count(*) from public.faktury where stav <> 'stornovana' and pohoda_export_id is null) as na_export_pohoda,
  (select coalesce(sum(spolu),0) from public.faktury where stav <> 'stornovana'
     and date_trunc('month', datum_vystavenia) = date_trunc('month', current_date)) as fakturovane_tento_mesiac;

create view public.v_historia with (security_invoker = true) as
select h.*,
       case h.tabulka
         when 'faktury' then (select 'Faktúra ' || cislo from public.faktury where id = h.zaznam_id)
         when 'prenajmy' then (select 'Prenájom #' || p.id || ' – ' || o.nazov from public.prenajmy p join public.odberatelia o on o.id = p.odberatel_id where p.id = h.zaznam_id)
         when 'auta' then (select 'Auto ' || coalesce(ecv, '') || ' (VIN ' || vin || ')' from public.auta where id = h.zaznam_id)
         when 'odberatelia' then (select 'Odberateľ ' || nazov from public.odberatelia where id = h.zaznam_id)
       end as zaznam
  from public.historia h;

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
    -- história a faktúry sa cez aplikáciu nedajú priamo prepisovať
    execute 'revoke update, delete, truncate on public.historia from service_role';
    execute 'revoke insert, delete, truncate on public.faktury, public.polozky_faktury from service_role';
    execute 'revoke insert, update, delete, truncate on public.pohoda_exporty from service_role';
  end if;
end $$;
