import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'build-address-pool-sql.mjs');
const address0 = 'TEKbsrcsL74XyNWH6ju9zfjGDNok78dtTa';
const address1 = 'TVz38F2QmQf53g7QVATBbsZ6JkHKccJFAQ';
const result = (command, index, address, extra = {}) => ({
  success: true, command,
  data: {
    index,
    seedId: 'wlt_test_only',
    addresses: { tron: address },
    derivationPath: { tron: `m/44'/195'/0'/0/${index}` },
    ...extra
  }
});
const run = (records) => spawnSync(process.execPath, [script, '--wallet-key-id', 'test-wallet'], {
  input: records.map(x => JSON.stringify(x)).join('\n'),
  encoding: 'utf8'
});

test('generates SQL from a contiguous valid public-address batch', () => {
  const out = run([result('create', 0, address0), result('derive', 1, address1)]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /'test-wallet-00000000'/);
  assert.match(out.stdout, /'test-wallet-00000001'/);
  assert.match(out.stdout, /'TRON', 'USDT'/);
  assert.doesNotMatch(out.stdout, /wlt_test_only/);
});

test('rejects invalid Base58Check addresses', () => {
  const out = run([result('create', 0, 'T0000000000000000000000000000000000')]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /invalid TRON mainnet Base58Check/);
});

test('rejects duplicate derivation indexes', () => {
  const out = run([result('create', 0, address0), result('derive', 0, address1)]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /duplicate derivation index/);
});

test('rejects gaps in the derivation index sequence', () => {
  const out = run([result('create', 0, address0), result('derive', 2, address1)]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /indexes must be contiguous/);
});

test('rejects secret-bearing wallet-cli fields', () => {
  const out = run([result('create', 0, address0, { privateKey: 'never-store-this' })]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /secret-bearing field rejected/);
});
