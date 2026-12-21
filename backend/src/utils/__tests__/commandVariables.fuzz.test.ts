/**
 * Fuzzing template variables (#655). Values come from a form and the
 * definitions from a request body, and both end up in RouterOS command text:
 * nothing may throw, and a value that's accepted may never add a command, a
 * parameter, a secret or another variable.
 */
import fc from 'fast-check';
import { isIP } from 'net';
import {
  VAR_TYPES, checkValue, fillVariables, parseVariableDefs, variableNames, hasVariables, isIPv4, isIPv6, type VarDef,
} from '../commandVariables';
import { secretNames } from '../../services/commandSecrets';
import { fuzz, FUZZ_TIMEOUT_MS } from '../../test/fuzz';

jest.setTimeout(FUZZ_TIMEOUT_MS);

// Characters that matter to RouterOS, mixed with ordinary ones.
const tricky = fc.constantFrom(' ', '\t', '\n', '\r', ';', '"', '\\', '$', '[', ']', '{', '}', '#', '(', ')', '=', '/', ':', '.', '-',
  "'", '\u2028', '\u0085', '\u0000', 'a', 'Z', '0', '9', 'é', '{{var:x}}', '{{secret:pw}}', '$[', '1', '2', '4');
const value = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.array(tricky, { maxLength: 12 }).map((a) => a.join('')),
  fc.constantFrom('192.0.2.1', '2001:db8::1', '192.0.2.0/24', '2001:db8::/64', '10', '4094', '4095', '-3', 'ether1'),
);
const type = fc.constantFrom(...VAR_TYPES);

/** Words outside quotes, and the quoted strings, of one line. */
function shape(line: string): { words: number; quotes: number } {
  let quotes = 0; let inQuote = false; let words = 0; let inWord = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '"') { quotes++; inQuote = !inQuote; }
    const space = !inQuote && /\s/.test(ch);
    if (!space && !inWord) words++;
    inWord = !space;
  }
  return { words, quotes };
}

describe('command variable fuzz (#655)', () => {
  it('checks any value without throwing', () => {
    fc.assert(fc.property(fc.anything(), type, fc.boolean(), (v, t, q) => {
      const r = checkValue(v as string, t, q);
      expect(r === null || typeof r === 'string').toBe(true);
    }), fuzz());
  });

  it('accepts nothing outside quotes that would add a parameter or a command', () => {
    fc.assert(fc.property(value, type, (v, t) => {
      // The form's value is trimmed before it's used.
      if (checkValue(v.trim(), t, false) !== null) return;
      const before = '/interface vlan add vlan-id={{var:v}} interface=bridge';
      const r = fillVariables(before, [{ name: 'v', label: '', type: t, default: '' }], { v });
      expect('text' in r).toBe(true);
      if (!('text' in r)) return;
      expect(r.text.split('\n')).toHaveLength(1);
      expect(shape(r.text)).toEqual(shape(before));
      expect(r.text).not.toMatch(/[;$[\]{}#()"\\]/);
    }), fuzz());
  });

  it('accepts nothing inside quotes that would end the string', () => {
    fc.assert(fc.property(value, type, (v, t) => {
      if (checkValue(v.trim(), t, true) !== null) return;
      const before = '/system identity set name="{{var:v}}-R2"';
      const r = fillVariables(before, [{ name: 'v', label: '', type: t, default: '' }], { v });
      expect('text' in r).toBe(true);
      if (!('text' in r)) return;
      expect(r.text.split('\n')).toHaveLength(1);
      expect(shape(r.text)).toEqual(shape(before));
      expect(r.text).not.toMatch(/[;$[\]{}]/);
    }), fuzz());
  });

  it('fills any command without throwing, leaving no variable and adding no secret or line', () => {
    const piece = fc.oneof(
      fc.constantFrom('/ip address add address=', ' name="', '"', '{{var:a}}', '{{ var:b }}', '{{var:c}}', '{{secret:pw}}', '\n', ' ', '{{VAR:a}}', '{{var:bad name}}', '{{var:__proto__}}', '{{var:constructor}}', '\\"'),
      fc.string({ maxLength: 8 }),
    );
    const command = fc.array(piece, { maxLength: 12 }).map((a) => a.join(''));
    const def = fc.record({ name: fc.constantFrom('a', 'b', 'c'), label: fc.string({ maxLength: 5 }), type, default: value });
    const values = fc.oneof(fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd'), fc.oneof(value, fc.anything())), fc.anything());
    fc.assert(fc.property(command, fc.uniqueArray(def, { selector: (d) => d.name, maxLength: 3 }), values, (cmd, defs, vals) => {
      const r = fillVariables(cmd, defs as VarDef[], vals);
      if ('errors' in r) {
        expect(Object.keys(r.errors).length).toBeGreaterThan(0);
        return;
      }
      expect(hasVariables(r.text)).toBe(false);
      expect(r.text.split('\n').length).toBeLessThanOrEqual(cmd.split('\n').length);
      expect(new Set(secretNames(r.text))).toEqual(new Set(secretNames(cmd)));
      expect(Object.keys(r.values).sort()).toEqual(variableNames(cmd).sort());
    }), fuzz());
  });

  it('parses any definitions without throwing, one per variable the command uses', () => {
    const command = fc.array(fc.constantFrom('x={{var:a}} ', 'y="{{var:b}}" ', 'z={{var:c}}', '\n', '{{var:bad name}}', ':put 1'), { maxLength: 6 }).map((a) => a.join(''));
    const raw = fc.oneof(
      fc.anything(),
      fc.array(fc.record({ name: fc.oneof(fc.constantFrom('a', 'b', 'c', 'd', 'bad name', ''), fc.anything()), label: fc.oneof(fc.string({ maxLength: 120 }), fc.anything()), type: fc.oneof(type, fc.anything()), default: fc.oneof(value, fc.anything()) }, { requiredKeys: [] }), { maxLength: 5 }),
    );
    fc.assert(fc.property(raw, command, (r, cmd) => {
      const out = parseVariableDefs(r, cmd);
      if ('error' in out) { expect(typeof out.error).toBe('string'); return; }
      expect(out.defs.map((d) => d.name)).toEqual(variableNames(cmd));
      for (const d of out.defs) {
        expect(VAR_TYPES).toContain(d.type);
        expect(d.label.length).toBeLessThanOrEqual(100);
      }
    }), fuzz());
  });

  it('reads IP addresses the way Node does', () => {
    const ipish = fc.array(fc.constantFrom('0', '1', '9', 'a', 'f', 'g', ':', '::', '.', '255', '256', '01', 'ffff', '12345', '%'), { maxLength: 14 }).map((a) => a.join(''));
    fc.assert(fc.property(fc.oneof(ipish, fc.string({ maxLength: 20 })), (s) => {
      expect(isIPv4(s)).toBe(isIP(s) === 4);
      // Zones (fe80::1%eth0) are refused on purpose: a % has no place in a command.
      expect(isIPv6(s)).toBe(isIP(s) === 6 && !s.includes('%'));
    }), fuzz());
  });
});
