import type { DocType } from '../store';
import type { SheetModel } from './xlsxio';

export interface DocTemplate {
  id: string;
  type: DocType;
  title: string;
  subtitle: string;
  icon: string;
  buildState: () => unknown;
}

export const TEMPLATES: DocTemplate[] = [
  {
    id: 'invoice',
    type: 'docx',
    title: 'Faktura / Račun',
    subtitle: 'Spremna tabela stavki, PDV i podaci za uplatu',
    icon: '🧾',
    buildState: () => ({
      html: [
        '<h1>FAKTURA / RAČUN br. 2026-001</h1>',
        '<p><strong>Izdavalac:</strong> Vaše ime / Firma · Adresa · PIB / Steuernummer</p>',
        '<p><strong>Kupac:</strong> Naziv klijenta · Adresa</p>',
        '<p><strong>Datum izdavanja:</strong> ' + new Date().toLocaleDateString('sr-Latn-BA') + ' &nbsp;|&nbsp; <strong>Rok plaćanja:</strong> 14 dana</p>',
        '<table><thead><tr><th>R.br.</th><th>Opis usluge / proizvoda</th><th>Količina</th><th>Cijena (€)</th><th>Ukupno (€)</th></tr></thead>',
        '<tbody><tr><td>1</td><td>Konsultantske usluge</td><td>1</td><td>500,00</td><td>500,00</td></tr>',
        '<tr><td>2</td><td>Dodatna podrška</td><td>2</td><td>75,00</td><td>150,00</td></tr>',
        '<tr><td colspan="4"><strong>UKUPNO ZA UPLATU</strong></td><td><strong>650,00 €</strong></td></tr></tbody></table>',
        '<p><strong>Podaci za uplatu:</strong> IBAN DE00 0000 0000 0000 0000 00 · Svrha: Faktura 2026-001</p>',
        '<p>Hvala na povjerenju!</p>',
      ].join(''),
    }),
  },
  {
    id: 'contract',
    type: 'docx',
    title: 'Ugovor',
    subtitle: 'Osnovna struktura ugovora sa članovima i potpisima',
    icon: '📜',
    buildState: () => ({
      html: [
        '<h1>UGOVOR O SARADNJI</h1>',
        '<p>Zaključen dana ' + new Date().toLocaleDateString('sr-Latn-BA') + ' između:</p>',
        '<p><strong>1. Naručilac:</strong> [Ime i prezime / Naziv, adresa]</p>',
        '<p><strong>2. Izvršilac:</strong> [Ime i prezime / Naziv, adresa]</p>',
        '<h2>Član 1 — Predmet ugovora</h2><p>Izvršilac se obavezuje da za Naručioca izvrši sljedeće poslove: [opis posla].</p>',
        '<h2>Član 2 — Naknada i rok plaćanja</h2><p>Ugovorena naknada iznosi [iznos] €, plativo u roku od 14 dana od isporuke.</p>',
        '<h2>Član 3 — Rok izvršenja i povjerljivost</h2><p>Posao će biti završen do [datum]. Obje strane čuvaju povjerljivost podataka.</p>',
        '<p><br></p><p><strong>Naručilac:</strong> _______________________ &nbsp;&nbsp;&nbsp; <strong>Izvršilac:</strong> _______________________</p>',
      ].join(''),
    }),
  },
  {
    id: 'official-letter',
    type: 'docx',
    title: 'Zvanično pismo (DE / SR)',
    subtitle: 'Formalno pismo za institucije u Njemačkoj ili regionu',
    icon: '✉️',
    buildState: () => ({
      html: [
        '<p><strong>Absender / Pošiljalac:</strong><br>Dario Peric<br>Stuttgart, Deutschland</p>',
        '<p><strong>Empfänger / Primalac:</strong><br>[Name der Behörde / Firma]<br>[Straße, PLZ Ort]</p>',
        '<p>Stuttgart, den ' + new Date().toLocaleDateString('de-DE') + '</p>',
        '<h2>Betreff: [Predmet dopisa / Aktenzeichen]</h2>',
        '<p>Sehr geehrte Damen und Herren,</p>',
        '<p>hiermit reiche ich die erforderlichen Unterlagen ein und bitte um eine kurze Rückmeldung bzw. Bestätigung.</p>',
        '<p>Für Rückfragen stehe ich Ihnen gerne zur Verfügung.</p>',
        '<p>Mit freundlichen Grüßen,<br><strong>Dario Peric</strong></p>',
      ].join(''),
    }),
  },
  {
    id: 'cv',
    type: 'docx',
    title: 'CV / Biografija',
    subtitle: 'Moderna struktura sa iskustvom, vještinama i jezicima',
    icon: '👤',
    buildState: () => ({
      html: [
        '<h1>Ime i Prezime</h1>',
        '<p>Stuttgart, Njemačka · telefon · email@primjer.com</p>',
        '<h2>Profil</h2><p>Pouzdan i motivisan profesionalac sa višegodišnjim iskustvom u [oblast].</p>',
        '<h2>Radno iskustvo</h2>',
        '<p><strong>Pozicija — Naziv firme</strong> (2022 – danas)</p><ul><li>Ključna odgovornost 1</li><li>Ključna odgovornost 2</li></ul>',
        '<h2>Obrazovanje</h2><p><strong>Škola / Fakultet</strong> — smjer (godina)</p>',
        '<h2>Vještine i jezici</h2><ul><li>Srpski / Hrvatski / Bosanski (maternji)</li><li>Njemački (A2/B1)</li><li>Engleski</li></ul>',
      ].join(''),
    }),
  },
  {
    id: 'monthly-budget',
    type: 'xlsx',
    title: 'Mjesečni budžet',
    subtitle: 'Excel tabela sa formulama za prihode, troškove i uštedu',
    icon: '💰',
    buildState: (): { sheets: SheetModel[]; active: number } => ({
      active: 0,
      sheets: [{
        name: 'Budžet',
        colWidths: { 0: 180, 1: 110, 2: 140 },
        cells: {
          A1: 'Kategorija', B1: 'Iznos (€)', C1: 'Napomena',
          A2: 'Neto plata', B2: '2400', C2: 'Glavni prihod',
          A3: 'Dodatni prihod', B3: '250', C3: 'Kindergeld / ostalo',
          A4: 'UKUPNO PRIHODI', B4: '=SUM(B2:B3)', C4: '',
          A6: 'Stanarina + režije', B6: '950', C6: 'Fiksni trošak',
          A7: 'Struja / Internet / Telefon', B7: '140', C7: 'Mjesečni računi',
          A8: 'Hrana i domaćinstvo', B8: '450', C8: 'Kupovina',
          A9: 'Osiguranja i pretplate', B9: '160', C9: 'Barkibu, itd.',
          A10: 'Ostalo', B10: '150', C10: 'Rezerva',
          A11: 'UKUPNO TROŠKOVI', B11: '=SUM(B6:B10)', C11: '',
          A13: 'OSTATAK / UŠTEDA', B13: '=B4-B11', C13: 'Cilj mjeseca',
        },
      }],
    }),
  },
  {
    id: 'expense-log',
    type: 'xlsx',
    title: 'Evidencija troškova',
    subtitle: 'Praćenje dnevnih troškova uz SUM i AVERAGE formule',
    icon: '📊',
    buildState: (): { sheets: SheetModel[]; active: number } => ({
      active: 0,
      sheets: [{
        name: 'Troškovi',
        colWidths: { 0: 105, 1: 165, 2: 115, 3: 100 },
        cells: {
          A1: 'Datum', B1: 'Opis', C1: 'Kategorija', D1: 'Iznos (€)',
          A2: '01.12.2026', B2: 'REWE kupovina', C2: 'Hrana', D2: '48.5',
          A3: '03.12.2026', B3: 'Gorivo / prevoz', C3: 'Prevoz', D3: '35',
          A4: '05.12.2026', B4: 'Apoteka', C4: 'Zdravlje', D4: '18.9',
          A5: '08.12.2026', B5: 'Kafa i ručak', C5: 'Ostalo', D5: '14.5',
          A7: 'UKUPNO', B7: '', C7: '', D7: '=SUM(D2:D5)',
          A8: 'PROSJEK', B8: '', C8: '', D8: '=AVERAGE(D2:D5)',
        },
      }],
    }),
  },
];
