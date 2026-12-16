let cache: { regular: Uint8Array; bold: Uint8Array; arabic?: Uint8Array } | null = null;
const base = import.meta.env.BASE_URL;
export async function loadFonts() {
  if (cache) return cache;
  const [r, b, a] = await Promise.all([fetch(base + 'fonts/DejaVuSans.ttf'), fetch(base + 'fonts/DejaVuSans-Bold.ttf'), fetch(base + 'fonts/NotoSansArabic-Regular.ttf').catch(() => null)]);
  let arabic: Uint8Array | undefined;
  try { if (a && a.ok) arabic = new Uint8Array(await a.arrayBuffer()); } catch { /* optional */ }
  cache = { regular: new Uint8Array(await r.arrayBuffer()), bold: new Uint8Array(await b.arrayBuffer()), arabic };
  return cache;
}
