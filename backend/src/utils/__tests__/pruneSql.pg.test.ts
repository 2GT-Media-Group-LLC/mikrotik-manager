import { Pool } from 'pg';
import { pruneBatchSql } from '../pruneSql';

const url = process.env.PG_E2E_URL;
const d = url ? describe : describe.skip;

d('pruneBatchSql', () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  afterAll(() => pool.end());

  const left = async (table: string) => (await pool.query<{ id: number }>(`SELECT id FROM ${table} ORDER BY id`)).rows.map((r) => r.id);
  const prune = async (table: string, batch: number) =>
    (await pool.query<{ n: number }>(pruneBatchSql(table, 'at < $1', batch), [new Date('2026-01-02T00:00:00Z')])).rows[0].n;

  it('deletes a batch of the old rows and nothing else', async () => {
    await pool.query(`CREATE TEMP TABLE prune_plain (id int, at timestamptz)`);
    await pool.query(`INSERT INTO prune_plain SELECT i, '2026-01-01T00:00:00Z'::timestamptz + (i / 5) * INTERVAL '1 day' FROM generate_series(0, 9) i`);
    expect(await prune('prune_plain', 3)).toBe(3);
    expect(await prune('prune_plain', 3)).toBe(2);
    expect(await left('prune_plain')).toEqual([5, 6, 7, 8, 9]);
  });

  it('leaves recent rows alone in a table kept in parts, as 1.3 keeps sessions', async () => {
    await pool.query(`CREATE TEMP TABLE prune_parts (id int, at timestamptz) PARTITION BY RANGE (at)`);
    await pool.query(`CREATE TEMP TABLE prune_old PARTITION OF prune_parts FOR VALUES FROM (MINVALUE) TO ('2026-01-02T00:00:00Z')`);
    await pool.query(`CREATE TEMP TABLE prune_new PARTITION OF prune_parts FOR VALUES FROM ('2026-01-02T00:00:00Z') TO (MAXVALUE)`);
    // The same places in both parts.
    await pool.query(`INSERT INTO prune_parts SELECT i, '2026-01-01T00:00:00Z'::timestamptz + (i / 5) * INTERVAL '1 day' FROM generate_series(0, 9) i`);
    expect(await prune('prune_parts', 100)).toBe(5);
    expect(await left('prune_parts')).toEqual([5, 6, 7, 8, 9]);
  });
});
