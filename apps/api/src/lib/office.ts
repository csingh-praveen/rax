/**
 * LibreOffice, used headless to turn Excel invoices (Calc) and Word offer letters (Writer) into PDFs,
 * and old .xls files into .xlsx. One place finds the program and explains clearly what is missing.
 */
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export class OfficeError extends Error {
  statusCode: number;
  constructor(message: string, public kind: 'missing' | 'failed') { super(message); this.statusCode = kind === 'missing' ? 501 : 502; }
}

const CANDIDATES = [
  process.env.LIBREOFFICE_PATH,                                   // set this if it lives somewhere unusual
  '/usr/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/libreoffice', '/usr/lib/libreoffice/program/soffice',
  '/opt/libreoffice/program/soffice', '/snap/bin/libreoffice',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',          // running the API directly on a Mac
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
].filter(Boolean) as string[];

let found: string | null | undefined;
/** The LibreOffice program, or null when it isn't installed. */
export function sofficePath(): string | null {
  if (found !== undefined) return found;
  for (const c of CANDIDATES) if (fss.existsSync(c)) return (found = c);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of ['soffice', 'libreoffice']) { const p = path.join(dir, name); if (fss.existsSync(p)) return (found = p); }
  }
  try { for (const d of fss.readdirSync('/opt')) { const p = `/opt/${d}/program/soffice`; if (/libreoffice/i.test(d) && fss.existsSync(p)) return (found = p); } } catch { /* no /opt */ }
  return (found = null);
}

/** Which parts are installed: Calc for invoices, Writer for offer letters. */
export function officeStatus() {
  const p = sofficePath();
  if (!p) return { installed: false, path: null, calc: false, writer: false };
  let program: string;
  try { program = path.dirname(fss.realpathSync(p)); } catch { program = path.dirname(p); }
  if (/MacOS$/.test(program)) program = path.join(program, '..', 'Frameworks'); // macOS app bundle keeps the libraries here
  const has = (lib: string) => { try { return fss.readdirSync(program).some((f) => f.startsWith(lib)); } catch { return false; } };
  return { installed: true, path: p, calc: has('libsclo') || has('libsc'), writer: has('libswlo') || has('libsw') };
}

const HOW = 'If RAX runs in Docker, run "docker compose up -d --build" to rebuild it with LibreOffice; otherwise install LibreOffice (libreoffice.org).';

/**
 * Convert a file with LibreOffice. `part` says which component the file needs, for a clear message when it's missing.
 * Returns the converted file's bytes.
 */
export async function officeConvert(input: Buffer, inputName: string, to: string, outExt: string, part: 'calc' | 'writer') {
  const bin = sofficePath();
  if (!bin) throw new OfficeError(`PDF export needs LibreOffice, which isn't installed where RAX runs. ${HOW}`, 'missing');
  const st = officeStatus();
  const partName = part === 'writer' ? 'LibreOffice Writer (for Word documents)' : 'LibreOffice Calc (for Excel files)';
  if (!st[part]) throw new OfficeError(`LibreOffice is installed but ${partName} isn't. ${HOW}`, 'missing');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rax-office-'));
  try {
    const src = path.join(dir, inputName);
    await fs.writeFile(src, input);
    let out = '';
    try {
      const r = await run(bin, ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', to, '--outdir', dir, src], { timeout: 120_000 });
      out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    } catch (e: any) {
      if (e.code === 'ENOENT') throw new OfficeError(`LibreOffice could not be started (${bin}). ${HOW}`, 'missing');
      if (e.killed) throw new OfficeError('LibreOffice took too long to make the PDF. Try again in a moment.', 'failed');
      out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
    const target = path.join(dir, `${path.parse(inputName).name}.${outExt}`);
    if (!fss.existsSync(target)) {
      const detail = out.replace(/\s+/g, ' ').trim().slice(0, 300);
      throw new OfficeError(`LibreOffice ran but didn't produce the ${outExt.toUpperCase()}${detail ? ` (${detail})` : ''}. ${st[part] ? 'Try again; if it keeps failing, rebuild RAX.' : HOW}`, 'failed');
    }
    return await fs.readFile(target);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
