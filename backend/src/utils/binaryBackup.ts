/**
 * RouterOS binary backups (#641): the `/system backup save` command and how to
 * read its answer. Kept apart from the SSH work so it can be tested on its own.
 */
import { rosQuote } from '../services/changeGuard/scriptRestore';

/** A name of our own on the device, so two backups never share a file. */
export const BINARY_NAME = /^mtm-binary-[0-9a-f]{12}$/;

/** The command that saves `name`.backup on the device, encrypted when there's a password. */
export function binarySaveCommand(name: string, password: string | null): string {
  if (!BINARY_NAME.test(name)) throw new Error('Unexpected backup file name');
  // Since RouterOS 6.43 a backup saved without a password isn't encrypted.
  return password
    ? `/system backup save name=${name} password=${rosQuote(password)}`
    : `/system backup save name=${name}`;
}

/** An error from the save, or null when RouterOS said it saved the file. */
export function binarySaveProblem(output: string): string | null {
  const text = output.trim();
  if (/backup saved/i.test(text)) return null;
  if (!text) return null; // Some versions print nothing; the file read then tells.
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' ');
}

/** True when the bytes look like a RouterOS backup file: plain or encrypted. */
export function looksLikeBackup(data: Buffer): boolean {
  if (data.length < 8) return false;
  const magic = data.readUInt32LE(0);
  // 0xB1A1AC88: plain; 0x7291A8EF: RC4 (before 6.43); 0x7391A8EF: AES-SHA256.
  return magic === 0xb1a1ac88 || magic === 0x7291a8ef || magic === 0x7391a8ef;
}
