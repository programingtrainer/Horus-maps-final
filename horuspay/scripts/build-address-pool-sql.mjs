#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const USDT_TRON_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function fail(message) {
  console.error(`address-pool import validation failed: ${message}`);
  process.exit(1);
}

function decodeBase58(value) {
  let number = 0n;
  for (const char of value) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.push(Number(number & 255n));
    number >>= 8n;
  }
  bytes.reverse();
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === '1') zeroes++;
  return Buffer.from([...Array(zeroes).fill(0), ...bytes]);
}

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

function isValidTronAddress(address) {
  if (typeof address !== 'string' || address.length !== 34 || !address.startsWith('T')) return false;
  const decoded = decodeBase58(address);
  if (!decoded || decoded.length !== 25 || decoded[0] !== 0x41) return false;
  const checksum = sha256(sha256(decoded.subarray(0, 21))).subarray(0, 4);
  return checksum.equals(decoded.subarray(21));
}

function assertNoSecretFields(value, path = 'root') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
    if (['mnemonic', 'privatekey', 'xprv', 'recoveryphrase', 'seedphrase', 'password', 'keystore', 'entropy', 'secret', 'seed'].includes(normalized)) {
      fail(`secret-bearing field rejected at ${path}.${key}`);
    }
    assertNoSecretFields(child, `${path}.${key}`);
  }
}

function quote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function main() {
  const args = process.argv.slice(2);
  const keyFlag = args.indexOf('--wallet-key-id');
  const walletKeyId = keyFlag >= 0 ? args[keyFlag + 1] : '';
  if (!walletKeyId || !/^[A-Za-z0-9_-]{1,64}$/.test(walletKeyId)) {
    fail('provide --wallet-key-id using 1-64 letters, digits, underscores, or hyphens');
  }

  const input = readFileSync(0, 'utf8').trim();
  if (!input) fail('stdin is empty; provide one wallet-cli JSON result per line');
  const rows = [];
  const seenIndexes = new Set();
  const seenAddresses = new Set();
  let seedId = null;

  for (const [lineNumber, line] of input.split(/\r?\n/).entries()) {
    let result;
    try { result = JSON.parse(line); } catch { fail(`line ${lineNumber + 1} is not valid JSON`); }
    assertNoSecretFields(result);
    if (result.success !== true || !['create', 'derive'].includes(result.command)) {
      fail(`line ${lineNumber + 1} is not a successful wallet-cli create/derive result`);
    }
    const data = result.data;
    const index = data?.index;
    const address = data?.addresses?.tron;
    const path = data?.derivationPath?.tron;
    if (!Number.isSafeInteger(index) || index < 0) fail(`line ${lineNumber + 1} has an invalid address index`);
    if (path !== `m/44'/195'/0'/0/${index}`) fail(`line ${lineNumber + 1} has an unexpected TRON derivation path`);
    if (!isValidTronAddress(address)) fail(`line ${lineNumber + 1} has an invalid TRON mainnet Base58Check address`);
    if (seenIndexes.has(index)) fail(`duplicate derivation index ${index}`);
    if (seenAddresses.has(address)) fail('duplicate TRON address');
    if (typeof data.seedId !== 'string' || !data.seedId) fail(`line ${lineNumber + 1} is missing the wallet seed identifier`);
    if (seedId !== null && seedId !== data.seedId) fail('input contains addresses from more than one HD wallet');
    seedId = data.seedId;
    seenIndexes.add(index);
    seenAddresses.add(address);
    rows.push({ index, address, path });
  }

  rows.sort((a, b) => a.index - b.index);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].index !== i) fail('indexes must be contiguous and start at 0; missing index detected');
  }

  const sql = rows.map(({ index, address, path }) => {
    const id = `${walletKeyId}-${String(index).padStart(8, '0')}`;
    return `INSERT INTO deposit_addresses (deposit_address_id, network, asset, token_contract, address, wallet_key_id, derivation_path, derivation_index, status) VALUES (${quote(id)}, 'TRON', 'USDT', ${quote(USDT_TRON_CONTRACT)}, ${quote(address)}, ${quote(walletKeyId)}, ${quote(path)}, ${index}, 'available');`;
  }).join('\n');
  process.stdout.write(`-- Generated from public wallet-cli address metadata only. Review before execution.\n${sql}\n`);
  console.error(`Validated ${rows.length} public TRON address(es). No secret material was exported.`);
}

main();
