import { PrismaClient } from './generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

// Prisma can issue several relation reads on the same transaction connection.
// Run them in order so a later "transaction aborted" cannot mask the original
// serialization error. Independent connections still execute concurrently.
class OrderedPrismaPg extends PrismaPg {
  override async connect() {
    const adapter = await super.connect();
    const start = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async isolation => {
      const tx = await start(isolation);
      let ready = Promise.resolve();
      function ordered<Args extends unknown[], T>(operation: (...args: Args) => Promise<T>) {
        return (...args: Args) => {
          const result = ready.then(() => operation(...args));
          // Keep the queue open for rollback even when a statement fails.
          ready = result.then(() => undefined, () => undefined);
          return result;
        };
      }
      tx.queryRaw = ordered(tx.queryRaw.bind(tx));
      tx.executeRaw = ordered(tx.executeRaw.bind(tx));
      tx.commit = ordered(tx.commit.bind(tx));
      tx.rollback = ordered(tx.rollback.bind(tx));
      return tx;
    };
    return adapter;
  }
}

export function createDatabase(url: string) {
  return new PrismaClient({ adapter: new OrderedPrismaPg({
    connectionString: url, options: '-c timezone=UTC', connectionTimeoutMillis: 5000, statement_timeout: 5000, max: 10,
  }) });
}
export async function probeDatabase(db: PrismaClient) {
  const metadata = await db.systemMetadata.findUnique({ where: { key: 'schema_version' } });
  if (metadata?.value !== 'paid-reconciliation-v1') throw new Error('Database migration is required');
}
