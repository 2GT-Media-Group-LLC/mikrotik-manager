/**
 * Reads an SNMP agent's tables at the pace it can keep up with (#737).
 *
 * Tables are read with GETBULK, many rows to a request. Some small switches
 * (a D-Link DGS-1100) never answer one, though they answer GET and GETNEXT;
 * others can't fit the rows in a response. So a bulk request that fails is
 * asked again for a single row with GETNEXT. If that's answered, the device is
 * there and the request was too much for it: the next ones ask for fewer rows,
 * down to one at a time, and that's remembered for a while, so finding out
 * again doesn't cost every read its timeouts.
 */
import * as snmp from 'net-snmp';

/** Rows asked for in one request, most first. One is a GETNEXT. */
const STEPS = [50, 10, 1];
/** How long a device's pace is remembered; then it's offered full requests again. */
const REMEMBER_MS = 6 * 3_600_000;
const SYS_OBJECT_ID = '1.3.6.1.2.1.1.2.0';

const pace = new Map<string, { rows: number; until: number }>();
/** For tests. */
export const forgetPaces = (): void => pace.clear();

const timedOut = (e: unknown) => (e as Error | null)?.name === 'RequestTimedOutError';
const smaller = (rows: number) => STEPS.find((s) => s < rows) ?? 1;

const oidParts = (oid: string) => oid.split('.').map(Number);
/** a > b in OID order. */
export function oidAfter(a: string, b: string): boolean {
  const x = oidParts(a); const y = oidParts(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] > y[i];
  return x.length > y.length;
}

export class SnmpReader {
  private most = STEPS[0];
  /** Requests in a row that got no answer, whatever was asked. */
  private misses = 0;
  private gone: Error | null = null;

  /** `device` names the agent (address and port), for remembering its pace. */
  constructor(private readonly session: snmp.Session, private readonly device: string) {}

  close(): void { this.session.close(); }

  private rows(): number {
    const p = pace.get(this.device);
    if (p && p.until < Date.now()) pace.delete(this.device);
    return Math.min(this.most, pace.get(this.device)?.rows ?? STEPS[0]);
  }

  private send(run: (cb: (err: Error | null, vbs?: snmp.Varbind[]) => void) => void): Promise<snmp.Varbind[]> {
    return new Promise((resolve, reject) => {
      run((err, vbs) => { if (err) reject(err); else resolve(vbs ?? []); });
    });
  }

  private bulk(oid: string, rows: number): Promise<snmp.Varbind[]> {
    return this.send((cb) => this.session.getBulk([oid], 0, rows, (err: Error | null, vbs?: (snmp.Varbind | snmp.Varbind[])[]) => cb(err, (vbs?.[0] ?? []) as snmp.Varbind[])));
  }

  /** Two in a row unanswered: a table it chokes on, or gone? Once gone, nothing more is asked in this read. */
  private async missed(e: Error): Promise<void> {
    if (++this.misses < 2) return;
    try {
      await this.send((cb) => this.session.get([SYS_OBJECT_ID], cb as never));
      this.misses = 0;
    } catch (again) { if (timedOut(again)) this.gone = e; else this.misses = 0; }
  }

  /** Values by GET; the ones it doesn't have are left out. */
  async get(oids: string[]): Promise<snmp.Varbind[]> {
    if (this.gone) return [];
    try {
      const vbs = await this.send((cb) => this.session.get(oids, cb as never));
      this.misses = 0;
      return vbs.filter((vb) => !snmp.isVarbindError(vb));
    } catch (e) {
      if (timedOut(e)) await this.missed(e as Error);
      return [];
    }
  }

  /** The rows after `oid`, at most `most` of them. Throws when it doesn't answer. */
  async next(oid: string, most = STEPS[0]): Promise<snmp.Varbind[]> {
    if (this.gone) throw this.gone;
    // After a miss, one row: a request it surely can answer finds out sooner whether it's there.
    const rows = this.misses ? 1 : Math.min(most, this.rows());
    let failed: unknown = null;
    if (rows > 1) {
      try {
        const vbs = await this.bulk(oid, rows);
        this.misses = 0;
        return vbs;
      } catch (e) { failed = e; }
    }
    let vbs: snmp.Varbind[];
    try {
      vbs = await this.send((cb) => this.session.getNext([oid], cb as never));
    } catch (e) {
      if (timedOut(e)) await this.missed(e as Error);
      // The end of what it has, from an agent that says so the version 1 way.
      if ((e as { status?: number }).status === snmp.ErrorStatus.NoSuchName) return [];
      throw e;
    }
    this.misses = 0;
    if (failed) {
      this.most = smaller(rows);
      // No answer at all is how the device is; an answer that failed may be this one table.
      if (timedOut(failed)) pace.set(this.device, { rows: this.most, until: Date.now() + REMEMBER_MS });
    }
    return vbs;
  }

  /** Every row under `oid`; an agent without the table gives none. What was read before a failure stays in `rows`. */
  async walk(oid: string, rows: { oid: string; value: Buffer }[], deadline: number, maxRows: number): Promise<void> {
    let at = oid;
    while (rows.length < maxRows && Date.now() <= deadline) {
      const vbs = await this.next(at);
      if (vbs.length === 0) return;
      for (const vb of vbs) {
        // Past the table, the end, or an agent going backwards, which would loop forever.
        if (snmp.isVarbindError(vb) || !vb.oid.startsWith(`${oid}.`) || !oidAfter(vb.oid, at)) return;
        rows.push({ oid: vb.oid, value: vb.value as Buffer });
        at = vb.oid;
      }
    }
  }
}
