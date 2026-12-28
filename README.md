# GIWORAX

GIWORAX is an independent GIWA Sepolia launchpad built with the exact
`@ammora-protocol/sdk@0.4.4` dependency.

## Network and deployment

- Network: GIWA Sepolia
- Chain ID: `91342`
- SDK: `0.4.4` (exact version, not a range)
- Deployment generation: Ammora V4 `auto-route`
- Quote asset for curve trading: the quote token read from the selected on-chain Config (auto-route curve buys use ERC-20/WETH, not a native-value shortcut).

The app reads the SDK's pinned deployment catalog and the reviewed runtime-pin snapshot in
`src/runtime-pins.giwa.json`. It checks the chain ID, selected deployment, FeeVault,
V4 core and reviewed runtime hashes before enabling launch operations. It never falls
back to the legacy generation.

## Local setup

Requirements: Node.js 24.

```bash
npm install
npm run dev
```

For a production bundle:

```bash
npm run build
npm run preview
```

## Testnet walkthrough

1. Open GIWORAX and connect a wallet with GIWA Sepolia selected.
2. The app switches the wallet to chain ID 91342 after your approval if needed.
3. Run **Refresh network & Configs**. The app verifies the SDK deployment and reads
   Configs at a reviewed confirmation-depth block.
4. Inspect the immutable Config before selecting it. Config #6 is deliberately not
   offered as a default template: Ammora's current example browser marks that affected
   Config as blocked for new-launch guidance. Enabled status alone is not proof that a
   template is safe for a new launch.
5. Under **Create token**, select an enabled Config from the auto-route Registry,
   enter token name, symbol and metadata URI, and request a transaction preview.
   The app simulates the call, shows the Config, creation value and estimated gas.
   Only **Confirm in wallet** sends the transaction.
6. Under **Trade**, paste the curve address returned by the successful launch receipt.
   Select Buy or Sell, enter an exact input amount and request a quote. The app rejects
   inactive curves, partial ordinary fills and terminal-dust conditions. It displays
   expected output, minimum output, fee and quote block before you confirm. The SDK's
   prepared swap lifecycle handles exact token approval requirements.
7. Under **Graduation**, inspect the same curve. Migration is offered only when the
   curve reports `ReadyToMigrate` (status 2). A migrated curve (status 3) displays its
   canonical pool. The final curve fill and migration are separate transactions.

## Safety and fee notes

- Every write starts as an unsigned preview. A user must explicitly press the
  confirmation control to request a wallet signature.
- A quote is a block-specific snapshot, not an execution-price guarantee. Execution
  simulation, minimum output and refreshed state remain mandatory.
- The Builder's 1.5% preference is stored as a requested preference in the interface.
  It is not blindly translated into a Config split. The immutable Config defines
  `cliffFeeBps`, Creator/Partner allocation and protocol fee behavior. The app shows
  those actual on-chain values; the Partner share of a collected fee is not the same
  thing as a percentage of trade notional.
- Creating a new Config requires a separately qualified template and explicit recipient
  and fee policy review. The current app does not silently clone Config #6 or modify
  any existing Config.
- Mainnet is not supported by this testnet build. Never use a real-funds wallet.
- Never add private keys, seed phrases or `.env` secrets to this repository.

## Current scope

This app implements wallet connection, verified V4 Config discovery, token creation,
bonding-curve buy/sell previews and execution, and a ReadyToMigrate / canonical-pool
graduation view. It is testnet-only.
