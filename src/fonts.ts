let cache: { regular: Uint8Array; bold: Uint8Array } | null = null;
const base = import.meta.env.BASE_URL;
export async function loadFonts() {
  if (cache) return cache;
  const [r, b] = await Promise.all([fetch(base + 'fonts/DejaVuSans.ttf'), fetch(base + 'fonts/DejaVuSans-Bold.ttf')]);
  cache = { regular: new Uint8Array(await r.arrayBuffer()), bold: new Uint8Array(await b.arrayBuffer()) };
  return cache;
}
