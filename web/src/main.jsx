import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";

const css = `
:root{font-family:Inter,Segoe UI,Arial,sans-serif;color:#172033;background:#eef3f8}
*{box-sizing:border-box}body{margin:0}.app{min-height:100vh}
.sidebar{position:sticky;top:0;z-index:100;height:72px;background:linear-gradient(90deg,#142c4c,#0d2038);color:#fff;padding:12px 22px;display:flex;align-items:center;gap:8px;box-shadow:0 6px 18px rgba(13,32,56,.16)}
.logo{display:flex;align-items:center;gap:10px;font-size:20px;font-weight:800;margin-right:20px}.logo-mark{width:36px;height:36px;border-radius:10px;background:#43c4a0;display:grid;place-items:center}
.side-label{color:#8fa7c3;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:1.2px;margin:0 8px}
.nav-item{display:flex;align-items:center;gap:7px;padding:10px 12px;margin:0;border-radius:9px;color:#c2d0e1;font-size:13px}.nav-item.active{background:rgba(255,255,255,.11);color:#fff}
.main{padding:28px 36px 44px;overflow:visible}.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:24px}
.top h1{margin:0;font-size:27px}.subtitle{margin-top:5px;color:#718096;font-size:13px}.status{display:flex;align-items:center;gap:8px;border:1px solid #d6e2ef;background:#fff;padding:9px 12px;border-radius:999px;font-size:13px;font-weight:700}
.dot{width:8px;height:8px;border-radius:50%;background:#1fa875;box-shadow:0 0 0 4px #daf4e8}.dot.off{background:#c45b5b;box-shadow:0 0 0 4px #f7dddd}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:16px}.metric{background:#fff;border:1px solid #dde6f0;border-radius:14px;padding:17px 18px;box-shadow:0 7px 22px rgba(39,64,96,.06)}
.metric,.panel{scroll-margin-top:88px}
.metric-top{display:flex;justify-content:space-between;color:#718096;font-size:12px;font-weight:800;text-transform:uppercase}.metric strong{display:block;margin:9px 0 5px;font-size:26px;letter-spacing:-.5px}.metric small{color:#8a98aa}
.accent-green{border-top:3px solid #43b98f}.accent-blue{border-top:3px solid #4b7de4}.accent-orange{border-top:3px solid #dda64d}.accent-red{border-top:3px solid #d66b72}
.grid{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(280px,.7fr);gap:16px}.panel{background:#fff;border:1px solid #dde6f0;border-radius:14px;box-shadow:0 7px 22px rgba(39,64,96,.06)}
.panel-head{min-height:66px;padding:15px 18px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #edf1f6}.panel h2{font-size:15px;margin:0}.panel-caption{font-size:12px;color:#8795a8;margin-top:4px}
.store-day-head{position:sticky;top:72px;z-index:10;background:#fff;border-radius:14px 14px 0 0}
button{border:0;border-radius:8px;padding:9px 12px;background:#205bba;color:#fff;font-weight:750;cursor:pointer}button.secondary{background:#edf3fb;color:#205bba}button:disabled{opacity:.55}
.table-wrap{overflow-x:auto}.store-day-scroll{max-height:430px;overflow:auto}.store-day-scroll th{position:sticky;top:0;z-index:2;background:#fff}
table{width:100%;border-collapse:collapse}th{height:44px;text-align:left;color:#7a8798;font-size:11px;text-transform:uppercase;letter-spacing:.5px;padding:0 16px;border-bottom:1px solid #edf1f6}td{height:58px;padding:0 16px;border-bottom:1px solid #f0f3f7;font-size:13px}
tbody tr:last-child td{border-bottom:0}tbody tr:hover{background:#fafcff}.store{font-weight:800}.money{font-variant-numeric:tabular-nums;font-weight:750}
.pill{display:inline-flex;align-items:center;gap:6px;padding:6px 9px;border-radius:999px;font-size:12px;font-weight:750}.pill.closed{background:#e1f4ec;color:#187150}.pill.open{background:#fff2d8;color:#9a6418}.empty{padding:38px 20px;text-align:center;color:#7f8da0}
.health-grid{padding:18px}.health-row{display:flex;justify-content:space-between;align-items:center;padding:13px 0;border-bottom:1px solid #edf1f6}.health-row:last-child{border:0}.health-name{font-size:13px}.health-value{font-size:13px;font-weight:800}.good{color:#19825b}.warn{color:#9a6418}.muted{color:#8390a1}
.hash-panel{padding:18px}.hash{margin-top:12px;background:#f5f7fb;border:1px solid #edf1f6;border-radius:9px;padding:12px;font-family:Consolas,monospace;font-size:11px;line-height:1.6;color:#526174;word-break:break-all}
.bar-list{padding:16px 18px}.bar-row{margin:12px 0}.bar-label{display:flex;justify-content:space-between;font-size:12px;margin-bottom:7px}.bar-track{height:8px;border-radius:999px;background:#edf2f7;overflow:hidden}.bar-fill{height:100%;border-radius:999px;background:#4b7de4}
.tooltip-anchor{position:relative;display:inline-flex;cursor:help}.tooltip-float{position:fixed;z-index:99999;width:max-content;max-width:min(280px,calc(100vw - 24px));background:#17233a;color:#fff;padding:9px 11px;border-radius:7px;font-size:11px;font-weight:600;line-height:1.4;text-transform:none;letter-spacing:normal;box-shadow:0 10px 28px rgba(20,35,60,.32);pointer-events:none}
.nav-item{border:0;width:100%;text-align:left;background:transparent;cursor:pointer}
.nav-item:hover{background:rgba(255,255,255,.07);color:#fff}.nav-item:focus-visible{outline:2px solid #43c4a0;outline-offset:2px}
.gateway-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;padding:18px}
.gateway-form{display:grid;gap:10px}.gateway-form label{display:grid;gap:5px;color:#66758a;font-size:12px;font-weight:700}
.gateway-form input{width:100%;border:1px solid #d5deea;border-radius:8px;padding:10px 11px;font:inherit;color:#172033}
.gateway-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.gateway-table{max-height:240px;overflow:auto}
@media(max-width:850px){.gateway-grid{grid-template-columns:1fr}}
.icon{font-size:15px}.date{color:#66758a}.zero{color:#a5afbb}
@media(max-width:1100px){.metrics{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:1fr}}
@media(max-width:900px){.sidebar{overflow-x:auto}.logo{margin-right:6px}.side-label{display:none}.nav-item{white-space:nowrap}.main{padding:20px 14px}.metrics{grid-template-columns:1fr 1fr}.top h1{font-size:22px}}
`;

function Tip({ text, children }) {
  const [tooltip, setTooltip] = useState(null);

  function show(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 280;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
    const above = rect.top > 90;
    setTooltip({
      left,
      top: above ? rect.top - 8 : rect.bottom + 8,
      transform: above ? "translateY(-100%)" : "none"
    });
  }

  function hide() {
    setTooltip(null);
  }

  return (
    <>
      <span
        tabIndex="0"
        className="tooltip-anchor"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        {children}
      </span>
      {tooltip && createPortal(
        <div
          role="tooltip"
          className="tooltip-float"
          style={{ left: tooltip.left, top: tooltip.top, transform: tooltip.transform }}
        >
          {text}
        </div>,
        document.body
      )}
    </>
  );
}

function moneyMinor(value) {
  const amount = Number(value || 0) / 100;
  return amount.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

function newEventId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function OfflineRegister() {
  const [gateway, setGateway] = useState(null);
  const [allowances, setAllowances] = useState([]);
  const [outbox, setOutbox] = useState([]);
  const [cardId, setCardId] = useState("");
  const [reserveAmount, setReserveAmount] = useState("");
  const [redeemAmount, setRedeemAmount] = useState("");
  const [terminalId, setTerminalId] = useState("terminal-1");
  const [eventId, setEventId] = useState(newEventId);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  async function gatewayRequest(path, options) {
    const response = await fetch(`/gateway${path}`, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }

  async function refresh() {
    const [health, allowanceRows, outboxRows] = await Promise.all([
      gatewayRequest("/health"),
      gatewayRequest("/allowances"),
      gatewayRequest("/outbox")
    ]);
    setGateway(health);
    setAllowances(allowanceRows);
    setOutbox(outboxRows);
    setError("");
  }

  useEffect(() => {
    refresh().catch((loadError) => setError(loadError.message));
  }, []);

  async function issueAllowance(event) {
    event.preventDefault();
    const assignedMinor = Math.round(Number(reserveAmount) * 100);
    if (!cardId || !Number.isSafeInteger(assignedMinor) || assignedMinor <= 0) {
      setError("Enter a card ID and a positive allowance amount.");
      return;
    }
    setWorking(true);
    setError("");
    try {
      await gatewayRequest("/allowances", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          allowanceId: newEventId(),
          cardId,
          assignedMinor,
          expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
        })
      });
      setNotice("Allowance reserved while online. The gateway can now queue local sales.");
      setReserveAmount("");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setWorking(false);
    }
  }

  async function queueRedemption(event) {
    event.preventDefault();
    const amountMinor = Math.round(Number(redeemAmount) * 100);
    if (!cardId || !terminalId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      setError("Enter a card ID, terminal ID, and positive redemption amount.");
      return;
    }
    setWorking(true);
    setError("");
    try {
      await gatewayRequest("/redemptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventId, cardId, terminalId, amountMinor })
      });
      setEventId(newEventId());
      setRedeemAmount("");
      setNotice("Saved on this store's gateway. It will sync when central service is reachable.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setWorking(false);
    }
  }

  async function syncOutbox() {
    setWorking(true);
    setError("");
    try {
      const result = await gatewayRequest("/sync", { method: "POST" });
      setNotice(`Synced ${result.synced}; rejected ${result.rejected}; still queued ${result.queued}.`);
      await refresh();
    } catch (requestError) {
      setNotice("Central service is unavailable. Saved redemptions remain queued on the gateway.");
      setError(requestError.message);
      await refresh().catch(() => {});
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="panel" id="store-gateway" style={{ marginTop: 16 }}>
      <div className="panel-head">
        <div>
          <h2>Offline store register</h2>
          <div className="panel-caption">
            Reserve a limited amount online, queue locally during an outage, then sync later.
          </div>
        </div>
        <div className="gateway-actions">
          <span className={`pill ${gateway?.ok ? "closed" : "open"}`}>
            {gateway?.ok ? `${gateway.storeId} gateway ready` : "Gateway unavailable"}
          </span>
          <button className="secondary" onClick={() => refresh().catch((e) => setError(e.message))}>
            Refresh
          </button>
        </div>
      </div>
      <div className="gateway-grid">
        <form className="gateway-form" onSubmit={issueAllowance}>
          <strong>1. Reserve offline spending</strong>
          <label>Gift card ID
            <input value={cardId} onChange={(event) => setCardId(event.target.value)} required />
          </label>
          <label>Amount to reserve ($)
            <input type="number" min="0.01" step="0.01" value={reserveAmount}
              onChange={(event) => setReserveAmount(event.target.value)} required />
          </label>
          <button disabled={working}>Reserve for five hours</button>
          <small className="muted">This step needs a connection to the central service.</small>
        </form>
        <form className="gateway-form" onSubmit={queueRedemption}>
          <strong>2. Queue a redemption at this store</strong>
          <label>Terminal ID
            <input value={terminalId} onChange={(event) => setTerminalId(event.target.value)} required />
          </label>
          <label>Amount ($)
            <input type="number" min="0.01" step="0.01" value={redeemAmount}
              onChange={(event) => setRedeemAmount(event.target.value)} required />
          </label>
          <button disabled={working}>Save redemption locally</button>
          <small className="muted">The store gateway checks the remaining allowance and writes to SQLite.</small>
        </form>
        <div>
          <div className="gateway-actions">
            <strong>Reserved allowances</strong>
            <button className="secondary" disabled={working} onClick={syncOutbox}>Sync queued events</button>
          </div>
          <div className="table-wrap gateway-table">
            <table>
              <thead><tr><th>Card</th><th>Remaining</th><th>Expires</th></tr></thead>
              <tbody>
                {allowances.map((allowance) => (
                  <tr key={allowance.allowanceId}>
                    <td>{allowance.cardId}</td>
                    <td className="money">{moneyMinor(allowance.remainingMinor)}</td>
                    <td>{new Date(allowance.expiresAt).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {allowances.length === 0 && <div className="empty">Reserve an allowance before the store goes offline.</div>}
          </div>
        </div>
        <div>
          <strong>Local outbox ({gateway?.queuedEvents || 0} waiting)</strong>
          <div className="table-wrap gateway-table">
            <table>
              <thead><tr><th>Event</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {outbox.map((item) => (
                  <tr key={item.eventId}>
                    <td>{item.eventId.slice(0, 12)}</td>
                    <td className="money">{moneyMinor(item.amountMinor)}</td>
                    <td>{item.status === "queued" ? "Waiting to sync" : item.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {outbox.length === 0 && <div className="empty">No redemptions queued.</div>}
          </div>
        </div>
      </div>
      {notice && <div className="panel-caption" role="status" style={{ padding: "0 18px 12px" }}>{notice}</div>}
      {error && <div className="panel-caption warn" role="alert" style={{ padding: "0 18px 18px" }}>{error}</div>}
    </section>
  );
}

function App() {
  const [totals, setTotals] = useState([]);
  const [summary, setSummary] = useState(null);
  const [giftCards, setGiftCards] = useState([]);
  const [loyalty, setLoyalty] = useState([]);
  const [hash, setHash] = useState("");
  const [health, setHealth] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState("Not updated yet");
  const [activeSection, setActiveSection] = useState("overview");
  const [storeTotalsExpanded, setStoreTotalsExpanded] = useState(true);

  function navigate(sectionId) {
    setActiveSection(sectionId);
    const elementId = sectionId === "gift-cards"
      ? "gift-cards-detail"
      : sectionId === "reconciliation"
        ? "reconciliation-detail"
        : sectionId === "gateway"
          ? "store-gateway"
        : sectionId;
    const target = document.getElementById(elementId);
    if (target) {
      const title = target.querySelector(".panel-head") || target;
      const top = title.getBoundingClientRect().top + window.scrollY - 72;
      window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      history.replaceState(null, "", `#${sectionId}`);
    }
  }

  async function reload() {
    setLoading(true);
    try {
      const responses = await Promise.all([
        fetch("/totals"), fetch("/health"), fetch("/dashboard"), fetch("/gift-cards"), fetch("/loyalty")
      ]);
      if (responses.some((response) => !response.ok)) {
        throw new Error("Central ledger is unavailable");
      }
      const [totalsResponse, healthResponse, dashboardResponse, giftCardsResponse, loyaltyResponse] = responses;
      setTotals(await totalsResponse.json());
      setHealth((await healthResponse.json()).ok === true);
      setSummary(await dashboardResponse.json());
      setGiftCards(await giftCardsResponse.json());
      setLoyalty(await loyaltyResponse.json());
      setLastUpdated(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    } finally {
      setLoading(false);
    }
  }

  async function loadDemoData() {
    setLoading(true);
    try {
      const response = await fetch("/demo/load", { method: "POST" });
      if (!response.ok) throw new Error("Demo data could not be loaded");
      await reload();
    } finally {
      setLoading(false);
    }
  }

  async function rebuild() {
    setLoading(true);
    try {
      const response = await fetch("/read-model/rebuild", { method: "POST" });
      const result = await response.json();
      setHash(result.sha256 || "Rebuild failed");
      await reload();
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    async function bootstrap() {
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const dashboard = await fetch("/dashboard");
          if (!dashboard.ok) throw new Error("Central ledger is unavailable");
          const summary = await dashboard.json();
          if (Number(summary.storeDays || 0) === 0) {
            const demo = await fetch("/demo/load", { method: "POST" });
            if (!demo.ok) throw new Error("Demo data could not be loaded");
          }
          await reload();
          return;
        } catch {
          if (attempt === 5) {
            setHealth(false);
            setLoading(false);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt)));
        }
      }
    }
    bootstrap();
  }, []);

  const visibleTotals = totals.filter((row) =>
    Number(row.total_minor) !== 0 ||
    Number(row.adjustment_minor) !== 0 ||
    row.closed
  );
  const maxSales = Math.max(...visibleTotals.map((row) => Number(row.total_minor || 0)), 1);

  return (
    <>
      <style>{css}</style>
      <div className="app">
        <aside className="sidebar">
          <div className="logo"><span className="logo-mark">L</span> Aptos Ledger</div>
          <div className="side-label">Workspace</div>
          <button className={`nav-item ${activeSection === "overview" ? "active" : ""}`} onClick={() => navigate("overview")}>● Overview</button>
          <button className={`nav-item ${activeSection === "store-totals" ? "active" : ""}`} onClick={() => navigate("store-totals")}>▦ Store-day totals</button>
          <button className={`nav-item ${activeSection === "gift-cards" ? "active" : ""}`} onClick={() => navigate("gift-cards")}>◇ Gift cards</button>
          <button className={`nav-item ${activeSection === "reconciliation" ? "active" : ""}`} onClick={() => navigate("reconciliation")}>↻ Reconciliation</button>
          <button className={`nav-item ${activeSection === "gateway" ? "active" : ""}`} onClick={() => navigate("gateway")}>▣ Offline register</button>
        </aside>

        <main className="main" id="overview">
          <div className="top">
            <div><h1>Ledger overview</h1><div className="subtitle">Last updated {lastUpdated}</div></div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button className="secondary" onClick={loadDemoData} disabled={loading}>{loading ? "Loading..." : "Load demo data"}</button>
              <div className="status"><span className={`dot ${health ? "" : "off"}`}></span>{health ? "System operational" : "System unavailable"}</div>
            </div>
          </div>

          <div className="metrics">
            <div className="metric accent-blue">
              <div className="metric-top"><Tip text="One completed store-day row in the ledger totals view.">Store days</Tip><span>▦</span></div>
              <strong>{summary?.storeDays?.toLocaleString() || "0"}</strong>
              <small>{summary?.closedDays || 0} closed</small>
            </div>
            <div className="metric accent-green">
              <div className="metric-top"><Tip text="Total sales recorded as whole cents across displayed store-days.">Net sales</Tip><span>$</span></div>
              <strong>{moneyMinor(summary?.netSales || 0)}</strong>
              <small>Excludes voided sales</small>
            </div>
            <div className="metric accent-orange">
              <div className="metric-top"><Tip text="Money added for late events after a business day closed.">Late adjustments</Tip><span>↻</span></div>
              <strong>{moneyMinor(summary?.adjustments || 0)}</strong>
              <small>{summary?.adjustments ? "Posted to a later day" : "No late adjustments"}</small>
            </div>
            <div className="metric accent-red" id="gift-cards">
              <div className="metric-top"><Tip text="Gift cards requiring reconciliation or overspend review.">Cards to review</Tip><span>◇</span></div>
              <strong>{summary?.flaggedGiftCards?.toLocaleString() || "0"}</strong>
              <small>{summary?.flaggedGiftCards ? "Action required" : "No cards flagged"}</small>
            </div>
          </div>

          <div className="grid">
            <section className="panel" id="store-totals">
              <div className="panel-head store-day-head">
                <div><h2>Store-day activity</h2><div className="panel-caption">
                  {visibleTotals.length.toLocaleString()} store-days · sales and late corrections
                </div></div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    className="secondary"
                    aria-expanded={storeTotalsExpanded}
                    aria-controls="store-day-table"
                    onClick={() => setStoreTotalsExpanded((expanded) => !expanded)}
                  >
                    {storeTotalsExpanded ? "Collapse rows" : "Show rows"}
                  </button>
                  <button className="secondary" onClick={reload} disabled={loading}>{loading ? "Refreshing..." : "Refresh"}</button>
                </div>
              </div>
              <div
                className="table-wrap store-day-scroll"
                id="store-day-table"
                hidden={!storeTotalsExpanded}
              >
                <table>
                  <thead>
                    <tr>
                      <th><Tip className="right" text="The grocery store that recorded the sales.">Store</Tip></th>
                      <th><Tip text="The store's local reporting day, closed at 02:00.">Business day</Tip></th>
                      <th><Tip text="Net amount of sales for this day. Calculated using cents.">Net sales</Tip></th>
                      <th><Tip text="Correction for an event that arrived after this day closed.">Adjustment</Tip></th>
                      <th><Tip text="Closed means late events cannot rewrite this day's total.">Reporting status</Tip></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTotals.map((row) => (
                      <tr key={`${row.store_id}-${row.business_date}`}>
                        <td className="store">{row.store_id}</td>
                        <td className="date">{String(row.business_date).slice(0, 10)}</td>
                        <td className="money">{moneyMinor(row.total_minor)}</td>
                        <td>{Number(row.adjustment_minor) ? <span className="money">{moneyMinor(row.adjustment_minor)}</span> : <span className="muted">—</span>}</td>
                        <td><span className={`pill ${row.closed ? "closed" : "open"}`}>{row.closed ? "Day closed" : "Recording"}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {visibleTotals.length === 0 && <div className="empty"><strong>No store activity yet</strong><br />Upload sale or return events to populate this view.</div>}
              </div>
            </section>

            <section className="panel" id="reconciliation">
              <div className="panel-head">
                <div><h2>Ledger health</h2><div className="panel-caption">A plain-language system summary</div></div>
              </div>
              <div className="health-grid">
                <div className="health-row"><span className="health-name">Event records</span><span className="health-value good">{summary?.eventCount?.toLocaleString() || "0"}</span></div>
                <div className="health-row"><Tip text="Gift cards known to the ledger, including cards that have not been used."><span className="health-name">Gift cards</span></Tip><span className="health-value">{summary?.giftCards?.toLocaleString() || "0"}</span></div>
                <div className="health-row"><Tip text="Convergent earn and burn accounts. A negative value means points are allowed to be owed."><span className="health-name">Loyalty accounts</span></Tip><span className="health-value">{summary?.loyaltyAccounts?.toLocaleString() || "0"}</span></div>
                <div className="health-row"><Tip text="Saved rebuild checkpoints, not live database backups."><span className="health-name">Saved rebuild checks</span></Tip><span className="health-value">{summary?.snapshots?.toLocaleString() || "0"}</span></div>
              </div>
              <div className="hash-panel">
                <button onClick={rebuild} disabled={loading}>{loading ? "Rebuilding..." : "Verify totals from event log"}</button>
                <div className="hash">{hash ? `Latest rebuild: ${hash}` : "Run a rebuild to get a verification fingerprint."}</div>
              </div>
            </section>
          </div>

          <section className="panel" id="gift-cards-detail" style={{ marginTop: 16 }}>
            <div className="panel-head">
              <div><h2>Gift cards</h2><div className="panel-caption">Balances and cards that need offline reconciliation review</div></div>
              <span className="pill closed">{giftCards.length ? `${giftCards.length} cards loaded` : "No cards loaded"}</span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Card</th>
                    <th>Available balance</th>
                    <th>Offline rule</th>
                    <th>Offline limit</th>
                    <th>Review status</th>
                  </tr>
                </thead>
                <tbody>
                  {giftCards.map((card) => (
                    <tr key={card.card_id}>
                      <td className="store">{card.card_id}</td>
                      <td className="money">{moneyMinor(card.balance_minor)}</td>
                      <td>{card.offline_mode}</td>
                      <td>{moneyMinor(card.per_card_limit_minor || 0)}</td>
                      <td><span className={`pill ${card.flagged ? "open" : "closed"}`}>{card.flagged ? "Review required" : "No issue"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {giftCards.length === 0 && <div className="empty"><strong>No gift cards loaded</strong><br />Use “Load demo data” to populate gift-card examples.</div>}
            </div>
          </section>

          <section className="panel" id="reconciliation-detail" style={{ marginTop: 16 }}>
            <div className="panel-head">
              <div><h2>Loyalty reconciliation</h2><div className="panel-caption">Offline earn and burn totals, merged as convergent balances</div></div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Earned points</th>
                    <th>Burned points</th>
                    <th>Current balance</th>
                    <th>Negative policy</th>
                  </tr>
                </thead>
                <tbody>
                  {loyalty.map((account) => (
                    <tr key={account.account_id}>
                      <td className="store">{account.account_id}</td>
                      <td>{Number(account.earn_minor).toLocaleString()}</td>
                      <td>{Number(account.burn_minor).toLocaleString()}</td>
                      <td className="money">{Number(account.balance_minor).toLocaleString()}</td>
                      <td><span className={`pill ${Number(account.balance_minor) < 0 ? "open" : "closed"}`}>{Number(account.balance_minor) < 0 ? "Negative balance allowed" : "No debt"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {loyalty.length === 0 && <div className="empty"><strong>No loyalty accounts loaded</strong><br />Use “Load demo data” to populate loyalty examples.</div>}
            </div>
          </section>

          <OfflineRegister />

          {visibleTotals.length > 0 && (
            <section className="panel" style={{ marginTop: 16 }}>
              <div className="panel-head"><div><h2>Sales distribution</h2><div className="panel-caption">Relative net sales for visible store-days</div></div></div>
              <div className="bar-list">
                {visibleTotals.slice(0, 8).map((row) => (
                  <div className="bar-row" key={`bar-${row.store_id}-${row.business_date}`}>
                    <div className="bar-label"><span>{row.store_id} · {String(row.business_date).slice(5, 10)}</span><strong>{moneyMinor(row.total_minor)}</strong></div>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(Number(row.total_minor) / maxSales * 100, 2)}%` }}></div></div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </main>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
