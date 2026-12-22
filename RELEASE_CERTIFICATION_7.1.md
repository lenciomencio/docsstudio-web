# DocsStudio 7.1 — Izvještaj o sertifikaciji izdanja (Release Certification Report)

**Status izdanja:** SERTIFIKOVANO ZA OBJAVU (PASS)  
**Datum sertifikacije:** 22.12.2026.  
**Verzije:** Web/PWA v4.1 · Android v7.1 (`versionCode 27`, `versionName "7.1"`)  
**Live Web/PWA URL:** https://lenciomencio.github.io/docsstudio-web/  
**Android paket:** `DocsStudio.apk` (izvorni put: `/workspace/pixelpad/app/build/outputs/apk/release/app-release.apk`)  
**Veličina APK fajla:** 27.589.812 bajtova (26,31 MiB / 27,59 MB)  
**SHA-256 (APK):** `467a5e3d1f378aa3648f0eadb14aa043e20566110c0ac135061a2a6dd1ec6bc4`  
**Android git commit:** `404e65bba1416e8bf8bc8bcbcc9f6fe9fba36c2b`

---

## 1. Izvršni sažetak

DocsStudio 7.1 (Web v4.1 / Android v7.1) uspješno je prošao cjelokupnu automatsku verifikaciju bez ijedne regresije u odnosu na stabilnu verziju 7.0. Svi novi moduli iz Paketa A, B, C i četiri dodatna (Extra) modula, prevodi na svih 10 jezika (uključujući RTL arapski), kontrast u svijetlom i tamnom režimu, kao i svi tvrdi tehnički invarijanti (kopiranje teksta iz PDF fajla, `LocalPdfServer` 206 byte-range strimovanje i zaključana Google Drive sinhronizacija) potvrđeni su automatskim testovima.

**Garancija očuvanja podataka:** Migracija sa DocsStudio 7.0 na 7.1 u potpunosti je kompatibilna unazad. Postojeći dokumenti, rokovi, predmeti, računi, Sef (Vault) i rezervne kopije ostaju netaknuti — **nula gubitka podataka**.

---

## 2. Rezultati automatskog testiranja

| Testni paket | Komanda / Opseg | Rezultat | Status |
|---|---|---|---|
| **Vitest jedinični testovi (Web)** | `npx vitest run` (16 test fajlova, uključujući `v71.test.ts` i `v71-backup.test.ts`) | **176 / 176** prošlo (0 padova) | **PASS** |
| **Playwright E2E (7.1 + invarijanti + 7.0 audit)** | `e2e/v71.spec.ts`, `e2e/android-pdf-copy.spec.ts`, `e2e/v7-full-audit.spec.ts` | **22 / 22** prošlo (0 padova) | **PASS** |
| **Android Gradle jedinični testovi** | `./gradlew :app:testDebugUnitTest` (14 test paketa) | **54 / 54** prošlo (0 padova, 0 grešaka) | **PASS** |
| **Produkcijska gradnja (Web + Android)** | `npm run build && npm run build:android` + `./gradlew :app:assembleRelease` | Čista gradnja, potpisan APK, bez `sw.js` u Android resursima | **PASS** |

---

## 3. Tabela sertifikacije po modulima

| Paket / Kategorija | Modul / Funkcionalnost | Verifikacija | Status |
|---|---|---|---|
| **Paket A** | Predmeti (`cases.ts`, `casesUi.ts`) | Kreiranje predmeta, povezivanje PDF dokumenta, vremenska linija | **PASS** |
| **Paket A** | Vođeni tok (Guided Workflow) | PDF → predmet → rok → pregled na kontrolnoj tabli i vremenskoj liniji | **PASS** |
| **Paket A** | Moj pregled (`dashboard.ts`) | Objedinjeni dnevni pregled rokova, predmeta i hitnih zadataka | **PASS** |
| **Paket B** | Bescheid Analyzer (`behoerdenPro.ts`) | Analiza njemačkih rješenja (Bescheid) direktno iz PDF fajla | **PASS** |
| **Paket B** | Termin Assistant | Evidencija i priprema termina kod institucija | **PASS** |
| **Paket B** | Ugovori & Kündigung (`contracts.ts`, `proUi.ts`) | Evidencija ugovora, otkaznih rokova i generisanje otkaznog pisma | **PASS** |
| **Paket B** | Monitor isteka (`expirations.ts`) | Praćenje isteka dokumenata, kartica i ugovora | **PASS** |
| **Paket C** | Sigurnosni centar (`safetyUi.ts`) | Centralni pregled bezbjednosti, PIN statusa, zaključavanja i backupa | **PASS** |
| **Paket C** | Test oporavka backupa (`backup.ts`, `v71-backup.test.ts`) | Verifikacija integriteta i uspješan probni oporavak rezervne kopije | **PASS** |
| **Paket C** | AI Inteligencija 2.0 (`ai.ts`, `panel.ts`, `piiCheck.ts`) | Pametna analiza dokumenata uz automatsku zaštitu ličnih podataka (PII) | **PASS** |
| **Extra 1** | Offline lokalni AI (`localAi.ts`) | Zero-network E2E test: odgovara potpuno bez mrežne konekcije | **PASS** |
| **Extra 2** | Porodični Sef + Hitni folder (`vault.ts`) | Izolacija članova sa zasebnim PIN/salt/recovery ključevima + Hitni folder | **PASS** |
| **Extra 3** | Prevod PDF fajla uz očuvanje izgleda (`pdfTranslate.ts`, `translateUi.ts`) | Kreira novi prevedeni PDF, originalni dokument ostaje potpuno neizmijenjen | **PASS** |
| **Extra 4** | Desktop režim + Wi-Fi uparivanje (`wifiPairing.ts`, `WifiPairing.kt`) | Privremeni 5-minutni kod, tajmer aktivne sesije, 6/6 Android + E2E testova | **PASS** |
| **Kompatibilnost** | Migracija 7.0 → 7.1 | Potpuna kompatibilnost postojećih 7.0 podataka i backup formata | **PASS** |
| **Lokalizacija** | 10 jezika (uključujući RTL arapski) | EN, DE i AR E2E provjera: 0 srpskih ostataka, 0 horizontalnog prelijevanja | **PASS** |
| **Pristupačnost** | Svijetli i tamni režim (kontrast) | Automatska provjera čitljivosti i kontrasta teksta u oba režima | **PASS** |
| **Tvrdi invarijant** | Kopiranje teksta iz PDF fajla (dugi pritisak + Android bridge) | `e2e/android-pdf-copy.spec.ts` (2/2) + `PdfTextExtractorTest` / `PdfTextPositionsTest` | **PASS** |
| **Tvrdi invarijant** | `LocalPdfServer.kt` 206 byte-range strimovanje | `LocalPdfServerTest` (1/1), fajl neizmijenjen i potpuno funkcionalan | **PASS** |
| **Tvrdi invarijant** | Google Drive sinhronizacija (`darioperic@gmail.com`, `drive.file`) | `GoogleSyncTest` (3/3), zaključano isključivo na ovlašteni nalog i opseg | **PASS** |
| **Tvrdi invarijant** | Android resursi bez Service Workera | Provjereno da `sw.js` ne postoji u `app/src/main/assets/web/` | **PASS** |

---

## 4. Changelog 7.0 → 7.1

### Paket A — Organizacija predmeta i pregled
- **Predmeti (Cases) i vremenska linija:** Grupisanje dokumenata, rokova i bilješki u logičke predmete sa hronološkim prikazom.
- **Vođeni tok (Guided Workflow):** Jednostavan korak-po-korak tok od otvaranja PDF dokumenta do kreiranja predmeta i roka.
- **Moj pregled (Dashboard):** Brzi pregled aktivnih rokova, otvorenih predmeta i najvažnijih zadataka na jednom ekranu.

### Paket B — Njemačka administracija, termini i ugovori
- **Bescheid Analyzer:** Direktna analiza zvaničnih njemačkih rješenja iz PDF editora (rokovi za žalbu, ključne stavke i preporuke).
- **Termin Assistant:** Evidencija, priprema potrebnih dokumenata i podsjetnici za zakazane termine.
- **Ugovori & Kündigung:** Praćenje ugovora, otkaznih rokova i automatsko generisanje šablona za otkazno pismo.
- **Monitor isteka:** Nadzor datuma isteka ličnih dokumenata, osiguranja, kartica i ugovora.

### Paket C — Bezbjednost, backup i AI 2.0
- **Sigurnosni centar:** Centralni ekran za provjeru stanja zaštite, PIN-a, automatskog zaključavanja i rezervnih kopija.
- **Test oporavka backupa:** Ugrađena provjera koja verifikuje da se izvezeni backup može sigurno vratiti bez oštećenja.
- **AI Inteligencija 2.0:** Proširena analiza dokumenata sa poboljšanom zaštitom osjetljivih podataka (PII) i integracijom njemačkog pojmovnika (`glossaryDe.ts`).

### Četiri dodatna (Extra) modula
- **Offline lokalni AI:** Rad bez internet konekcije (verifikovano zero-network testom), uz opciono povezivanje na lokalni LAN AI server.
- **Porodični Sef + Hitni folder:** Podrška za više članova porodice sa potpunom izolacijom (zaseban PIN, salt i ključ oporavka po članu) i posebnim Hitnim folderom za ključne dokumente.
- **Prevod PDF fajla uz očuvanje izgleda:** Generiše novi prevedeni PDF fajl koji zadržava raspored stranice, dok izvorni PDF ostaje u potpunosti netaknut.
- **Desktop režim + Wi-Fi uparivanje:** Bežično uparivanje telefona i računara u lokalnoj mreži putem privremenog 5-minutnog koda sa jasnim prikazom preostalog trajanja sesije.

### Lokalizacija, stabilnost i ispravke grešaka
- Kompletirani prevodi svih 7.1 ekrana na svih **10 jezika**, uključujući punu RTL podršku za arapski jezik.
- **Popravka kontrasta u svijetlom režimu:** Usklađene boje teksta i pozadina za punu čitljivost u svijetlom i tamnom režimu.
- **PWA bezbjedno osvježavanje:** Spriječeno automatsko ponovno učitavanje stranice dok korisnik ima otvoren modalni prozor ili uređuje dokument.
- **Očuvanje `FLAG_SECURE` u Porodičnom Sefu:** Zaštita ekrana ostaje aktivna prilikom prebacivanja unutar Sefa.
- **Učitavanje PDF fajla pri brzom kliku:** Otklonjena trka (race condition) kada korisnik brzo pokrene akciju odmah po otvaranju PDF dokumenta.
- **Android pakovanje:** Potvrđeno čisto sinhronizovanje `dist-android` bez `sw.js` fajla.

---

## 5. Poznati problemi i ograničenja (Known Issues & Limitations)

1. **Skenirani PDF fajlovi bez tekstualnog sloja:** Prevod PDF fajla uz očuvanje izgleda zahtijeva tekstualni sloj. Za skenirane dokumente (slike) potrebno je prvo pokrenuti ugrađeni OCR prije prevoda.
2. **Opcioni LAN lokalni AI server:** Napredno povezivanje na spoljni lokalni AI model u kućnoj mreži zahtijeva pokrenut Ollama ili LM Studio server na računaru korisnika. Bez toga, ugrađeni offline AI modul radi samostalno bez ikakve mrežne veze.
3. **9 starijih pre-7.0 E2E testova:** Devet starijih testova iz ranijih faza razvoja već je padalo na netaknutoj 7.0 osnovi zbog zastarjelih UI selektora. Direktnim poređenjem sa 7.0 osnovom potvrđeno je da izdanje 7.1 ne uvodi nijednu regresiju.

---

## 6. Zaključak i preporuka

Svi tehnički, bezbjednosni i funkcionalni kriterijumi za **DocsStudio 7.1** su ispunjeni sa 100% prolaznosti relevantnih jediničnih, integracionih, E2E i Android testova (176 Vitest + 22 Playwright + 54 Gradle = **252 / 252**). Izdanje je spremno za distribuciju putem GitHub Pages (Web/PWA) i Google Drive (Android APK).
