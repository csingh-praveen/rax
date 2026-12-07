import pg from 'pg';
import { config } from '../config.js';

// NUMERIC -> JS number, DATE -> 'YYYY-MM-DD' string (avoid timezone shifts)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export type Row = Record<string, any>;

export async function q<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function one<T = Row>(text: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await q<T>(text, params);
  return rows[0];
}

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/** Build an INSERT for the given columns, ignoring undefined values. */
export async function insert(table: string, data: Row, returning = '*'): Promise<Row> {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  const cols = keys.map((k) => `"${k}"`).join(', ');
  const vals = keys.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await q(`INSERT INTO ${table} (${cols}) VALUES (${vals}) RETURNING ${returning}`, keys.map((k) => prep(data[k])));
  return rows[0];
}

/** UPDATE by id with only the allowed, defined fields. */
export async function update(table: string, id: number, data: Row, allowed?: string[]): Promise<Row | undefined> {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined && (!allowed || allowed.includes(k)));
  if (!keys.length) return one(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  const sets = keys.map((k, i) => `"${k}" = $${i + 2}`).join(', ');
  return one(`UPDATE ${table} SET ${sets} WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => prep(data[k]))]);
}

function prep(v: unknown) {
  // pg sends JS arrays as Postgres arrays; plain objects (and arrays of objects) must be JSON
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (Array.isArray(v) && v.every((x) => typeof x !== 'object' || x === null)) return v;
    return JSON.stringify(v);
  }
  return v;
}
