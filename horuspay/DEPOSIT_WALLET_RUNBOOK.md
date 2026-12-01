# HorusPay deposit-wallet runbook (offline address-pool preparation)

This procedure prepares public TRON addresses for the HorusPay watch-only pool. It does not deploy code, enable invoices, or move funds.

## Critical separation

- Create a new, dedicated HorusPay deposit wallet. Do not import or reuse the existing Trust Wallet company treasury recovery phrase.
- Never paste a recovery phrase, private key, keystore password, or wallet backup into ChatGPT, GitHub, Cloudflare, D1, a browser form, or a support ticket.
- Perform wallet creation and address derivation on a trusted, malware-free computer under company control. Prefer a clean, offline-capable machine.
- Keep the recovery phrase offline in company-controlled backup storage. Keep the wallet-cli local encrypted wallet file backed up securely.
- HorusPay's Worker receives only public TRON addresses and derivation metadata. It must never receive signing material.

## Official tool

Use the TypeScript wallet-cli from the official tronprotocol/wallet-cli repository. As checked on 2026-12-01, the documented npm package is @tron-walletcli/wallet-cli, and the current release shown by the official releases page is 4.15.1. Check the official release page again before installation; do not install the unrelated npm package named simply wallet-cli.

Official sources:
- Repository: https://github.com/tronprotocol/wallet-cli
- TypeScript installation: https://github.com/tronprotocol/wallet-cli/blob/develop/ts/README.md
- Create command: https://github.com/tronprotocol/wallet-cli/blob/develop/ts/docs/commands/create.md
- Derive command: https://github.com/tronprotocol/wallet-cli/blob/develop/ts/docs/commands/derive.md
- Releases: https://github.com/tronprotocol/wallet-cli/releases

The current TypeScript package documentation requires a supported, security-patched Node.js release. Check the README for the exact minimum before installing. The official release page also publishes standalone platform binaries and signatures.

## Prepare a dedicated wallet

1. Install the official package or verified official standalone binary.
2. Confirm the installed version with `wallet-cli --version`; do not proceed on an old version. In particular, 4.13.1 corrected a TRON HD derivation-path issue affecting indexes above zero.
3. Create a new wallet named `horuspay-deposit`:
   ```sh
   wallet-cli create --label horuspay-deposit
   ```
4. Set a strong unique local master password using the terminal prompt. Do not put it in a shell command, script, source file, or environment variable that may be logged.
5. Securely back up the recovery material offline using the wallet-cli's documented backup procedure. Verify the backup before relying on it. Never upload it.

## Derive a small test batch

The newly created wallet has TRON index 0. Derive subsequent accounts one at a time, initially only indexes 1 through 4:

```sh
wallet-cli derive --index 1 -o json
wallet-cli derive --index 2 -o json
wallet-cli derive --index 3 -o json
wallet-cli derive --index 4 -o json
```

The CLI prompts for the local wallet password unless using its documented password-stdin mode. Do not put the password directly in command arguments. Each JSON result should report:
- `success: true`
- `command: "derive"`
- `data.index`
- `data.addresses.tron`
- `data.derivationPath.tron`

Expected TRON paths are:
- index 0: `m/44'/195'/0'/0/0`
- index 1: `m/44'/195'/0'/0/1`
- and so on, with the final component matching the index.

Do not paste full terminal transcripts into chat. Share only the public TRON addresses, their index, and derivation path if review is needed. Do not share the local wallet file or any backup.

## Validation before D1 import

For every address:
1. Confirm it is a TRON mainnet Base58Check address (starts with `T`).
2. Independently derive or restore the same index from the dedicated wallet backup on a second clean environment and verify the address matches.
3. Confirm no duplicate address and no duplicate index/path.
4. Record a non-secret wallet identifier such as `horuspay-deposit-v1`; do not store a mnemonic fingerprint or secret-derived material unless a reviewed design explicitly requires it.
5. Do not fund the test addresses with customer money yet.

Only after successful independent recovery testing should the public address records be imported into D1. D1 rows must contain public addresses, network, token contract, derivation path/index, and a non-secret wallet key identifier only.

## Important limitation

wallet-cli is a wallet application, not an xpub-only watch wallet service. Its derived accounts share the dedicated wallet's recovery phrase. Treat the computer and its encrypted wallet file as sensitive signing infrastructure. Do not install the wallet-cli, place the recovery phrase, or store signing keys in the Cloudflare Worker.

## Next HorusPay engineering steps

- Add a reviewed local-only import tool that accepts only wallet-cli JSON outputs and rejects any secret-bearing fields.
- Validate the addresses and migration against a disposable D1 database.
- Add watch-only monitoring for every assigned deposit address with full TronGrid pagination and reconciliation.
- Implement atomic invoice/address allocation only after authentication and payment-matching tests are complete.
- Keep `POST /v1/invoices` disabled until the complete flow passes security review and receives explicit production approval.