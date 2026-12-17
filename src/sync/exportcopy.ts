// Builds the normal, openable copy of a document (PDF / Word / Excel / PowerPoint) that sync puts next to
// the .docsstudio.json in the Drive folder, so Drive preview, Word, Acrobat or Copilot can open it.
// Export only: the .docsstudio.json stays the source of truth.
import type { DocType, Meta } from '../store';

export const EXPORT_MIME: Record<DocType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** "AMK Zeugnis_compressed" + pdf -> "AMK Zeugnis_compressed.pdf" (no doubled extension). */
export function exportName(meta: Pick<Meta, 'name' | 'type'>): string {
  const base = (meta.name || 'DocsStudio').replace(/[\\/:*?"<>|]/g, '-').trim() || 'DocsStudio';
  return base.toLowerCase().endsWith('.' + meta.type) ? base : base + '.' + meta.type;
}

export async function buildExport(meta: Meta, state: any): Promise<Uint8Array> {
  switch (meta.type) {
    case 'docx': {
      const { domToBlocks } = await import('../editors/docx');
      const { blocksToDocx } = await import('../core/docmodel');
      const div = document.createElement('div');
      div.innerHTML = state?.html || '<p><br></p>';
      return blocksToDocx(await domToBlocks(div), meta.name);
    }
    case 'xlsx': {
      const { toXlsxBytes } = await import('../core/xlsxio');
      return toXlsxBytes(state.sheets);
    }
    case 'pptx': {
      const { presToPptx } = await import('../core/pptmodel');
      return presToPptx(state);
    }
    case 'pdf': return pdfExport(state);
  }
}

async function pdfExport(state: any): Promise<Uint8Array> {
  const { savePdf } = await import('../core/pdfops');
  const { loadFonts } = await import('../fonts');
  const f = await loadFonts();
  const pages: any[] = state.pages || [];
  let bytes: Uint8Array = await savePdf({ srcs: state.srcs, pages, pageKeys: pages.map(p => p.key), annots: state.annots || {}, fieldValues: {}, flatten: state.flatten, font: f.regular, rtlFont: f.arabic });
  // scanned pages that the viewer recognised (cached OCR): add the invisible text layer, like the editor's own export
  try {
    const { autoOcrLangs, textQuality, hashBytes, ocrCacheKey, ocrCacheGet } = await import('../core/ocr');
    const { getLang } = await import('../i18n');
    const langs = autoOcrLangs(getLang());
    const hashes = new Map<number, string>();
    let pdfjs: any, docs = new Map<number, any>();
    for (let i = 0; i < pages.length; i++) {
      const ref = pages[i];
      if (!hashes.has(ref.src)) hashes.set(ref.src, await hashBytes(state.srcs[ref.src]));
      const res = await ocrCacheGet(ocrCacheKey(hashes.get(ref.src)!, ref.index, ref.rot, langs));
      if (!res || !res.words?.length) continue;
      if (!pdfjs) {
        pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const workerUrl = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      }
      if (!docs.has(ref.src)) docs.set(ref.src, await pdfjs.getDocument({ data: state.srcs[ref.src].slice() }).promise);
      const tc = await (await docs.get(ref.src).getPage(ref.index + 1)).getTextContent();
      if (textQuality((tc.items as any[]).map(it => typeof it.str === 'string' ? it.str : '').join(' ')) === 'ok') continue;
      const { addInvisibleText } = await import('../core/pdftools');
      bytes = await addInvisibleText(bytes, i, res.words, res.w, res.h, { regular: f.regular, arabic: f.arabic }, 0);
    }
    for (const d of docs.values()) await d.destroy?.();
  } catch (e) { console.warn('OCR text not embedded in Drive copy', e); }
  return bytes;
}
