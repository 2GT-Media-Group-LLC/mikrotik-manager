/**
 * Running one command across many devices, in waves.
 *
 * The waves are the point. `for h in $hosts; do ssh $h "$cmd"; done` already
 * exists, costs nothing, and does most of this — but it reaches every device
 * before the first error is visible. What this adds is the ability to stop: a
 * small first wave, a look at what happened, and a halt before the mistake
 * becomes sixty mistakes (#118).
 *
 * Within that, the operator is trusted. Arbitrary commands, because a curated
 * library cannot express "add a channel to LACP" or "rewrite a WireGuard
 * endpoint". Change Guard on by default because bulk shutdown and firewall edits
 * are on the list of things people actually run, and off in one click because a
 * sharp tool that refuses to cut is not a tool.
 */
import { query, queryOne } from '../config/database';
import { runSshCommand, looksLikeFailure, type SshExecDevice } from './sshExec';
import { withSafeApply, type GuardDevice } from './changeGuard/ChangeGuard';
import { interruptedOutcome } from '../utils/interrupted';
import { fillSecrets, maskSecrets } from './commandSecrets';
import { hasVariables } from '../utils/commandVariables';
import { commandReboots } from '../utils/plannedDowntime';
import { expectReboot } from './offlineAlerts';

interface RunRow {
  id: number;
  name: string;
  command: string;
  wave_size: number;
  halt_on_failure: boolean;
  use_change_guard: boolean;
  status: string;
}

interface RunDeviceRow {
  id: number;
  device_id: number;
  wave: number;
}

type DeviceRow = SshExecDevice & GuardDevice;

export class CommandRunner {
  /** Told when a run ends, with its status (the scheduler's failure alerts, #359). */
  private finishListeners: ((runId: number, status: string) => unknown)[] = [];
  onFinish(fn: (runId: number, status: string) => unknown): void { this.finishListeners.push(fn); }

  private activeRunId: number | null = null;
  private cancelRequested = false;

  get isRunning(): boolean {
    return this.activeRunId !== null;
  }

  /**
   * Close out runs that a manager restart interrupted (#140).
   *
   * Same gap as the firmware orchestrator: the active run is tracked in memory,
   * so a process restart leaves the row `running` for ever with no log of what
   * became of it. A command run is less dangerous than a firmware upgrade, but
   * an honest "interrupted" beats a row that claims to still be working.
   *
   * Does not resume: the command may have half-applied, and re-running it is the
   * operator's decision to make.
   */
  async reconcileInterrupted(): Promise<void> {
    const stale = await query<{ id: number; name: string }>(
      `SELECT id, name FROM command_runs WHERE status = 'running'`
    );
    if (stale.length === 0) return;

    for (const r of stale) {
      const devices = await query<{ id: number; status: string }>(
        `SELECT id, status FROM command_run_devices WHERE run_id = $1`, [r.id]
      );
      for (const d of devices) {
        const outcome = interruptedOutcome(d.status);
        if (!outcome) continue;
        await query(
          `UPDATE command_run_devices
              SET status = $2, error = $3, finished_at = NOW()
            WHERE id = $1`,
          [d.id, outcome.status, outcome.error]
        );
      }
      await query(
        `UPDATE command_runs SET status = 'failed', finished_at = NOW() WHERE id = $1`, [r.id]
      );
      console.warn(
        `[Command] run #${r.id} ("${r.name}") was still marked running at startup — ` +
        `closing it out as interrupted.`
      );
    }
  }

  async start(runId: number): Promise<void> {
    if (this.activeRunId) throw new Error(`Run #${this.activeRunId} is already in progress`);
    // Reserve before the first await, and claim the row only if it is still
    // pending: two starts at once each passed the checks and ran it twice
    // (outside review S10).
    this.activeRunId = runId;
    let run: RunRow | null;
    try {
      run = await queryOne<RunRow>(
        `UPDATE command_runs SET status='running', started_at=NOW() WHERE id=$1 AND status='pending' RETURNING *`, [runId]);
      if (!run) {
        const cur = await queryOne<{ status: string }>(`SELECT status FROM command_runs WHERE id = $1`, [runId]);
        throw new Error(cur ? `Run is ${cur.status} — only pending runs can start` : 'Run not found');
      }
    } catch (e) {
      this.activeRunId = null;
      throw e;
    }
    this.cancelRequested = false;

    // Fire and forget; callers poll. A bulk run outlives any HTTP request.
    void this.run(run)
      .catch(async (e) => {
        console.error(`[Command] run #${runId} crashed:`, e);
        await query(`UPDATE command_runs SET status='failed', finished_at=NOW() WHERE id=$1`, [runId]);
        for (const fn of this.finishListeners) await Promise.resolve(fn(runId, 'failed')).catch(() => {});
      })
      .finally(() => { this.activeRunId = null; });
  }

  cancel(runId: number): void {
    if (this.activeRunId === runId) this.cancelRequested = true;
  }

  private async run(run: RunRow): Promise<void> {
    // Pending only: a scheduled run marks devices outside a maintenance window
    // skipped before it starts (#359).
    const items = await query<RunDeviceRow>(
      `SELECT id, device_id, wave FROM command_run_devices WHERE run_id = $1 AND status = 'pending' ORDER BY wave, id`,
      [run.id]
    );

    const waves = [...new Set(items.map((i) => i.wave))].sort((a, b) => a - b);
    let halted = false;

    for (const wave of waves) {
      if (this.cancelRequested || halted) break;
      const inWave = items.filter((i) => i.wave === wave);

      // Devices inside a wave run together; waves themselves are strictly
      // sequential. That is what gives the operator a decision point.
      const results = await Promise.all(inWave.map((item) => this.runOne(run, item)));

      if (run.halt_on_failure && results.some((ok) => !ok)) {
        halted = true;
        console.warn(`[Command] run #${run.id}: halting after failures in wave ${wave}`);
      }
    }

    // Anything not reached is skipped, not failed — it never ran.
    await query(
      `UPDATE command_run_devices SET status='skipped', finished_at=NOW()
        WHERE run_id=$1 AND status='pending'`, [run.id]);

    const status = this.cancelRequested ? 'cancelled' : halted ? 'halted' : 'completed';
    await query(`UPDATE command_runs SET status=$2, finished_at=NOW() WHERE id=$1`, [run.id, status]);
    console.log(`[Command] run #${run.id} ${status}`);
    for (const fn of this.finishListeners) await Promise.resolve(fn(run.id, status)).catch((e) => console.error('[Command] finish listener:', e));
  }

  /** Returns true when the device succeeded. */
  private async runOne(run: RunRow, item: RunDeviceRow): Promise<boolean> {
    const device = await queryOne<DeviceRow>(
      `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted,
              ssh_port, ssh_username, ssh_password_encrypted, ssh_only, jump_host_id
         FROM devices WHERE id = $1`,
      [item.device_id]
    );
    if (!device) {
      await this.finish(item.id, 'failed', null, 'Device no longer exists');
      return false;
    }

    // Variables are filled in when the run is made (#655); one left over
    // never goes to the device as it is.
    if (hasVariables(run.command)) {
      await this.finish(item.id, 'failed', null, 'The command has variables ({{var:…}}) that weren’t filled in.');
      return false;
    }

    await query(
      `UPDATE command_run_devices SET status='running', started_at=NOW(), guarded=$2 WHERE id=$1`,
      [item.id, run.use_change_guard]
    );

    // {{secret:name}} filled in only here, at the last moment (#259); what's
    // stored and shown keeps the placeholder, and an echoed value is masked.
    let secretValues: string[] = [];
    const execute = async () => {
      // A command that reboots the device is planned downtime (#674): no
      // offline alert, and not counted against availability.
      if (commandReboots(run.command)) await expectReboot(device.id);
      const filled = await fillSecrets(run.command);
      secretValues = filled.values;
      const raw = (await runSshCommand(device, filled.text)).output;
      const output = maskSecrets(raw, secretValues) ?? '';
      // RouterOS reports most errors in the text rather than an exit code, so an
      // unread output is an unnoticed failure.
      if (looksLikeFailure(output)) throw new Error(output.slice(0, 500));
      return output;
    };

    try {
      if (!run.use_change_guard) {
        const output = await execute();
        await this.finish(item.id, 'success', output, null);
        return true;
      }

      // Change Guard arms its auto-revert over the API, which a device added
      // over SSH only doesn't have yet (#174). Said plainly, not as the
      // connection error arming would give.
      if ((device as { ssh_only?: boolean }).ssh_only) {
        await this.finish(item.id, 'failed', null,
          'Change Guard needs the RouterOS API, which isn\'t enabled on this device yet (it was added over SSH only). '
          + 'Run the command without Change Guard, for example to turn on api-ssl.');
        return false;
      }

      // The operator chose Change Guard for this run, so a device that cannot
      // arm it is failed rather than quietly run without it. The failure also
      // counts toward halt-on-failure, so a fleet of unprotectable devices
      // stops at the first wave.
      const outcome = await withSafeApply(device, {
        kind: 'command.bulk',
        // By number, not by text: this ends up in the note of the backup saved
        // before the change, which viewers see, and a command can hold a password.
        summary: `Bulk command run #${run.id}`,
        requireProtection: true,
      }, execute);

      if (outcome.autoReverting) {
        // The device stopped answering and is restoring itself. That is the
        // guard working, and it must be reported as loudly as a failure.
        await this.finish(
          item.id, 'reverted', outcome.result ?? null,
          'Device stopped responding after the command and is restoring itself.',
          true
        );
        return false;
      }

      await this.finish(item.id, 'success', outcome.result ?? null,
        outcome.revertMayFireAt
          ? `Applied, but the auto-revert could not be confirmed removed; the device may restore its previous configuration at about ${new Date(outcome.revertMayFireAt).toLocaleTimeString()}.`
          : outcome.unprotectedReason ? `Ran unprotected: ${outcome.unprotectedReason}` : null);
      return true;
    } catch (e) {
      await this.finish(item.id, 'failed', null, maskSecrets((e as Error).message, secretValues));
      return false;
    }
  }

  private async finish(
    id: number, status: string, output: string | null, error: string | null, reverted = false,
  ): Promise<void> {
    await query(
      `UPDATE command_run_devices
          SET status=$2, output=$3, error=$4, auto_reverted=$5, finished_at=NOW()
        WHERE id=$1`,
      [id, status, output, error, reverted]
    );
  }
}

export const commandRunner = new CommandRunner();
