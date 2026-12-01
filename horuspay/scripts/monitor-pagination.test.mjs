import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workerSource = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const workerModule = await import(
  `data:text/javascript;base64,${Buffer.from(workerSource).toString('base64')}`
);
const { recordConfirmedWalletTransfers } = workerModule;
const validAddress = 'TEKbsrcsL74XyNWH6ju9zfjGDNok78dtTa';

function fakeDatabase(initialCursor = null) {
  const state = { cursor: initialCursor, writes: 0 };
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async first() {
          return { pagination_fingerprint: state.cursor };
        },
        async run() {
          if (sql.includes('INSERT INTO chain_sync_state')) {
            state.cursor = this.values[2] ?? null;
            state.writes++;
          }
          return { success: true };
        }
      };
      return statement;
    },
    async batch(statements) {
      const sync = statements.at(-1);
      assert.match(sync.sql, /pagination_fingerprint/);
      state.cursor = sync.values[2] ?? null;
      state.writes++;
      return statements.map(() => ({ success: true }));
    }
  };
  return { db, state };
}

function monitorEnv(db) {
  return {
    HORUSPAY_DB: db,
    TRONGRID_API_KEY: 'test-only-key',
    HORUSPAY_TRON_RECEIVE_ADDRESS: validAddress
  };
}

test('processes at most five pages and persists the next cursor', async () => {
  const originalFetch = globalThis.fetch;
  const { db, state } = fakeDatabase();
  const requests = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(input));
    const page = requests.length;
    return new Response(JSON.stringify({
      data: [],
      meta: { fingerprint: `cursor-${page}` }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await recordConfirmedWalletTransfers(monitorEnv(db));
    assert.equal(result.pagesFetched, 5);
    assert.equal(result.morePagesAvailable, true);
    assert.equal(result.resumedFromCursor, false);
    assert.equal(requests.length, 5);
    assert.equal(requests[1].searchParams.get('fingerprint'), 'cursor-1');
    assert.equal(state.cursor, 'cursor-5');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resumes from the saved cursor and clears it when pagination completes', async () => {
  const originalFetch = globalThis.fetch;
  const { db, state } = fakeDatabase('cursor-5');
  let requestedUrl;
  globalThis.fetch = async (input) => {
    requestedUrl = new URL(input);
    return new Response(JSON.stringify({ data: [], meta: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const result = await recordConfirmedWalletTransfers(monitorEnv(db));
    assert.equal(result.resumedFromCursor, true);
    assert.equal(result.pagesFetched, 1);
    assert.equal(result.morePagesAvailable, false);
    assert.equal(requestedUrl.searchParams.get('fingerprint'), 'cursor-5');
    assert.equal(state.cursor, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('stops when TronGrid repeats a pagination cursor', async () => {
  const originalFetch = globalThis.fetch;
  const { db, state } = fakeDatabase();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({
      data: [],
      meta: { fingerprint: 'repeated-cursor' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    await assert.rejects(
      recordConfirmedWalletTransfers(monitorEnv(db)),
      /TRONGRID_PAGINATION_CURSOR_REPEATED/
    );
    assert.equal(calls, 2);
    assert.equal(state.cursor, 'repeated-cursor');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
