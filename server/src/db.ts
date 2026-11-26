import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { SCHEMA } from './schema.js';

// Telegram IDs fit safely in a JS number (at most 52 significant bits).
pg.types.setTypeParser(20, Number);

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Uses a real PostgreSQL server when a URL is given, otherwise the embedded PGlite database. */
export function openDb(opts: { url?: string; dataDir?: string } = {}): Promise<Db> {
  return opts.url ? openPostgres(opts.url) : openEmbedded(opts.dataDir);
}

function withOne(base: Omit<Db, 'one'>): Db {
  return { ...base, one: async <T>(sql: string, params?: unknown[]) => (await base.query<T>(sql, params))[0] };
}

async function openPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (err) => console.error('Database connection error:', err.message));
  await pool.query(SCHEMA);
  return withOne({
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: async (s, p) => (await client.query(s, p as any[])).rows });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  });
}

async function openEmbedded(dataDir?: string): Promise<Db> {
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir);
  await lite.exec(SCHEMA);
  return withOne({
    query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params as any[])).rows,
    tx: <T>(fn: (q: Queryable) => Promise<T>) =>
      lite.transaction((t) =>
        fn({ query: async <R>(s: string, p?: unknown[]) => (await t.query<R>(s, p as any[])).rows }),
      ) as Promise<T>,
    close: () => lite.close(),
  });
}
