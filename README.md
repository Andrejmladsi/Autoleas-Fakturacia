# Autoleas Fakturácia (demo)

Ukážková aplikácia na evidenciu prenájmov áut a vystavovanie faktúr.
Aplikácia beží **na vašom počítači** (adresa `http://localhost:3000`, bez domény a bez webhostingu),
dáta sú uložené v bezplatnej databáze **Supabase** v EÚ.

> Všetky údaje v deme (firmy, osoby, IČO, EČV) sú **vymyslené**.

Čo aplikácia vie:

- **Prehľad**: prenajaté autá, čo treba vyfakturovať a dokedy, a čo ešte čaká na export do POHODY. Úhrady a splatnosti aplikácia nesleduje, tie ostávajú v POHODE.
- **Zmluvy**: dlhodobý nájom s jedným alebo viacerými autami a mesačnou cenou. Každá zmluva sa fakturuje buď **vopred** (začiatkom mesiaca), alebo **za uplynulý mesiac**.
- **Náhradné vozidlá**: splátkové kalendáre pre pobočky. Vložíte PDF (aj naskenované), aplikácia ho prečíta, ukáže minulé a budúce splátky a po vašej kontrole ich zaradí do fakturačnej dávky.
  Zmeny sa robia **dodatkami**: predĺženie, výmena vozidla (za rovnakú alebo inú cenu), zmena ceny. **Skoršie vrátenie** nie je dodatok, zapíše sa ako vrátenie vozidla (protokol PDF je nepovinný). Všetko je dostupné cez tlačidlo „Vrátenie / zmena vozidla“.
- **PDF a podpis zmluvy**: k zmluve sa priloží PDF a účtovník zaškrtne, že je kompletne podpísaná (kto a kedy, ostane v histórii).
  Zoznam zmlúv aj fakturačná dávka upozornia na zmluvy, ktorým chýba PDF alebo podpis.
- **Fakturačná dávka**: systém porovná zmluvy a dodatky s tým, čo už bolo vyfakturované, a navrhne faktúry, pomerné faktúry, doúčtovania a **dobropisy**. Ukáže aj, prečo (ktorý dodatok).
- **Krátkodobé prenájmy**: nový prenájom ponúkne iba autá, ktoré sú v danom termíne voľné. Ďalej odovzdanie auta, **vrátenie auta** so skutočným dňom (neskoré vrátenie sa doúčtuje), **predĺženie** a zrušenie. Auto po termíne vrátenia sa ukáže na Prehľade.
- **Vystaviť a stiahnuť XML**: pri jednej faktúre aj pri dávke je možné doklad vystaviť a hneď stiahnuť XML pre POHODU, bez čakania na mesačný export. Prejde rovnakými kontrolami a zapíše sa do histórie.
- **Faktúry**: pred vystavením sa zobrazí **náhľad faktúry** (rovnaký vzhľad ako v POHODE), potom vystavenie jedným klikom. Faktúry sa tlačia až z POHODY. Storno s dôvodom.
- **Náhľad faktúr**: prezeranie vystavených faktúr jedna po druhej pred exportom.
- **Export do POHODY**: vybrané faktúry sa uložia do **jedného XML súboru**, ktorý sa do POHODY naimportuje jedným krokom. Každá faktúra ide do POHODY iba raz.
- **Odberatelia**: firmy a živnostníci sa zakladajú podľa **IČO** (údaje sa doplnia z verejných registrov), fyzické osoby cez vlastný formulár.
- **Overenie e-faktúry**: podľa IČO alebo DIČ zistí, či firma prijíma e-faktúry v sieti Peppol, a priradí jej **Peppol ID**.
- **Autá**: hlavným identifikátorom je **VIN**, EČV sa môže meniť. Tlačidlo **Zmena EČV** zapíše nové EČV, prenos z iného auta alebo vzájomnú výmenu s dátumom. Pri aute ostáva história, odkedy a dokedy malo ktoré EČV, a auto sa dá nájsť aj podľa starého EČV. Vyhľadávací riadok filtruje autá počas písania: „AA“ ukáže EČV, ktoré na AA začínajú, inak hľadá značku, model, VIN alebo toho, komu je auto dnes prenajaté.
- **História zmien**: kto, kedy a čo zmenil, vyfakturoval, stornoval alebo exportoval. Vyhľadávanie (číslo zmluvy či faktúry, EČV, VIN, firma, meno, IČO) a filtre podľa akcie, typu záznamu, používateľa a obdobia.
- **Nastavenia a pravidlá**: údaje vašej firmy na faktúre, sadzba DPH, splatnosť a tlačidlo na obnovenie ukážkových dát pred prezentáciou.

---

## Návod na spustenie (Windows)

Robí sa to iba raz, zaberie to asi 15 minút.

### 1. Node.js (program, na ktorom aplikácia beží)

Node.js je bezplatný program, ktorý spúšťa aplikáciu vo vašom počítači. Sú dve možnosti:

**A) Bez administrátora (odporúčané, ak nemáte práva na inštaláciu)**

1. Otvorte <https://nodejs.org/en/download>, zvoľte **Windows**, **x64** a stiahnite **Windows Binary (.zip)** vo verzii **LTS**
   (v decembri 2026 je to `node-v26.15.0-win-x64.zip`).
2. Najprv rozbaľte aplikáciu (krok 2). Potom ZIP s Node.js rozbaľte **priamo do priečinka aplikácie**, vedľa súboru `SPUSTIT.bat`.
   Vznikne priečinok `node-v26.15.0-win-x64`, nič v ňom nepremenúvajte.
3. `SPUSTIT.bat` si ho nájde sám. Nič sa neinštaluje a nič sa nemení vo Windows.

**B) Klasická inštalácia (ak máte práva administrátora)**

1. Na <https://nodejs.org> stiahnite verziu **LTS** (Windows Installer .msi) a nainštalujte ju (stačí stále klikať *Next*).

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

> Ak ste už spustili staršiu verziu skriptov, stačí spustiť oba súbory znova. Staré ukážkové tabuľky sa nahradia novými.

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
- Vľavo dole vyberte, **kto pracuje**. Toto meno sa zapisuje k faktúram a do histórie zmien. (V ostrej verzii to nahradí prihlásenie menom a heslom.)

Pre pokročilých: v priečinku aplikácie stačí v termináli spustiť `npm start`.

### 6. Aktualizácia (nové verzie jedným dvojklikom)

Raz si nastavte prístup k databáze, aby sa zmeny v databáze robili samé:

1. V Supabase otvorte projekt a hore kliknite na **Connect**.
2. Vyberte záložku/riadok **Session pooler** a skopírujte adresu (začína `postgresql://postgres.`). Text v hranatých zátvorkách (napr. `[YOUR-PASSWORD]` alebo `[YOUR-DATABASE-PASSWORD]`) v nej nechajte tak.
3. Heslo k databáze ste zadali pri zakladaní projektu. Ak ho nepoznáte: **Project Settings › Database › Reset database password**.
4. Otvorte `.env` v Poznámkovom bloku a doplňte:
   ```
   SUPABASE_DB_URL=sem vložte adresu zo Session pooler
   SUPABASE_DB_PASSWORD=sem napíšte heslo k databáze
   ```
   Heslo nikdy neposielajte e-mailom ani do chatu.

Potom pri každej novej verzii:

- Zatvorte čierne okno aplikácie (ak beží) a dvakrát kliknite na **`AKTUALIZOVAT.bat`**.
- Stiahne najnovšiu verziu z GitHubu, prepíše súbory aplikácie (súbor `.env` a priečinok s Node.js ostanú) a aplikáciu spustí.
- Pri štarte aplikácia sama doplní zmeny v databáze. Vaše dáta nemaže.

Ak aktualizácia nefunguje (napr. firemná sieť blokuje PowerShell alebo port 5432), dá sa to urobiť ručne ako doteraz:
stiahnuť ZIP z GitHubu, prekopírovať súbory do priečinka aplikácie a v Supabase › SQL Editor spustiť `supabase/01_schema.sql`.

---

## Pred prezentáciou

- V **Nastavenia a pravidlá** kliknite na **Obnoviť ukážkové dáta**. Všetky dáta sa vrátia do pôvodného stavu a dátumy sa posunú podľa dnešného dňa.
- Bezplatný projekt Supabase sa po **7 dňoch bez používania uspí**. Ak aplikácia hlási, že sa nevie spojiť,
  prihláste sa do Supabase a pri projekte kliknite **Restore project**. Ideálne aplikáciu otvorte deň pred prezentáciou.

Ukážka na prezentáciu (asi 10 minút):

1. Vľavo dole vyberte, kto pracuje.
2. **Zmluvy → ZML-2026-003 → Detail a dodatky**: autá na zmluve, dodatok s výmenou vozidla a tabuľka *Fakturácia po mesiacoch* (čo sa malo vyfakturovať, čo už bolo a aký je rozdiel).
3. **Fakturačná dávka**: navrhnuté doklady za tento mesiac. Ukážte dobropis po skoršom vrátení (ZML-2026-002), výmenu auta (dobropis + pomerná faktúra), doúčtovanie po predĺžení a pomernú faktúru pri známom skoršom konci (ZML-2026-007). Kliknite *Vystaviť dávku* a potom ešte raz: druhýkrát už nie je čo fakturovať.
4. **Prehľad**: koľko áut je dnes prenajatých, čo treba vyfakturovať a dokedy (lehota 15 dní), kto mešká s platbou.
5. **Odberatelia → Firma podľa IČO**: zadajte IČO skutočnej firmy a kliknite *Vyhľadať v registri*. Doplní sa názov, adresa, DIČ, IČ DPH aj Peppol ID.
6. **Overenie e-faktúry**: zadajte IČO a ukážte, či firma prijíma e-faktúry.
7. **Nový prenájom**: vyberte termín, ponúknu sa len voľné autá a hneď sa vypočíta cena.
8. **Vystaviť faktúru**: otvorí sa náhľad faktúry. Dátum vystavenia je vždy dnešný, DPH 23 % a splatnosť 14 dní. Druhýkrát ten istý prenájom vyfakturovať nejde.
9. **Náhľad faktúr**: listovanie vo vystavených faktúrach.
10. **Export do POHODY**: označte faktúry a kliknite *Stiahnuť XML pre POHODU*. Druhýkrát tie isté faktúry exportovať nejde.
11. Faktúru môžete **stornovať** s dôvodom. Všetko sa objaví v **Histórii zmien**.

## Import do POHODY

1. V aplikácii otvorte **Export do POHODY**, označte faktúry a kliknite **Stiahnuť XML pre POHODU**.
2. V POHODE otvorte účtovnú jednotku Autoleas a zvoľte **Súbor › Dátová komunikácia › XML import...**
3. Vyberte stiahnutý súbor. Faktúry sa objavia vo **Vydaných faktúrach**.

Dôležité:

- Faktúra má v aplikácii aj v POHODE **rovnaké číslo** z radu „Vystavené faktúry – Prenájom vozidiel“ (napr. `VF26001734`).
  Číslo ide do XML ako `numberRequested` s kontrolou duplicity, variabilný symbol = číslice z čísla (`26001734`).
  V Nastaveniach treba pri prechode zadať **Prvé číslo v roku** (číslo, ktoré by v POHODE nasledovalo).
- Do XML ide aj predkontácia (`311100/602210`), bankový účet (`TB`), konštantný symbol (`0308`) a podľa nastavení stredisko, činnosť a zákazka.
  Dobropis má číslo pôvodnej faktúry v texte aj v poli Pôvodný doklad (`originalDocumentNumber`).
- V nastaveniach sa dá zmeniť členenie DPH (predvolené `UD`), kód pre kontrolný výkaz (`A1` pre platiteľov DPH, `D2` pre ostatných)
  a či sa má odberateľ prepojiť s adresárom POHODY.
- XML súbor sa dá skontrolovať voči oficiálnym schémam POHODY: pretiahnite ho myšou na `validovat-xml.bat`.
  Platná schéma ešte neznamená úspešný import, preto prvý import skúste na **kópii účtovnej jednotky**.
- Ak faktúru stornujete až po exporte, aplikácia na to upozorní a storno treba urobiť aj v POHODE.

---

## Pravidlá

| Pravidlo | Ako to funguje |
|---|---|
| Prekrývanie prenájmov | To isté auto nemôže mať dva prenájmy v rovnakom čase. V deň vrátenia ho môže prevziať ďalší zákazník. *(predpoklad)* |
| Identifikácia auta | Kľúčom je **VIN** (17 znakov). EČV sa dá zmeniť, zmena sa zapíše do histórie a na faktúre ostane EČV z času prenájmu. Jedno EČV môže byť naraz iba na jednom aute v prevádzke. |
| EČV | Povinné, vždy v tvare **AA 111AA**. Aplikácia ho sama upraví (napr. `ba123cd` → `BA 123CD`). |
| Výpočet DPH | DPH sa počíta zo **súčtu základov** v sadzbe a zaokrúhľuje matematicky na centy, doklad sa nezaokrúhľuje. XML pre POHODU to posiela výslovne (`roundingVAT = noneEveryRate`, `roundingDocument = none`), takže výsledok nezávisí od Globálneho nastavenia POHODY. Rovnako počíta aj e-faktúra (EN 16931). |
| Cena s DPH | Pri zmluve a dodatku sa dá zadať cena s DPH. Uloží sa základ v celých centoch, z ktorého po pripočítaní DPH vyjde presne zadaná suma (ak taký existuje, inak aplikácia ukáže rozdiel 1 cent). |
| Cena krátkodobého prenájmu | Za deň alebo celková dohodnutá suma (zadať bez DPH alebo s DPH). Pri dohodnutej sume: predĺženie a neskoré vrátenie = cena za dni navyše (predvyplnené suma / dni), skoršie vrátenie = suma sa nemení. *(predpoklad)* |
| Kontrola pred exportom | Faktúru treba v Náhľade faktúr označiť ako skontrolovanú, až potom sa dá stiahnuť do XML. Kto a kedy kontroloval sa zapíše do histórie. |
| Register zmlúv | Tlačidlo „Stiahnuť register zmlúv“ na stránke Zmluvy stiahne všetky PDF v jednom ZIP. Názov súboru: „EČV, odberateľ, do DD.MM.RRRR alebo neurčito, číslo zmluvy.pdf“, jeden súbor pre každé auto na zmluve. Ukončené zmluvy sú v podpriečinku, zmluvy bez PDF v súbore „_Chýba PDF zmluvy.txt“. |
| Nový odberateľ a auto | Pri novej zmluve aj pri novom krátkodobom prenájme sa dá nový odberateľ (osoba, firma podľa IČO, zahraničná firma) aj nové auto založiť priamo z výberu vo formulári. |
| Našepkávanie adresy | Pri písaní ulice (slovenský odberateľ) aplikácia ponúkne adresy a po výbere doplní obec a PSČ. Zdroj: verejný server Photon (dáta OpenStreetMap), bez registrácie a kľúča, určený na občasné vyhľadávanie. Keď nie je dostupný, adresa sa vyplní ručne. |
| Vyhľadávanie a zoradenie | Pole „Hľadať“ vľavo hore hľadá v autách (EČV aj staré EČV, VIN, model), odberateľoch (meno, IČO, DIČ, IČ DPH, e-mail, adresa), zmluvách a faktúrach a ukáže, čo je k nim viazané. Autá a odberatelia sa dajú zoradiť (abeceda, EČV, obec, najnovšie, najstaršie), voľba sa pamätá. |
| Bez DPH | Iba zahraničnej firme pri nájme dlhšom ako 30 dní: firma z EÚ s platným IČ DPH = prenesenie daňovej povinnosti (§ 15 ods. 1, § 74 ods. 1 písm. m zákona o DPH, súhrnný výkaz), firma mimo EÚ = služba mimo SR. Krátkodobý nájom do 30 dní = slovenská DPH aj pre zahraničného klienta (§ 16 ods. 2). Členenie DPH v POHODE pre tieto faktúry sa nastavuje v Nastaveniach (`UDzahrSl`, `UN` – na potvrdenie s účtovníčkou). *(predpoklad: auto sa odovzdáva na Slovensku)* |
| Autá a ceny | Pri aute sa zadáva iba VIN, EČV, značka a model. Cena nie je viazaná na auto: dennú sadzbu určuje konkrétny prenájom, mesačnú cenu zmluva. |
| Počet dní | dátum vrátenia − dátum prevzatia (napr. 10. → 13. = 3 dni). *(predpoklad)* |
| Dátum vystavenia | Vždy **dnešný deň**, nedá sa zmeniť (e-faktúra sa odosiela v deň vystavenia). |
| Dátum dodania | Deň vrátenia auta. Faktúru nejde vystaviť pred dodaním ani **neskôr ako 15 dní po dodaní** (§ 73 zákona o DPH). |
| Dvojitá fakturácia | K jednému prenájmu môže existovať iba jedna platná faktúra. Novú je možné vystaviť len po storne. |
| DPH | 23 % zo základu, zaokrúhlené na centy (dá sa zmeniť v nastaveniach). |
| Splatnosť | 14 dní od vystavenia (dá sa zmeniť v nastaveniach). *(predpoklad)* |
| Zmluvy: obsadenosť auta | Auto je na zmluve od – do vrátane. Nemôže byť naraz na dvoch zmluvách ani krátkodobo prenajaté. |
| Zmluvy: spôsob fakturácie | Podľa zmluvy **vopred** (začiatkom mesiaca za aktuálny mesiac) alebo **pozadu** (za uplynulý mesiac). |
| Zmluvy: obdobie | Pri zmluve sa volí fakturačné obdobie: kalendárny mesiac (prvý a posledný pomerne), alebo mesiac od začiatku zmluvy (napr. 12.11.–11.12.) vždy za celú mesačnú sumu bez ohľadu na počet dní. Obdobie fakturované za uplynulý mesiac sa ponúkne až po jeho skončení. |
| Zmluvy: výpočet | Celý kalendárny mesiac = mesačná cena. Neúplný mesiac = mesačná cena / 30 × počet dní (najviac 30) bez ohľadu na dĺžku mesiaca, zaokrúhľuje sa až výsledná suma. Vrátenie 30. v 31-dňovom mesiaci = bez dobropisu. *(potvrdené účtovníčkou)* |
| Zmluvy: dodatky | Termín, autá a ceny sa menia iba dodatkom. Pri výmene sa pôvodné auto počíta do dňa pred výmenou, nové od dňa výmeny. Predĺženie môže platiť pre celú zmluvu alebo iba pre jedno auto; dni navyše vyfakturuje najbližšia dávka ako doúčtovanie. *(predpoklad)* |
| Prenájom: vrátenie | Faktúra sa dá vystaviť až po zapísaní vrátenia auta so skutočným dňom. Neskoré vrátenie = dni navyše za rovnakú dennú sadzbu. Auto nemôže byť vrátené v budúcnosti. *(predpoklad)* |
| Prenájom: predĺženie | Predĺženie skontroluje, či auto nemá ďalšiu rezerváciu. Ak je prenájom už vyfakturovaný, dni navyše sa zapíšu ako nadväzujúci prenájom so samostatnou faktúrou. *(predpoklad)* |
| Zmluvy: dávka | Pre každé auto a mesiac sa porovná nárok s tým, čo už bolo vyfakturované (faktúry mínus dobropisy, bez storien). Kladný rozdiel = faktúra alebo doúčtovanie, záporný = dobropis. Ten istý mesiac sa nedá vyfakturovať dvakrát. |
| Zmluvy: podpis | Podpísanú zmluvu aj dodatok je možné označiť iba s priloženým PDF (najviac 10 MB). Dávka na zmluvy a dodatky bez podpisu upozorní, fakturáciu nezablokuje. PDF dodatkov sú aj v registri zmlúv. |
| Odovzdanie v ten istý deň | Deň vrátenia platí pôvodný zákazník, nový od ďalšieho dňa: zmluva začína najskôr deň po vrátení z krátkodobého prenájmu. |
| Zmluvy: dátumy | Dátum dodania: vopred = prvý deň prenájmu v mesiaci, za uplynulý mesiac = posledný deň prenájmu v mesiaci. Dobropis má dátum dodania dnešný. *(predpoklad pri dobropise)* |
| Zmluvy: zmeškaný mesiac | Položka po lehote 15 dní sa nevystaví so starým dátumom, ale pripočíta sa k najbližšej faktúre tej istej zmluvy (faktúra za 2 mesiace, uvedené v texte). |
| Náhradné vozidlá: čítanie PDF | PDF sa číta priamo v prehliadači (súbor sa nikam neposiela, netreba nič inštalovať). EČV sa navyše porovná znak po znaku so vzorom písma. Neisté polia sú žlté, chyby červené. Uložiť sa dá až po zaškrtnutí, že údaje sú porovnané s PDF. |
| Náhradné vozidlá: minulé splátky | Do dávky idú iba splátky s dátumom dodania od 1. dňa aktuálneho mesiaca, najskôr od 1.1.2027. Staršie ostanú iba v evidencii. Splátku z roku 2027, ktorá je už po mesiaci, možno pred uložením zaradiť ručne. Splátky z roku 2026 sa zaradiť nedajú. *(predpoklad)* |
| Náhradné vozidlá: faktúra | Každá splátka je samostatná faktúra. Suma, dátum dodania a splatnosť sú z kalendára. Variabilný symbol je číslo faktúry ako pri ostatných faktúrach. *(predpoklad)* |
| Náhradné vozidlá: odberateľ | Z PDF sa berie iba IČO, ostatné údaje a Peppol ID sú z verejných registrov. IČ DPH z PDF sa použije iba vtedy, keď Register účtovných závierok neodpovedá a názov firmy vo VIES sa zhoduje. |
| Náhradné vozidlá: zmeny | Skoršie vrátenie sa zapíše v detaile kalendára, začatá splátka sa prepočíta na dni (splátka / 30 × dni). Pri inej zmene sa zapíše vrátenie a nahrá nový kalendár. Kalendár bez faktúry možno zmazať. |
| Predaj vozidla | Zapisuje sa v záložke Autá tlačidlom Predaj. Deň predaja je posledný deň, keď auto patrilo Autoleasu, a zároveň posledný možný deň nájmu. *(predpoklad)* Pred uložením sa ukážu všetky zmluvy, krátkodobé zmluvy a splátkové kalendáre, na ktorých je auto aj po predaji, a dobropisy za už vyfakturované dni. Zápis predaja nájom ukončí, dobropis potom pripraví fakturačná dávka ako pri vrátení vozidla. |
| Predaj: dohodnutá suma | Pri krátkodobej zmluve za dohodnutú sumu treba zadať sumu za skutočné dni nájmu, rozdiel ide do dobropisu. *(predpoklad)* |
| Predaj: po predaji | Predané auto sa už nedá prenajať, ostáva v zozname Autá pod filtrom Predané aj s históriou. Omylom zapísaný predaj sa dá zrušiť, zmluvy potom pokračujú ako predtým. |
| Splatnosť | Predvolená z Nastavení (14 dní), pri zmluve a krátkodobom prenájme sa dá nastaviť iná. Iba údaj do XML. |
| Číslovanie | Číslo z radu `VF` + rok + 6 číslic (napr. `VF26001734`), rovnaké v aplikácii aj v POHODE, každý rok od začiatku. Dobropisy v rovnakom rade. *(predpoklad pri dobropisoch)* |
| Odberatelia bez e-faktúry | Faktúra sa vystaví každému, nič sa neblokuje. SIS a Vojenské spravodajstvo: výrazné upozornenie, že sa e-faktúra neposiela (§ 85o ods. 2 zákona o DPH). Ministerstvo obrany SR (podľa názvu alebo IČO 30845572) a odberatelia označení v karte: menej výrazné upozornenie na preverenie. |
| Export do POHODY | Každá faktúra sa dá exportovať iba raz. Stornovanú faktúru exportovať nejde. Každý export sa uloží a dá sa stiahnuť znova. |
| Úpravy | Vystavená faktúra sa nedá upraviť ani zmazať, iba stornovať s dôvodom. Číslo stornovanej faktúry zostáva obsadené. |
| Uchovanie údajov | Faktúra si uloží údaje odberateľa, dodávateľa a auta v čase vystavenia, takže neskoršia zmena v evidencii ju nezmení. |
| História | Každé vytvorenie, zmena, zmazanie, vystavenie, storno a export sa zapíše s menom a časom. Históriu nejde zmeniť ani zmazať. Hľadá sa v aktuálnych aj starších údajoch záznamu (napr. pôvodné EČV, zmazané auto), výsledky po 100, zoskupené po dňoch. |
| Mazanie | Odberateľa alebo auto s históriou prenájmov nejde zmazať. |

Pravidlá stráži priamo databáza (súbor `supabase/01_schema.sql`), takže platia aj pre budúcu webovú verziu.

### Čo hovorí zákon (stav k decembru 2026)

- **§ 73 zákona č. 222/2004 Z. z. o DPH**: faktúru treba vyhotoviť najneskôr do 15 dní od dodania tovaru alebo služby. Lehota 15 dní platí aj pre e-faktúry od 1. 1. 2027.
- **E-faktúra od 1. 1. 2027**: medzi platiteľmi DPH na Slovensku sa faktúry posielajú ako štruktúrované XML (EN 16931) cez sieť **Peppol** prostredníctvom digitálneho poštára. Podľa výkladu Finančnej správy je e-faktúra vyhotovená v deň, keď ju odovzdáte digitálnemu poštárovi, preto má byť dátum vystavenia rovnaký ako deň odoslania.
- Fyzickým osobám (nepodnikateľom) sa e-faktúra neposiela, stačí PDF alebo papier.
- Slovenské **Peppol ID** má tvar `0245:DIČ`.

### Odkiaľ berieme údaje o firmách

| Údaj | Zdroj |
|---|---|
| Názov, sídlo, zápis v registri | Register právnických osôb, Štatistický úrad SR (`api.statistics.sk`, licencia CC BY 4.0) |
| DIČ | Register účtovných závierok, Ministerstvo financií SR (`registeruz.sk`) |
| IČ DPH (platiteľ DPH) | VIES, Európska komisia (`ec.europa.eu`) |
| Prijíma e-faktúry, Peppol ID | Peppol Directory, OpenPeppol (`directory.peppol.eu`) |

Zápis do Peppol Directory nie je povinný. Ak tam firma nie je, aplikácia ukáže „neprijíma (nie je v Peppol)“ a treba to overiť priamo u odberateľa.

---

## Technické poznámky

- `src/server.js` je malý server (stačí Node.js 20.12 alebo novší). Jediná knižnica je `pg` (na migrácie), je priložená v `node_modules`, takže netreba `npm install`. Beží iba na `127.0.0.1`, takže z inej siete nie je dostupný.
- Tajný kľúč Supabase sa používa iba na serveri vo vašom počítači, do prehliadača sa nedostane. Súbor `.env` je v `.gitignore` a na GitHub sa nedostane.
- V databáze je zapnuté RLS a verejný (anon/publishable) kľúč nemá prístup k žiadnej tabuľke.
- `supabase/01_schema.sql`: tabuľky, pravidlá (constraints a triggery), história zmien, funkcie `vystav_fakturu`, `stornuj_fakturu` a prehľady.
  Faktúry sa dajú vytvoriť iba funkciou `vystav_fakturu`, ktorá berie dátum vystavenia z databázy (dnešný deň).
  Skript sa dá spustiť opakovane.
- `src/ulozisko.js`: PDF zmlúv a dodatkov v Supabase Storage (súkromný bucket `zmluvy-pdf`, vytvorí sa sám). Nahrávanie aj otváranie ide iba cez server aplikácie (tajný kľúč). Staršie PDF z databázy sa po štarte presunú do úložiska; záznam sa prepíše až po overení kontrolným súčtom. Keď úložisko nie je dostupné, PDF sa uloží do databázy. Iná adresa úložiska: `SUPABASE_STORAGE_URL`.
- `src/registre.js`: vyhľadávanie v registroch (RPO, RegisterUZ, VIES, Peppol Directory).
- `src/pohoda.js`: tvorba XML pre POHODU (dataPack version 2.0). Schémy POHODY sú v priečinku `schemas/`, kontrola cez `validovat-xml.bat` (využíva .NET vo Windows, nič netreba inštalovať).
- Splátkové kalendáre: tabuľka `splatky` (zmluva s typom `nahradne`), pravidlá v `public/kalendar-pravidla.js` (spoločné pre server aj prehliadač), čítanie PDF v `public/citac-kalendara.js`. Knižnice v `public/kniznice` (pdf.js, Tesseract.js, jazykové dáta `slk` a `eng`) majú licenciu Apache 2.0, vzor písma na čítanie EČV licenciu OFL 1.1.
- Zmluvy: tabuľky `zmluvy`, `zmluvy_vozidla` (auto na zmluve od – do za mesačnú cenu), `dodatky`, `fakturacne_davky`. Funkcie `vytvor_zmluvu`, `pridaj_dodatok`,
  `navrh_fakturacie` (nárok vs. vyfakturované po autách a mesiacoch), `polozky_navrhu` a `vystav_davku`. Dobropis ide do POHODY ako `issuedCreditNotice` so záporným množstvom.
- `supabase/02_demo_data.sql`: funkcia `naplnit_demo_data()` (zmaže dáta a vloží ukážkové). Pri prvom spustení dáta vloží, ak je databáza prázdna.
- Migrácie (`src/migracie.js`): pri štarte sa cez `SUPABASE_DB_URL` spustia súbory `supabase/NN_*.sql`, ktoré sa zmenili (kontrolný súčet v tabuľke `schema_verzie`), každý v samostatnej transakcii. Skripty musia byť opakovateľné a nesmú mazať dáta. Bez `SUPABASE_DB_URL` sa migrácie preskočia.
- `AKTUALIZOVAT.bat` volá `tools/aktualizovat.ps1`: stiahne ZIP vetvy z GitHubu (bez gitu, bez admin práv), skopíruje ho cez robocopy okrem `.env` a priečinka Node.js, doplní chýbajúce riadky do `.env` a spustí `SPUSTIT.bat`.
- Webová verzia neskôr: tá istá databáza, pridá sa prihlasovanie (Supabase Auth) a hosting.
