import { copyTextToClipboard } from '../android';
import { h, modal, pickFile, readAsDataURL, loadImageScaled, toast } from '../ui';
import { dataUrlBytes } from './pdfops';
import { imagesToPdf, addInvisibleText } from './pdftools';
import { ocrCanvas } from './ocr';
import { shareTextToGrokBot } from '../ai/ai';
import { suggestScanMeta } from './vault';
import { PDFDocument } from 'pdf-lib';

export type ScanFilter = 'original' | 'enhanced' | 'bw';

export interface ScanPage {
  id: string;
  srcUrl: string;
  filteredUrl: string;
  w: number;
  h: number;
  filter: ScanFilter;
}

export interface Point2D { x: number; y: number }

/** Applies a clean document scan filter on a canvas ImageData buffer. */
export function applyScanFilterPixels(data: Uint8ClampedArray, filter: ScanFilter): void {
  if (filter === 'original') return;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (filter === 'enhanced') {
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

/**
 * Warps a 4-corner quadrilateral [TL, TR, BR, BL] (in source pixel coordinates) onto a flat
 * rectangular canvas using bilinear quad mapping. Works 100% offline in Canvas 2D.
 */
export function warpQuadCanvas(
  srcCanvas: HTMLCanvasElement,
  corners: [Point2D, Point2D, Point2D, Point2D],
  outW?: number,
  outH?: number,
): HTMLCanvasElement {
  const [tl, tr, br, bl] = corners;
  const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
  const w = Math.max(40, Math.round(outW ?? Math.max(dist(tl, tr), dist(bl, br))));
  const hh = Math.max(40, Math.round(outH ?? Math.max(dist(tl, bl), dist(tr, br))));

  const srcCtx = srcCanvas.getContext('2d')!;
  const srcImg = srcCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
  const sData = srcImg.data;
  const sw = srcCanvas.width, sh = srcCanvas.height;

  const dst = document.createElement('canvas');
  dst.width = w; dst.height = hh;
  const dstCtx = dst.getContext('2d')!;
  const dstImg = dstCtx.createImageData(w, hh);
  const dData = dstImg.data;

  for (let y = 0; y < hh; y++) {
    const v = hh > 1 ? y / (hh - 1) : 0;
    const lx = tl.x + (bl.x - tl.x) * v;
    const ly = tl.y + (bl.y - tl.y) * v;
    const rx = tr.x + (br.x - tr.x) * v;
    const ry = tr.y + (br.y - tr.y) * v;
    for (let x = 0; x < w; x++) {
      const u = w > 1 ? x / (w - 1) : 0;
      const sx = Math.max(0, Math.min(sw - 1, Math.round(lx + (rx - lx) * u)));
      const sy = Math.max(0, Math.min(sh - 1, Math.round(ly + (ry - ly) * u)));
      const si = (sy * sw + sx) * 4;
      const di = (y * w + x) * 4;
      dData[di] = sData[si];
      dData[di + 1] = sData[si + 1];
      dData[di + 2] = sData[si + 2];
      dData[di + 3] = 255;
    }
  }
  dstCtx.putImageData(dstImg, 0, 0);
  return dst;
}

/** Places front & back sides of an ID card / document nicely centered on a single A4 PDF page. */
export async function idCardToSinglePagePdf(
  front: { bytes: Uint8Array; mime: string; w: number; h: number },
  back: { bytes: Uint8Array; mime: string; w: number; h: number },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const A4_W = 595.28, A4_H = 841.89;
  const page = doc.addPage([A4_W, A4_H]);
  const marginX = 72;
  const maxW = A4_W - marginX * 2;
  const maxH = (A4_H - 140) / 2;

  const embedOne = async (item: { bytes: Uint8Array; mime: string; w: number; h: number }) =>
    item.mime.includes('png') ? doc.embedPng(item.bytes) : doc.embedJpg(item.bytes);

  const imgFront = await embedOne(front);
  const imgBack = await embedOne(back);

  const drawCentered = (img: any, slotCenterY: number) => {
    const scale = Math.min(maxW / img.width, maxH / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    page.drawImage(img, { x: (A4_W - dw) / 2, y: slotCenterY - dh / 2, width: dw, height: dh });
  };

  drawCentered(imgFront, A4_H * 0.72);
  drawCentered(imgBack, A4_H * 0.28);
  return doc.save();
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

/** Interactive 4-corner perspective crop modal so angled photos become flat rectangular scans. */
async function openPerspectiveCropModal(srcUrl: string): Promise<string | null> {
  const scaled = await loadImageScaled(srcUrl, 1600);
  const img = new Image();
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = rej; img.src = scaled.url; });

  return new Promise(resolve => {
    const previewMaxW = 340;
    const scale = Math.min(1, previewMaxW / img.width, 420 / img.height);
    const cw = Math.max(120, Math.round(img.width * scale));
    const ch = Math.max(120, Math.round(img.height * scale));
    const pad = Math.round(Math.min(cw, ch) * 0.08);
    const pts: [Point2D, Point2D, Point2D, Point2D] = [
      { x: pad, y: pad },
      { x: cw - pad, y: pad },
      { x: cw - pad, y: ch - pad },
      { x: pad, y: ch - pad },
    ];
    let activeIdx = -1;

    const canvas = h('canvas', { width: cw, height: ch, style: { width: cw + 'px', height: ch + 'px', touchAction: 'none', borderRadius: '8px', border: '1px solid var(--border)' } }) as HTMLCanvasElement;
    const ctx = canvas.getContext('2d')!;

    function draw() {
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.stroke();
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i === activeIdx ? '#ef4444' : '#2563eb';
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    const posOf = (e: PointerEvent): Point2D => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(cw, (e.clientX - r.left) * (cw / r.width))),
        y: Math.max(0, Math.min(ch, (e.clientY - r.top) * (ch / r.height))),
      };
    };

    canvas.onpointerdown = e => {
      const p = posOf(e);
      let best = -1, bestD = 32;
      pts.forEach((pt, idx) => { const d = Math.hypot(pt.x - p.x, pt.y - p.y); if (d < bestD) { bestD = d; best = idx; } });
      if (best >= 0) { activeIdx = best; canvas.setPointerCapture(e.pointerId); draw(); }
    };
    canvas.onpointermove = e => {
      if (activeIdx < 0) return;
      pts[activeIdx] = posOf(e);
      draw();
    };
    canvas.onpointerup = () => { activeIdx = -1; draw(); };
    draw();

    let settled = false;
    const finish = (res: string | null) => { if (settled) return; settled = true; m.close(); resolve(res); };

    const m = modal('📐 Poravnaj 4 ugla dokumenta', h('div', { class: 'stack' },
      h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Prevuci 4 plave tačke na uglove papira da ispraviš perspektivu.'),
      h('div', { style: { display: 'flex', justifyContent: 'center' } }, canvas),
      h('div', { class: 'row end wrap' },
        h('button', { class: 'btn', onclick: () => finish(null) }, 'Otkaži'),
        h('button', { class: 'btn primary', onclick: () => {
          const fullC = document.createElement('canvas');
          fullC.width = img.width; fullC.height = img.height;
          fullC.getContext('2d')!.drawImage(img, 0, 0);
          const scaledPts = pts.map(p => ({ x: p.x / scale, y: p.y / scale })) as [Point2D, Point2D, Point2D, Point2D];
          const warped = warpQuadCanvas(fullC, scaledPts);
          finish(warped.toDataURL('image/jpeg', 0.92));
        } }, '✓ Ispravi perspektivu'),
      ),
    ));
  });
}

/** Opens the full Camera / Photo Document Scanner + 4-Corner Crop + ID Card 2-in-1 + Searchable OCR PDF modal. */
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
          h('div', { class: 'row wrap' },
            h('button', { class: 'ai-mini-btn', title: 'Poravnaj 4 ugla', onclick: async () => {
              const warped = await openPerspectiveCropModal(p.srcUrl);
              if (warped) {
                p.srcUrl = warped;
                const r = await renderFiltered(warped, p.filter);
                p.filteredUrl = r.url; p.w = r.w; p.h = r.h;
                renderList();
                toast('Perspektiva ispravljena ✓', 1800);
              }
            } }, '📐 4 ugla'),
            i > 0 ? h('button', { class: 'ai-mini-btn', onclick: () => { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; renderList(); } }, '↑') : null,
            i < pages.length - 1 ? h('button', { class: 'ai-mini-btn', onclick: () => { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; renderList(); } }, '↓') : null,
            h('button', { class: 'ai-mini-btn', onclick: () => { pages.splice(i, 1); status.textContent = 'Spremno stranica: ' + pages.length; renderList(); } }, '🗑️'),
          ),
        ),
      )),
    );
  }

  async function launchIdCardFlow() {
    toast('Korak 1/2: Slikaj ili izaberi PREDNJU stranu lične karte / kartice.', 3500);
    const f1 = await pickFile('image/*', false, 'environment');
    if (!f1[0]) return;
    status.textContent = 'Obrađujem prednju stranu…';
    const frontR = await renderFiltered(await readAsDataURL(f1[0]), activeFilter);

    toast('Korak 2/2: Slikaj ili izaberi ZADNJU stranu lične karte / kartice.', 3500);
    const f2 = await pickFile('image/*', false, 'environment');
    if (!f2[0]) return;
    status.textContent = 'Spajam obje strane na 1 A4 stranicu…';
    const backR = await renderFiltered(await readAsDataURL(f2[0]), activeFilter);

    const b1 = dataUrlBytes(frontR.url);
    const b2 = dataUrlBytes(backR.url);
    const pdfBytes = await idCardToSinglePagePdf(
      { bytes: b1.bytes, mime: b1.mime, w: frontR.w, h: frontR.h },
      { bytes: b2.bytes, mime: b2.mime, w: backR.w, h: backR.h },
    );
    m.close();
    await onCreatePdf(pdfBytes, 'Licna-karta-obje-strane');
  }

  const m = modal('📷 Skener dokumenata & OCR', h('div', { class: 'stack' },
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'scan-camera', onclick: async () => { const f = await pickFile('image/*', false, 'environment'); if (f.length) await addFiles(f); } }, '📷 Slikaj kamerom'),
      h('button', { class: 'btn', 'data-testid': 'scan-gallery', onclick: async () => { const f = await pickFile('image/*', true); if (f.length) await addFiles(f); } }, '🖼️ Dodaj slike'),
      h('button', { class: 'btn', 'data-testid': 'scan-id-card', onclick: () => launchIdCardFlow() }, '🪪 Lična karta (2 na 1)'),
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
      h('button', { class: 'btn primary', 'data-testid': 'scan-make-searchable-pdf', onclick: async () => {
        if (!pages.length) { toast('Prvo dodaj bar jednu sliku.', 2500); return; }
        status.textContent = 'Pravim pretraživi PDF sa nevidljivim OCR slojem…';
        try {
          const langs = langSel.value.split('+');
          const imgs = pages.map(p => { const { bytes, mime } = dataUrlBytes(p.filteredUrl); return { bytes, mime, w: p.w, h: p.h }; });
          let pdfBytes = await imagesToPdf(imgs, 'a4');
          const allText: string[] = [];
          for (let i = 0; i < pages.length; i++) {
            status.textContent = 'OCR sloj strana ' + (i + 1) + ' / ' + pages.length + '…';
            const r = await renderFiltered(pages[i].srcUrl, pages[i].filter);
            const words = await ocrCanvas(r.canvas, langs, p => {
              status.textContent = 'OCR sloj strana ' + (i + 1) + ' / ' + pages.length + ' (' + Math.round(p * 100) + '%)';
            });
            if (words.length) {
              allText.push(words.map(w => w.text).join(' '));
              pdfBytes = await addInvisibleText(pdfBytes, i, words, r.canvas.width, r.canvas.height);
            }
          }
          const smart = suggestScanMeta(allText.join('\n'));
          m.close();
          await onCreatePdf(pdfBytes, smart.filename.replace(/\.pdf$/i, '') || 'Pretrazivi-sken');
          toast('Pretraživi PDF sa OCR slojem kreiran ✓', 2800);
        } catch (e) { status.textContent = 'Greška: ' + (e as Error).message; }
      } }, '🔎 Pretraživi PDF (OCR)'),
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
              h('button', { class: 'btn', onclick: async () => { if (await copyTextToClipboard(ta.value)) toast('Tekst kopiran ✓'); else toast('Kopiraj ručno'); } }, '📋 Kopiraj'),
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
