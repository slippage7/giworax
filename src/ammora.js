import {
  AMMORA_FEE_POLICY_VERSION,
  ammoraLaunchFactoryV4Abi,
  ammoraLaunchPoolV4Abi,
  AmmoraV4LaunchCurveClient,
  PreparedExactInputSwap,
  buildCreateAmmoraV4Launch,
  getAmmoraV4ConfigAtBlock,
  getAmmoraV4NextConfigId,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  giwaSepoliaAutoRoutePoolProfiles,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4MigratedReceipt,
  resolveAmmoraFinalizedHead,
  verifyAmmoraDeploymentRuntime,
  verifyAmmoraV4CoreAtBlock,
} from "@ammora-protocol/sdk";
import {
  createPublicClient,
  defineChain,
  erc20Abi,
  formatUnits,
  http,
  parseUnits,
  zeroAddress,
} from "viem";
import runtimeSnapshot from "./runtime-pins.giwa.json";

export const CHAIN_ID = 91342;
export const SDK_VERSION = "0.4.4";
export const DEPLOYMENT = giwaSepoliaAutoRouteDeployment;
export const LAUNCH = DEPLOYMENT.contracts.launch;
export const CORE = {
  configRegistry: LAUNCH.configRegistry,
  launchFactory: LAUNCH.factory,
  graduationAdapter: LAUNCH.graduationAdapter,
  feePolicy: LAUNCH.feePolicy,
};

export const chain = defineChain({
  id: DEPLOYMENT.chain.id,
  name: DEPLOYMENT.chain.name,
  nativeCurrency: DEPLOYMENT.chain.nativeCurrency,
  rpcUrls: { default: { http: [...DEPLOYMENT.chain.rpcUrls] } },
  blockExplorers: DEPLOYMENT.chain.blockExplorers,
});

export const publicClient = createPublicClient({
  chain,
  transport: http(DEPLOYMENT.chain.rpcUrls[0], { retryCount: 0 }),
});

const object = (value, label) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid reviewed runtime pin ${label}`);
  }
  return value;
};

function readRuntimePins(snapshot, target) {
  const root = object(snapshot, "root");
  const profiles = object(root.deployments, "deployments");
  const profile = object(profiles["auto-route"], "auto-route");
  if (
    root.schemaVersion !== 1 ||
    root.chainId !== String(target.chain.id) ||
    profile.slot !== target.slot ||
    profile.sourceCommit !== target.sourceCommit
  ) {
    throw new Error("Runtime pin snapshot does not match the installed SDK deployment catalog.");
  }
  const pins = {};
  for (const [address, hash] of Object.entries(object(profile.runtimeCodeHashes, "hashes"))) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      throw new Error("Malformed runtime pin in the reviewed catalog.");
    }
    pins[address.toLowerCase()] = hash;
  }
  return pins;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function verifyDeployment(client = publicClient) {
  const actualChainId = await client.getChainId();
  if (actualChainId !== CHAIN_ID) throw new Error(`RPC returned chain ${actualChainId}; expected ${CHAIN_ID}.`);
  if (DEPLOYMENT.chain.id !== CHAIN_ID || LAUNCH.protocolVersion !== 4) {
    throw new Error("The installed Ammora SDK does not expose the expected GIWA Sepolia V4 deployment.");
  }

  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  await verifyAmmoraV4CoreAtBlock(client, CORE, blockNumber);

  const feeVault = await client.readContract({
    address: LAUNCH.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: "feeVault",
    blockNumber,
  });
  const expectedFeeVault = "0x414be4a093fdfd7292dca95c4d6fdd3905ee6800";
  if (feeVault.toLowerCase() !== expectedFeeVault) {
    throw new Error("The LaunchFactory FeeVault does not match the pinned auto-route deployment.");
  }

  const pins = readRuntimePins(runtimeSnapshot, DEPLOYMENT);
  if (!pins[expectedFeeVault]) throw new Error("Pinned auto-route FeeVault runtime hash is missing.");
  const runtimeDeployment = {
    ...DEPLOYMENT,
    contracts: {
      ...DEPLOYMENT.contracts,
      launch: { ...DEPLOYMENT.contracts.launch, feeVault },
    },
  };
  const runtime = await verifyAmmoraDeploymentRuntime(client, runtimeDeployment, blockNumber, pins);
  return { blockNumber, feeVault, runtimeContracts: runtime.contracts?.length ?? null };
}

export async function loadConfigs(client = publicClient, limit = 16) {
  const verification = await verifyDeployment(client);
  const nextId = await getAmmoraV4NextConfigId(client, LAUNCH.configRegistry, verification.blockNumber);
  const total = nextId > 1n ? nextId - 1n : 0n;
  const count = Number(total > BigInt(limit) ? BigInt(limit) : total);
  const start = total > BigInt(count) ? total - BigInt(count) + 1n : 1n;
  const entries = [];
  for (let id = start; id <= total; id += 1n) {
    if (entries.length) await delay(650);
    const entry = await getAmmoraV4ConfigAtBlock(client, LAUNCH.configRegistry, id, verification.blockNumber);
    entries.push(entry);
  }
  return { ...verification, nextId, entries: entries.reverse() };
}

export async function readCurve(client, curveAddress, blockNumber) {
  const sdk = new AmmoraV4LaunchCurveClient(client, curveAddress, CORE);
  const state = await sdk.getStateAtBlock(blockNumber);
  const registeredToken = await client.readContract({
    address: LAUNCH.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: "tokenForCurve",
    args: [curveAddress],
    blockNumber,
  });
  if (
    registeredToken === zeroAddress ||
    registeredToken.toLowerCase() !== state.baseToken.toLowerCase() ||
    state.feePolicy.toLowerCase() !== LAUNCH.feePolicy.toLowerCase() ||
    state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION
  ) {
    throw new Error("This curve is not bound to the pinned GIWA V4 factory and fee policy.");
  }
  return { sdk, state };
}

export async function prepareCurveTrade({ client = publicClient, walletClient, account, curve, side, amount }) {
  if (!walletClient || !account) throw new Error("Connect a wallet before preparing a trade.");
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const block = await client.getBlock({ blockNumber });
  const { state } = await readCurve(client, curve, blockNumber);
  if (state.status !== 1) throw new Error("Only Active curves can be traded. Refresh the Graduation view.");
  const tokenIn = side === "buy" ? state.quoteToken : state.baseToken;
  const [decimals, symbol] = await Promise.all([
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "decimals", blockNumber }),
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "symbol", blockNumber }),
  ]);
  const amountIn = parseUnits(amount, Number(decimals));
  if (amountIn <= 0n) throw new Error("Enter a positive input amount.");

  const curveClient = new AmmoraV4LaunchCurveClient(client, curve, CORE);
  const baseForQuote = side === "sell";
  const { quote, fill, wouldLeaveTerminalDust } = await curveClient.inspectExactInputAtBlock(
    amountIn,
    baseForQuote,
    blockNumber,
  );
  if (fill.kind === "terminal-dust") throw new Error("This order would produce terminal dust. No approval or transaction is allowed.");
  if (wouldLeaveTerminalDust) throw new Error("This buy would leave terminal dust. Reduce the amount and refresh the quote.");
  if (fill.kind !== "full") throw new Error(`Ordinary trades must fill in full; the quote returned ${fill.kind}.`);

  const minimumAmountOut = quote.amountOut * 9950n / 10000n;
  if (minimumAmountOut <= 0n) throw new Error("The minimum output is zero; refusing to prepare the trade.");
  const transaction = {
    to: curve,
    data: (await import("viem")).encodeFunctionData({
      abi: ammoraLaunchPoolV4Abi,
      functionName: "swapExactInput",
      args: [amountIn, minimumAmountOut, baseForQuote, false, account, block.timestamp + 1200n],
    }),
  };
  const approvalRequirements = [{ token: tokenIn, spender: curve, amount: quote.amountIn }];
  const prepared = await PreparedExactInputSwap.create({
    client,
    chainId: CHAIN_ID,
    payer: account,
    quoteTtlMs: 30_000,
    createPlan: async () => ({
      transaction,
      approvalRequirements,
      quoteBlockNumber: blockNumber,
      quote: {
        model: "dbc",
        pool: curve,
        tokenIn,
        inputAsset: "erc20",
        tokenOut: side === "buy" ? state.baseToken : state.quoteToken,
        amountIn,
        fillableAmountIn: quote.amountIn,
        remainderAmountIn: quote.amountLeft,
        expectedAmountOut: quote.amountOut,
        minimumAmountOut,
        feeAmount: quote.fee,
        feeToken: null,
        priceImpactBps: null,
        recipient: account,
        details: { snapshotBlock: blockNumber, snapshotHash: block.hash, fill },
      },
    }),
  });

  const outputToken = side === "buy" ? state.baseToken : state.quoteToken;
  const [outputDecimals, outputSymbol] = await Promise.all([
    client.readContract({ address: outputToken, abi: erc20Abi, functionName: "decimals", blockNumber }),
    client.readContract({ address: outputToken, abi: erc20Abi, functionName: "symbol", blockNumber }),
  ]);
  return {
    prepared,
    state,
    inputSymbol: symbol,
    inputDecimals: Number(decimals),
    outputSymbol,
    outputDecimals: Number(outputDecimals),
    inputAmount: formatUnits(amountIn, Number(decimals)),
    expectedOutput: formatUnits(quote.amountOut, Number(outputDecimals)),
    minimumOutput: formatUnits(minimumAmountOut, Number(outputDecimals)),
    fee: formatUnits(quote.fee, Number(decimals)),
    blockNumber,
    transaction,
    approvalRequirements,
  };
}

export async function prepareLaunch({ client = publicClient, account, config, name, symbol, metadataURI }) {
  if (!account) throw new Error("Connect a wallet to prepare a token launch.");
  if (!config?.enabled) throw new Error("The selected Config is disabled.");
  if (!name.trim() || !symbol.trim() || !metadataURI.trim()) throw new Error("Name, symbol and metadata URI are required.");
  const tx = buildCreateAmmoraV4Launch({
    name: name.trim(),
    symbol: symbol.trim(),
    metadataURI: metadataURI.trim(),
    creatorMetadataURI: metadataURI.trim(),
    tokenDecimals: config.config.tokenDecimals,
  }, config.configId, config.config.poolCreationFee);
  const transaction = { to: LAUNCH.factory, ...tx };
  const simulation = await client.call({ account, ...transaction });
  const gas = await client.estimateGas({ account, ...transaction });
  const fees = await client.estimateFeesPerGas();
  const maxFeePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
  return {
    transaction,
    gas,
    maxFeePerGas,
    estimatedGasCost: gas * maxFeePerGas,
    configId: config.configId,
    configHash: config.configHash,
    poolCreationFee: config.config.poolCreationFee,
    tokenDecimals: config.config.tokenDecimals,
    simulation,
    name: name.trim(),
    symbol: symbol.trim(),
    metadataURI: metadataURI.trim(),
  };
}

export async function sendLaunch({ client = publicClient, walletClient, account, preview }) {
  const fresh = await client.getBlock({ blockTag: "latest" });
  await client.call({ account, ...preview.transaction });
  const hash = await walletClient.sendTransaction({
    account,
    to: preview.transaction.to,
    data: preview.transaction.data,
    value: preview.transaction.value ?? 0n,
    chain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1, pollingInterval: 4000 });
  if (receipt.status !== "success") throw new Error("Token creation transaction reverted.");
  const created = parseAmmoraV4LaunchCreatedReceipt(receipt, LAUNCH.factory);
  if (created.configId !== preview.configId || created.configHash.toLowerCase() !== preview.configHash.toLowerCase()) {
    throw new Error("The launch receipt does not match the Config selected in the preview.");
  }
  return { hash, receipt, created, freshBlock: fresh.number };
}

export async function prepareGraduation({ client = publicClient, account, curve }) {
  if (!account) throw new Error("Connect a wallet first.");
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const { sdk, state } = await readCurve(client, curve, blockNumber);
  if (state.status === 3) return { status: 3, state, blockNumber };
  if (state.status !== 2) {
    return { status: state.status, state, blockNumber, message: state.status === 1
      ? "The curve is still Active. It must reach ReadyToMigrate before a migration can be submitted."
      : "The curve is not in a migratable state." };
  }
  const migration = await sdk.planMigrateAtBlock(blockNumber);
  await client.call({
    account,
    to: migration.transaction.to,
    data: migration.transaction.data,
    blockNumber,
  });
  const gas = await client.estimateGas({
    account,
    to: migration.transaction.to,
    data: migration.transaction.data,
  });
  const fees = await client.estimateFeesPerGas();
  const maxFeePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
  return {
    status: 2,
    state,
    blockNumber,
    transaction: migration.transaction,
    gas,
    maxFeePerGas,
    estimatedGasCost: gas * maxFeePerGas,
  };
}

export async function sendGraduation({ client = publicClient, walletClient, account, preview, curve }) {
  if (preview.status !== 2) throw new Error("The curve is not ready for graduation.");
  const hash = await walletClient.sendTransaction({
    account,
    to: preview.transaction.to,
    data: preview.transaction.data,
    chain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1, pollingInterval: 4000 });
  if (receipt.status !== "success") throw new Error("Graduation transaction reverted.");
  const graduated = parseAmmoraV4MigratedReceipt(receipt, curve);
  return { hash, receipt, graduated };
}
