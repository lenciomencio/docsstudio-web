import PptxGenJS from 'pptxgenjs';
import { hasRTL, firstStrongDir } from './rtltext';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

export interface PElement {
  id: string; type: 'text' | 'image';
  x: number; y: number; w: number; h: number; // inches
  text?: string; fontSize?: number; bold?: boolean; italic?: boolean; color?: string; align?: 'left' | 'center' | 'right'; role?: 'title' | 'body';
  src?: string; // data URL
}
export interface PSlide { id: string; bg: string; elements: PElement[] }
export interface Pres { w: number; h: number; slides: PSlide[] }

export const uid = () => Math.random().toString(36).slice(2, 10);

export interface SlideLabels { title: string; subtitle: string; heading: string; body: string }
const SR_LABELS: SlideLabels = { title: 'Naslov prezentacije', subtitle: 'Podnaslov', heading: 'Naslov slajda', body: 'Tekst' };
export function newSlide(w = 10, h = 5.625, layout: 'title' | 'content' | 'blank' = 'content', L: SlideLabels = SR_LABELS): PSlide {
  const els: PElement[] = [];
  if (layout === 'title') {
    els.push({ id: uid(), type: 'text', role: 'title', x: 0.6, y: h * 0.32, w: w - 1.2, h: 1.1, text: L.title, fontSize: 40, bold: true, color: '#1f2937', align: 'center' });
    els.push({ id: uid(), type: 'text', role: 'body', x: 1, y: h * 0.32 + 1.2, w: w - 2, h: 0.7, text: L.subtitle, fontSize: 20, color: '#4b5563', align: 'center' });
  } else if (layout === 'content') {
    els.push({ id: uid(), type: 'text', role: 'title', x: 0.5, y: 0.3, w: w - 1, h: 0.9, text: L.heading, fontSize: 32, bold: true, color: '#1f2937', align: 'left' });
    els.push({ id: uid(), type: 'text', role: 'body', x: 0.5, y: 1.35, w: w - 1, h: h - 1.75, text: L.body, fontSize: 20, color: '#374151', align: 'left' });
  }
  return { id: uid(), bg: '#ffffff', elements: els };
}
export function newPres(L: SlideLabels = SR_LABELS): Pres { return { w: 10, h: 5.625, slides: [newSlide(10, 5.625, 'title', L)] }; }

const hex = (c?: string) => (c || '#000000').replace('#', '').toUpperCase();

export async function presToPptx(p: Pres): Promise<Uint8Array> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'DS', width: p.w, height: p.h });
  pptx.layout = 'DS';
  pptx.author = 'DocsStudio';
  for (const s of p.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: hex(s.bg) };
    for (const e of s.elements) {
      if (e.type === 'text') {
        slide.addText(e.text ?? '', { x: e.x, y: e.y, w: e.w, h: e.h, fontSize: e.fontSize ?? 18, bold: !!e.bold, italic: !!e.italic, color: hex(e.color), align: e.align ?? 'left', valign: 'top', fontFace: 'Arial', rtlMode: firstStrongDir(e.text ?? '') === 'rtl' || undefined, margin: 4, fit: 'none' });
      } else if (e.type === 'image' && e.src) {
        slide.addImage({ data: e.src, x: e.x, y: e.y, w: e.w, h: e.h });
      }
    }
  }
  const out = await pptx.write({ outputType: 'uint8array' });
  return out as Uint8Array;
}

// -------- import --------
const EMU = 914400;
type El = any;
const kids = (n: El, local?: string): El[] => {
  const out: El[] = [];
  if (!n) return out;
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!local || c.localName === local)) out.push(c);
  return out;
};
const kid = (n: El, local: string): El | undefined => kids(n, local)[0];
const path = (n: El, ...locals: string[]): El | undefined => { let cur = n; for (const l of locals) { cur = kid(cur, l); if (!cur) return undefined; } return cur; };
const descendants = (n: El, local: string): El[] => {
  const out: El[] = [];
  const walk = (x: El) => { for (let c = x.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) { if (c.localName === local) out.push(c); walk(c); } };
  if (n) walk(n);
  return out;
};
const attr = (n: El, name: string) => (n ? n.getAttribute(name) || n.getAttributeNS?.('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name.split(':').pop()) || '' : '');

function relsMap(xml: string | undefined, baseDir: string): Map<string, string> {
  const m = new Map<string, string>();
  if (!xml) return m;
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  for (const r of descendants(doc, 'Relationship')) {
    const t = r.getAttribute('Target') || '';
    if (r.getAttribute('TargetMode') === 'External') continue;
    m.set(r.getAttribute('Id'), resolvePath(baseDir, t));
  }
  return m;
}
function resolvePath(base: string, rel: string): string {
  if (rel.startsWith('/')) return rel.slice(1);
  const parts = base.split('/').filter(Boolean);
  for (const seg of rel.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
  return parts.join('/');
}
const dirOf = (p: string) => p.split('/').slice(0, -1).join('/');
const relsPath = (p: string) => dirOf(p) + '/_rels/' + p.split('/').pop() + '.rels';

function xfrmOf(sp: El): { x: number; y: number; w: number; h: number } | undefined {
  const x = path(sp, 'spPr', 'xfrm') || path(sp, 'grpSpPr', 'xfrm') || path(sp, 'xfrm');
  const off = kid(x, 'off'), ext = kid(x, 'ext');
  if (!off || !ext) return undefined;
  return { x: +off.getAttribute('x') / EMU, y: +off.getAttribute('y') / EMU, w: +ext.getAttribute('cx') / EMU, h: +ext.getAttribute('cy') / EMU };
}
function phOf(sp: El): { type: string; idx: string } | undefined {
  const nv = kid(sp, 'nvSpPr') || kid(sp, 'nvPicPr');
  const ph = path(nv, 'nvPr', 'ph');
  if (!ph) return undefined;
  return { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') || '' };
}

export async function pptxToPres(data: ArrayBuffer | Uint8Array): Promise<Pres> {
  const zip = await JSZip.loadAsync(data);
  const read = async (p: string) => zip.file(p)?.async('string');
  const presXml = await read('ppt/presentation.xml');
  if (!presXml) throw new Error('INVALID_PPTX');
  const pres = new DOMParser().parseFromString(presXml, 'text/xml');
  const sz = descendants(pres, 'sldSz')[0];
  const W = sz ? +sz.getAttribute('cx') / EMU : 10, H = sz ? +sz.getAttribute('cy') / EMU : 5.625;
  const presRels = relsMap(await read('ppt/_rels/presentation.xml.rels'), 'ppt');
  const slidePaths = descendants(pres, 'sldId').map(s => presRels.get(attr(s, 'r:id'))).filter(Boolean) as string[];
  const parsedCache = new Map<string, El>();
  const parse = async (p: string) => { if (!parsedCache.has(p)) { const x = await read(p); parsedCache.set(p, x ? new DOMParser().parseFromString(x, 'text/xml') : null); } return parsedCache.get(p); };

  const findPhXfrm = async (layoutPath: string | undefined, ph: { type: string; idx: string }) => {
    let cur = layoutPath;
    for (let depth = 0; cur && depth < 2; depth++) {
      const doc = await parse(cur);
      if (!doc) break;
      for (const sp of descendants(doc, 'sp')) {
        const p2 = phOf(sp);
        if (!p2) continue;
        const sameType = p2.type === ph.type || (ph.type === 'ctrTitle' && p2.type === 'title') || (ph.type === 'subTitle' && p2.type === 'body');
        if ((ph.idx && p2.idx === ph.idx) || sameType) { const x = xfrmOf(sp); if (x) return x; }
      }
      const rels = relsMap(await read(relsPath(cur)), dirOf(cur));
      cur = [...rels.values()].find(v => /slideMaster/.test(v));
    }
    return undefined;
  };

  const slides: PSlide[] = [];
  for (const sp of slidePaths) {
    const doc = await parse(sp);
    if (!doc) continue;
    const rels = relsMap(await read(relsPath(sp)), dirOf(sp));
    const layoutPath = [...rels.values()].find(v => /slideLayout/.test(v));
    const slide: PSlide = { id: uid(), bg: '#ffffff', elements: [] };
    const bgClr = descendants(path(doc.documentElement, 'cSld', 'bg') ?? null, 'srgbClr')[0];
    if (bgClr) slide.bg = '#' + bgClr.getAttribute('val');
    const tree = path(doc.documentElement, 'cSld', 'spTree');
    const walk = async (parent: El, ox = 0, oy = 0) => {
      for (const n of kids(parent)) {
        if (n.localName === 'grpSp') {
          const g = xfrmOf(n); const chOff = path(n, 'grpSpPr', 'xfrm', 'chOff');
          const dx = g && chOff ? g.x - +chOff.getAttribute('x') / EMU : 0, dy = g && chOff ? g.y - +chOff.getAttribute('y') / EMU : 0;
          await walk(n, ox + dx, oy + dy);
        } else if (n.localName === 'sp') {
          const txBody = kid(n, 'txBody');
          if (!txBody) continue;
          const paras = kids(txBody, 'p');
          const lines = paras.map(p => descendants(p, 't').map(t => t.textContent || '').join(''));
          const text = lines.join('\n');
          if (!text.trim()) continue;
          const ph = phOf(n);
          let box = xfrmOf(n) ?? (ph ? await findPhXfrm(layoutPath, ph) : undefined);
          const isTitle = !!ph && (ph.type === 'title' || ph.type === 'ctrTitle');
          if (!box) box = isTitle ? { x: 0.5, y: 0.3, w: W - 1, h: 1 } : { x: 0.5, y: 1.4, w: W - 1, h: H - 1.8 };
          const rPr = descendants(txBody, 'rPr')[0] || descendants(txBody, 'defRPr')[0];
          const sz = rPr?.getAttribute('sz');
          const clr = descendants(rPr ?? null, 'srgbClr')[0]?.getAttribute('val');
          const algn = descendants(txBody, 'pPr')[0]?.getAttribute('algn');
          slide.elements.push({
            id: uid(), type: 'text', role: isTitle ? 'title' : 'body',
            x: box.x + ox, y: box.y + oy, w: box.w, h: box.h, text,
            fontSize: sz ? Math.round(+sz / 100) : isTitle ? 32 : 18,
            bold: rPr?.getAttribute('b') === '1' || (isTitle && !rPr?.getAttribute('b')),
            italic: rPr?.getAttribute('i') === '1',
            color: clr ? '#' + clr : '#1f2937',
            align: algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left',
          });
        } else if (n.localName === 'pic') {
          const blip = descendants(n, 'blip')[0];
          const rid = blip?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed') || blip?.getAttribute('r:embed');
          const target = rid ? rels.get(rid) : undefined;
          const f = target ? zip.file(target) : null;
          if (!f) continue;
          const ext = (target!.split('.').pop() || 'png').toLowerCase();
          const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'svg' ? 'image/svg+xml' : 'image/png';
          if (!['image/jpeg', 'image/png', 'image/gif'].includes(mime)) continue;
          const b64 = await f.async('base64');
          const box = xfrmOf(n) ?? { x: 1, y: 1, w: 4, h: 3 };
          slide.elements.push({ id: uid(), type: 'image', x: box.x + ox, y: box.y + oy, w: box.w, h: box.h, src: 'data:' + mime + ';base64,' + b64 });
        }
      }
    };
    if (tree) await walk(tree);
    slides.push(slide);
  }
  return { w: W, h: H, slides: slides.length ? slides : [newSlide(W, H, 'title')] };
}
