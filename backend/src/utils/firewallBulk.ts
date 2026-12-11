/**
 * Several firewall filter rules changed at once (#591): enable, disable,
 * delete, move or comment the rules picked on the Firewall tab.
 *
 * The plan is made against the device's rules as they are now, so a rule that
 * has gone since the page loaded is refused rather than skipped, and the moves
 * come out in the rules' own order, which keeps a moved block in sequence.
 */
import type { PlannedChange } from '../services/changeGuard/analyzeChange';

export type BulkAction = 'enable' | 'disable' | 'delete' | 'move' | 'comment';
const ACTIONS: BulkAction[] = ['enable', 'disable', 'delete', 'move', 'comment'];

export interface BulkRequest {
  ids: string[];
  action: BulkAction;
  /** For move: 'top', 'bottom', or 'before' the rule in `destination`. */
  position?: 'top' | 'bottom' | 'before';
  destination?: string;
  /** For comment: the new comment; empty clears it. */
  comment?: string;
}

export type BulkStep =
  | { op: 'set'; id: string; fields: Record<string, string> }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; destination?: string };

export interface BulkPlan {
  steps: BulkStep[];
  changes: PlannedChange[];
  /** For Change Guard and the change log: "Disable 3 firewall rules". */
  summary: string;
  /** For the person afterwards: "Disabled 3 firewall rules". */
  done: string;
}

type Row = Record<string, string>;

const MAX_RULES = 500;
const RULE_ID = /^\*[0-9A-Fa-f]+$/;
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

export function parseBulkRequest(body: unknown): BulkRequest | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.ids) || b.ids.length === 0) return { error: 'Pick at least one rule.' };
  if (b.ids.length > MAX_RULES) return { error: `At most ${MAX_RULES} rules at a time.` };
  const ids = [...new Set(b.ids.map(String))];
  if (!ids.every((id) => RULE_ID.test(id))) return { error: 'ids must be RouterOS rule ids' };
  const action = String(b.action ?? '') as BulkAction;
  if (!ACTIONS.includes(action)) return { error: `action must be one of ${ACTIONS.join(', ')}` };
  const req: BulkRequest = { ids, action };
  if (action === 'move') {
    const position = String(b.position ?? '');
    if (position !== 'top' && position !== 'bottom' && position !== 'before') return { error: 'position must be top, bottom or before' };
    req.position = position;
    if (position === 'before') {
      const destination = String(b.destination ?? '');
      if (!RULE_ID.test(destination)) return { error: 'Pick the rule to move them before.' };
      if (ids.includes(destination)) return { error: "The rules can't go before one of themselves." };
      req.destination = destination;
    }
  }
  if (action === 'comment') {
    if (typeof b.comment !== 'string') return { error: 'comment is required' };
    const comment = b.comment.trim();
    if (comment.length > 255) return { error: 'A comment can be at most 255 characters.' };
    req.comment = comment;
  }
  return req;
}

const plural = (n: number) => `${n} ${n === 1 ? 'rule' : 'rules'}`;

/** The steps for `req` against the device's rules, in their current order. */
export function planBulk(rules: Row[], req: BulkRequest, family: 'ip' | 'ipv6' = 'ip'): BulkPlan | { error: string } {
  const byId = new Map(rules.map((r) => [r['.id'], r]));
  const missing = req.ids.filter((id) => !byId.has(id));
  if (missing.length) {
    return { error: `${plural(missing.length)} picked ${missing.length === 1 ? 'is' : 'are'} no longer on the device. Refresh and try again.` };
  }
  const dynamic = req.ids.filter((id) => yes(byId.get(id)?.['dynamic']));
  if (dynamic.length) return { error: 'Dynamic rules are made by RouterOS itself and can\'t be changed. Untick them and try again.' };

  // The picked rules in the order they stand on the device.
  const picked = rules.filter((r) => req.ids.includes(r['.id']));
  const kind = family === 'ipv6' ? 'IPv6 firewall rule' : 'firewall rule';
  const count = (n: number) => `${n} ${kind}${n === 1 ? '' : 's'}`;
  const steps: BulkStep[] = [];

  switch (req.action) {
    case 'enable':
    case 'disable': {
      const disabled = req.action === 'disable';
      for (const r of picked) {
        if (yes(r['disabled']) !== disabled) steps.push({ op: 'set', id: r['.id'], fields: { disabled: disabled ? 'yes' : 'no' } });
      }
      const what = count(steps.length);
      return finish(steps, `${disabled ? 'Disable' : 'Enable'} ${what}`, `${disabled ? 'Disabled' : 'Enabled'} ${what}`);
    }
    case 'delete': {
      for (const r of picked) steps.push({ op: 'remove', id: r['.id'] });
      const what = count(steps.length);
      return finish(steps, `Delete ${what}`, `Deleted ${what}`);
    }
    case 'comment': {
      for (const r of picked) {
        if ((r['comment'] ?? '') !== req.comment) steps.push({ op: 'set', id: r['.id'], fields: { comment: req.comment ?? '' } });
      }
      const what = count(steps.length);
      return req.comment
        ? finish(steps, `Comment ${what}`, `Set the comment on ${what}`)
        : finish(steps, `Clear the comment on ${what}`, `Cleared the comment on ${what}`);
    }
    case 'move': {
      let destination: string | undefined;
      if (req.position === 'before') {
        const d = byId.get(req.destination!);
        if (!d) return { error: 'The rule to move them before is no longer on the device. Refresh and try again.' };
        if (yes(d['dynamic'])) return { error: "Rules can't go before a dynamic rule. Pick another." };
        destination = d['.id'];
      } else if (req.position === 'top') {
        // Dynamic rules RouterOS puts first stay first. With every other rule
        // picked, they're already at the top: no destination would mean the end.
        destination = rules.find((r) => !req.ids.includes(r['.id']) && !yes(r['dynamic']))?.['.id'];
        if (!destination) return finish([], 'Move firewall rules', '');
      }
      // Each goes just before the destination (or to the end), in turn, so
      // the block keeps its order. Nothing to do when it's already there.
      const order = rules.map((r) => r['.id']);
      const after = simulateMoves(order, picked.map((r) => r['.id']), destination);
      if (after.every((id, i) => id === order[i])) return finish([], 'Move firewall rules', '');
      for (const r of picked) steps.push({ op: 'move', id: r['.id'], ...(destination ? { destination } : {}) });
      const what = count(steps.length);
      const where = req.position === 'top' ? 'to the top' : req.position === 'bottom' ? 'to the bottom'
        : `before rule ${order.indexOf(destination!) + 1}`;
      return finish(steps, `Move ${what} ${where}`, `Moved ${what} ${where}`);
    }
  }
}

/** The rule order after moving `ids`, one by one, before `destination` or to the end. */
export function simulateMoves(order: string[], ids: string[], destination?: string): string[] {
  const out = [...order];
  for (const id of ids) {
    out.splice(out.indexOf(id), 1);
    const at = destination ? out.indexOf(destination) : -1;
    if (at >= 0) out.splice(at, 0, id); else out.push(id);
  }
  return out;
}

function finish(steps: BulkStep[], summary: string, done: string): BulkPlan {
  const changes = steps.map((s): PlannedChange => s.op === 'set'
    ? { kind: 'firewall.set', ruleId: s.id, fields: s.fields }
    : s.op === 'remove'
      ? { kind: 'firewall.remove', ruleId: s.id }
      : { kind: 'firewall.move', ruleId: s.id, ...(s.destination ? { destination: s.destination } : {}) });
  return { steps, changes, summary, done };
}
