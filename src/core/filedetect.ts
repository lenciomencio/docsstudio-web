export const IMG_EXT = /^(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/;

const EXT_TO_IMG_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
};

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'text/csv': 'csv',
  'text/comma-separated-values': 'csv',
  'application/csv': 'csv',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

export function mimeForImageExt(ext: string): string {
  return EXT_TO_IMG_MIME[ext.toLowerCase()] || '';
}

export function extFromMime(mime?: string): string {
  if (!mime) return '';
  const clean = mime.toLowerCase().split(';')[0].trim();
  if (MIME_TO_EXT[clean]) return MIME_TO_EXT[clean];
  if (clean.startsWith('image/')) {
    const sub = clean.slice('image/'.length);
    if (sub && sub !== '*' && IMG_EXT.test(sub)) return sub === 'jpeg' ? 'jpg' : sub;
  }
  return '';
}

export function detectImageFromBytes(buf: Uint8Array): { ext: string; mime: string } | null {
  if (buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  if (buf.length >= 6 &&
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp' };
  }
  if (buf.length >= 12 &&
    buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]).toLowerCase();
    if (brand === 'avif' || brand === 'avis') return { ext: 'avif', mime: 'image/avif' };
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') return { ext: 'heic', mime: 'image/heic' };
    if (brand === 'mif1' || brand === 'msf1' || brand === 'heif') return { ext: 'heif', mime: 'image/heif' };
  }
  return null;
}

export function detectMagicFromBytes(buf: Uint8Array): { ext: string; mime: string } | null {
  const img = detectImageFromBytes(buf);
  if (img) return img;
  if (buf.length >= 5 &&
    buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d) {
    return { ext: 'pdf', mime: 'application/pdf' };
  }
  // XML (skip optional UTF-8 BOM and leading ASCII whitespace)
  let i = (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) ? 3 : 0;
  while (i < buf.length && i < 64 && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) i++;
  if (i + 5 <= buf.length &&
    buf[i] === 0x3c && buf[i + 1] === 0x3f && buf[i + 2] === 0x78 && buf[i + 3] === 0x6d && buf[i + 4] === 0x6c) {
    return { ext: 'xml', mime: 'application/xml' };
  }
  return null;
}

export interface LaunchFileInfo {
  name?: string;
  ext?: string;
  mime?: string;
}

/**
 * Builds a File object for Android launch.mode === 'open' without ever blindly defaulting to .xlsx.
 * Prefers image magic bytes if the payload is unmistakably an image, then launch.ext, launch.mime, and other magic bytes.
 */
export function buildLaunchFile(bytes: Uint8Array, launch: LaunchFileInfo): File {
  const baseName = (launch.name || 'file').trim() || 'file';
  const rawExt = (launch.ext || '').replace(/^\./, '').trim().toLowerCase();
  const rawMime = (launch.mime || '').split(';')[0].trim().toLowerCase();
  const magicImg = detectImageFromBytes(bytes);
  const magic = magicImg || detectMagicFromBytes(bytes);

  let ext = rawExt;
  let mime = rawMime;

  if (magicImg) {
    ext = magicImg.ext;
    mime = magicImg.mime;
  } else {
    if (!ext) ext = extFromMime(rawMime) || magic?.ext || '';
    if (!mime) mime = (ext && mimeForImageExt(ext)) || magic?.mime || '';
  }

  const hasMatchingSuffix = ext ? baseName.toLowerCase().endsWith('.' + ext) : false;
  const fileName = ext && !hasMatchingSuffix ? `${baseName}.${ext}` : baseName;
  return new File([bytes as BlobPart], fileName, mime ? { type: mime } : undefined);
}
