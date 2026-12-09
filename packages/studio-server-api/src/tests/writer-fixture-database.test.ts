import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createWriterFixtureDatabase,
  dropWriterFixtureDatabase,
  type WriterDatabaseReceipt,
} from './helpers/writer-fixture-database.js';

test('lost database creation reply never repeats CREATE or continues the fixture', async () => {
  const receipt: WriterDatabaseReceipt = { outcome: 'not-started' };
  const calls: string[] = [];
  let continued = false;
  const failure = Error('Query read timeout');
  let rejectReply!: (error: Error) => void;
  let serverCreated = false;
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      serverCreated = true;
      return new Promise((_, reject) => {
        rejectReply = reject;
      });
    },
  };
  const operation = (async () => {
    await createWriterFixtureDatabase(client, receipt);
    continued = true;
  })();
  assert.equal(receipt.outcome, 'unknown');
  assert.equal(serverCreated, true, 'Server-side creation may precede a lost reply');
  await assert.rejects(createWriterFixtureDatabase(client, receipt), /cannot be repeated/);
  assert.equal(calls.length, 1, 'An in-flight creation also fences another CREATE');
  const rejected = assert.rejects(operation, (error) => error === failure);
  rejectReply(failure);
  await rejected;
  assert.equal(receipt.outcome, 'unknown');
  assert.equal(continued, false);
  await assert.rejects(createWriterFixtureDatabase(client, receipt), /cannot be repeated/);
  await dropWriterFixtureDatabase(client, receipt);
  assert.deepEqual(calls, ['CREATE DATABASE rivet_writer']);
});

test('only acknowledged fixture creation is eligible for one SQL cleanup', async () => {
  const receipt: WriterDatabaseReceipt = { outcome: 'not-started' };
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
    },
  };
  await createWriterFixtureDatabase(client, receipt);
  assert.equal(receipt.outcome, 'acknowledged');
  await dropWriterFixtureDatabase(client, receipt);
  await dropWriterFixtureDatabase(client, receipt);
  assert.equal(receipt.outcome, 'removed');
  assert.deepEqual(calls, ['CREATE DATABASE rivet_writer', 'DROP DATABASE rivet_writer']);
});

test('lost SQL cleanup reply remains unknown and cannot repeat DROP', async () => {
  const receipt: WriterDatabaseReceipt = { outcome: 'acknowledged' };
  let calls = 0;
  const client = {
    query: async () => {
      calls++;
      throw Error('Query read timeout');
    },
  };
  await assert.rejects(dropWriterFixtureDatabase(client, receipt), /Query read timeout/);
  await dropWriterFixtureDatabase(client, receipt);
  assert.equal(receipt.outcome, 'unknown');
  assert.equal(calls, 1);
});

test('a PostgreSQL rejection is distinct from an unacknowledged request', async () => {
  const receipt: WriterDatabaseReceipt = { outcome: 'not-started' };
  const failure = Object.assign(Error('permission denied'), { severity: 'ERROR', code: '42501' });
  await assert.rejects(
    createWriterFixtureDatabase(
      {
        query: async () => {
          throw failure;
        },
      },
      receipt,
    ),
    (error) => error === failure,
  );
  assert.equal(receipt.outcome, 'rejected');
});

test('an explicit server completion-unknown error remains unknown', async () => {
  const receipt: WriterDatabaseReceipt = { outcome: 'not-started' };
  const failure = Object.assign(Error('statement completion unknown'), { severity: 'ERROR', code: '40003' });
  await assert.rejects(
    createWriterFixtureDatabase(
      {
        query: async () => {
          throw failure;
        },
      },
      receipt,
    ),
    (error) => error === failure,
  );
  assert.equal(receipt.outcome, 'unknown');
});
