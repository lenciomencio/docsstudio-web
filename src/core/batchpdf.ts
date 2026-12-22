import { PDFDocument } from 'pdf-lib';
import { h, modal, pickFile, toast, fmtSize } from '../ui';

/** Parses human page range syntax like "1-3, 5, 8-10" into sorted unique 0-based indices. */
export function parsePageRange(spec: string, totalPages: number): number[] {
  const out = new Set<number>();
  for (const rawPart of spec.split(/[,;]+/)) {
    const part = rawPart.trim();
    if (!part) continue;
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (m) {
      let a = parseInt(m[1], 10), b = parseInt(m[2], 10);
      if (a > b) [a, b] = [b, a];
      for (let p = Math.max(1, a); p <= Math.min(totalPages, b); p++) out.add(p - 1);
    } else if (/^\d+$/.test(part)) {
      const p = parseInt(part, 10);
      if (p >= 1 && p <= totalPages) out.add(p - 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Merges multiple PDF byte arrays into a single PDF offline. */
export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  if (!files.length) throw new Error('Izaberi bar dva PDF fajla.');
  const merged = await PDFDocument.create();
  for (const bytes of files) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    for (const p of copied) merged.addPage(p);
  }
  return merged.save();
}

/** Splits / extracts a page range (e.g. "1-3, 5") from a PDF into a new PDF offline. */
export async function splitPdf(bytes: Uint8Array, rangeSpec: string): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const indices = parsePageRange(rangeSpec, src.getPageCount());
  if (!indices.length) throw new Error('Nema validnih stranica u opsegu "' + rangeSpec + '" (ukupno: ' + src.getPageCount() + ').');
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  for (const p of copied) out.addPage(p);
  return out.save();
}

/** Home "🧰 PDF alati" hub modal: Merge PDFs, Split PDF, Scanner/Images -> PDF, or open a PDF for full tools. */
export function openBatchPdfModal(cbs: {
  onOpenPdfBytes: (bytes: Uint8Array, name: string) => Promise<void>;
  onOpenScanner: () => void;
}) {
  const status = h('p', { class: 'muted', style: { margin: '0' } }, 'Sve PDF operacije rade 100% lokalno na uređaju.');
  const body = h('div', { class: 'stack' },
    h('button', { class: 'btn primary', 'data-testid': 'batch-merge-pdf', onclick: async () => {
      const files = await pickFile('.pdf,application/pdf', true);
      if (files.length < 2) { toast('Izaberi bar 2 PDF fajla za spajanje.', 3000); return; }
      status.textContent = 'Spajam ' + files.length + ' PDF fajla…';
      try {
        const bufs = await Promise.all(files.map(async f => new Uint8Array(await f.arrayBuffer())));
        const merged = await mergePdfs(bufs);
        m.close();
        toast('Spojeno: ' + fmtSize(merged.byteLength) + ' ✓');
        await cbs.onOpenPdfBytes(merged, 'Spojeni PDF');
      } catch (e) { status.textContent = 'Greška: ' + (e as Error).message; }
    } }, '📑 Spoji više PDF-ova (Merge)'),

    h('button', { class: 'btn', 'data-testid': 'batch-split-pdf', onclick: async () => {
      const [file] = await pickFile('.pdf,application/pdf', false);
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const total = doc.getPageCount();
      const rangeInput = h('input', { class: 'input', type: 'text', value: total > 1 ? '1-' + Math.min(3, total) : '1', placeholder: 'npr. 1-3, 5' }) as HTMLInputElement;
      const sm = modal('✂️ Podijeli / Izdvoji stranice (' + total + ' str.)', h('div', { class: 'stack' },
        h('label', { class: 'field' }, h('span', {}, 'Opseg stranica (npr. 1-3, 5, 8-10)'), rangeInput),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', onclick: () => sm.close() }, 'Otkaži'),
          h('button', { class: 'btn primary', onclick: async () => {
            try {
              const out = await splitPdf(bytes, rangeInput.value);
              sm.close(); m.close();
              await cbs.onOpenPdfBytes(out, file.name.replace(/\.pdf$/i, '') + ' (izdvojeno)');
            } catch (e) { toast((e as Error).message, 3500); }
          } }, 'Izdvoji u novi PDF'),
        ),
      ));
    } }, '✂️ Podijeli / Izdvoji stranice'),

    h('button', { class: 'btn', 'data-testid': 'batch-images-pdf', onclick: () => { m.close(); cbs.onOpenScanner(); } }, '📷 Slike / Skener u PDF & OCR'),

    h('p', { class: 'muted', style: { fontSize: '13px', margin: '4px 0 0' } },
      '💡 Za rotaciju/redoslijed stranica, vodeni žig, kompresiju, izvoz u slike i lozinku — otvori bilo koji PDF i dodirni dugme 🧰 Alati na vrhu.',
    ),
    status,
  );
  const m = modal('🧰 PDF alati (Batch & Pro)', body, { wide: true });
}
