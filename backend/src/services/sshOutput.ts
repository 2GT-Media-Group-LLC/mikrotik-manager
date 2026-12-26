import type { Client, ClientChannel } from 'ssh2';

/** More than any configuration export. A device that sends more is broken or hostile. */
export const MAX_SSH_OUTPUT = 64 * 1024 * 1024;

/** The connection went away before the command was done: what it printed so far says nothing about the rest. */
export class SshCutOffError extends Error {
  constructor() { super('the SSH connection closed before the command finished'); }
}

interface Opts {
  /** Called for each piece, to restart an idle timer. */
  onData?: () => void;
  /** Where stderr goes; without it, it's part of the output, as on RouterOS's own terminal. */
  onStderr?: (text: string) => void;
  /** For a command that drops the connection by itself (a reboot): what was printed is the answer. */
  cutOffIsFine?: boolean;
  max?: number;
}

/**
 * Everything a command prints, once it has finished.
 *
 * ssh2 closes a channel the same way whether the command ended or the device
 * (or a jump host) closed the connection under it. An export cut short was
 * saved as a good backup, and a restore cut short read as "nothing was
 * changed", which also took away its automatic undo. RouterOS sends an exit
 * status when a command ends, so without one, on a connection that is gone,
 * the command didn't finish.
 */
export function readToEnd(conn: Client, stream: ClientChannel, opts: Opts = {}): Promise<string> {
  const max = opts.max ?? MAX_SSH_OUTPUT;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exited = false;
    let gone = false;
    const lost = () => { gone = true; };
    conn.on('end', lost);
    conn.on('close', lost);
    const done = (fn: () => void) => {
      conn.removeListener('end', lost);
      conn.removeListener('close', lost);
      fn();
    };
    const take = (d: Buffer) => {
      if (size > max) return;
      size += d.length;
      if (size > max) {
        chunks.length = 0;
        done(() => reject(new Error(`the device sent more than ${Math.round(max / 1024 / 1024)} MB`)));
        stream.destroy();
        return;
      }
      chunks.push(d);
      opts.onData?.();
    };
    stream.on('data', take);
    stream.stderr.on('data', opts.onStderr ? (d: Buffer) => opts.onStderr!(d.toString().slice(0, 2000)) : take);
    stream.on('exit', () => { exited = true; });
    stream.on('error', (e: Error) => done(() => reject(e)));
    stream.on('close', () => done(() => {
      if (!exited && gone && !opts.cutOffIsFine) reject(new SshCutOffError());
      else resolve(Buffer.concat(chunks).toString());
    }));
  });
}
