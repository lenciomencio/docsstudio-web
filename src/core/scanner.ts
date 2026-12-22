import { h, modal, pickFile, readAsDataURL, loadImageScaled, toast } from '../ui';
import { dataUrlBytes } from './pdfops';
import { imagesToPdf } from './pdftools';
import { ocrCanvas } from './ocr';
import { shareTextToGrokBot } from '../ai/ai';
import { suggestScanMeta } from './vault';

export type ScanFilter = 'original' | 'enhanced' | 'bw';

export interface ScanPage {
  id: string;
  srcUrl: string;
  filteredUrl: string;
  w: number;
  h: number;
  filter: ScanFilter;
}

/** Applies a clean document scan filter on a canvas ImageData buffer. */
export function applyScanFilterPixels(data: Uint8ClampedArray, filter: ScanFilter): void {
  if (filter === 'original') return;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (filter === 'enhanced') {
      // Lift paper background & boost text contrast cleanly
      const boost = (v: number) => Math.max(0, Math.min(255, Math.round((v - 115) * 1.38 + 135)));
      data[i] = boost(r);
      data[i + 1] = boost(g);
      data[i + 2] = boost(b);
    } else if (filter === 'bw') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const v = lum > 168 ? 255 : lum < 92 ? 0 : Math.max(0, Math.min(255, Math.round((lum - 92) * (255 / 76))));
      data[i] = v; data[i + 1] = v; data[i + 2] = v;
    }
  }
}

async function renderFiltered(srcUrl: string, filter: ScanFilter): Promise<{ url: string; w: number; h: number; canvas: HTMLCanvasElement }> {
  const scaled = await loadImageScaled(srcUrl, 2000);
  const img = new Image();
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = rej; img.src = scaled.url; });
  const c = document.createElement('canvas');
  c.width = scaled.w; c.height = scaled.h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, scaled.w, scaled.h);
  if (filter !== 'original') {
    const id = ctx.getImageData(0, 0, c.width, c.height);
    applyScanFilterPixels(id.data, filter);
    ctx.putImageData(id, 0, 0);
  }
  return { url: c.toDataURL('image/jpeg', filter === 'bw' ? 0.85 : 0.9), w: c.width, h: c.height, canvas: c };
}

/** Opens the full Camera / Photo Document Scanner + OCR modal. */
export function openScannerModal(onCreatePdf: (bytes: Uint8Array, name: string) => Promise<void>, onCreateWord: (html: string, name: string) => Promise<void>) {
  const pages: ScanPage[] = [];
  let activeFilter: ScanFilter = 'enhanced';

  const list = h('div', { class: 'scan-list' });
  const status = h('p', { class: 'muted', style: { margin: '0' } }, 'Dodaj slike kamerom ili iz galerije.');
  const ocrResultBox = h('div', { class: 'stack', style: { display: 'none' } });

  const filterSel = h('select', { class: 'input', 'data-testid': 'scan-filter' },
    h('option', { value: 'enhanced', selected: true }, 'Dokument pojačan (preporučeno)'),
    h('option', { value: 'bw' }, 'Crno-bijelo (visok kontrast)'),
    h('option', { value: 'original' }, 'Original (bez filtera)'),
  ) as HTMLSelectElement;

  const langSel = h('select', { class: 'input', 'data-testid': 'ocr-lang' },
    h('option', { value: 'srp_latn+deu+eng', selected: true }, 'OCR jezik: SR + DE + EN'),
    h('option', { value: 'deu' }, 'Njemački (Deutsch)'),
    h('option', { value: 'srp_latn' }, 'Srpski / Hrvatski / Bosanski'),
    h('option', { value: 'eng' }, 'Engleski (English)'),
  ) as HTMLSelectElement;

  async function addFiles(files: File[]) {
    for (const f of files) {
      status.textContent = 'Obrađujem sliku…';
      try {
        const rawUrl = await readAsDataURL(f);
        const r = await renderFiltered(rawUrl, activeFilter);
        pages.push({ id: Math.random().toString(36).slice(2), srcUrl: rawUrl, filteredUrl: r.url, w: r.w, h: r.h, filter: activeFilter });
      } catch (e) {
        toast('Slika se ne može učitati: ' + (e as Error).message, 3000);
      }
    }
    status.textContent = pages.length ? ('Spremno stranica: ' + pages.length) : 'Dodaj slike kamerom ili iz galerije.';
    renderList();
  }

  filterSel.onchange = async () => {
    activeFilter = filterSel.value as ScanFilter;
    if (!pages.length) return;
    status.textContent = 'Primjenjujem filter…';
    for (const p of pages) {
      const r = await renderFiltered(p.srcUrl, activeFilter);
      p.filteredUrl = r.url; p.filter = activeFilter;
    }
    status.textContent = 'Spremno stranica: ' + pages.length;
    renderList();
  };

  function renderList() {
    if (!pages.length) { list.replaceChildren(); return; }
    list.replaceChildren(
      ...pages.map((p, i) => h('div', { class: 'scan-item' },
        h('img', { src: p.filteredUrl, class: 'scan-thumb', alt: 'Strana ' + (i + 1) }),
        h('div', { class: 'scan-item-meta' },
          h('strong', {}, 'Strana ' + (i + 1)),
          h('div', { class: 'row' },
            i > 0 ? h('button', { class: 'ai-mini-btn', onclick: () => { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; renderList(); } }, '↑') : null,
            i < pages.length - 1 ? h('button', { class: 'ai-mini-btn', onclick: () => { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; renderList(); } }, '↓') : null,
            h('button', { class: 'ai-mini-btn', onclick: () => { pages.splice(i, 1); status.textContent = 'Spremno stranica: ' + pages.length; renderList(); } }, '🗑️'),
          ),
        ),
      )),
    );
  }

  const m = modal('📷 Skener dokumenata & OCR', h('div', { class: 'stack' },
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'scan-camera', onclick: async () => { const f = await pickFile('image/*', false, 'environment'); if (f.length) await addFiles(f); } }, '📷 Slikaj kamerom'),
      h('button', { class: 'btn', 'data-testid': 'scan-gallery', onclick: async () => { const f = await pickFile('image/*', true); if (f.length) await addFiles(f); } }, '🖼️ Dodaj slike'),
    ),
    h('label', { class: 'field' }, h('span', {}, 'Filter dokumenta'), filterSel),
    list,
    status,
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'scan-make-pdf', onclick: async () => {
        if (!pages.length) { toast('Prvo dodaj bar jednu sliku.', 2500); return; }
        status.textContent = 'Pravim PDF…';
        try {
          const imgs = pages.map(p => { const { bytes, mime } = dataUrlBytes(p.filteredUrl); return { bytes, mime, w: p.w, h: p.h }; });
          const pdfBytes = await imagesToPdf(imgs, 'a4');
          m.close();
          await onCreatePdf(pdfBytes, 'Skenirani dokument');
        } catch (e) { status.textContent = 'Greška: ' + (e as Error).message; }
      } }, '📄 Napravi PDF'),
      h('button', { class: 'btn', 'data-testid': 'scan-run-ocr', onclick: async () => {
        if (!pages.length) { toast('Prvo dodaj bar jednu sliku.', 2500); return; }
        status.textContent = 'Pokrećem OCR prepoznavanje teksta…';
        try {
          const langs = langSel.value.split('+');
          const outParts: string[] = [];
          for (let i = 0; i < pages.length; i++) {
            status.textContent = 'OCR strana ' + (i + 1) + ' / ' + pages.length + '…';
            const r = await renderFiltered(pages[i].srcUrl, pages[i].filter);
            const res = await ocrCanvas(r.canvas, langs, p => {
              status.textContent = 'OCR strana ' + (i + 1) + ' / ' + pages.length + ' (' + Math.round(p * 100) + '%)';
            });
            const pageText = res.map(w => w.text).join(' ').trim();
            if (pageText) outParts.push(pageText);
          }
          const fullText = outParts.join('\n\n') || '(Nije pronađen čitljiv tekst na slici.)';
          const smart = suggestScanMeta(fullText);
          status.textContent = 'OCR završen ✓ Predloženo ime: ' + smart.filename + ' [' + smart.tag + ']';
          const ta = h('textarea', { class: 'input', rows: 7, 'data-testid': 'scan-ocr-output' }) as HTMLTextAreaElement;
          ta.value = fullText;
          ocrResultBox.style.display = '';
          ocrResultBox.replaceChildren(
            ta,
            h('div', { class: 'row wrap' },
              h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(ta.value); toast('Tekst kopiran ✓'); } catch { toast('Kopiraj ručno'); } } }, '📋 Kopiraj'),
              h('button', { class: 'btn primary', onclick: async () => {
                const html = ta.value.split(/\n{2,}/).map(p => '<p>' + p.replace(/</g, '&lt;').replace(/\n/g, '<br>') + '</p>').join('');
                m.close();
                await onCreateWord(html || '<p></p>', smart.filename.replace(/\.pdf$/i, ''));
              } }, '📝 Otvori u Wordu'),
              h('button', { class: 'btn', onclick: () => shareTextToGrokBot(ta.value, 'OCR tekst') }, '🤖 Pošalji Grok Botu'),
            ),
          );
        } catch (e) {
          status.textContent = 'OCR trenutno nije dostupan offline bez preuzetih jezičkih podataka: ' + (e as Error).message;
        }
      } }, '🔍 Prepoznaj tekst (OCR)'),
    ),
    h('label', { class: 'field' }, h('span', {}, 'Jezik za OCR'), langSel),
    ocrResultBox,
  ), { wide: true });
}
