import { useEffect, useState } from "react";
import { apiGet, apiPost, apiPatch } from "./lib/api";
import "./index.css";

export default function App() {
  const [invoiceRef, setInvoiceRef] = useState("SIGA-2026-000241");
  const [health, setHealth] = useState(null);
  const [lines, setLines] = useState(null);
  const [flags, setFlags] = useState(null);
  const [suggestions, setSuggestions] = useState(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [dash, setDash] = useState(null);

  async function loadDashboard() {
  const d = await apiGet("/dashboard/summary");
  setDash(d);
  }

  async function loadAll(ref = invoiceRef) {
    setErr("");
    setMsg("");
    const [l, f, s] = await Promise.all([
      apiGet(`/invoices/${ref}/lines`),
      apiGet(`/invoices/${ref}/flags`).catch(() => ({ invoice_ref: ref, flags: [] })), // if none yet
      apiGet(`/invoices/${ref}/suggestions`),
    ]);
    setLines(l);
    setFlags(f);
    setSuggestions(s);
  }

  useEffect(() => {
  apiGet("/health")
    .then((h) => {
      setHealth(h);
      return loadDashboard();
    })
    .catch((e) => setErr(e.message));
}, []);




  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-6xl p-6 space-y-6">
        <header className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">SIGMA Assist</h1>
            <p className="text-sm text-zinc-400">
              Invoice overlay: validate, suggest, learn aliases
            </p>
          </div>
          <div className="text-xs text-zinc-400">
            API: {health?.ok ? "OK" : "…"}
          </div>
        </header>

        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
  <div className="flex items-center justify-between">
    <div>
      <h2 className="text-lg font-semibold">Dashboard</h2>
      <p className="text-xs text-zinc-400">Store snapshot (latest 25 invoices)</p>
    </div>
    <button
      className="rounded-xl border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-800"
      onClick={async () => {
        setErr(""); setMsg("");
        try { await loadDashboard(); setMsg("Dashboard refreshed"); }
        catch (e) { setErr(e.message); }
      }}
    >
      Refresh
    </button>
  </div>

  <div className="mt-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
    {[
      ["Total", dash?.kpis?.total_invoices],
      ["In progress", dash?.kpis?.in_progress],
      ["Ready", dash?.kpis?.ready_to_finalise],
      ["Finalized", dash?.kpis?.finalized],
      ["With ERRORS", dash?.kpis?.invoices_with_errors],
      ["With WARN", dash?.kpis?.invoices_with_warnings],
    ].map(([label, value]) => (
      <div key={label} className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
        <div className="text-xs text-zinc-400">{label}</div>
        <div className="mt-1 text-xl font-semibold">{value ?? "—"}</div>
      </div>
    ))}
  </div>

  <div className="mt-4 overflow-auto rounded-xl border border-zinc-800">
    <table className="w-full text-sm">
      <thead className="bg-zinc-950/60 text-zinc-300">
        <tr>
          <th className="p-2 text-left">Invoice</th>
          <th className="p-2 text-left">Supplier</th>
          <th className="p-2 text-left">Type</th>
          <th className="p-2 text-left">Date</th>
          <th className="p-2 text-left">Status</th>
          <th className="p-2 text-left">Flags</th>
        </tr>
      </thead>
      <tbody className="text-zinc-200">
        {(dash?.recent ?? []).map((r) => (
          <tr key={r.invoice_ref} className="border-t border-zinc-800">
            <td className="p-2">
              <button
                className="underline decoration-zinc-600 hover:decoration-zinc-200"
                onClick={async () => {
                  setInvoiceRef(r.invoice_ref);
                  await loadAll(r.invoice_ref);
                }}
              >
                {r.invoice_ref}
              </button>
              <div className="text-xs text-zinc-500">{r.store_id}</div>
            </td>
            <td className="p-2">
              {r.supplier_name}
              <div className="text-xs text-zinc-500">{r.supplier_id}</div>
            </td>
            <td className="p-2">{r.invoice_type}</td>
            <td className="p-2">{String(r.invoice_date).slice(0, 10)}</td>
            <td className="p-2">{r.status}</td>
            <td className="p-2">
              <span className="text-xs">E:{r.errors} W:{r.warns}</span>
            </td>
          </tr>
        ))}
        {(!dash?.recent || dash.recent.length === 0) ? (
          <tr><td className="p-3 text-zinc-400" colSpan="6">No invoices yet.</td></tr>
        ) : null}
      </tbody>
    </table>
  </div>
</section>


        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-65">
              <label className="text-xs text-zinc-400">Invoice Ref</label>
              <input
                className="mt-1 w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-zinc-700"
                value={invoiceRef}
                onChange={(e) => setInvoiceRef(e.target.value)}
              />
            </div>

            <button
              className="rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-white"
              onClick={() => loadAll()}
            >
              Load
            </button>

            <button
              className="rounded-xl border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800"
              onClick={async () => {
                setErr(""); setMsg("");
                try {
                  const r = await apiPost(`/invoices/${invoiceRef}/validate`);
                  setMsg(`Validated: ${r.flags_created} flags created`);
                  await loadAll();
                  await loadDashboard();
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              Validate
            </button>

            <button
              className="rounded-xl border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800"
              onClick={async () => {
                setErr(""); setMsg("");
                try {
                  // if you kept the marked endpoint:
                  await apiPatch(`/invoices/${invoiceRef}/marked`, { marked: true });
                  setMsg("Marked on invoice ✅");
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              Marked on invoice
            </button>

            <button
              className="rounded-xl border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800"
              onClick={async () => {
                setErr(""); setMsg("");
                try {
                  const r = await apiPatch(`/invoices/${invoiceRef}/ready`);
                  setMsg(`Ready: ${r.status}${r.warning ? " (warnings exist)" : ""}`);
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              Ready to finalise
            </button>
          </div>

          {msg ? <p className="mt-3 text-sm text-emerald-400">{msg}</p> : null}
          {err ? <p className="mt-3 text-sm text-red-400">{err}</p> : null}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
            <h2 className="text-lg font-semibold">Lines</h2>
            <p className="text-xs text-zinc-400">From invoice_lines</p>

            <div className="mt-4 space-y-3">
              {lines?.lines?.map((l) => (
                <div key={l.line_id} className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium">
                      #{l.line_no} — {l.product_description}
                    </div>
                    <div className="text-xs text-zinc-400">line_id: {l.line_id}</div>
                  </div>
                  <div className="mt-2 text-xs text-zinc-400">
                    supplier_code: {String(l.supplier_product_code)} | internal_code: {String(l.internal_product_code)} | product_id: {String(l.product_id)}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
            <h2 className="text-lg font-semibold">Validation Flags</h2>
              <p className="text-xs text-zinc-400">
                Automated checks based on real-world invoice risks observed in SIGMA.
              </p>

              <div className="mt-2 rounded-xl border border-zinc-800 bg-zinc-950/40 p-3 text-xs text-zinc-300">
                <ul className="list-disc pl-5 space-y-1">
                  <li><strong>GP Out of Range</strong>: Often caused by pack vs unit cost confusion.</li>
                  <li><strong>Possible Case Cost</strong>: Cost likely entered per CASE while selling is per UNIT.</li>
                  <li><strong>Missing Supplier Code</strong>: Slows matching and causes duplicate products.</li>
                </ul>
              </div>


            <div className="mt-4 space-y-3">
              {(flags?.flags ?? []).length === 0 ? (
                <div className="text-sm text-zinc-400">No flags yet. Click Validate.</div>
              ) : (
                flags.flags.map((f) => (
                  <div key={f.flag_id} className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-medium">
                        {f.severity} — {f.flag_type} (line {f.line_no ?? "?"})
                      </div>
                    </div>
                    <div className="mt-2 text-sm text-zinc-300">{f.message}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
          <h2 className="text-lg font-semibold">Suggestions & Alias Hits</h2>
          <p className="text-xs text-zinc-400">Helps when supplier codes are missing</p>

          <div className="mt-4 space-y-4">
            {suggestions?.suggestions?.map((s) => (
              <div key={s.line_no} className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
                <div className="text-sm font-medium">Line {s.line_no}: {s.description}</div>

                <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <div className="text-xs text-zinc-400">Alias hits</div>
                    <ul className="mt-1 text-sm text-zinc-200 list-disc pl-5">
                      {(s.alias_hits ?? []).length === 0 ? <li className="text-zinc-500">None</li> : null}
                      {(s.alias_hits ?? []).map((a) => (
                        <li key={a.alias_text}>
                          {a.alias_text} → {a.product_name} (conf {a.confidence})
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <div className="text-xs text-zinc-400">Product suggestions</div>
                    <ul className="mt-1 text-sm text-zinc-200 list-disc pl-5">
                      {(s.product_suggestions ?? []).map((p) => (
                        <li key={p.product_id}>
                          {p.product_name} ({p.internal_product_code})
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            ))}

            {!suggestions?.suggestions?.length ? (
              <div className="text-sm text-zinc-400">No suggestion rows.</div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
