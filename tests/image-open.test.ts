import { describe, it, expect } from 'vitest';
import {
  buildLaunchFile,
  detectImageFromBytes,
  detectMagicFromBytes,
  extFromMime,
  mimeForImageExt,
} from '../src/core/filedetect';

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPG_MAGIC = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_MAGIC = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const GIF_MAGIC = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const BMP_MAGIC = new Uint8Array([0x42, 0x4d, 0x10, 0x00]);
const HEIC_MAGIC = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
const AVIF_MAGIC = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
const PDF_MAGIC = new TextEncoder().encode('%PDF-1.7\n');
const XML_MAGIC = new TextEncoder().encode('  <?xml version="1.0"?><Invoice/>');
const RANDOM_BYTES = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);

describe('filedetect — Android image & file launch detection', () => {
  it('detects image magic bytes for PNG, JPEG, WebP, GIF, BMP, HEIC, AVIF', () => {
    expect(detectImageFromBytes(PNG_MAGIC)).toEqual({ ext: 'png', mime: 'image/png' });
    expect(detectImageFromBytes(JPG_MAGIC)).toEqual({ ext: 'jpg', mime: 'image/jpeg' });
    expect(detectImageFromBytes(WEBP_MAGIC)).toEqual({ ext: 'webp', mime: 'image/webp' });
    expect(detectImageFromBytes(GIF_MAGIC)).toEqual({ ext: 'gif', mime: 'image/gif' });
    expect(detectImageFromBytes(BMP_MAGIC)).toEqual({ ext: 'bmp', mime: 'image/bmp' });
    expect(detectImageFromBytes(HEIC_MAGIC)).toEqual({ ext: 'heic', mime: 'image/heic' });
    expect(detectImageFromBytes(AVIF_MAGIC)).toEqual({ ext: 'avif', mime: 'image/avif' });
    expect(detectImageFromBytes(RANDOM_BYTES)).toBeNull();
  });

  it('detects PDF and XML magic bytes', () => {
    expect(detectMagicFromBytes(PDF_MAGIC)).toEqual({ ext: 'pdf', mime: 'application/pdf' });
    expect(detectMagicFromBytes(XML_MAGIC)).toEqual({ ext: 'xml', mime: 'application/xml' });
  });

  it('maps image MIME types and extensions cleanly', () => {
    expect(extFromMime('image/png')).toBe('png');
    expect(extFromMime('image/jpeg; charset=binary')).toBe('jpg');
    expect(extFromMime('image/webp')).toBe('webp');
    expect(mimeForImageExt('png')).toBe('image/png');
    expect(mimeForImageExt('jpeg')).toBe('image/jpeg');
  });

  it('buildLaunchFile preserves PNG with ext and mime', () => {
    const f = buildLaunchFile(PNG_MAGIC, { name: 'Screenshot_2026', ext: 'png', mime: 'image/png' });
    expect(f.name).toBe('Screenshot_2026.png');
    expect(f.type).toBe('image/png');
  });

  it('buildLaunchFile handles Android content URI with NO extension and NO mime via magic bytes', () => {
    const f = buildLaunchFile(PNG_MAGIC, { name: 'image123', ext: '' });
    expect(f.name).toBe('image123.png');
    expect(f.type).toBe('image/png');
  });

  it('buildLaunchFile overrides erroneous ext=xlsx when bytes are unmistakably PNG', () => {
    const f = buildLaunchFile(PNG_MAGIC, { name: 'scan', ext: 'xlsx' });
    expect(f.name).toBe('scan.png');
    expect(f.type).toBe('image/png');
  });

  it('buildLaunchFile handles JPEG with mime only', () => {
    const f = buildLaunchFile(JPG_MAGIC, { name: 'photo', mime: 'image/jpeg' });
    expect(f.name).toBe('photo.jpg');
    expect(f.type).toBe('image/jpeg');
  });

  it('buildLaunchFile NEVER defaults unknown files to .xlsx', () => {
    const f = buildLaunchFile(RANDOM_BYTES, { name: 'mystery' });
    expect(f.name).toBe('mystery');
    expect(f.name.endsWith('.xlsx')).toBe(false);
    expect(f.type).toBe('');
  });
});
