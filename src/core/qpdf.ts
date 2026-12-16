// QPDF (compiled to WebAssembly) for real AES-256 password protection, removing a password and lossless optimisation.
// Loaded lazily; the .wasm (~1.3 MB) ships with the app so it works offline.
import createModule from '@neslinesli93/qpdf-wasm';

let mod: Promise<any> | null = null;
let locate: (() => string) | null = null;
/** Tests (node) pass the path of qpdf.wasm; the browser build uses the bundled asset URL. */
export function setQpdfWasm(url: string) { locate = () => url; mod = null; }

async function qpdf(): Promise<any> {
  if (!mod) {
    mod = (async () => {
      let url = locate?.();
      if (!url) url = (await import('@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url')).default as string;
      return (createModule as any)({ locateFile: () => url!, noInitialRun: true, print: () => {}, printErr: () => {} });
    })();
    mod.catch(() => { mod = null; });
  }
  return mod;
}

let seq = 0;
async function run(input: Uint8Array, args: (inp: string, out: string) => string[]): Promise<{ rc: number; out?: Uint8Array }> {
  const q = await qpdf();
  const id = ++seq, inp = '/in' + id + '.pdf', out = '/out' + id + '.pdf';
  q.FS.writeFile(inp, input);
  let rc: number;
  try { rc = q.callMain(args(inp, out)); } catch (e: any) { rc = typeof e?.status === 'number' ? e.status : 2; }
  let data: Uint8Array | undefined;
  try { data = q.FS.readFile(out); } catch { /* no output */ }
  try { q.FS.unlink(inp); } catch { /* */ }
  try { q.FS.unlink(out); } catch { /* */ }
  // qpdf exit code 3 = success with warnings
  return { rc, out: rc === 0 || rc === 3 ? data : undefined };
}

export interface ProtectOpts { userPassword: string; ownerPassword?: string; allowPrint?: boolean; allowCopy?: boolean; allowModify?: boolean }
/** AES-256 encryption (PDF 2.0 / R6). */
export async function encryptPdf(bytes: Uint8Array, o: ProtectOpts): Promise<Uint8Array> {
  const owner = o.ownerPassword || o.userPassword + '#owner#' + Math.random().toString(36).slice(2);
  const r = await run(bytes, (i, out) => ['--encrypt', o.userPassword, owner, '256',
    '--print=' + (o.allowPrint === false ? 'none' : 'full'), '--extract=' + (o.allowCopy === false ? 'n' : 'y'), '--modify=' + (o.allowModify === false ? 'none' : 'all'),
    '--', i, out]);
  if (!r.out) throw new Error('encrypt failed (' + r.rc + ')');
  return r.out;
}

/** Removes the password. Throws 'BAD_PASSWORD' when the password is wrong. */
export async function decryptPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  const r = await run(bytes, (i, out) => ['--password=' + password, '--decrypt', i, out]);
  if (!r.out) throw new Error('BAD_PASSWORD');
  return r.out;
}

/** True when the file is encrypted with a user (open) password that is not empty. */
export async function needsPassword(bytes: Uint8Array): Promise<boolean> {
  const head = new TextDecoder('utf-8').decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
  const start = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  if (!/\/Encrypt\b/.test(head + start) && !(await isEncryptedDeep(bytes))) return false;
  const r = await run(bytes, (i, out) => ['--password=', '--decrypt', i, out]);
  return !r.out;
}
async function isEncryptedDeep(bytes: Uint8Array) {
  const { PDFDocument } = await import('pdf-lib');
  try { return (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).isEncrypted; } catch { return false; }
}
/** Encrypted only with an owner (permissions) password: opens without a password; remove the restrictions. */
export async function stripOwnerPassword(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (!(await isEncryptedDeep(bytes))) return null;
  const r = await run(bytes, (i, out) => ['--password=', '--decrypt', i, out]);
  return r.out ?? null;
}

/** Lossless optimisation: object streams, recompressed streams, removes unused objects. */
export async function optimizePdf(bytes: Uint8Array): Promise<Uint8Array> {
  const r = await run(bytes, (i, out) => ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9', '--remove-unreferenced-resources=yes', i, out]);
  if (!r.out) throw new Error('optimize failed (' + r.rc + ')');
  return r.out.length < bytes.length ? r.out : bytes;
}
