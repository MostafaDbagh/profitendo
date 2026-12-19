import 'dotenv/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, it, expect, vi } from 'vitest';
import { AuthService } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase, probeDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test; apply migrations first.');
const db = createDatabase(url);
const auth = new AuthService(db, readAuthSettings({
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: 'http://localhost:3000',
}));
afterAll(async () => { await db.$disconnect(); });

describe('business posting transactions', () => {
  it('waits before taking a snapshot, lets other businesses proceed, and releases the queue after rollback', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started: string[] = [];
    const business = randomUUID();
    const first = auth.postingTransaction(business, async () => {
      started.push('first');
      await gate;
      throw new Error('rollback');
    });
    const second = auth.postingTransaction(business.toUpperCase(), async () => started.push('second'));
    const third = auth.postingTransaction(business, async () => started.push('third'));
    try {
      await auth.postingTransaction(randomUUID(), async () => started.push('other'));
      expect(started).toContain('other');
      expect(started).not.toContain('second');
      expect(started).not.toContain('third');
    } finally {
      release();
      await expect(first).rejects.toThrow('rollback');
      await Promise.all([second, third]);
    }
    expect(started.slice(-2)).toEqual(['second', 'third']);
  });

  it('never executes expired or excess queued postings', async () => {
    const business = randomUUID();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let signalStarted!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const first = auth.postingTransaction(business, () => { signalStarted(); return gate; });
    // Advance only the waiter timers, after Prisma has obtained its connection.
    await started;
    const write = vi.fn(async () => undefined);
    const busy = { status: 503, code: 'TRANSACTION_BUSY' };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = Array.from({ length: 32 }, () =>
        expect(auth.postingTransaction(business, write)).rejects.toMatchObject(busy));
      await expect(auth.postingTransaction(business, write)).rejects.toMatchObject(busy);
      vi.advanceTimersByTime(2000);
      await Promise.all(pending);
    } finally {
      vi.useRealTimers();
      release();
      await first;
    }
    await auth.postingTransaction(business, write);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
describe('real PostgreSQL foundation', () => {
  it('keeps batched results in order and rolls back a batch that fails midway', async () => {
    const key = randomUUID();
    await expect(db.$transaction(async tx => {
      await tx.systemMetadata.create({ data: { key, value: 'pending' } });
      await Promise.all([
        tx.$queryRaw`SELECT 1 AS value`,
        tx.$queryRaw`SELECT 1 / 0 AS value`,
        tx.$queryRaw`SELECT 3 AS value`,
      ]);
    })).rejects.toMatchObject({
      code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '22012' } } },
    });
    expect(await db.systemMetadata.findUnique({ where: { key } })).toBeNull();
    const rows = await db.$transaction(tx => Promise.all(
      [3, 1, 2].map(value => tx.$queryRaw`SELECT ${value}::int AS value`),
    ));
    expect(rows).toEqual([[{ value: 3 }], [{ value: 1 }], [{ value: 2 }]]);
  });

  it('reads the applied migration through Prisma and HTTP readiness', async () => {
    await expect(probeDatabase(db)).resolves.toBeUndefined();
    const app = createApp({ CORS_ORIGINS: ['http://localhost:3000'] }, pino({ level: 'silent' }), () => probeDatabase(db));
    expect((await request(app).get('/api/health/ready')).status).toBe(200);
  });
  it('preserves UTC instants in SQL even when the database server uses another timezone', async () => {
    const key = `time-${randomUUID()}`, instant = new Date('2026-11-11T14:00:00.000Z');
    try {
      await db.systemMetadata.create({ data: { key, value: 'timezone-check', createdAt: instant } });
      const [row] = await db.$queryRaw<{ epoch: number }[]>`SELECT EXTRACT(EPOCH FROM created_at)::double precision AS epoch FROM system_metadata WHERE key = ${key}`;
      expect(row!.epoch * 1000).toBe(instant.getTime());
    } finally { await db.systemMetadata.deleteMany({ where: { key } }); }
  });
  it('rolls back all writes when a unique constraint fails inside a transaction', async () => {
    const key = `rollback-${randomUUID()}`;
    try {
      await expect(db.$transaction(async tx => {
        await tx.systemMetadata.create({ data: { key, value: 'first' } });
        await tx.systemMetadata.create({ data: { key, value: 'duplicate' } });
      })).rejects.toMatchObject({ code: 'P2002' });
      expect(await db.systemMetadata.findUnique({ where: { key } })).toBeNull();
    } finally { await db.systemMetadata.deleteMany({ where: { key } }); }
  });
});

it('retries adapter serialization errors raised at COMMIT without duplicating writes', async () => {
  // A deferred trigger reproduces a PostgreSQL serialization failure specifically
  // at COMMIT. Sequence increments survive rollback, so only the first attempt fails.
  const suffix = randomUUID().replaceAll('-', ''), table = `retry_${suffix}`, seq = `seq_${suffix}`, fn = `fn_${suffix}`;
  let attempts = 0;
  try {
    await db.$executeRawUnsafe(`CREATE SEQUENCE ${seq}`);
    await db.$executeRawUnsafe(`CREATE TABLE ${table} (id int PRIMARY KEY)`);
    await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('${seq}') = 1 THEN RAISE EXCEPTION 'test serialization conflict' USING ERRCODE = '40001'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER retry_commit AFTER INSERT ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    await auth.transaction(async tx => { attempts++; await tx.$executeRawUnsafe(`INSERT INTO ${table} (id) VALUES (1)`); });
    expect(attempts).toBe(2);
    expect(await db.$queryRawUnsafe(`SELECT id FROM ${table}`)).toEqual([{ id: 1 }]);
  } finally {
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${table}`);
    await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    await db.$executeRawUnsafe(`DROP SEQUENCE IF EXISTS ${seq}`);
  }
});

it('retries serialization errors raised inside a raw query without duplicating writes', async () => {
  // An immediate trigger reproduces a raw-query serialization conflict.
  // Sequence increments survive rollback, so only the first attempt fails.
  const suffix = randomUUID().replaceAll('-', ''), table = `retry_${suffix}`, seq = `seq_${suffix}`, fn = `fn_${suffix}`;
  let attempts = 0;
  try {
    await db.$executeRawUnsafe(`CREATE SEQUENCE ${seq}`);
    await db.$executeRawUnsafe(`CREATE TABLE ${table} (id int PRIMARY KEY)`);
    await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('${seq}') = 1 THEN RAISE EXCEPTION 'test serialization conflict' USING ERRCODE = '40001'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER retry_commit AFTER INSERT ON ${table} NOT DEFERRABLE FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    await auth.transaction(async tx => { attempts++; await tx.$executeRawUnsafe(`INSERT INTO ${table} (id) VALUES (1)`); });
    expect(attempts).toBe(2);
    expect(await db.$queryRawUnsafe(`SELECT id FROM ${table}`)).toEqual([{ id: 1 }]);
  } finally {
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${table}`);
    await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    await db.$executeRawUnsafe(`DROP SEQUENCE IF EXISTS ${seq}`);
  }
});
