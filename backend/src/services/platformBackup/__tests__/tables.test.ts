/**
 * Every table the migrations make is classified for platform backups:
 * configuration, history and state, or never restored. A new table that is
 * none of them fails here, rather than quietly missing from configuration
 * backups as fifteen of 1.2's did.
 */
import * as fs from 'fs';
import * as path from 'path';
import { CONFIG_TABLES, STATE_TABLES, NEVER_RESTORED, CONFIG_SKIPPED_COLUMNS } from '../tables';

const migrations = fs.readFileSync(path.join(__dirname, '../../../db/migrate.ts'), 'utf8');
const created = [...new Set([...migrations.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_0-9]+)/gi)].map((m) => m[1]))].sort();
const config = new Set<string>(CONFIG_TABLES);

describe('platform backup table coverage', () => {
  it('finds the migrations\' tables', () => {
    expect(created.length).toBeGreaterThan(100);
  });

  it('classifies every table exactly once', () => {
    const unclassified = created.filter((t) => !config.has(t) && !STATE_TABLES.has(t) && !NEVER_RESTORED.has(t));
    expect(unclassified).toEqual([]);
    const twice = created.filter((t) => [config.has(t), STATE_TABLES.has(t), NEVER_RESTORED.has(t)].filter(Boolean).length > 1);
    expect(twice).toEqual([]);
  });

  it('names no table the migrations don\'t make', () => {
    const known = new Set(created);
    expect([...config, ...STATE_TABLES, ...NEVER_RESTORED].filter((t) => !known.has(t))).toEqual([]);
  });

  it('lists configuration parents before the tables that reference them', () => {
    const order = new Map(CONFIG_TABLES.map((t, i) => [t, i]));
    const late: string[] = [];
    for (const t of CONFIG_TABLES) {
      const ddl = migrations.match(new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?${t}\\s*\\(([\\s\\S]*?)\\n\\s*\\);`))?.[1] ?? '';
      // A DEFERRABLE reference is checked at commit (the restore defers them),
      // so it may point either way: sites and jump hosts point at each other.
      // A reference into history is never fine, deferred or not.
      const refs = (text: string) => [...text.matchAll(/REFERENCES ([a-z_]+)\([^)]*\)([^,;\n]*)/g)].map((m) => ({ parent: m[1], deferrable: /DEFERRABLE/.test(m[2]) }));
      const alters = [...migrations.matchAll(new RegExp(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS [a-z_]+ [^;]*;`, 'g'))].flatMap((m) => refs(m[0]));
      for (const { parent, deferrable } of [...refs(ddl), ...alters]) {
        if (parent === t) continue;
        // A reference into history must be left out of a configuration restore.
        if (!order.has(parent as typeof CONFIG_TABLES[number])) {
          if (!STATE_TABLES.has(parent)) late.push(`${t} -> ${parent} (unclassified)`);
          else if (!Object.keys(CONFIG_SKIPPED_COLUMNS).includes(t)) late.push(`${t} -> ${parent} (history)`);
          continue;
        }
        if (!deferrable && order.get(parent as typeof CONFIG_TABLES[number])! > order.get(t)!) late.push(`${t} -> ${parent}`);
      }
    }
    expect(late).toEqual([]);
  });
});

describe('encrypted column coverage', () => {
  it('re-encrypts every *_encrypted column on restore and key change', () => {
    const registry = fs.readFileSync(path.join(__dirname, '../../encryptedData.ts'), 'utf8');
    const registered = new Set([...registry.matchAll(/table: '([a-z_0-9]+)', id: '[a-z_0-9]+', column: '([a-z_0-9]+)'/g)].map((m) => `${m[1]}.${m[2]}`));
    const columns = new Set<string>();
    for (const m of migrations.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_0-9]+)\s*\(([\s\S]*?)\n\s*\);/g)) {
      for (const c of m[2].matchAll(/^\s*([a-z_0-9]+_encrypted)\b/gm)) columns.add(`${m[1]}.${c[1]}`);
    }
    for (const m of migrations.matchAll(/ALTER TABLE ([a-z_0-9]+) ADD COLUMN IF NOT EXISTS ([a-z_0-9]+_encrypted)\b/g)) columns.add(`${m[1]}.${m[2]}`);
    expect(columns.size).toBeGreaterThan(20);
    expect([...columns].filter((c) => !registered.has(c)).sort()).toEqual([]);
  });
});
