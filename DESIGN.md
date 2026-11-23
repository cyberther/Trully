---
name: Trully
description: Filmele de pe PC pe televizor, luminate de propriile cadre.
colors:
  ground: "#0B0B0F"
  raised: "#131217"
  surface: "#17161D"
  surface-2: "#201E27"
  line: "#2A2731"
  text: "#EDE9E3"
  text-2: "#B9B2A8"
  text-3: "#8A847C"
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

## Overview

**Creative North Star: "Camera luminată de televizor"**

Trully e o cameră întunecată în care singura sursă de lumină e filmul. Fundalul e un negru cald, textul e ivoriu, iar culoarea medie a cadrului care urmează se revarsă discret în jurul cartonului principal și al barei de redare. Interfața nu are imagini decorative: singurele imagini sunt cadre din fișierele utilizatorului.

E o aplicație de lucru pentru o singură sarcină: alegi episodul, apeși o dată, pleci la televizor. Ecranul principal arată mare un singur lucru de continuat; restul e în rafturi și tabele cu coloane fixe. Chihlimbarul e lumina unei lămpi: îl primesc doar acțiunea principală și progresul.

Respinse explicit: o grilă de afișe cu bară laterală (standardul categoriei), etichete mici deasupra titlurilor, emoji în loc de pictograme, sticlă și strălucire neon.

Iconița folosește chipul lui Trully din ilustrația de copertă a cărții (`build/icon-book-portrait.webp`), cu colțuri rotunjite de 22%. Ecranul de prima pornire folosește fotografia lui Trully cu acvariul (`build/icon-source.webp`), încadrat într-un televizor. Ambele imagini sunt generate de `scripts/make-icon.js`.

**Key Characteristics:**
- Negru cald (#0B0B0F), suprafețe plate în trepte tonale, fără umbre decorative.
- Lumina vine din cadrul filmului (variabila `--glow`, calculată din imagine).
- Chihlimbar doar pentru acțiunea principală, progres și starea „în redare”.
- Codul episodului (S02E06) e o etichetă puternică, cu cifre tabulare.
- Bara de titlu e a aplicației; butoanele ferestrei rămân cele native ale Windows.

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
- **Linie** (#2A2731): borduri de 1 px și separatoare.
- **Text** (#EDE9E3), **Text 2** (#B9B2A8), **Text 3** (#8A847C): ierarhia textului, niciodată gri pur.
- **Văzut** (#7ED6A0) și **Eroare** (#FF7A6B): doar pentru stări.

### Named Rules
**Regula lămpii.** Chihlimbarul marchează doar ce faci acum sau cât a rulat. Nu e decor.

**Regula luminii din film.** Lumina colorată din jurul elementelor vine din cadrul filmului curent (`--glow`), la opacitate mică (13% pe fundal, 45% în umbra cartonului), cu decalaj vertical și blur mare. Nu e un halou fix în jurul unui element.

## Typography

**Display Font:** Segoe UI Variable Display (cu Segoe UI)
**Body Font:** Segoe UI Variable Text (cu Segoe UI)
**Label/Mono Font:** Cascadia Mono, doar pentru jurnalul tehnic

**Character:** Fontul nativ al Windows 11, folosit strâns și apăsat la titluri; aplicația pare a sistemului, nu un site.

### Hierarchy
- **Display** (650, clamp(34px, 4.4vw, 56px), 1.02, -0.025em): titlul serialului sau al filmului pe cartonul principal.
- **Headline** (650, 30px, -0.02em): titlurile de pagină (Bibliotecă, numele serialului), prima pornire (34px).
- **Title** (650, 19px): titlurile de raft („Serialele tale”, „Filme”), dialoguri.
- **Body** (400, 14px, 1.45): text curent; descrierile lungi stau sub 52ch.
- **Label** (600, 12.5px): etichete de câmp, metadate, chip-uri.

### Named Rules
**Regula cifrelor tabulare.** Orice timp, durată sau cod de episod folosește `font-variant-numeric: tabular-nums`.

## Layout

Fereastra e o grilă pe trei rânduri: bara de titlu de 52 px (zonă de tragere a ferestrei, cu 152 px liberi la dreapta pentru butoanele native), conținutul care derulează și bara de redare, care apare doar cât se redă ceva. Conținutul are 28 px margine laterală și maxim 1480 px lățime.

Acasă: cartonul principal ocupă clamp(320px, 52vh, 540px), apoi rafturi în grilă `auto-fill, minmax(232px, 1fr)` cu 22 px între rânduri și 18 px între coloane. Pagina de serial e un tabel cu coloane fixe (cadru 136 px, cod 92 px, titlu flexibil, durată 84 px, stare 170 px, acțiune 52 px); sub 1100 px coloanele se strâng și cadrul din bara de redare dispare. Lățimea minimă a ferestrei e 940 px.

## Elevation & Depth

Adâncimea vine din trepte tonale (ground → raised → surface → surface-2) și din lumina filmului. Umbrele există doar pentru lucruri care plutesc.

### Shadow Vocabulary
- **Lumina cartonului** (`box-shadow: 0 40px 120px -30px rgb(var(--glow) / .45)`): cartonul principal.
- **Lumina barei** (`box-shadow: 0 -30px 80px -40px rgb(var(--glow) / .45)`): bara de redare.
- **Popover** (`box-shadow: 0 18px 50px -12px rgb(0 0 0 / .7), 0 2px 6px rgb(0 0 0 / .3)`): meniuri, televizoare, sunet și subtitrare.
- **Panou** (`box-shadow: -30px 0 80px -20px rgb(0 0 0 / .7)`): setările care intră din dreapta.

### Named Rules
**Regula plată.** Suprafețele stau plate; umbra apare doar la ce se suprapune peste altceva.

## Shapes

Colțuri rotunjite, mari pentru lucrurile mari: 22 px cartonul și dialogurile, 14 px cardurile și popoverele, 10 px câmpurile, 9 px cadrele mici, pastilă (999 px) pentru butoane, chip-uri și selectorul de televizor. Bordurile au 1 px, în culoarea liniei. Cadrele de film au un contur interior de 1 px alb la 6%.

## Components

### Buttons
- **Shape:** pastilă (999 px), 38 px înălțime; mare 48 px, mic 32 px.
- **Primary:** chihlimbar cu text #1B1209, font 600.
- **Hover / Focus:** chihlimbar mai deschis (#F6B675); apăsat scade la 97%; focus cu contur chihlimbar de 2 px.
- **Secondary:** suprafață cu bordură de linie; peste imagini, fundal negru la 55% cu bordură ivorie la 18%.
- **Icon:** 38 px, colț 12 px, transparent, apare suprafața la hover.

### Chips
- **Style:** pastilă de 26 px, ivoriu la 10% pe imagine, pictogramă de 15 px și text de 12.5 px; spun ce sunet și ce subtitrare va avea filmul.

### Cards / Containers
- **Corner Style:** 14 px (cadru), 22 px (carton).
- **Background:** suprafață; cadrul de film umple cardul (16:9).
- **Shadow Strategy:** fără umbră; doar cartonul principal primește lumina filmului.
- **Border:** contur interior alb la 6%.
- **Internal Padding:** titlul și subtitlul stau sub cadru, nu în el; insigna de cod și meniul stau peste cadru, la 9 px de colț.

### Inputs / Fields
- **Style:** fundal ridicat, bordură de linie, 36 px, colț 10 px.
- **Focus:** bordura devine chihlimbar.
- **Switch:** 36 × 20 px, chihlimbar când e pornit.

### Navigation
- **Style:** filele Acasă / Bibliotecă sunt un control segmentat în bara de titlu; fila activă are suprafața 2 și text ivoriu. Selectorul de televizor e o pastilă cu punct de stare (verde = pregătit, chihlimbar care pulsează = în redare).

### Cartonul „Continuă”
Cadrul episodului care urmează, pe toată suprafața, cu un voal de la stânga pentru lizibilitate. Titlul serialului mare, codul episodului într-o insignă, o linie cu unde ai rămas și ora la care se termină, chip-urile de sunet și subtitrare, apoi butonul principal „Continuă pe <televizor>”. Pe marginea de jos, linia de progres chihlimbar. Cât se redă ceva, cartonul arată episodul de pe televizor și butonul devine Pauză.

## Do's and Don'ts

### Do:
- **Do** lăsa cadrul filmului să dea lumina: setează `--glow` din imaginea afișată.
- **Do** spune ora la care se termină ce pornești („se termină la 22:41”) și unde ai rămas.
- **Do** folosi pictogramele din setul SVG al aplicației (linie de 1.75), nu caractere.
- **Do** ține tabelele de episoade pe coloane fixe; starea schimbă culoarea rândului, nu așezarea.

### Don't:
- **Don't** pune etichete mici deasupra titlurilor.
- **Don't** folosi chihlimbarul pentru decor sau pentru mai mult de o acțiune principală pe ecran.
- **Don't** adăuga sticlă, strălucire neon sau halouri fixe în jurul elementelor.
- **Don't** pune o bară laterală cu o grilă de afișe; Acasă începe cu ce continui.
