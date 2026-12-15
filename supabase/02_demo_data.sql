-- =====================================================================
-- AUTOLEAS FAKTURÁCIA – skúšobné (fiktívne) dáta
-- Funkcia naplnit_demo_data() zmaže VŠETKY dáta a vloží ukážkové.
-- Dátumy sa počítajú od dnešného dňa, takže demo vyzerá vždy aktuálne.
-- Všetky firmy, osoby, IČO a EČV sú vymyslené.
-- =====================================================================

create or replace function public.naplnit_demo_data() returns text
language plpgsql
security definer -- beží s právami vlastníka (potrebné na vynulovanie číslovania)
set search_path = public as $$
declare
  d date := current_date;
  r record;
  v_fid bigint;
begin
  truncate public.polozky_faktury, public.faktury, public.prenajmy, public.auta, public.odberatelia
    restart identity cascade;

  insert into public.odberatelia (nazov, typ, ico, dic, ic_dph, ulica, mesto, psc, email, telefon) values
    ('Stavebná Dolina s.r.o.',      'firma', '50000101', '2120000101', 'SK2120000101', 'Priemyselná 12',   'Trnava',        '917 01', 'fakturacia@stavebnadolina.example', '+421 900 000 101'),
    ('Agro Hrušovany a.s.',         'firma', '50000102', '2120000102', 'SK2120000102', 'Poľná 4',          'Nitra',         '949 01', 'uctaren@agrohrusovany.example',     '+421 900 000 102'),
    ('Kuriér Expres SK s.r.o.',     'firma', '50000103', '2120000103', 'SK2120000103', 'Logistická 88',    'Senec',         '903 01', 'office@kurierexpres.example',       '+421 900 000 103'),
    ('IT Riešenia Tatry s.r.o.',    'firma', '50000104', '2120000104', 'SK2120000104', 'Hlavná 25',        'Poprad',        '058 01', 'info@itriesenia.example',           '+421 900 000 104'),
    ('Elektro Montáže Kováč s.r.o.','firma', '50000105', '2120000105', 'SK2120000105', 'Robotnícka 3',     'Žilina',        '010 01', 'kovac@elektromontaze.example',      '+421 900 000 105'),
    ('Zelená Záhrada s.r.o.',       'firma', '50000106', '2120000106', null,           'Kvetná 17',        'Pezinok',       '902 01', 'zahrada@zelenazahrada.example',     '+421 900 000 106'),
    ('Hotel Pod Hradom s.r.o.',     'firma', '50000107', '2120000107', 'SK2120000107', 'Hradná 1',         'Trenčín',       '911 01', 'recepcia@podhradom.example',        '+421 900 000 107'),
    ('Účtovníctvo Plus s.r.o.',     'firma', '50000108', '2120000108', null,           'Námestie SNP 9',   'Banská Bystrica','974 01','plus@uctovnictvoplus.example',      '+421 900 000 108'),
    ('Peter Ukážkový',              'osoba', null,       null,         null,           'Lipová 21',        'Bratislava',    '831 01', 'peter.ukazkovy@example.com',        '+421 900 000 109'),
    ('Mária Vzorová',               'osoba', null,       null,         null,           'Javorová 5',       'Košice',        '040 01', 'maria.vzorova@example.com',         '+421 900 000 110'),
    ('Tomáš Fiktívny – TF Servis',  'firma', '50000111', '1120000111', null,           'Dielenská 2',      'Prešov',        '080 01', 'tf.servis@example.com',             '+421 900 000 111'),
    ('Event Agentúra Dunaj s.r.o.', 'firma', '50000112', '2120000112', 'SK2120000112', 'Nábrežná 40',      'Komárno',       '945 01', 'eventy@agenturadunaj.example',      '+421 900 000 112');

  insert into public.auta (ecv, znacka, model, rok, palivo, denna_sadzba, stav) values
    ('BL101AA', 'Škoda',      'Octavia Combi',  2024, 'diesel',   45.00, 'aktivne'),
    ('BL102AA', 'Škoda',      'Superb',         2023, 'diesel',   65.00, 'aktivne'),
    ('BL103AA', 'Škoda',      'Kodiaq',         2024, 'benzín',   75.00, 'aktivne'),
    ('BL104AA', 'Škoda',      'Fabia',          2022, 'benzín',   32.00, 'aktivne'),
    ('BL105AA', 'Volkswagen', 'Passat Variant', 2023, 'diesel',   62.00, 'aktivne'),
    ('BL106AA', 'Volkswagen', 'Golf',           2024, 'benzín',   42.00, 'aktivne'),
    ('BL107AA', 'Hyundai',    'Tucson',         2023, 'hybrid',   58.00, 'aktivne'),
    ('BL108AA', 'Kia',        'Ceed SW',        2022, 'benzín',   38.00, 'aktivne'),
    ('BL109AA', 'Toyota',     'Corolla',        2024, 'hybrid',   44.00, 'aktivne'),
    ('BL110AA', 'Ford',       'Transit Custom', 2023, 'diesel',   70.00, 'aktivne'),
    ('BL111AA', 'Renault',    'Trafic',         2022, 'diesel',   66.00, 'aktivne'),
    ('BL112AA', 'BMW',        '320d Touring',   2023, 'diesel',   89.00, 'aktivne'),
    ('BL113AA', 'Peugeot',    '3008',           2022, 'diesel',   55.00, 'servis'),
    ('BL114AA', 'Dacia',      'Duster',         2021, 'benzín',   35.00, 'vyradene');

  -- prenájmy: (auto, odberateľ, začiatok = dnes + posun, počet dní, poznámka, zrušený?)
  insert into public.prenajmy (auto_id, odberatel_id, datum_od, datum_do, denna_sadzba, poznamka, stav)
  select x.auto_id, x.odb_id, d + x.posun, d + x.posun + x.dni, a.denna_sadzba, x.pozn,
         case when x.zruseny then 'zruseny'
              when d + x.posun + x.dni <= d then 'ukonceny'
              when d + x.posun <= d then 'aktivny'
              else 'rezervacia' end
    from (values
      ( 1,  1, -75, 14, 'Dlhodobý projekt Trnava', false),
      ( 2,  4, -72,  5, null, false),
      ( 5,  2, -70, 10, 'Zber úrody', false),
      (10,  3, -68, 21, 'Náhrada za vlastnú dodávku v servise', false),
      ( 4,  9, -66,  3, null, false),
      ( 7,  7, -60,  7, null, false),
      ( 3,  5, -58, 12, null, false),
      ( 1,  6, -55,  4, null, false),
      (12,  4, -52,  6, 'Návšteva klienta vo Viedni', false),
      ( 8, 10, -50,  5, null, false),
      (11,  3, -47, 14, null, false),
      ( 6,  8, -45,  9, null, false),
      ( 2, 12, -42,  4, 'Firemná akcia', false),
      ( 9, 11, -40,  8, null, false),
      ( 5,  1, -36, 10, null, false),
      (10,  5, -33,  6, null, false),
      ( 4,  6, -30,  5, null, false),
      ( 7,  2, -28, 12, null, false),
      ( 3,  7, -25,  3, 'Zrušené zákazníkom', true),
      (12, 12, -22,  4, null, false),
      ( 1,  3, -20,  7, null, false),
      ( 6,  9, -18,  4, null, false),
      ( 2,  4, -16,  9, null, false),
      ( 8,  1, -12,  5, null, false),
      ( 9, 10,  -9,  4, null, false),
      (11,  5,  -6,  4, null, false),
      -- práve prebiehajúce
      ( 3,  2,  -4, 10, null, false),
      ( 5,  7,  -3,  7, null, false),
      (10,  3,  -2, 30, 'Mesačný prenájom', false),
      ( 1, 11,  -1,  5, null, false),
      -- budúce rezervácie
      ( 2,  6,   3,  4, null, false),
      ( 7, 12,   5,  3, 'Vianočný večierok', false),
      (12,  4,   8,  6, null, false),
      ( 4,  9,  10, 14, 'Dovolenka', false),
      ( 6,  8,  14,  5, null, false)
    ) as x(auto_id, odb_id, posun, dni, pozn, zruseny)
    join public.auta a on a.id = x.auto_id
   order by x.posun, x.auto_id;

  -- faktúry k ukončeným prenájmom (vystavené v deň vrátenia auta),
  -- posledné 3 ukončené prenájmy necháme nevyfakturované
  for r in
    select id, datum_do from public.prenajmy
     where stav = 'ukonceny'
       and id not in (select id from public.prenajmy where stav = 'ukonceny'
                       order by datum_do desc, id desc limit 3)
     order by datum_do, id
  loop
    v_fid := public.vystav_fakturu(r.id, r.datum_do);
  end loop;

  -- úhrady: väčšina starších faktúr je zaplatená (niekoľko dní po vystavení)
  for r in select id, datum_vystavenia, datum_splatnosti from public.faktury order by id loop
    if r.id % 5 = 3 then
      continue; -- tieto zostanú neuhradené (niektoré budú po splatnosti)
    end if;
    if r.datum_vystavenia + 9 <= d then
      perform public.uhrad_fakturu(r.id, r.datum_vystavenia + 9);
    end if;
  end loop;

  -- ukážka storna: jedna neuhradená faktúra sa stornuje a vystaví sa nová
  select id, prenajom_id into r from public.faktury where stav = 'vystavena' order by id limit 1;
  if found then
    perform public.stornuj_fakturu(r.id);
    perform public.vystav_fakturu(r.prenajom_id, d);
  end if;

  return format('Demo dáta pripravené: %s odberateľov, %s áut, %s prenájmov, %s faktúr.',
    (select count(*) from public.odberatelia), (select count(*) from public.auta),
    (select count(*) from public.prenajmy), (select count(*) from public.faktury));
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.naplnit_demo_data() from anon, authenticated, public';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.naplnit_demo_data() to service_role';
  end if;
end $$;

-- Pri prvom spustení naplníme databázu (ak je prázdna).
do $$
begin
  if not exists (select 1 from public.odberatelia) then
    raise notice '%', public.naplnit_demo_data();
  else
    raise notice 'Dáta už existujú – nič sa nemenilo.';
  end if;
end $$;
