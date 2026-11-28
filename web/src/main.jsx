import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const css = `
*{box-sizing:border-box}body{margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#f4f7fb;color:#172033}
.shell{display:grid;grid-template-columns:240px 1fr;min-height:100vh}.sidebar{background:#10233f;color:white;padding:28px 20px}
.brand{font-size:22px;font-weight:800}.brand span{color:#4dc5a3}.nav{margin-top:36px}.nav div{padding:12px;border-radius:8px;margin-bottom:6px;color:#cbd6e5}
.nav .active{background:#1b3c66;color:white}.main{padding:28px 34px}.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:24px}
.top h1{font-size:26px;margin:0}.live{padding:7px 12px;border-radius:20px;background:#ddf8ed;color:#08784f;font-weight:700}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:18px}.metric,.panel{background:white;border:1px solid #dfe6ef;border-radius:12px;box-shadow:0 4px 14px rgba(31,49,79,.05)}
.metric{padding:18px}.metric label{display:block;color:#718096;font-size:13px}.metric strong{display:block;font-size:25px;margin-top:8px}
.panel{padding:18px;margin-bottom:18px}.panel-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}.panel h2{font-size:16px;margin:0}
button{border:0;border-radius:7px;padding:9px 13px;background:#1958b7;color:white;font-weight:700;cursor:pointer}button:hover{background:#104792}
table{border-collapse:collapse;width:100%;font-size:13px}th{text-align:left;color:#718096;border-bottom:1px solid #e5ebf3;padding:10px}td{border-bottom:1px solid #edf1f6;padding:10px}
.closed{color:#08784f}.open{color:#9a6700}.hash{background:#f6f8fb;border-radius:8px;padding:12px;overflow-wrap:anywhere}
@media(max-width:900px){.shell{grid-template-columns:1fr}.sidebar{display:none}.grid{grid-template-columns:repeat(2,1fr)}.main{padding:20px}}
`;

function App() {
  const [totals, setTotals] = useState([]);
  const [hash, setHash] = useState("");
  const [health, setHealth] = useState(false);
  const [loading, setLoading] = useState(false);

  async function reload() {
    setLoading(true);
    try {
      const [totalsResponse, healthResponse] = await Promise.all([
        fetch("/totals"),
        fetch("/health")
      ]);
      setTotals(await totalsResponse.json());
      setHealth((await healthResponse.json()).ok === true);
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
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); }, []);

  const gross = totals.reduce((sum, row) => sum + Number(row.total_minor || 0), 0);
  const adjustments = totals.reduce((sum, row) => sum + Number(row.adjustment_minor || 0), 0);
  const closed = totals.filter((row) => row.closed).length;

  return (
    <>
      <style>{css}</style>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">Aptos<span>Ledger</span></div>
          <nav className="nav">
            <div className="active">Operations</div>
            <div>Store totals</div>
            <div>Gift cards</div>
            <div>Reconciliation</div>
          </nav>
        </aside>
        <main className="main">
          <div className="top">
            <h1>POS ledger operations</h1>
            <div className="live">{health ? "API live" : "API unavailable"}</div>
          </div>
          <div className="grid">
            <div className="metric"><label>Store days</label><strong>{totals.length}</strong></div>
            <div className="metric"><label>Gross total</label><strong>{gross.toLocaleString()}¢</strong></div>
            <div className="metric"><label>Adjustments</label><strong>{adjustments.toLocaleString()}¢</strong></div>
            <div className="metric"><label>Closed days</label><strong>{closed}</strong></div>
          </div>
          <section className="panel">
            <div className="panel-head">
              <h2>Store-day ledger</h2>
              <button onClick={reload} disabled={loading}>{loading ? "Loading..." : "Refresh totals"}</button>
            </div>
            <table>
              <thead><tr><th>Store</th><th>Business day</th><th>Total minor units</th><th>Adjustment</th><th>Status</th></tr></thead>
              <tbody>
                {totals.map((row) => (
                  <tr key={`${row.store_id}-${row.business_date}`}>
                    <td>{row.store_id}</td>
                    <td>{String(row.business_date).slice(0, 10)}</td>
                    <td>{Number(row.total_minor).toLocaleString()}</td>
                    <td>{Number(row.adjustment_minor).toLocaleString()}</td>
                    <td className={row.closed ? "closed" : "open"}>{row.closed ? "Closed" : "Open"}</td>
                  </tr>
                ))}
                {totals.length === 0 && <tr><td colSpan="5">No totals yet. Upload a sale event batch to populate the dashboard.</td></tr>}
              </tbody>
            </table>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>Read-model rebuild check</h2>
              <button onClick={rebuild} disabled={loading}>Rebuild from ledger</button>
            </div>
            <div className="hash">{hash || "Rebuild the totals to calculate a SHA-256 checksum."}</div>
          </section>
        </main>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
