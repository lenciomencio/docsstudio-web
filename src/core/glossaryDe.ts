// Small offline glossary of terms that appear on German letters, bills and forms.
import type { Lang } from '../i18n';
import { toCyr } from '../i18n71';

const COLS = ['en', 'sr', 'hr', 'fr', 'es', 'it', 'ar'] as const;
const RAW = `
Rechnung|Invoice|Račun|Račun|Facture|Factura|Fattura|فاتورة
Rechnungsnummer|Invoice number|Broj računa|Broj računa|Numéro de facture|Número de factura|Numero fattura|رقم الفاتورة
Rechnungsdatum|Invoice date|Datum računa|Datum računa|Date de facture|Fecha de factura|Data fattura|تاريخ الفاتورة
Kundennummer|Customer number|Broj kupca|Broj kupca|Numéro client|Número de cliente|Numero cliente|رقم العميل
Vertragsnummer|Contract number|Broj ugovora|Broj ugovora|Numéro de contrat|Número de contrato|Numero contratto|رقم العقد
Aktenzeichen|Case number|Broj predmeta|Broj predmeta|Numéro de dossier|Número de expediente|Numero di pratica|رقم الملف
Steuernummer|Tax number|Poreski broj|Porezni broj|Numéro fiscal|Número fiscal|Codice fiscale|الرقم الضريبي
Datum|Date|Datum|Datum|Date|Fecha|Data|التاريخ
Seite|Page|Strana|Stranica|Page|Página|Pagina|صفحة
Betrag|Amount|Iznos|Iznos|Montant|Importe|Importo|المبلغ
Gesamtbetrag|Total amount|Ukupan iznos|Ukupan iznos|Montant total|Importe total|Importo totale|المبلغ الإجمالي
Zwischensumme|Subtotal|Međuzbir|Međuzbroj|Sous-total|Subtotal|Subtotale|المجموع الفرعي
Mehrwertsteuer|VAT|PDV|PDV|TVA|IVA|IVA|ضريبة القيمة المضافة
Umsatzsteuer|VAT|PDV|PDV|TVA|IVA|IVA|ضريبة القيمة المضافة
Nettobetrag|Net amount|Neto iznos|Neto iznos|Montant net|Importe neto|Importo netto|المبلغ الصافي
Bruttobetrag|Gross amount|Bruto iznos|Bruto iznos|Montant brut|Importe bruto|Importo lordo|المبلغ الإجمالي
Zahlbar bis|Payable by|Platiti do|Platiti do|À payer avant le|Pagar antes del|Pagare entro il|يُدفع قبل
Fällig am|Due on|Dospijeva|Dospijeva|Échéance le|Vence el|Scade il|يستحق في
Abschlag|Monthly instalment|Mjesečna akontacija|Mjesečna akontacija|Acompte mensuel|Pago a cuenta|Acconto mensile|الدفعة الشهرية
Nachzahlung|Additional payment|Doplata|Doplata|Paiement complémentaire|Pago adicional|Conguaglio|دفعة إضافية
Guthaben|Credit|Preplata|Preplata|Avoir|Saldo a favor|Credito|رصيد دائن
Erstattung|Refund|Povrat|Povrat|Remboursement|Reembolso|Rimborso|استرداد
Menge|Quantity|Količina|Količina|Quantité|Cantidad|Quantità|الكمية
Einzelpreis|Unit price|Jedinična cijena|Jedinična cijena|Prix unitaire|Precio unitario|Prezzo unitario|سعر الوحدة
Beschreibung|Description|Opis|Opis|Description|Descripción|Descrizione|الوصف
Bescheid|Official decision|Rješenje|Rješenje|Décision officielle|Resolución|Provvedimento|قرار رسمي
Antrag|Application|Zahtjev|Zahtjev|Demande|Solicitud|Domanda|طلب
Antragsteller|Applicant|Podnosilac zahtjeva|Podnositelj zahtjeva|Demandeur|Solicitante|Richiedente|مقدم الطلب
Widerspruch|Objection|Prigovor|Prigovor|Recours|Recurso|Ricorso|اعتراض
Einspruch|Objection|Prigovor|Prigovor|Réclamation|Reclamación|Opposizione|اعتراض
Rechtsbehelfsbelehrung|Notice of legal remedies|Pouka o pravnom lijeku|Uputa o pravnom lijeku|Voies de recours|Información sobre recursos|Informazioni sui ricorsi|معلومات عن طرق الطعن
Frist|Deadline|Rok|Rok|Délai|Plazo|Scadenza|مهلة
Kündigung|Termination|Otkaz|Otkaz|Résiliation|Rescisión|Disdetta|إنهاء العقد
Kündigungsfrist|Notice period|Otkazni rok|Otkazni rok|Délai de préavis|Plazo de preaviso|Termine di preavviso|مدة الإشعار
Vertrag|Contract|Ugovor|Ugovor|Contrat|Contrato|Contratto|عقد
Mietvertrag|Rental contract|Ugovor o najmu|Ugovor o najmu|Contrat de location|Contrato de alquiler|Contratto di affitto|عقد إيجار
Arbeitsvertrag|Employment contract|Ugovor o radu|Ugovor o radu|Contrat de travail|Contrato de trabajo|Contratto di lavoro|عقد عمل
Vorname|First name|Ime|Ime|Prénom|Nombre|Nome|الاسم الأول
Nachname|Last name|Prezime|Prezime|Nom|Apellido|Cognome|اسم العائلة
Geburtsdatum|Date of birth|Datum rođenja|Datum rođenja|Date de naissance|Fecha de nacimiento|Data di nascita|تاريخ الميلاد
Anschrift|Address|Adresa|Adresa|Adresse|Dirección|Indirizzo|العنوان
Staatsangehörigkeit|Nationality|Državljanstvo|Državljanstvo|Nationalité|Nacionalidad|Cittadinanza|الجنسية
Unterschrift|Signature|Potpis|Potpis|Signature|Firma|Firma|التوقيع
Anlagen|Enclosures|Prilozi|Prilozi|Pièces jointes|Anexos|Allegati|المرفقات
Betreff|Subject|Predmet|Predmet|Objet|Asunto|Oggetto|الموضوع
Sehr geehrte Damen und Herren|Dear Sir or Madam|Poštovani|Poštovani|Madame, Monsieur|Estimados señores|Gentili Signore e Signori|السادة المحترمون
Mit freundlichen Grüßen|Kind regards|S poštovanjem|S poštovanjem|Cordialement|Atentamente|Cordiali saluti|مع أطيب التحيات
Lohnabrechnung|Payslip|Obračun plate|Obračun plaće|Bulletin de paie|Nómina|Busta paga|كشف الراتب
Arbeitgeber|Employer|Poslodavac|Poslodavac|Employeur|Empleador|Datore di lavoro|صاحب العمل
Arbeitnehmer|Employee|Radnik|Radnik|Salarié|Empleado|Dipendente|موظف
Steuerklasse|Tax class|Poreska klasa|Porezni razred|Classe fiscale|Clase fiscal|Classe fiscale|الفئة الضريبية
Verbrauch|Consumption|Potrošnja|Potrošnja|Consommation|Consumo|Consumo|الاستهلاك
Zählerstand|Meter reading|Stanje brojila|Stanje brojila|Relevé de compteur|Lectura del contador|Lettura del contatore|قراءة العداد
`.trim().split('\n').map(l => l.split('|'));

export const GLOSSARY_SIZE = RAW.length;
export function glossaryFor(lang: Lang): [string, string][] {
  if (lang === 'de') return [];
  const col = lang === 'bs' || lang === 'sr-Cyrl' ? 'sr' : lang;
  const i = Math.max(0, (COLS as readonly string[]).indexOf(col)) + 1;
  return RAW.map(r => [r[0], lang === 'sr-Cyrl' ? toCyr(r[i]) : r[i]] as [string, string]).sort((a, b) => b[0].length - a[0].length);
}
const isL = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
/** Translates labels and headings only. A sentence is left as it is: word-by-word output would be misleading. */
export function glossaryTranslate(text: string, lang: Lang): string {
  let out = text, covered = 0;
  const vals: string[] = [];
  for (const [de, tr] of glossaryFor(lang)) {
    let i = 0;
    const low = () => out.toLowerCase();
    while ((i = low().indexOf(de.toLowerCase(), i)) >= 0) {
      if (isL(out[i - 1]) || isL(out[i + de.length])) { i += de.length; continue; }
      vals.push(tr); covered += de.replace(/\s/g, '').length;
      const mark = '\u0001' + (vals.length - 1) + '\u0002';
      out = out.slice(0, i) + mark + out.slice(i + de.length);
      i += mark.length;
    }
  }
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (!vals.length || covered < letters * 0.6) return text;
  return out.replace(/\u0001(\d+)\u0002/g, (_, n) => vals[Number(n)]);
}
