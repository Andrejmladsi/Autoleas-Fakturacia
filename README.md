# Autoleas Fakturácia (demo)

Ukážková aplikácia na evidenciu prenájmov áut a vystavovanie faktúr.
Aplikácia beží **na vašom počítači** (adresa `http://localhost:3000`, bez domény a bez webhostingu),
dáta sú uložené v bezplatnej databáze **Supabase** v EÚ.

> Všetky údaje v deme (firmy, osoby, IČO, EČV) sú **vymyslené**.

Čo aplikácia vie:

- **Prehľad**: prenajaté autá, neuhradené faktúry a faktúry po splatnosti, čo treba vyfakturovať.
- **Prenájmy**: nový prenájom ponúkne iba autá, ktoré sú v danom termíne voľné. Ďalej odovzdanie auta, ukončenie a zrušenie.
- **Faktúry**: vystavenie faktúry z prenájmu jedným klikom, tlač alebo uloženie do PDF, označenie úhrady a storno.
- **Odberatelia** a **Autá**: evidencia.
- **Nastavenia a pravidlá**: údaje vašej firmy na faktúre, sadzba DPH, splatnosť a tlačidlo na obnovenie ukážkových dát pred prezentáciou.

---

## Návod na spustenie (Windows)

Robí sa to iba raz, zaberie to asi 15 minút.

### 1. Nainštalujte Node.js

1. Otvorte <https://nodejs.org> a stiahnite verziu **LTS**.
2. Nainštalujte ju (stačí stále klikať *Next*).

### 2. Stiahnite si aplikáciu

1. Na stránke repozitára na GitHube kliknite na zelené tlačidlo **Code** → **Download ZIP**.
2. ZIP rozbaľte napríklad do `Dokumenty\autoleas-fakturacia`.

### 3. Založte si databázu v Supabase (zadarmo)

1. Otvorte <https://supabase.com> → **Start your project** a prihláste sa (napr. cez GitHub).
2. Kliknite **New project**:
   - **Name**: `autoleas-demo`
   - **Database Password**: kliknite *Generate a password* a heslo si uložte (aplikácia ho nepotrebuje, ale budete ho potrebovať, ak by ste sa chceli pripojiť k databáze inak).
   - **Region**: vyberte **Europe**, ideálne **Central EU (Frankfurt)**.
   - Ak vidíte voľbu **Enable Data API**, nechajte ju zapnutú.
   - Kliknite **Create new project** a počkajte asi 2 minúty, kým sa projekt pripraví.
3. V ľavom menu otvorte **SQL Editor**.
4. V priečinku aplikácie otvorte súbor `supabase\01_schema.sql` v Poznámkovom bloku, označte všetko (Ctrl + A), skopírujte (Ctrl + C),
   vložte do SQL Editora v Supabase (Ctrl + V) a kliknite **Run**. Dole sa zobrazí *Success*.
   Ak sa zobrazí upozornenie o „destructive operation“, potvrďte ho, je to v poriadku.
5. Kliknite na **+** (nový dotaz) a to isté urobte so súborom `supabase\02_demo_data.sql`. Tým sa vložia ukážkové dáta.

### 4. Prepojte aplikáciu so Supabase

Aplikácia potrebuje dva údaje. **Nikomu ich neposielajte a nevkladajte ich do chatu**, patria iba do súboru `.env` vo vašom počítači.

1. Dvakrát kliknite na súbor **`SPUSTIT.bat`**. Pri prvom spustení sa sám vytvorí súbor `.env` a otvorí sa v Poznámkovom bloku.
2. V Supabase kliknite hore na tlačidlo **Connect** (alebo **Project Settings → Data API**) a skopírujte **Project URL**
   (vyzerá ako `https://abcdefghijkl.supabase.co`). Vložte ho za `SUPABASE_URL=`.
3. V Supabase otvorte **Project Settings → API Keys**. V časti **Secret keys** kliknite na ikonu oka alebo kopírovania
   a skopírujte kľúč, ktorý začína `sb_secret_`. Vložte ho za `SUPABASE_SECRET_KEY=`.
   (Ak tam máte iba záložku *Legacy API Keys*, použite kľúč **service_role**.)
4. Súbor vyzerá takto (s vašimi hodnotami):

   ```
   SUPABASE_URL=https://abcdefghijkl.supabase.co
   SUPABASE_SECRET_KEY=sb_secret_xxxxxxxxxxxxxxxx
   PORT=3000
   ```

5. Uložte (Ctrl + S) a Poznámkový blok zatvorte.

### 5. Spustenie

- Dvakrát kliknite na **`SPUSTIT.bat`**. Otvorí sa čierne okno a po chvíli prehliadač s aplikáciou.
- Kým s aplikáciou pracujete, čierne okno nechajte otvorené. Ukončíte ju zatvorením okna (alebo Ctrl + C).
- Ak sa prehliadač neotvorí sám, napíšte do neho adresu `http://localhost:3000`.

Pre pokročilých: v priečinku aplikácie stačí v termináli spustiť `npm start`.

---

## Pred prezentáciou

- V **Nastavenia a pravidlá** kliknite na **Obnoviť ukážkové dáta**. Všetky dáta sa vrátia do pôvodného stavu a dátumy sa posunú podľa dnešného dňa.
- Bezplatný projekt Supabase sa po **7 dňoch bez používania uspí**. Ak aplikácia hlási, že sa nevie spojiť,
  prihláste sa do Supabase a pri projekte kliknite **Restore project**. Ideálne aplikáciu otvorte deň pred prezentáciou.

Ukážka na prezentáciu (asi 5 minút):

1. **Prehľad**: koľko áut je dnes prenajatých, čo treba vyfakturovať, kto mešká s platbou.
2. **Nový prenájom**: vyberte termín, ponúknu sa len voľné autá a hneď sa vypočíta cena.
3. Skúste prenajať auto, ktoré je v danom termíne obsadené: systém to nedovolí (napr. cez *Upraviť* zmeňte termín na obsadený).
4. **Vystaviť faktúru** z ukončeného prenájmu: pridelí sa ďalšie číslo, pripočíta sa DPH 23 % a splatnosť 14 dní. Faktúru vytlačte alebo uložte do PDF.
5. Faktúru označte ako **uhradenú** alebo ju **stornujte**. Vystavenú faktúru nejde prepísať ani zmazať.

---

## Pravidlá (zatiaľ predpoklady, treba potvrdiť s majiteľom)

| Pravidlo | Ako to funguje teraz |
|---|---|
| Prekrývanie prenájmov | To isté auto nemôže mať dva prenájmy v rovnakom čase. V deň vrátenia ho môže prevziať ďalší zákazník. |
| Autá mimo prevádzky | Auto v servise alebo vyradené sa nedá prenajať. |
| Počet dní | dátum vrátenia − dátum prevzatia (napr. 10. → 13. = 3 dni). |
| Kedy sa fakturuje | Po vrátení auta, z jedného prenájmu jedna faktúra (po storne je možné vystaviť novú). |
| DPH | 23 % zo základu, zaokrúhlené na centy (dá sa zmeniť v nastaveniach). |
| Splatnosť | 14 dní od vystavenia (dá sa zmeniť v nastaveniach). |
| Číslovanie | `RRRRNNNN` za sebou bez medzier, každý rok od 0001 (napr. 20260001). Variabilný symbol = číslo faktúry. |
| Úpravy | Vystavená faktúra sa nedá upraviť ani zmazať, iba uhradiť alebo stornovať. Číslo stornovanej faktúry zostáva obsadené. |
| Mazanie | Odberateľa alebo auto s históriou prenájmov nejde zmazať. |

Pravidlá stráži priamo databáza (súbor `supabase/01_schema.sql`), takže platia aj pre budúcu webovú verziu.

---

## Technické poznámky

- `src/server.js` je malý server bez externých knižníc (stačí Node.js 20.12 alebo novší). Beží iba na `127.0.0.1`, takže z inej siete nie je dostupný.
- Tajný kľúč Supabase sa používa iba na serveri vo vašom počítači, do prehliadača sa nedostane. Súbor `.env` je v `.gitignore` a na GitHub sa nedostane.
- V databáze je zapnuté RLS a verejný (anon/publishable) kľúč nemá prístup k žiadnej tabuľke.
- `supabase/01_schema.sql`: tabuľky, pravidlá (constraints a triggery), funkcie `vystav_fakturu`, `uhrad_fakturu`, `stornuj_fakturu` a prehľady.
  Skript sa dá spustiť opakovane.
- `supabase/02_demo_data.sql`: funkcia `naplnit_demo_data()` (zmaže dáta a vloží ukážkové). Pri prvom spustení dáta vloží, ak je databáza prázdna.
- Webová verzia neskôr: tá istá databáza, pridá sa prihlasovanie (Supabase Auth) a hosting.
