# GIWORAX

**An independent GIWA Sepolia launchpad built with Ammora SDK v0.4.4.**

Live: https://giworax.vercel.app/

GIWORAX keeps its own repository, deployment, browser storage and token metadata endpoints. It is a separate project from GIWORA.

## Features

- **Overview:** project dashboard, GIWA Sepolia links and launch status.
- **Configuration Registry:** read the V4 auto-route registry without connecting a wallet, load registry entries and inspect any Config by ID.
- **Configuration Studio:** derive a new immutable Config from reviewed Template #24. Set token sale allocation and WETH graduation threshold; SDK derives the curve, migration reserves, post-migration liquidity and total supply. Owner, partner, liquidity partner and leftover receiver are assigned to the connected wallet. A review hash is checked again before signing and the confirmed receipt is compared with registry storage.
- **Token Launch:** launch a token from the connected wallet's own confirmed Config. Create metadata from a form with optional logo, description, website, X and Telegram links, or paste an existing public metadata JSON URI.
- **Trade:** prepare exact-input V4 curve quotes, apply full-fill and terminal-dust checks, request exact approvals and submit swaps through the user's wallet.
- **Graduation:** inspect curve status and submit migration only when the curve is `ReadyToMigrate`. The canonical pool is decoded from the confirmed migration receipt.
- **Settings:** inspect GIWA deployment and wallet details.

## Network and SDK

- **Network:** GIWA Sepolia testnet
- **Chain ID:** 91342 (`0x164ce`)
- **Deployment generation:** Ammora V4 auto-route
- **SDK:** `@ammora-protocol/sdk@0.4.4` (exact dependency pin in `package.json`)

The SDK version pin is intentionally maintained independently from GIWORA. Feature porting must not change the SDK version.

## Token metadata storage

The **Create it for me** path stores an optional logo and metadata JSON in Vercel Blob through GIWORAX's own API routes:

- `api/upload.js` stores PNG, JPG, WEBP or GIF logos (up to 2 MB).
- `api/metadata.js` validates token information and stores a public JSON document.
- `api/_shared.js` contains request and file validation helpers.

To enable uploads, connect a Vercel Blob store to the GIWORAX Vercel project. Vercel supplies `BLOB_READ_WRITE_TOKEN` after the store is connected. Until then, choose **I have a metadata link** and provide an already-hosted public metadata JSON URI.

## Wallet and transaction safety

- All writes are signed by the connected wallet; the app never handles private keys.
- Registry reads are available without a wallet.
- The app verifies the pinned GIWA Sepolia deployment before preparing on-chain actions.
- Config creation previews the derived configuration and re-checks the template hash and review hash before signing.
- Token creation requires a confirmed Config owned by the connected wallet and checks its hash again.
- Trades use a quote snapshot, exact allowance requirements and a minimum output.
- Graduation is separate from the final curve buy and is offered only in `ReadyToMigrate` state.

Independent community-built testnet software; not an official Ammora product. Do not use with real funds.
