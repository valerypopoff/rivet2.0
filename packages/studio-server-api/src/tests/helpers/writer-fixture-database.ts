import assert from 'node:assert/strict';

type Client = { query(sql: string): Promise<unknown> };
export type WriterDatabaseReceipt = { outcome: 'not-started' | 'unknown' | 'acknowledged' | 'rejected' | 'removed' };

// This is local fixture bookkeeping, not a resumable database operation. A lost
// reply fails the attempt; the enclosing owned container is the cleanup fallback.
export async function createWriterFixtureDatabase(client: Client, receipt: WriterDatabaseReceipt) {
  assert.equal(receipt.outcome, 'not-started', 'Fixture database creation cannot be repeated');
  receipt.outcome = 'unknown';
  try {
    await client.query('CREATE DATABASE rivet_writer');
    receipt.outcome = 'acknowledged';
  } catch (error) {
    const failure = error as { severity?: string; code?: string };
    if (failure?.severity === 'ERROR' && ['42501', '42P04'].includes(failure.code ?? '')) receipt.outcome = 'rejected';
    throw error;
  }
}

export async function dropWriterFixtureDatabase(client: Client, receipt: WriterDatabaseReceipt) {
  if (receipt.outcome !== 'acknowledged') return;
  // No retry follows a lost DROP reply either; container cleanup remains owned.
  receipt.outcome = 'unknown';
  await client.query('DROP DATABASE rivet_writer');
  receipt.outcome = 'removed';
}
