import { useEffect, useMemo, useState } from "react";
import {
  CHAIN_ID, SDK_VERSION, DEPLOYMENT, LAUNCH, CORE, chain, publicClient,
  loadConfigs, prepareLaunch, sendLaunch, prepareCurveTrade, prepareGraduation, sendGraduation,
} from "./ammora.js";
import { custom, createWalletClient, formatEther, formatUnits, isAddress } from "viem";

const short = (value) => value ? `${value.slice(0, 6)}…${value.slice(-4)}` : "—";
const pretty = (value) => value === null || value === undefined ? "—" : typeof value === "bigint" ? value.toString() : String(value);
const errorText = (error) => error?.shortMessage || error?.message || "Unexpected error";
const explorerTx = (hash) => `https://sepolia-explorer.giwa.io/tx/${hash}`;
const explorerAddress = (address) => `https://sepolia-explorer.giwa.io/address/${address}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatBps(value) {
  if (value === undefined || value === null) return "—";
  return `${(Number(value) / 100).toFixed(2)}%`;
}

function BigIntJSON(value) {
  return JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item, 2);
}

function App() {
  const [tab, setTab] = useState("Discover");
  const [walletAddress, setWalletAddress] = useState("");
  const [walletClient, setWalletClient] = useState(null);
  const [networkStatus, setNetworkStatus] = useState("Not checked");
  const [networkError, setNetworkError] = useState("");
  const [loading, setLoading] = useState(false);
  const [configs, setConfigs] = useState([]);
  const [snapshotBlock, setSnapshotBlock] = useState(null);
  const [verification, setVerification] = useState(null);
  const [selectedConfigId, setSelectedConfigId] = useState("");
  const [status, setStatus] = useState("Connect a wallet and verify GIWA Sepolia to begin.");
  const [error, setError] = useState("");
  const [launchForm, setLaunchForm] = useState({name:"",symbol:"",metadataURI:""});
  const [launchPreview, setLaunchPreview] = useState(null);
  const [tradeForm, setTradeForm] = useState({curve:"",side:"buy",amount:"0.001"});
  const [tradePreview, setTradePreview] = useState(null);
  const [tradeStatus, setTradeStatus] = useState("");
  const [graduationCurve, setGraduationCurve] = useState("");
  const [graduationPreview, setGraduationPreview] = useState(null);
  const [recentLaunch, setRecentLaunch] = useState(null);
  const [txBusy, setTxBusy] = useState(false);

  const selectedConfig = useMemo(
    () => configs.find((entry) => entry.configId.toString() === selectedConfigId),
    [configs, selectedConfigId],
  );

  useEffect(() => {
    const saved = localStorage.getItem("giworax:lastLaunch");
    if (saved) {
      try {
        const item = JSON.parse(saved);
        setRecentLaunch(item);
        if (item.curve) {
          setTradeForm((old) => ({ ...old, curve: item.curve }));
          setGraduationCurve(item.curve);
        }
      } catch { /* Ignore stale local launch data. */ }
    }
  }, []);

  async function connectWallet() {
    setError("");
    setNetworkError("");
    if (!window.ethereum) {
      setError("No EVM wallet was detected. Install or open a compatible browser wallet.");
      return;
    }
    try {
      const client = createWalletClient({ chain, transport: custom(window.ethereum) });
      const accounts = await client.requestAddresses();
      if (!accounts?.length) throw new Error("Wallet returned no account.");
      setWalletClient(client);
      setWalletAddress(accounts[0]);
      setStatus("Wallet connected. Verify the selected GIWA deployment before preparing transactions.");
      await ensureGiwaNetwork(client, accounts[0]);
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function ensureGiwaNetwork(client = walletClient) {
    if (!client) throw new Error("Connect your wallet first.");
    const current = await client.getChainId();
    if (current !== CHAIN_ID) {
      setNetworkStatus("Requesting network switch…");
      try {
        await client.switchChain({ id: CHAIN_ID });
      } catch {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: "0x164ce",
            chainName: "GIWA Sepolia",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [DEPLOYMENT.chain.rpcUrls[0]],
            blockExplorerUrls: ["https://sepolia-explorer.giwa.io"],
          }],
        });
      }
    }
    const actual = await client.getChainId();
    if (actual !== CHAIN_ID) throw new Error(`Wallet is still on chain ${actual}; select GIWA Sepolia (91342).`);
    setNetworkStatus("GIWA Sepolia connected");
    return true;
  }

  async function refreshConfigs() {
    setError("");
    setLoading(true);
    setNetworkError("");
    try {
      const actual = await publicClient.getChainId();
      if (actual !== CHAIN_ID) throw new Error(`RPC network mismatch: ${actual}`);
      const result = await loadConfigs(publicClient, 16);
      setConfigs(result.entries);
      setSnapshotBlock(result.blockNumber.toString());
      setVerification(result);
      setStatus(`Deployment verified at block ${result.blockNumber.toString()} · ${result.entries.length} Configs loaded from the auto-route Registry.`);
      if (!selectedConfigId && result.entries.length) {
        const firstEligible = result.entries.find((entry) => entry.enabled && entry.config.migrationMode === 0);
        if (firstEligible) setSelectedConfigId(firstEligible.configId.toString());
      }
    } catch (cause) {
      setNetworkError(errorText(cause));
      setError(errorText(cause));
      setStatus("Deployment verification did not pass. Signing is disabled.");
    } finally {
      setLoading(false);
    }
  }

  async function prepareTokenLaunch(event) {
    event.preventDefault();
    setError("");
    setLaunchPreview(null);
    if (!walletAddress || !walletClient) {
      setError("Connect your wallet before preparing a token launch.");
      return;
    }
    if (!selectedConfig) {
      setError("Choose a Config from the verified auto-route Registry.");
      return;
    }
    if (selectedConfig.config.migrationMode !== 0) {
      setError("This first launch flow supports the reviewed Concentrated Graduation model only.");
      return;
    }
    setLoading(true);
    try {
      await ensureGiwaNetwork();
      const preview = await prepareLaunch({
        account: walletAddress,
        config: selectedConfig,
        ...launchForm,
      });
      setLaunchPreview(preview);
      setStatus("Token launch simulated. No transaction has been submitted.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  async function confirmTokenLaunch() {
    if (!launchPreview || !walletClient || !walletAddress) return;
    setTxBusy(true);
    setError("");
    try {
      await ensureGiwaNetwork();
      const result = await sendLaunch({
        walletClient,
        account: walletAddress,
        preview: launchPreview,
      });
      const saved = {
        token: result.created.token,
        curve: result.created.curve,
        configId: result.created.configId.toString(),
        configHash: result.created.configHash,
        txHash: result.hash,
        name: launchPreview.name,
        symbol: launchPreview.symbol,
        createdAt: new Date().toISOString(),
      };
      setRecentLaunch(saved);
      localStorage.setItem("giworax:lastLaunch", JSON.stringify(saved));
      setTradeForm((old) => ({ ...old, curve: saved.curve }));
      setGraduationCurve(saved.curve);
      setLaunchPreview(null);
      setStatus("Token and bonding curve created. Addresses were decoded from the confirmed receipt.");
      setTab("Trade");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setTxBusy(false);
    }
  }

  async function prepareTrade(event) {
    event.preventDefault();
    setError("");
    setTradeStatus("");
    setTradePreview(null);
    if (!walletAddress || !walletClient) {
      setError("Connect a wallet before preparing a trade.");
      return;
    }
    if (!isAddress(tradeForm.curve)) {
      setError("Enter a valid launch curve address.");
      return;
    }
    setLoading(true);
    try {
      await ensureGiwaNetwork();
      const preview = await prepareCurveTrade({
        walletClient,
        account: walletAddress,
        curve: tradeForm.curve,
        side: tradeForm.side,
        amount: tradeForm.amount,
      });
      setTradePreview(preview);
      setTradeStatus("Quote ready · nothing has been approved or submitted.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  async function confirmTrade() {
    if (!tradePreview || !walletClient || !walletAddress) return;
    setTxBusy(true);
    setError("");
    try {
      await ensureGiwaNetwork();
      const result = await tradePreview.prepared.execute(walletClient, {
        onStatus: (value) => setTradeStatus(`Transaction status: ${value?.status || value?.type || "processing"}`),
      });
      if (result.amountReceived === null) {
        throw new Error("Swap was submitted but receipt-block output reconciliation was unavailable. Check the transaction before retrying.");
      }
      setTradeStatus(`Swap confirmed: ${result.amountReceived.toString()} raw output units.`);
      setTradePreview(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setTxBusy(false);
    }
  }

  async function inspectGraduation(event) {
    event.preventDefault();
    setError("");
    setGraduationPreview(null);
    if (!walletAddress || !walletClient) {
      setError("Connect your wallet before inspecting graduation.");
      return;
    }
    if (!isAddress(graduationCurve)) {
      setError("Enter a valid curve address.");
      return;
    }
    setLoading(true);
    try {
      await ensureGiwaNetwork();
      const preview = await prepareGraduation({ account: walletAddress, curve: graduationCurve });
      setGraduationPreview(preview);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  async function confirmGraduation() {
    if (!graduationPreview || !walletClient || !walletAddress) return;
    setTxBusy(true);
    setError("");
    try {
      await ensureGiwaNetwork();
      const result = await sendGraduation({
        walletClient, account: walletAddress, preview: graduationPreview, curve: graduationCurve,
      });
      setGraduationPreview({
        status: 3,
        state: { ...graduationPreview.state, canonicalPool: result.graduated.canonicalPool },
        blockNumber: result.receipt.blockNumber,
      });
      setStatus("Graduation confirmed. The canonical pool address was decoded from the migration receipt.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setTxBusy(false);
    }
  }

  const hasVerifiedNetwork = Boolean(verification && snapshotBlock);
  const feeSharePreview = selectedConfig ? {
    cliffFeeBps: selectedConfig.config.cliffFeeBps,
    creatorShareOfNonProtocolBps: selectedConfig.config.creatorShareOfNonProtocolBps,
    partnerRecipient: selectedConfig.config.partnerRecipient,
    quoteToken: selectedConfig.config.quoteToken,
  } : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" onClick={(e) => { e.preventDefault(); setTab("Discover"); }}>
          <span className="brand-mark">G</span>
          <span>GIWORA<span className="brand-x">X</span></span>
        </a>
        <nav className="topnav">
          {["Discover", "Create", "Trade", "Graduation"].map((item) =>
            <button key={item} className={tab === item ? "nav-link active" : "nav-link"} onClick={() => setTab(item)}>{item}</button>
          )}
        </nav>
        <div className="top-actions">
          <span className="network-pill"><i /> GIWA Sepolia</span>
          <button className="wallet-button" onClick={walletAddress ? () => setTab("Settings") : connectWallet}>
            {walletAddress ? short(walletAddress) : "Connect wallet"}
          </button>
        </div>
      </header>

      <main className="main-wrap">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-dot" /> INDEPENDENT GIWA LAUNCHPAD</div>
            <h1>Launch early.<br/><em>Move on-chain.</em></h1>
            <p>Discover and launch tokens on GIWA with transparent curve pricing, visible fees and wallet-first execution.</p>
            <div className="hero-actions">
              <button className="button-primary" onClick={() => setTab("Create")}>Create a token <span>↗</span></button>
              <button className="button-secondary" onClick={() => setTab("Discover")}>Explore launches</button>
            </div>
          </div>
          <div className="hero-panel">
            <div className="panel-orbit orbit-one" /><div className="panel-orbit orbit-two" />
            <div className="panel-core"><span>G</span></div>
            <div className="float-chip chip-top"><b>V4</b><span>Ammora SDK</span></div>
            <div className="float-chip chip-bottom"><b>91342</b><span>GIWA Sepolia</span></div>
            <div className="panel-line line-one" /><div className="panel-line line-two" />
          </div>
          <div className="hero-stats">
            <div><span>NETWORK</span><strong>GIWA Sepolia</strong></div>
            <div><span>SDK VERSION</span><strong>v{SDK_VERSION}</strong></div>
            <div><span>OWNER FEE PREFERENCE</span><strong>1.5%</strong></div>
            <div><span>DEPLOYMENT</span><strong>{hasVerifiedNetwork ? "Verified" : "Verify required"}</strong></div>
          </div>
        </section>

        <div className="status-line">
          <span className={hasVerifiedNetwork ? "status-dot good" : "status-dot"} />
          <span>{status}</span>
          <button onClick={refreshConfigs} disabled={loading}>{loading ? "Checking…" : "Refresh network & Configs"}</button>
        </div>

        {error && <div className="alert error-alert"><b>Action blocked</b><span>{error}</span><button onClick={() => setError("")}>Dismiss</button></div>}
        {networkError && !error && <div className="alert error-alert"><b>Network verification failed</b><span>{networkError}</span></div>}

        {tab === "Discover" && (
          <section className="content-grid">
            <div className="section-heading">
              <div><div className="eyebrow">ON-CHAIN REGISTRY</div><h2>Launchpad overview</h2><p>Configs are read from the pinned Ammora V4 auto-route Registry at a reviewed block.</p></div>
              <button className="button-secondary small" onClick={refreshConfigs} disabled={loading}>{loading ? "Loading…" : "Refresh data"}</button>
            </div>
            <div className="metric-grid">
              <Metric label="Registered Configs loaded" value={configs.length || "—"} foot={snapshotBlock ? `Snapshot block ${snapshotBlock}` : "No verified snapshot yet"} />
              <Metric label="Latest Config ID" value={configs[0]?.configId?.toString() || "—"} foot="From auto-route registry" />
              <Metric label="Connected wallet" value={walletAddress ? short(walletAddress) : "Not connected"} foot={networkStatus} />
            </div>
            <div className="section-card">
              <div className="card-title-row"><div><h3>Configuration registry</h3><p>Existing immutable launch policies. Inspect fees and recipients before launching.</p></div><span className="read-tag">READ ONLY</span></div>
              {configs.length === 0 ? <Empty text="No Configs loaded yet. Press Refresh network & Configs to verify the chain and read the registry."/> :
                <div className="table-wrap"><table><thead><tr><th>Config</th><th>Status</th><th>Migration</th><th>Curve fee</th><th>Partner</th><th></th></tr></thead><tbody>
                  {configs.map((entry) => <tr key={entry.configId.toString()}>
                    <td><b>#{entry.configId.toString()}</b><small>{short(entry.configHash)}</small></td>
                    <td><span className={entry.enabled ? "tag-success" : "tag-muted"}>{entry.enabled ? "Enabled" : "Disabled"}</span></td>
                    <td>{entry.config.migrationMode === 0 ? "Concentrated" : "Compounding"}</td>
                    <td>{formatBps(entry.config.cliffFeeBps)}</td>
                    <td className="mono">{short(entry.config.partnerRecipient)}</td>
                    <td><button className="text-button" onClick={() => { setSelectedConfigId(entry.configId.toString()); setTab("Create"); }}>Select</button></td>
                  </tr>)}
                </tbody></table></div>
              }
              <div className="callout warning"><b>Template review</b><span>Config #6 is not used as a default template. Ammora's current example browser marks it blocked for new-launch guidance; enabled status alone does not establish template eligibility.</span></div>
            </div>
            {recentLaunch && <div className="section-card recent-launch">
              <div className="card-title-row"><div><h3>Last launch from this browser</h3><p>Stored locally on this device. Canonical addresses came from the receipt.</p></div><span className="read-tag">LOCAL</span></div>
              <div className="address-row"><span>Token</span><a href={explorerAddress(recentLaunch.token)} target="_blank" rel="noreferrer">{recentLaunch.token}</a></div>
              <div className="address-row"><span>Curve</span><a href={explorerAddress(recentLaunch.curve)} target="_blank" rel="noreferrer">{recentLaunch.curve}</a></div>
              <div className="address-row"><span>Transaction</span><a href={explorerTx(recentLaunch.txHash)} target="_blank" rel="noreferrer">{short(recentLaunch.txHash)}</a></div>
              <button className="button-primary small" onClick={() => {setTradeForm((old)=>({...old,curve:recentLaunch.curve}));setGraduationCurve(recentLaunch.curve);setTab("Trade");}}>Trade this token</button>
            </div>}
          </section>
        )}

        {tab === "Create" && (
          <section className="content-grid two-col">
            <div>
              <div className="section-heading"><div><div className="eyebrow">TOKEN CREATION</div><h2>Create a token</h2><p>Launch a new token and its bonding curve through the selected immutable Config.</p></div></div>
              <div className="section-card">
                <form onSubmit={prepareTokenLaunch} className="form-stack">
                  <Field label="Launch configuration" hint="Loaded from the auto-route Registry at the verified snapshot.">
                    <select value={selectedConfigId} onChange={(e)=>setSelectedConfigId(e.target.value)} required>
                      <option value="">Select Config</option>
                      {configs.filter((entry)=>entry.enabled).map((entry)=><option key={entry.configId.toString()} value={entry.configId.toString()}>#{entry.configId.toString()} · {entry.config.migrationMode===0?"Concentrated":"Compounding"} · {formatBps(entry.config.cliffFeeBps)} curve fee</option>)}
                    </select>
                  </Field>
                  <Field label="Token name"><input value={launchForm.name} onChange={(e)=>setLaunchForm({...launchForm,name:e.target.value})} placeholder="e.g. GIWORAX Token" maxLength={40} required /></Field>
                  <Field label="Ticker"><input value={launchForm.symbol} onChange={(e)=>setLaunchForm({...launchForm,symbol:e.target.value.toUpperCase()})} placeholder="e.g. GWRX" maxLength={12} required /></Field>
                  <Field label="Metadata URI" hint="Use a public HTTPS or IPFS metadata JSON URI.">
                    <input value={launchForm.metadataURI} onChange={(e)=>setLaunchForm({...launchForm,metadataURI:e.target.value})} placeholder="https://…/metadata.json or ipfs://…" required />
                  </Field>
                  <button className="button-primary full" type="submit" disabled={loading || !hasVerifiedNetwork}>Preview token creation</button>
                </form>
              </div>
              <div className="callout warning"><b>Before you launch</b><span>A Config is immutable: the selected policy controls the token's curve, fees and Graduation. This flow launches on an existing Config; it does not alter or claim ownership of that Config.</span></div>
            </div>
            <div className="side-stack">
              <div className="section-card">
                <div className="eyebrow">SELECTED POLICY</div>
                <h3>{selectedConfig ? `Config #${selectedConfig.configId.toString()}` : "No Config selected"}</h3>
                {selectedConfig ? <>
                  <DataRow label="Owner" value={short(selectedConfig.identity.owner)} />
                  <DataRow label="Partner recipient" value={short(selectedConfig.config.partnerRecipient)} />
                  <DataRow label="Quote token" value={short(selectedConfig.config.quoteToken)} />
                  <DataRow label="Curve fee" value={formatBps(selectedConfig.config.cliffFeeBps)} />
                  <DataRow label="Creator share of non-protocol fees" value={formatBps(selectedConfig.config.creatorShareOfNonProtocolBps)} />
                  <DataRow label="Pool creation fee" value={`${formatEther(selectedConfig.config.poolCreationFee)} ETH`} />
                  <DataRow label="Token decimals" value={selectedConfig.config.tokenDecimals} />
                  <DataRow label="Graduation" value={selectedConfig.config.migrationMode===0?"Concentrated":"Compounding"} />
                </> : <Empty text="Verify and load Configs to inspect an immutable policy."/>}
                <div className="fine-print">The Builder's 1.5% value is a preferred fee setting, not a field that can safely be assumed to equal the Partner's share of trade volume. The live Config fee schedule and split above are the actual on-chain policy.</div>
              </div>
              {launchPreview && <div className="section-card preview-card">
                <div className="preview-heading"><span className="preview-icon">✓</span><div><h3>Transaction preview</h3><p>Simulation passed. Nothing has been sent.</p></div></div>
                <DataRow label="Token" value={`${launchPreview.name} (${launchPreview.symbol})`} />
                <DataRow label="Config ID" value={launchPreview.configId.toString()} />
                <DataRow label="Config hash" value={short(launchPreview.configHash)} />
                <DataRow label="Pool creation fee" value={`${formatEther(launchPreview.poolCreationFee)} ETH`} />
                <DataRow label="Estimated gas" value={launchPreview.gas.toString()} />
                <DataRow label="Estimated network fee" value={`${formatEther(launchPreview.estimatedGasCost)} ETH`} />
                <div className="callout warning"><b>Explicit confirmation required</b><span>Next, your wallet will show the actual contract call. Do not approve it unless the destination and value match this preview.</span></div>
                <button className="button-primary full" onClick={confirmTokenLaunch} disabled={txBusy}>{txBusy?"Waiting for wallet…":"Confirm in wallet"}</button>
                <button className="button-quiet full" onClick={()=>setLaunchPreview(null)} disabled={txBusy}>Cancel preview</button>
              </div>}
            </div>
          </section>
        )}

        {tab === "Trade" && (
          <section className="content-grid two-col">
            <div>
              <div className="section-heading"><div><div className="eyebrow">BONDING CURVE</div><h2>Trade a launch</h2><p>Exact-input quote on the token's active V4 curve. Buys use the Config quote token (WETH on the default path).</p></div></div>
              <div className="section-card">
                <form onSubmit={prepareTrade} className="form-stack">
                  <Field label="Curve address"><input value={tradeForm.curve} onChange={(e)=>setTradeForm({...tradeForm,curve:e.target.value})} placeholder="0x…" required /></Field>
                  <div className="field">
                    <label>Trade direction</label>
                    <div className="segmented"><button type="button" className={tradeForm.side==="buy"?"selected":""} onClick={()=>setTradeForm({...tradeForm,side:"buy"})}>Buy</button><button type="button" className={tradeForm.side==="sell"?"selected":""} onClick={()=>setTradeForm({...tradeForm,side:"sell"})}>Sell</button></div>
                  </div>
                  <Field label="Exact input amount" hint="Decimals and asset are read from the curve's on-chain state.">
                    <input value={tradeForm.amount} onChange={(e)=>setTradeForm({...tradeForm,amount:e.target.value})} inputMode="decimal" placeholder="0.001" required />
                  </Field>
                  <button className="button-primary full" type="submit" disabled={loading || !hasVerifiedNetwork}>Get quote & preview</button>
                </form>
              </div>
              {tradeStatus && <div className="callout info">{tradeStatus}</div>}
            </div>
            <div className="side-stack">
              <div className="section-card preview-card">
                <div className="eyebrow">EXECUTION DETAILS</div><h3>Quote before signature</h3>
                {tradePreview ? <>
                  <DataRow label="Direction" value={tradeForm.side==="buy"?"Buy token":"Sell token"} />
                  <DataRow label="You pay" value={`${tradePreview.inputAmount} ${tradePreview.inputSymbol}`} />
                  <DataRow label="Expected output" value={`${tradePreview.expectedOutput} ${tradePreview.outputSymbol}`} />
                  <DataRow label="Minimum output (0.5% slippage)" value={`${tradePreview.minimumOutput} ${tradePreview.outputSymbol}`} />
                  <DataRow label="Curve fee" value={`${tradePreview.fee} ${tradePreview.inputSymbol}`} />
                  <DataRow label="Quote block" value={tradePreview.blockNumber.toString()} />
                  <DataRow label="Approval requirements" value={tradePreview.approvalRequirements.length.toString()} />
                  <div className="callout warning"><b>Wallet confirmation</b><span>The prepared SDK flow may request a token allowance first, then the swap. Both are separate wallet-authorized actions.</span></div>
                  <button className="button-primary full" onClick={confirmTrade} disabled={txBusy}>{txBusy?"Processing…":"Confirm trade in wallet"}</button>
                  <button className="button-quiet full" onClick={()=>setTradePreview(null)} disabled={txBusy}>Cancel quote</button>
                </> : <Empty text="Enter a curve address and amount. The app will read the curve, validate the factory binding and request an exact-input quote."/>}
              </div>
            </div>
          </section>
        )}

        {tab === "Graduation" && (
          <section className="content-grid two-col">
            <div>
              <div className="section-heading"><div><div className="eyebrow">CURVE LIFECYCLE</div><h2>Graduation</h2><p>Inspect status and migrate only when the curve is ReadyToMigrate.</p></div></div>
              <div className="section-card">
                <form className="form-stack" onSubmit={inspectGraduation}>
                  <Field label="Curve address"><input value={graduationCurve} onChange={(e)=>setGraduationCurve(e.target.value)} placeholder="0x…" required /></Field>
                  <button className="button-primary full" type="submit" disabled={loading || !hasVerifiedNetwork}>Inspect curve status</button>
                </form>
              </div>
            </div>
            <div className="section-card preview-card">
              <div className="eyebrow">GRADUATION STATE</div><h3>{graduationPreview ? ["Uninitialized","Active","Ready to migrate","Migrated"][graduationPreview.status] || "Unknown" : "No curve inspected"}</h3>
              {graduationPreview ? <>
                <DataRow label="Curve status" value={graduationPreview.status.toString()} />
                <DataRow label="Base token" value={short(graduationPreview.state.baseToken)} />
                <DataRow label="Quote token" value={short(graduationPreview.state.quoteToken)} />
                <DataRow label="Snapshot block" value={graduationPreview.blockNumber.toString()} />
                {graduationPreview.status===3 ? <><DataRow label="Canonical pool" value={graduationPreview.state.canonicalPool}/><a className="text-link" href={explorerAddress(graduationPreview.state.canonicalPool)} target="_blank" rel="noreferrer">Open pool in explorer ↗</a></> :
                  graduationPreview.status===2 ? <>
                    <DataRow label="Estimated gas" value={graduationPreview.gas?.toString() || "—"} />
                    <DataRow label="Estimated network fee" value={graduationPreview.estimatedGasCost ? `${formatEther(graduationPreview.estimatedGasCost)} ETH` : "—"} />
                    <div className="callout warning"><b>Separate migration transaction</b><span>Graduation is separate from the final curve buy. This action will call the SDK migration plan only; it will not buy more tokens.</span></div>
                    <button className="button-primary full" onClick={confirmGraduation} disabled={txBusy}>{txBusy?"Processing…":"Confirm graduation in wallet"}</button>
                  </> : <div className="callout info">{graduationPreview.message || "This curve is not ready for migration. Keep trading on the active curve and inspect again later."}</div>}
              </> : <Empty text="Paste the launch curve address to read its status and canonical pool."/>}
            </div>
          </section>
        )}

        {tab === "Settings" && (
          <section className="content-grid">
            <div className="section-heading"><div><div className="eyebrow">NETWORK & WALLET</div><h2>Settings</h2><p>Read-only deployment diagnostics and wallet details.</p></div></div>
            <div className="metric-grid">
              <Metric label="Network" value="GIWA Sepolia" foot={`Chain ID ${CHAIN_ID}`} />
              <Metric label="SDK version" value={SDK_VERSION} foot="Pinned exact dependency" />
              <Metric label="Deployment" value={hasVerifiedNetwork?"Verified":"Not verified"} foot="Auto-route V4" />
            </div>
            <div className="section-card">
              <DataRow label="Connected wallet" value={walletAddress || "Not connected"} />
              <DataRow label="Config Registry" value={LAUNCH.configRegistry} />
              <DataRow label="Launch Factory" value={LAUNCH.factory} />
              <DataRow label="Graduation Adapter" value={LAUNCH.graduationAdapter} />
              <DataRow label="Fee Policy" value={LAUNCH.feePolicy} />
              <DataRow label="Pinned source commit" value={DEPLOYMENT.sourceCommit} />
              <DataRow label="Reviewed snapshot block" value={snapshotBlock || "—"} />
              <button className="button-secondary small" onClick={connectWallet}>Connect / refresh wallet</button>
              <button className="button-secondary small" onClick={refreshConfigs} disabled={loading}>Re-verify deployment</button>
            </div>
          </section>
        )}

        <footer className="footer">
          <div className="brand footer-brand"><span className="brand-mark">G</span><span>GIWORA<span className="brand-x">X</span></span></div>
          <span>Independent project · Powered by Ammora SDK · GIWA Sepolia testnet only</span>
          <div><a href="https://docs.ammora.org/#launchpad-builder" target="_blank" rel="noreferrer">Ammora Docs</a><a href="https://github.com/slippage7/giworax" target="_blank" rel="noreferrer">GitHub</a></div>
        </footer>
      </main>
    </div>
  );
}

function Field({label,hint,children}) { return <div className="field"><label>{label}</label>{children}{hint&&<small>{hint}</small>}</div>; }
function Metric({label,value,foot}) { return <div className="metric-card"><span>{label}</span><strong>{value}</strong><small>{foot}</small></div>; }
function DataRow({label,value}) { return <div className="data-row"><span>{label}</span><b>{value ?? "—"}</b></div>; }
function Empty({text}) { return <div className="empty-state"><span className="empty-mark">◇</span><p>{text}</p></div>; }

export default App;
