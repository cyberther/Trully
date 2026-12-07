---
name: Trully
description: Filmele de pe PC pe televizor, luminate de propriile cadre.
colors:
  ground: "#0B0B0F"
  raised: "#131217"
  surface: "#17161D"
  surface-2: "#201E27"
  line: "#2A2731"
  line-2: "#36323E"
  text: "#EDE9E3"
  text-2: "#B9B2A8"
  text-3: "#8E8880"
  amber: "#F2A65A"
  amber-hover: "#F6B675"
  amber-ink: "#1B1209"
  blue: "#7AA7FF"
  ok: "#7ED6A0"
  err: "#FF7A6B"
typography:
  display:
    fontFamily: "Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(34px, 4.4vw, 56px)"
    fontWeight: 650
    lineHeight: 1.02
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 650
    lineHeight: 1.3
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1.4
rounded:
  sm: "10px"
  md: "14px"
  lg: "22px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "18px"
  lg: "28px"
  xl: "36px"
components:
  button-primary:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "38px"
  button-primary-hover:
    backgroundColor: "{colors.amber-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    height: "38px"
  chip:
    backgroundColor: "rgb(237 233 227 / .1)"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    height: "26px"
  input:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "36px"
  card-frame:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  hero:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
---

# Design System: Trully

Valorile de mai sus sunt tema **Clasic**, cea implicită. Celelalte trei teme schimbă aceleași variabile (vezi „Teme”).
Sursele adevărului: `src/renderer/style.css` (Clasic și componentele), `src/renderer/themes.css` (temele),
`src/remote/remote.css` (telecomanda de pe telefon).

## Overview

**Creative North Star: "Camera luminată de televizor"**

Trully e o cameră întunecată în care singura sursă de lumină e filmul. Fundalul e un negru cald, textul e ivoriu, iar culoarea medie a cadrului care urmează se revarsă discret în jurul cartonului principal și al barei de redare. Imaginile din interfață sunt cadre din fișierele utilizatorului și, dacă e pusă o cheie TMDB, postere și imagini late ale filmelor și serialelor; nu există imagini decorative, în afară de ilustrația de prima pornire.

E o aplicație de lucru pentru o singură sarcină: alegi episodul, apeși o dată, pleci la televizor. Ecranul principal arată mare un singur lucru de continuat; restul e în rafturi și tabele cu coloane fixe. Chihlimbarul e lumina unei lămpi: îl primesc doar acțiunea principală și progresul.

Respinse explicit: o grilă de afișe cu bară laterală (standardul categoriei), etichete mici deasupra titlurilor, emoji în loc de pictograme, sticlă. Strălucirea și degradeurile apar doar în temele care le aleg anume (Neon, Grilă, Galaxie), nu în Clasic.

Iconița: Yorkie-ul lui Trully pe un pătrat verde-albastru, cu colțuri rotunjite (`build/icon-yorkie.webp`). Ecranul de prima pornire folosește fotografia lui Trully cu acvariul (`build/icon-source.webp`), cu acvariul înlocuit de un televizor (`src/renderer/art/tv-scene.jpg`). Ambele sunt generate de `scripts/make-icon.js`.

**Key Characteristics:**
- Negru cald (#0B0B0F), suprafețe plate în trepte tonale, fără umbre decorative.
- Lumina vine din cadrul filmului (variabila `--glow`, calculată din imagine).
- Chihlimbar doar pentru acțiunea principală, progres și starea „în redare”.
- Codul episodului (S02E06) e o etichetă puternică, cu cifre tabulare.
- Bara de titlu e a aplicației; butoanele ferestrei rămân cele native (Windows: dreapta; Mac: semafoarele din stânga).

## Colors

Neutre calde, un singur accent chihlimbar și culori de stare doar unde au sens.

### Primary
- **Chihlimbar de lampă** (#F2A65A): butonul principal, bara de progres, pista curentă, punctul „în redare”, rândul episodului următor (la 7% opacitate). Pe el textul e #1B1209.

### Secondary
- **Albastru rece** (#7AA7FF): rezervat stărilor informative; folosit în lumina ecranului de prima pornire.

### Neutral
- **Pământul camerei** (#0B0B0F): fundalul ferestrei și al barei de titlu.
- **Ridicat** (#131217): bara de redare, panoul de setări, tabele, câmpuri.
- **Suprafață** (#17161D) și **Suprafață 2** (#201E27): butoane secundare, carduri, popovere, stări de hover și selecție.
- **Linie** (#2A2731) și **Linie 2** (#36323E): borduri de 1 px și separatoare; Linie 2 la hover.
- **Text** (#EDE9E3), **Text 2** (#B9B2A8), **Text 3** (#8E8880): ierarhia textului, niciodată gri pur. Telecomanda de pe telefon are aceleași culori în toate temele (un test le compară).
- **Văzut** (#7ED6A0) și **Eroare** (#FF7A6B): doar pentru stări.

În CSS, aceleași culori există și ca triplete RGB, pentru transparențe: `--accent-rgb`, `--text-rgb`, `--ground-rgb`, `--panel-rgb`. Temele le schimbă împreună cu culorile.

### Named Rules
**Regula lămpii.** Accentul (chihlimbarul în Clasic) marchează doar ce faci acum sau cât a rulat. Nu e decor.

**Regula luminii din film.** Lumina colorată din jurul elementelor vine din cadrul filmului curent (`--glow`), la opacitate mică (13% pe fundal, 45% în umbra cartonului), cu decalaj vertical și blur mare. Nu e un halou fix în jurul unui element.

## Teme

Setări → Aspect: patru carduri cu o mostră a fontului și două buline de culoare; cardul ales are margine de accent și o bifă. Tema se aplică și telecomenzii de pe telefon. Fiecare temă schimbă variabilele de culoare, fontul titlurilor (`--font-display`) și câteva detalii proprii; așezarea, componentele și regulile rămân aceleași.

| Temă | Fundal | Accent | Al doilea | Titluri | Detalii proprii |
| --- | --- | --- | --- | --- | --- |
| **Clasic** (implicit) | #0B0B0F | #F2A65A chihlimbar | #7AA7FF | Segoe UI Variable Display | — |
| **Neon '86** | #0D0620 | #FF3EA5 roz | #2DE2E6 cyan | Kanit, italic 800 | logoul în Yellowtail cu strălucire; titlul mare cu degradeu galben-portocaliu-roz; butonul principal și progresul strălucesc |
| **Grilă** | #02060A | #18E1FF cyan | #FF8A1F portocaliu | Orbitron, majuscule | grilă de linii pe fundal; colțuri mici (8 / 5 / 4 px); fila activă subliniată |
| **Galaxie** | #05040C | #E8C15A auriu | #9CC9FF | Cinzel | stele și o nebuloasă pe fundal; lumina filmului e violet (`--glow` fix) |

Fonturile temelor sunt în `src/renderer/fonts/`, cu licențele lângă ele (OFL, Apache pentru Yellowtail).

## Typography

**Display Font:** Segoe UI Variable Display (cu Segoe UI)
**Body Font:** Segoe UI Variable Text (cu Segoe UI)
**Label/Mono Font:** Cascadia Mono (cu Consolas), doar pentru jurnalul tehnic

**Character:** Fontul nativ al Windows 11, folosit strâns și apăsat la titluri; aplicația pare a sistemului, nu un site. Pe Mac, Segoe lipsește și se folosește fontul sistemului (`system-ui`). Telecomanda de pe telefon folosește fontul sistemului telefonului.

### Hierarchy
- **Display** (650, clamp(34px, 4.4vw, 56px), 1.02, -0.025em): titlul serialului sau al filmului pe cartonul principal.
- **Headline** (650, 30px, -0.02em): titlurile de pagină (Bibliotecă, Torrente, numele serialului), prima pornire (34px).
- **Title** (650, 19px): titlurile de raft („Serialele tale”, „Filme”), dialoguri.
- **Body** (400, 14px, 1.45): text curent; descrierile lungi stau sub 52ch.
- **Label** (600, 12.5px): etichete de câmp, metadate, chip-uri.

### Named Rules
**Regula cifrelor tabulare.** Orice timp, durată sau cod de episod folosește `font-variant-numeric: tabular-nums`.

## Layout

Fereastra e o grilă pe trei rânduri: bara de titlu de 52 px (zonă de tragere a ferestrei; pe Windows cu 152 px liberi la dreapta pentru butoanele native, pe Mac cu 86 px liberi la stânga pentru semafoare), conținutul care derulează și bara de redare, care apare doar cât se redă ceva. Conținutul are 28 px margine laterală și maxim 1480 px lățime.

Acasă: cartonul principal ocupă clamp(320px, 52vh, 540px), apoi rafturi în grilă `auto-fill, minmax(232px, 1fr)` cu 22 px între rânduri și 18 px între coloane. Pagina de serial e un tabel cu coloane fixe (cadru 136 px, cod 92 px, titlu flexibil, durată 84 px, stare 170 px, acțiune 52 px); sub 1100 px coloanele se strâng și cadrul din bara de redare dispare. Lățimea minimă a ferestrei e 940 px.

## Elevation & Depth

Adâncimea vine din trepte tonale (ground → raised → surface → surface-2) și din lumina filmului. Umbrele există doar pentru lucruri care plutesc.

### Shadow Vocabulary
- **Lumina cartonului** (`box-shadow: 0 40px 120px -30px rgb(var(--glow) / .45)`): cartonul principal.
- **Lumina barei** (`box-shadow: 0 -30px 80px -40px rgb(var(--glow) / .45)`): bara de redare.
- **Popover** (`box-shadow: 0 18px 50px -12px rgb(0 0 0 / .7), 0 2px 6px rgb(0 0 0 / .3)`): meniuri, televizoare, sunet și subtitrare.
- **Panou** (`box-shadow: -30px 0 80px -20px rgb(0 0 0 / .7)`): setările care intră din dreapta.

### Named Rules
**Regula plată.** Suprafețele stau plate; umbra apare doar la ce se suprapune peste altceva. (Strălucirea butonului principal din Neon, Grilă și Galaxie ține de temă, nu e umbră.)

## Shapes

Colțuri rotunjite, mari pentru lucrurile mari: 22 px cartonul și dialogurile, 14 px cardurile și popoverele, 10 px câmpurile, 9 px cadrele mici, pastilă (999 px) pentru butoane, chip-uri și selectorul de televizor. Bordurile au 1 px, în culoarea liniei. Cadrele de film au un contur interior de 1 px alb la 6%. Tema Grilă micșorează colțurile la 8 / 5 / 4 px, iar butoanele și filele au 4 px.

## Motion

Tranzițiile sunt scurte (în jur de 160 ms) și folosesc `--ease` (`cubic-bezier(.16, 1, .3, 1)`). Nimic nu se mișcă singur, cu excepția punctului „în redare” care pulsează și a butonului „Episodul următor” care se umple în cele 10 secunde. Cu `prefers-reduced-motion`, tranzițiile se opresc.

## Components

### Buttons
- **Shape:** pastilă (999 px), 38 px înălțime; mare 48 px, mic 32 px.
- **Primary:** accent cu text în culoarea `amber-ink`, font 600.
- **Hover / Focus:** accent mai deschis (`amber-hover`); apăsat scade la 97%; focus cu contur de accent de 2 px.
- **Secondary:** suprafață cu bordură de linie; peste imagini, fundal negru la 55% cu bordură ivorie la 18%.
- **Icon:** 38 px, colț 12 px, transparent, apare suprafața la hover.

### Chips
- **Style:** pastilă de 26 px, ivoriu la 10% pe imagine, pictogramă de 15 px și text de 12.5 px; spun ce sunet și ce subtitrare va avea filmul.

### Cards / Containers
- **Corner Style:** 14 px (cadru), 22 px (carton).
- **Background:** suprafață; cadrul de film umple cardul (16:9); torrentele și serialele cu imagine TMDB apar ca postere.
- **Shadow Strategy:** fără umbră; doar cartonul principal primește lumina filmului.
- **Border:** contur interior alb la 6%.
- **Internal Padding:** titlul și subtitlul stau sub cadru, nu în el; insigna de cod și meniul stau peste cadru, la 9 px de colț.
- Pe Acasă, cardurile nu au linie de progres: progresul se vede pe cartonul mare și în bara de jos.

### Inputs / Fields
- **Style:** fundal ridicat, bordură de linie, 36 px, colț 10 px.
- **Focus:** bordura devine accent.
- **Switch:** 36 × 20 px, accent când e pornit.

### Navigation
- **Style:** filele Acasă / Bibliotecă / Torrente sunt un control segmentat în bara de titlu; fila activă are suprafața 2 și text ivoriu. Selectorul de televizor e o pastilă cu punct de stare (verde = pregătit, accent care pulsează = în redare); lista lui are câte un rând pe dispozitiv, cu „×” pentru cele adăugate după IP.

### Cartonul „Continuă”
Cadrul episodului care urmează, pe toată suprafața, cu un voal de la stânga pentru lizibilitate. Titlul serialului mare, codul episodului într-o insignă, o linie cu unde ai rămas și ora la care se termină, chip-urile de sunet și subtitrare, apoi butonul principal „Continuă pe <televizor>”. Pe marginea de jos, linia de progres în accent. Cât se redă ceva, cartonul arată episodul de pe televizor și butonul devine Pauză.

### Bara de redare
Jos, pe fundal ridicat, cu lumina filmului deasupra: cadrul mic, titlul și starea în cuvinte („În redare pe Sufragerie · conversie din mers”), derularea cu previzualizare, butoanele, volumul. „Episodul următor” și „Sari peste intro” apar ca butoane separate, fără să acopere butoanele din mijloc.

### Playerul de pe acest calculator
Filmul pe tot spațiul ferestrei; subtitrările le desenează Trully, după timpul filmului. Pe ecran complet rămâne doar filmul, iar bara de redare și butoanele de sus apar la mișcarea mouse-ului.

### Torrente
Fila Torrente: câmpul pentru link magnet sau fișier .torrent, apoi torrentele ca postere. Pagina unui torrent are în cap imaginea lată de la TMDB, dacă există, apoi episoadele pe sezoane, în același tabel cu coloane fixe ca serialele, cu o coloană în plus pentru „descarcă / oprește descărcarea”. „Alege titlul corect” e un dialog cu rezultatele TMDB.

### Panouri, dialoguri și mesaje
- **Setări:** panou din dreapta, pe secțiuni (Aspect, Pornire, Sunet, Subtitrări, Torrente, Servere media…), cu explicații scurte sub opțiuni.
- **Sunet și subtitrare:** popover; pe un televizor DLNA are în plus alegerile televizorului (subtitrarea separată sau în imagine, HDR).
- **Dialoguri:** colț 22 px (temporizator, telefon cu cod QR, descărcarea lui mpv, diagnosticul „Nu-mi apare televizorul”).
- **Mesaje (toast):** jos, scurte, cu ce s-a întâmplat și, la erori, ce poți face.
- **Folderele din rețea și serverele media:** rânduri cu stare (verific / pornit / oprit / fără acces).
- **Drag & drop:** un strat peste toată fereastra cât tragi fișiere.

### Telecomanda de pe telefon
Pagină separată (`src/remote/`), în aceeași temă ca aplicația: dispozitivul ales sus, ce rulează acum cu butoane mari, apoi biblioteca și torrentele. Câmpurile au 16 px, ca telefonul să nu mărească pagina la atingere.

## Do's and Don'ts

### Do:
- **Do** lăsa cadrul filmului să dea lumina: setează `--glow` din imaginea afișată.
- **Do** spune ora la care se termină ce pornești („se termină la 22:41”) și unde ai rămas.
- **Do** folosi pictogramele din setul SVG al aplicației (linie de 1.75), nu caractere.
- **Do** ține tabelele de episoade pe coloane fixe; starea schimbă culoarea rândului, nu așezarea.
- **Do** folosi variabilele (`--amber`, `--surface`, `--accent-rgb`…), nu culori scrise direct, ca toate cele patru teme să meargă.

### Don't:
- **Don't** pune etichete mici deasupra titlurilor.
- **Don't** folosi accentul pentru decor sau pentru mai mult de o acțiune principală pe ecran.
- **Don't** adăuga sticlă sau halouri fixe în jurul elementelor; strălucirea neon doar în temele care o au.
- **Don't** pune o bară laterală cu o grilă de afișe; Acasă începe cu ce continui.
