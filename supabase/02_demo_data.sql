-- =====================================================================
-- AUTOLEAS FAKTURÁCIA – skúšobné (fiktívne) dáta (verzia 4)
-- Funkcia naplnit_demo_data() zmaže VŠETKY dáta a vloží ukážkové.
-- Dátumy sa počítajú od dnešného dňa, takže demo vyzerá vždy aktuálne.
-- Všetky firmy, osoby, IČO a EČV sú vymyslené.
-- =====================================================================

-- Jednoduché ukážkové PDF (jedna strana s textom) pre fiktívne zmluvy
create or replace function public._demo_pdf(p_riadky text[]) returns text
language plpgsql immutable as $$
declare
  v_stream text := 'BT /F1 14 Tf 60 780 Td 20 TL';
  v_r text;
  v_obj text[];
  v_pdf text := E'%PDF-1.4\n';
  v_offsets int[] := '{}';
  v_xref text;
  i int;
begin
  foreach v_r in array p_riadky loop
    v_stream := v_stream || ' (' || replace(replace(replace(v_r, '\', '\\'), '(', '\('), ')', '\)') || ') Tj T*';
  end loop;
  v_stream := v_stream || ' ET';
  v_obj := array[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    format('<< /Length %s >>', length(v_stream)) || E'\nstream\n' || v_stream || E'\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for i in 1 .. array_length(v_obj, 1) loop
    v_offsets := v_offsets || octet_length(v_pdf);
    v_pdf := v_pdf || i || E' 0 obj\n' || v_obj[i] || E'\nendobj\n';
  end loop;
  v_xref := E'xref\n0 6\n0000000000 65535 f \n';
  for i in 1 .. 5 loop v_xref := v_xref || lpad(v_offsets[i]::text, 10, '0') || E' 00000 n \n'; end loop;
  v_pdf := v_pdf || v_xref || E'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' || octet_length(v_pdf) || E'\n%%EOF\n';
  return encode(convert_to(v_pdf, 'LATIN1'), 'base64');
end $$;

create or replace function public.naplnit_demo_data() returns text
language plpgsql
security definer -- beží s právami vlastníka (potrebné na vynulovanie číslovania)
set search_path = public as $$
declare
  d date := current_date;
  r record;
  v_fid bigint;
  u1 bigint := (select id from public.pouzivatelia order by id limit 1);
  u2 bigint := (select id from public.pouzivatelia order by id offset 1 limit 1);
  u3 bigint := (select id from public.pouzivatelia order by id offset 2 limit 1);
  m date := date_trunc('month', current_date::timestamp)::date;   -- prvý deň tohto mesiaca
  z1 bigint; z2 bigint; z3 bigint; z4 bigint; z5 bigint; z6 bigint; z7 bigint; z8 bigint; z9 bigint;
begin
  -- počas prípravy dát sa jednotlivé kroky nezapisujú do histórie
  perform set_config('app.bez_historie', '1', true);

  truncate public.historia, public.polozky_faktury, public.faktury, public.pohoda_exporty, public.fakturacne_davky,
           public.zmluvy_prilohy, public.zmluvy_vozidla, public.dodatky, public.zmluvy, public.prenajmy, public.auta, public.odberatelia
    restart identity cascade;

  insert into public.odberatelia (typ, nazov, meno, priezvisko, ico, dic, ic_dph, ulica, mesto, psc, email, telefon, register, peppol_id, efaktura, efaktura_overene, zdroj_udajov) values
    ('firma', 'Stavebná Dolina s.r.o.',      null, null, '50000101', '2120000101', 'SK2120000101', 'Priemyselná 12',  'Trnava',          '917 01', 'fakturacia@stavebnadolina.example', '+421 900 000 101', 'OR OS Trnava, Sro/00101/T (fiktívne)', '0245:2120000101', 'prijima',   now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'Agro Hrušovany a.s.',         null, null, '50000102', '2120000102', 'SK2120000102', 'Poľná 4',         'Nitra',           '949 01', 'uctaren@agrohrusovany.example',     '+421 900 000 102', null, '0245:2120000102', 'prijima',   now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'Kuriér Expres SK s.r.o.',     null, null, '50000103', '2120000103', 'SK2120000103', 'Logistická 88',   'Senec',           '903 01', 'office@kurierexpres.example',       '+421 900 000 103', null, '0245:2120000103', 'prijima',   now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'IT Riešenia Tatry s.r.o.',    null, null, '50000104', '2120000104', 'SK2120000104', 'Hlavná 25',       'Poprad',          '058 01', 'info@itriesenia.example',           '+421 900 000 104', null, '0245:2120000104', 'prijima',   now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'Elektro Montáže Kováč s.r.o.',null, null, '50000105', '2120000105', 'SK2120000105', 'Robotnícka 3',    'Žilina',          '010 01', 'kovac@elektromontaze.example',      '+421 900 000 105', null, '0245:2120000105', 'neprijima', now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'Zelená Záhrada s.r.o.',       null, null, '50000106', '2120000106', null,           'Kvetná 17',       'Pezinok',         '902 01', 'zahrada@zelenazahrada.example',     '+421 900 000 106', null, null,              'neovereny', null, 'ukážkové dáta'),
    ('firma', 'Hotel Pod Hradom s.r.o.',     null, null, '50000107', '2120000107', 'SK2120000107', 'Hradná 1',        'Trenčín',         '911 01', 'recepcia@podhradom.example',        '+421 900 000 107', null, '0245:2120000107', 'prijima',   now() - interval '3 days', 'ukážkové dáta'),
    ('firma', 'Účtovníctvo Plus s.r.o.',     null, null, '50000108', '2120000108', null,           'Námestie SNP 9',  'Banská Bystrica', '974 01', 'plus@uctovnictvoplus.example',      '+421 900 000 108', null, null,              'neovereny', null, 'ukážkové dáta'),
    ('osoba', '-', 'Peter', 'Ukážkový',      null, null, null, 'Lipová 21',   'Bratislava', '831 01', 'peter.ukazkovy@example.com', '+421 900 000 109', null, null, 'neovereny', null, 'ručne'),
    ('osoba', '-', 'Mária', 'Vzorová',       null, null, null, 'Javorová 5',  'Košice',     '040 01', 'maria.vzorova@example.com',  '+421 900 000 110', null, null, 'neovereny', null, 'ručne'),
    ('firma', 'Tomáš Fiktívny – TF Servis',  null, null, '50000111', '1120000111', null,           'Dielenská 2',     'Prešov',          '080 01', 'tf.servis@example.com',             '+421 900 000 111', 'Živnostenský register OÚ Prešov (fiktívne)', null, 'neovereny', null, 'ukážkové dáta'),
    ('firma', 'Event Agentúra Dunaj s.r.o.', null, null, '50000112', '2120000112', 'SK2120000112', 'Nábrežná 40',     'Komárno',         '945 01', 'eventy@agenturadunaj.example',      '+421 900 000 112', null, '0245:2120000112', 'prijima',   now() - interval '3 days', 'ukážkové dáta');

  -- zahraničná firma z EÚ (dlhodobý nájom bez DPH – prenesenie daňovej povinnosti); IČ DPH je vymyslené, vo VIES neoverené
  insert into public.odberatelia (typ, nazov, ic_dph, ulica, mesto, psc, krajina, email, register, zdroj_udajov) values
    ('firma', 'Doprava Morava s.r.o.', 'CZ99000113', 'Hlavní 113', 'Brno', '602 00', 'CZ', 'fakturace@dopravamorava.example', 'IČO 99000113 (fiktívne)', 'ukážkové dáta');

  -- VIN sú vymyslené (17 znakov, bez písmen I, O, Q)
  insert into public.auta (vin, ecv, znacka, model, rok, palivo, denna_sadzba, stav) values
    ('TMBJJ7NX0R0000101', 'BL101AA', 'Škoda',      'Octavia Combi',  2024, 'diesel', 45.00, 'aktivne'),
    ('TMBJR9NP0P0000102', 'BL102AA', 'Škoda',      'Superb',         2023, 'diesel', 65.00, 'aktivne'),
    ('TMBLJ9NS0R0000103', 'BL103AA', 'Škoda',      'Kodiaq',         2024, 'benzín', 75.00, 'aktivne'),
    ('TMBEC6NJ0N0000104', 'BL104AA', 'Škoda',      'Fabia',          2022, 'benzín', 32.00, 'aktivne'),
    ('WVWZZZCDZP0000105', 'BL105AA', 'Volkswagen', 'Passat Variant', 2023, 'diesel', 62.00, 'aktivne'),
    ('WVWZZZCDZR0000106', 'BL106AA', 'Volkswagen', 'Golf',           2024, 'benzín', 42.00, 'aktivne'),
    ('TMAJ381AAP0000107', 'BL107AA', 'Hyundai',    'Tucson',         2023, 'hybrid', 58.00, 'aktivne'),
    ('U5YH5819AN0000108', 'BL108AA', 'Kia',        'Ceed SW',        2022, 'benzín', 38.00, 'aktivne'),
    ('SB1ZS3JE0R0000109', 'BL109AA', 'Toyota',     'Corolla',        2024, 'hybrid', 44.00, 'aktivne'),
    ('WF0XXXTTGXP000110', 'BL110AA', 'Ford',       'Transit Custom', 2023, 'diesel', 70.00, 'aktivne'),
    ('VF1FL000X6N000111', 'BL111AA', 'Renault',    'Trafic',         2022, 'diesel', 66.00, 'aktivne'),
    ('WBA8E1105P0000112', 'BL112AA', 'BMW',        '320d Touring',   2023, 'diesel', 89.00, 'aktivne'),
    ('VF3MCYHZRN0000113', 'BL113AA', 'Peugeot',    '3008',           2022, 'diesel', 55.00, 'aktivne'),
    ('UU1HSDAG5M0000114', 'BL114AA', 'Dacia',      'Duster',         2021, 'benzín', 35.00, 'aktivne'),
    -- autá na dlhodobý nájom (zmluvy)
    ('WF0XXXTTGXR000115', 'BL115BB', 'Ford',       'Transit',        2024, 'diesel', 75.00, 'aktivne'),
    ('WF0XXXTTGXR000116', 'BL116BB', 'Ford',       'Transit',        2024, 'diesel', 75.00, 'aktivne'),
    ('TMBJJ7NX0S0000117', 'BL117BB', 'Škoda',      'Octavia Combi',  2025, 'diesel', 48.00, 'aktivne'),
    ('TMBLJ9NS0S0000118', 'BL118BB', 'Škoda',      'Kodiaq',         2025, 'diesel', 79.00, 'aktivne'),
    ('TMBJR9NP0S0000119', 'BL119BB', 'Škoda',      'Superb Combi',   2025, 'diesel', 69.00, 'aktivne'),
    ('WBA8E1105S0000120', 'BL120BB', 'BMW',        '520d Touring',   2025, 'diesel', 99.00, 'aktivne'),
    ('WVWZZZCDZS0000121', 'BL121BB', 'Volkswagen', 'Golf Variant',   2025, 'benzín', 44.00, 'aktivne'),
    ('TMAJ381AAS0000122', 'BL122BB', 'Hyundai',    'Tucson',         2025, 'hybrid', 60.00, 'aktivne'),
    ('U5YH5819AS0000123', 'BL123BB', 'Kia',        'Ceed SW',        2025, 'benzín', 40.00, 'aktivne'),
    ('SB1ZS3JE0S0000124', 'BL124BB', 'Toyota',     'RAV4',           2025, 'hybrid', 72.00, 'aktivne'),
    ('WF0XXXTTGXS000125', 'BL125BB', 'Ford',       'Transit',        2025, 'diesel', 75.00, 'aktivne');

  -- ZMLUVY (dlhodobý nájom). Mesiace sa počítajú od dnešného dňa.
  z1 := public._vytvor_zmluvu('ZML-2026-001', 3,  (m - interval '3 months')::date, null, 'vopred', 'Dve dodávky na rozvoz', '[{"auto_id":15,"mesacna_cena":690},{"auto_id":16,"mesacna_cena":690}]', u1);
  z2 := public._vytvor_zmluvu('ZML-2026-002', 4,  (m - interval '2 months')::date + 14, null, 'vopred', null, '[{"auto_id":17,"mesacna_cena":520}]', u1);
  z3 := public._vytvor_zmluvu('ZML-2026-003', 1,  (m - interval '3 months')::date, null, 'vopred', 'Autá pre stavbyvedúcich', '[{"auto_id":18,"mesacna_cena":780},{"auto_id":19,"mesacna_cena":650}]', u3);
  z4 := public._vytvor_zmluvu('ZML-2026-004', 7,  (m - interval '2 months')::date, null, 'pozadu', 'Fakturácia za uplynulý mesiac', '[{"auto_id":21,"mesacna_cena":450}]', u3);
  z6 := public._vytvor_zmluvu('ZML-2026-005', 2,  (m - interval '1 month')::date, m + 19, 'vopred', 'Sezónna zmluva, koniec dohodnutý vopred', '[{"auto_id":23,"mesacna_cena":420}]', u1);
  update public.zmluvy set vytvorene = (datum_od - 6) + time '10:15' where id in (z1, z2, z3, z4, z6);

  -- prenájmy: (auto, odberateľ, začiatok = dnes + posun, počet dní, poznámka, zrušený?)
  insert into public.prenajmy (auto_id, odberatel_id, datum_od, datum_do, denna_sadzba, poznamka, stav, vytvoril_id)
  select x.auto_id, x.odb_id, d + x.posun, d + x.posun + x.dni, a.denna_sadzba, x.pozn,
         case when x.zruseny then 'zruseny'
              when d + x.posun + x.dni <= d then 'ukonceny'
              when d + x.posun <= d then 'aktivny'
              else 'rezervacia' end,
         case when x.auto_id % 2 = 0 then u1 else u2 end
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
      ( 1, 11,  -1,  5, 'Dohodnutá suma 250 € (obchodník)', false),
      ( 8,  6,  -5,  3, 'Klient sa zatiaľ neozval', false),
      -- budúce rezervácie
      ( 2,  6,   3,  4, null, false),
      ( 7, 12,   5,  3, 'Vianočný večierok', false),
      (12,  4,   8,  6, null, false),
      ( 4,  9,  10, 14, 'Dovolenka', false),
      ( 6,  8,  14,  5, null, false)
    ) as x(auto_id, odb_id, posun, dni, pozn, zruseny)
    join public.auta a on a.id = x.auto_id
   order by x.posun, x.auto_id;
  -- prenájom za dohodnutú celkovú sumu (denná sadzba sa dopočíta)
  update public.prenajmy set cena_typ = 'spolu', suma_spolu = 250 where auto_id = 1 and datum_od = d - 1;
  -- jedno auto po termíne: malo sa vrátiť predvčerom, vrátenie ešte nie je zapísané
  update public.prenajmy set stav = 'aktivny' where auto_id = 8 and datum_od = d - 5;

  -- Faktúry k ukončeným prenájmom, vystavené v deň vrátenia auta.
  -- Niekoľko nedávno ukončených prenájmov necháme nevyfakturovaných (jeden s končiacou lehotou).
  -- Spolu s nimi mesačné dávky zo zmlúv, vystavené vždy 1. dňa v mesiaci (posledné 4 mesiace),
  -- v poradí podľa dátumu, aby interné čísla išli za sebou.
  for r in
    select datum_do as dt, 1 as druh, id, auto_id from public.prenajmy
     where stav = 'ukonceny' and (datum_do < d - 13 or (datum_do = d - 7 and auto_id = 2))
    union all
    select g::date, 0, null, null from generate_series((m - interval '3 months'), m, interval '1 month') g
     order by 1, 2, 3
  loop
    if r.druh = 1 then
      v_fid := public._vystav_fakturu(r.id, r.dt, case when r.id % 3 = 0 then u2 else u1 end);
    else
      perform public._vystav_davku(r.dt, r.dt, u2, array[z1, z2, z3, z4, z6]);
    end if;
  end loop;

  -- ukážka storna: posledná faktúra sa stornuje (chybná sadzba) a vystaví sa nová s dnešným dátumom
  select id, prenajom_id, cislo into r from public.faktury where stav = 'vystavena' and prenajom_id is not null order by id desc limit 1;
  if found then
    update public.faktury set stav = 'stornovana' where id = r.id;
    insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
    values (now() - interval '2 hours', u2, (select meno from public.pouzivatelia where id = u2), 'faktury', r.id, 'storno',
            format('Faktúra %s stornovaná. Dôvod: zákazník mal dohodnutú zľavnenú sadzbu', r.cislo));
    update public.prenajmy set denna_sadzba = denna_sadzba - 5 where id = r.prenajom_id;
    perform public._vystav_fakturu(r.prenajom_id, d, u2);
  end if;

  -- Zmluvy uzavreté po poslednej dávke (zatiaľ nefakturované)
  z5 := public._vytvor_zmluvu('ZML-2026-006', 12, (m - interval '1 month')::date + 4, null, 'pozadu', 'Podpísaná neskôr, ešte nefakturovaná', '[{"auto_id":22,"mesacna_cena":560}]', u3);
  z7 := public._vytvor_zmluvu('ZML-2026-007', 6,  m + 2, m + 16, 'vopred', 'Krátka zmluva, vráti sa 17.', '[{"auto_id":24,"mesacna_cena":610}]', u1);
  z8 := public._vytvor_zmluvu('ZML-2026-008', 11, (m + interval '1 month')::date, null, 'vopred', 'Začína budúci mesiac', '[{"auto_id":24,"mesacna_cena":640}]', u1);
  -- dlhodobý nájom českej firme bez DPH (prenesenie daňovej povinnosti), fakturuje sa v dávke
  z9 := public._vytvor_zmluvu('ZML-2026-009', 13, m, null, 'vopred', 'Zahraničná firma (CZ), bez DPH – prenesenie daňovej povinnosti', '[{"auto_id":25,"mesacna_cena":700}]', u1);
  update public.zmluvy set rezim_dph = 'prenesenie_eu' where id = z9;
  update public.zmluvy set vytvorene = now() - interval '4 days' where id in (z5, z7, z8, z9);

  -- Dodatky po poslednej dávke: z nich vzniknú dobropisy a doúčtovania v aktuálnej dávke
  perform public._pridaj_dodatok(z2, 'skorsie_vratenie', m + 16, null, null, null, 'Zákazník ukončil projekt skôr', u3, now() - interval '3 days');
  perform public._pridaj_dodatok(z3, 'vymena_vozidla', m + 9,
    (select id from public.zmluvy_vozidla where zmluva_id = z3 and auto_id = 19), 20, 890, 'Zákazník chcel väčšie auto', u1, now() - interval '2 days');
  perform public._pridaj_dodatok(z6, 'predlzenie', (m + interval '3 months - 1 day')::date, null, null, null, 'Predĺženie o 2 mesiace', u1, now() - interval '1 day');

  -- Priložené PDF zmlúv a stav podpisu (ZML-002 a 007 čakajú na podpis zákazníka, ZML-006 nemá ani PDF)
  insert into public.zmluvy_prilohy (zmluva_id, nazov_suboru, velkost, obsah, nahral_id, nahrane)
  select z.id, z.cislo || '.pdf', length(decode(x.b64, 'base64')), x.b64, u2, z.vytvorene + interval '1 hour'
    from public.zmluvy z
    cross join lateral (select public._demo_pdf(array['UKAZKOVA ZMLUVA O NAJME VOZIDIEL - fiktivny dokument',
         'Cislo zmluvy: ' || z.cislo, 'Prenajimatel: Autoleas s.r.o. (DEMO)',
         'Najomca: ' || translate((select nazov from public.odberatelia where id = z.odberatel_id), 'áäčďéíĺľňóôŕšťúýžÁČĎÉÍĽŇÓŠŤÚÝŽ', 'aacdeillnoorstuyzACDEILNOSTUYZ'),
         'Platnost od: ' || to_char(z.datum_od, 'DD.MM.YYYY'), '', 'Tento dokument sluzi iba na ukazku aplikacie.']) as b64) x
   where z.id in (z1, z2, z3, z4, z6, z7);
  update public.zmluvy set podpisana = true, podpisana_kedy = vytvorene + interval '2 days', podpisana_oznacil_id = u2
   where id in (z1, z3, z4, z6);

  -- história: kto a kedy vystavil a označil úhradu (ukážka)
  insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
  select f.vystavene_kedy, f.vystavil_id, pu.meno, 'faktury', f.id, 'vystavenie',
         format('Vystavená faktúra %s na %s € (%s, %s)', f.cislo, replace(f.spolu::text, '.', ','),
                coalesce('prenájom #' || f.prenajom_id, 'zmluva ' || (select cislo from public.zmluvy where id = f.zmluva_id) || ', mesačná dávka'),
                f.odberatel_udaje ->> 'nazov')
    from public.faktury f left join public.pouzivatelia pu on pu.id = f.vystavil_id;
  insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
  select z.vytvorene, z.vytvoril_id, pu.meno, 'zmluvy', z.id, 'nová zmluva',
         format('Zmluva %s, %s, fakturácia %s', z.cislo, to_char(z.datum_od, 'DD.MM.YYYY') || ' – ' || coalesce(to_char(z.datum_do, 'DD.MM.YYYY'), 'na dobu neurčitú'),
                case z.fakturacia when 'vopred' then 'vopred' else 'za uplynulý mesiac' end)
    from public.zmluvy z left join public.pouzivatelia pu on pu.id = z.vytvoril_id;
  insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
  select dd.vytvorene, dd.vytvoril_id, pu.meno, 'zmluvy', dd.zmluva_id,
         case when dd.typ = 'skorsie_vratenie' then 'vrátenie' else 'dodatok' end,
         case when dd.typ = 'skorsie_vratenie' then format('Zmluva %s: %s', z.cislo, dd.popis)
              else format('Zmluva %s, dodatok č. %s: %s', z.cislo, dd.poradie, dd.popis) end
    from public.dodatky dd join public.zmluvy z on z.id = dd.zmluva_id left join public.pouzivatelia pu on pu.id = dd.vytvoril_id;
  insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
  values (now(), null, 'systém', 'system', null, 'ukážkové dáta', 'Databáza bola naplnená ukážkovými dátami.');

  -- staršie faktúry (pred týmto mesiacom) už účtovník skontroloval v náhľade, novšie čakajú na kontrolu
  update public.faktury set skontrolovana_kedy = date_trunc('month', current_date) + time '09:00', skontroloval_id = u3
   where stav <> 'stornovana' and datum_vystavenia < date_trunc('month', current_date);
  insert into public.historia (kedy, pouzivatel_id, pouzivatel, tabulka, zaznam_id, akcia, popis)
  select f.skontrolovana_kedy, f.skontroloval_id, pu.meno, 'faktury', f.id, 'kontrola',
         format('Faktúra %s skontrolovaná v náhľade, pripravená na export do POHODY', f.cislo)
    from public.faktury f join public.pouzivatelia pu on pu.id = f.skontroloval_id;

  perform set_config('app.bez_historie', '0', true);

  return format('Ukážkové dáta pripravené: %s odberateľov, %s áut, %s prenájmov, %s zmlúv, %s faktúr.',
    (select count(*) from public.odberatelia), (select count(*) from public.auta),
    (select count(*) from public.prenajmy), (select count(*) from public.zmluvy), (select count(*) from public.faktury));
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.naplnit_demo_data() from anon, authenticated, public';
    execute 'revoke execute on function public._demo_pdf(text[]) from anon, authenticated, public';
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
