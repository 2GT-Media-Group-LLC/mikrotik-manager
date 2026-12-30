/**
 * Route helper for device writes that run under Change Guard.
 *
 * Shared by every router that changes device configuration, so the prediction,
 * the confirm-past-a-warning handling and the response shape are the same
 * wherever a change could cut the manager off (outside review P2-8).
 */
import type { Request, Response } from 'express';
import { queryOne } from '../../config/database';
import { DeviceCollector, type DeviceRow } from '../mikrotik/DeviceCollector';
import { captureSnapshot } from './pathModel';
import { analyzeChange, type PlannedChange } from './analyzeChange';
import { withSafeApply, GuardRequiredError, type GuardDevice } from './ChangeGuard';
import { PartialApplyRevertError } from './partialApply';
import { logSafe } from '../../utils/logSafe';
import { previewContext } from '../../utils/previewContext';

/**
 * Thrown by a guarded change to refuse it with a status of its own, such as a
 * 409 when what the route checked before Change Guard started has changed
 * meanwhile, rather than as a 500. Throw it before writing to the device:
 * Change Guard then finds the device as it was and disarms.
 */
export class GuardedRefusal extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown> & { error: string }) {
    super(body.error);
    this.name = 'GuardedRefusal';
  }
}

/**
 * Run a device mutation under the Change Guard safety net (see
 * services/changeGuard/ChangeGuard.ts): the device saves a restore point and arms
 * a self-restore before the change, and disarms it only once we prove the device
 * is still reachable. Used for changes that can sever the manager's own path.
 *
 * The response always carries a `guard` block so the UI can say whether the change
 * was confirmed, is being auto-reverted, or ran unprotected.
 */
export async function withGuardedChange<T>(
  id: string | number,
  req: Request,
  res: Response,
  meta: {
    kind: string; summary: string; change?: PlannedChange;
    /** Seconds before the device restores itself; for slow multi-step changes. */
    timeoutSec?: number;
    /** Refuse, rather than run unprotected, when auto-revert can't be armed. */
    requireProtection?: boolean;
  },
  fn: (c: DeviceCollector) => Promise<T>,
  afterConfirmed?: (c: DeviceCollector) => Promise<void>,
  opts: {
    /**
     * Once the change stands (confirmed, or applied without protection), not
     * in a preview: more to do on the device, whose fields join the response.
     * A timed change's change back (#580) is armed here, so a change Change
     * Guard puts back never leaves one behind.
     */
    afterApplied?: (c: DeviceCollector) => Promise<Record<string, unknown>>;
    /**
     * Change Guard is putting the change back (the device didn't answer
     * afterwards, the revert was about to fire, or the change only partly
     * applied), not in a preview: undo what the route recorded for it in the
     * manager. `mayHaveFired`: the revert may or may not have run, so the
     * change may still stand. `mode`: script mode restores only what its menus
     * list, which leaves out secrets. Its fields join the response.
     *
     * Either hook failing is logged, and the response still says how the
     * change stands, with `follow_up_failed: true` (afterApplied) or
     * `undo_failed: true` (afterReverting) added.
     */
    afterReverting?: (info: { mayHaveFired: boolean; mode?: 'binary' | 'script' }) => Promise<Record<string, unknown>>;
    /**
     * MikroMan's own record of the change, written once the guard's outcome is
     * known rather than inside `fn`, where the device may still put itself
     * back: `stands` when the change is confirmed (or applied unprotected) and
     * no revert can fire, `reverting` when the device is restoring itself.
     * Neither means it's uncertain (the revert couldn't be confirmed removed).
     * Not in a preview. A failure here is reported, not swallowed: the device
     * has the change and MikroMan didn't record it. Its fields join the response.
     */
    commit?: (o: { stands: boolean; reverting: boolean }, result: T | undefined) => Promise<Record<string, unknown> | void>;
  } = {},
): Promise<void> {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!deviceRow) { res.status(404).json({ error: 'Device not found' }); return; }

  // Pre-flight: simulate the change against live state and refuse a predicted
  // lockout unless the user has explicitly accepted it.
  //
  // Whenever this is anything short of a clean "safe" (a warning, a lockout the
  // user confirmed past, or an analysis that could not run), the change also
  // requires auto-revert: if the device cannot arm it, the change is refused
  // rather than applied with no way back. An analysis failure still does not
  // block a change on its own; it just means the safety net is not optional.
  // `force` is the firewall form's older name for the same thing; DELETE has no
  // body, so it can come as ?confirm_lockout=true.
  const confirmedLockout = req.body?.confirm_lockout === true || req.body?.force === true
    || req.query?.confirm_lockout === 'true';

  // "Review changes" (#255): predict as usual but report it rather than refuse,
  // and record the writes without arming a revert, since nothing is applied.
  const preview = previewContext();
  if (preview) {
    if (meta.change) {
      try {
        const snap = await captureSnapshot(deviceRow as unknown as GuardDevice);
        const v = analyzeChange(snap, deviceRow as unknown as GuardDevice, meta.change);
        preview.verdict = { severity: v.severity, headline: v.headline, violations: v.violations, warnings: v.warnings };
      } catch (err) {
        preview.verdict = { severity: 'unknown', headline: `Change Guard couldn't analyse this change: ${(err as Error).message}`, violations: [], warnings: [] };
      }
    }
    const pc = new DeviceCollector(deviceRow);
    try {
      await pc.connect();
      const result = await fn(pc);
      res.json(typeof result === 'object' && result !== null ? result : { result });
    } catch (err) {
      if (err instanceof GuardedRefusal) res.status(err.status).json(err.body);
      else res.status(500).json({ error: (err as Error).message });
    } finally {
      try { pc.disconnect(); } catch { /* ignore */ }
    }
    return;
  }
  let requireProtection = confirmedLockout || meta.requireProtection === true;
  const started = Date.now();
  let analysisMs = 0;
  if (meta.change && !confirmedLockout) {
    try {
      const snap = await captureSnapshot(deviceRow as unknown as GuardDevice);
      const verdict = analyzeChange(snap, deviceRow as unknown as GuardDevice, meta.change);
      analysisMs = Date.now() - started;
      if (verdict.severity !== 'safe') requireProtection = true;
      if (verdict.severity === 'critical') {
        res.status(409).json({
          lockout: true,
          reason: verdict.headline,
          verdict: {
            severity: verdict.severity,
            headline: verdict.headline,
            violations: verdict.violations,
            warnings: verdict.warnings,
            path: {
              mgmt_interface: verdict.path.mgmtInterface,
              bridge: verdict.path.bridge,
              mgmt_vlan_id: verdict.path.mgmtVlanId,
              tagged_management: verdict.path.taggedManagement,
              ingress_port: verdict.path.ingressPort,
              ingress_port_source: verdict.path.ingressPortSource,
              hops: verdict.path.hops,
            },
          },
        });
        return;
      }
    } catch (err) {
      requireProtection = true;
      console.warn(`[preflight] analysis skipped for device ${logSafe(id)}: ${logSafe((err as Error).message)}`);
    }
  }

  const collector = new DeviceCollector(deviceRow);
  try {
    const outcome = await withSafeApply(
      deviceRow as unknown as GuardDevice,
      { ...meta, userId: req.user?.userId ?? null, requireProtection },
      async () => {
        await collector.connect();
        return fn(collector);
      }
    );

    // Only re-read the device once we know it's still reachable.
    const refreshStart = Date.now();
    if (outcome.confirmed && afterConfirmed) {
      await afterConfirmed(collector).catch(() => { /* best effort */ });
    }
    // A hook that fails doesn't take the guard block with it: the device's
    // change stands or is being put back either way, and the UI must hear which.
    const { afterApplied, afterReverting } = opts;
    const extra = outcome.autoReverting
      ? (afterReverting ? await hook(meta.kind, UNDO, () => afterReverting({ mayHaveFired: !!outcome.revertMayHaveFired, mode: outcome.mode })) : {})
      : (afterApplied && outcome.result !== undefined ? await hook(meta.kind, FOLLOW_UP, () => afterApplied(collector)) : {});
    if (opts.commit) {
      const stands = !outcome.autoReverting && !outcome.revertMayFireAt;
      try {
        Object.assign(extra, (await opts.commit({ stands, reverting: !!outcome.autoReverting && !outcome.revertMayFireAt }, outcome.result)) ?? {});
      } catch (err) {
        console.error(`[guard] ${logSafe(deviceRow.name)} ${logSafe(meta.kind)}: recording the change failed: ${logSafe((err as Error).message)}`);
        res.status(500).json({
          error: `The change ${outcome.autoReverting ? 'is being undone on' : 'was made on'} ${deviceRow.name}, but MikroMan couldn't record it: ${(err as Error).message}. Run it again to bring MikroMan's record up to date.`,
          guard: {
            protected: !outcome.unprotectedReason, confirmed: outcome.confirmed, auto_reverting: outcome.autoReverting,
            revert_may_fire_at: outcome.revertMayFireAt ?? null,
          },
        });
        return;
      }
    }
    // Where the time went, so a slow device can be diagnosed from the log (#258).
    const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
    const parts = [
      ...(analysisMs ? [`analysis ${sec(analysisMs)}`] : []),
      ...Object.entries(outcome.timings ?? {}).map(([k, v]) => `${k} ${sec(v)}`),
      ...(outcome.confirmed && afterConfirmed ? [`refresh ${sec(Date.now() - refreshStart)}`] : []),
    ];
    console.log(`[guard] ${logSafe(deviceRow.name)} ${logSafe(meta.kind)} (${outcome.mode ?? '-'}${outcome.unprotectedReason ? ', unprotected' : ''}): `
      + `${parts.join(', ')}; total ${sec(Date.now() - started)}`);

    res.json({
      ...(typeof outcome.result === 'object' && outcome.result !== null
        ? outcome.result as Record<string, unknown>
        : { result: outcome.result }),
      ...extra,
      // A change that severed the connection produces no result — the request never
      // got a reply. Say what is happening rather than returning a bare guard block,
      // unless afterReverting said it with what it means for this change.
      ...(outcome.result === undefined && outcome.autoReverting && extra.message === undefined
        ? { message: 'Contact with the device was lost while applying this change. It is restoring itself and should come back shortly.' }
        : {}),
      guard: {
        protected: !outcome.unprotectedReason,
        confirmed: outcome.confirmed,
        auto_reverting: outcome.autoReverting,
        unprotected_reason: outcome.unprotectedReason ?? null,
        revert_may_fire_at: outcome.revertMayFireAt ?? null,
        ...(outcome.revertMayHaveFired ? { revert_may_have_fired: true } : {}),
        mode: outcome.mode ?? null,
        mode_note: outcome.modeNote ?? null,
      },
    });
  } catch (err) {
    if (err instanceof GuardedRefusal) {
      res.status(err.status).json(err.body);
      return;
    }
    if (err instanceof PartialApplyRevertError) {
      const { afterReverting } = opts;
      const undone = afterReverting ? await hook(meta.kind, UNDO, () => afterReverting({ mayHaveFired: false, mode: err.mode })) : {};
      res.status(500).json({
        error: err.message,
        ...(undone.undo_failed ? { undo_failed: true } : {}),
        guard: { protected: true, confirmed: false, auto_reverting: true, revert_may_fire_at: err.revertAt.toISOString() },
      });
      return;
    }
    if (err instanceof GuardRequiredError) {
      res.status(422).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  } finally {
    try { collector.disconnect(); } catch { /* device may be gone */ }
  }
}

const UNDO = { what: 'undoing after a revert', flag: 'undo_failed' } as const;
const FOLLOW_UP = { what: 'the follow-up after the change', flag: 'follow_up_failed' } as const;

/** What a route's hook gave, or its failure flag (logged) when it failed. */
async function hook(kind: string, step: typeof UNDO | typeof FOLLOW_UP, run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  try {
    return await run();
  } catch (e) {
    console.warn(`[guard] ${logSafe(kind)}: ${step.what} failed: ${logSafe((e as Error)?.message ?? e)}`);
    return { [step.flag]: true };
  }
}

