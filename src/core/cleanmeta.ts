import { PDFDocument, PDFName } from 'pdf-lib';
import JSZip from 'jszip';

/**
 * Strips all identifying metadata (Title, Author, Subject, Keywords, Creator, Producer,
 * CreationDate, ModificationDate, XMP Metadata stream) from a PDF offline.
 */
export async function stripPdfMetadata(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setCreator('');
  doc.setProducer('');
  const epoch = new Date(0);
  doc.setCreationDate(epoch);
  doc.setModificationDate(epoch);
  try {
    doc.catalog.delete(PDFName.of('Metadata'));
  } catch { /* catalog may not have XMP Metadata */ }
  // Remove the trailer Info dictionary completely so even pdf-lib's default Producer is stripped
  try { delete (doc.context.trailerInfo as any).Info; } catch { /* ignore */ }
  return doc.save({ updateFieldAppearances: false });
}

/**
 * Strips identifying author/creator/company metadata from a DOCX archive offline.
 */
export async function stripDocxMetadata(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const cleanCore = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title></dc:title><dc:subject></dc:subject><dc:creator></dc:creator>' +
    '<cp:keywords></cp:keywords><dc:description></dc:description><cp:lastModifiedBy></cp:lastModifiedBy>' +
    '</cp:coreProperties>';
  const cleanApp = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">' +
    '<Application></Application><Company></Company></Properties>';
  zip.file('docProps/core.xml', cleanCore);
  if (zip.file('docProps/app.xml')) zip.file('docProps/app.xml', cleanApp);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
