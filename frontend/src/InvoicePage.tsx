import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "./auth";
import {
  Alert, Badge, ICON, PageHead, Spinner, errText, fmtDate, lineTotal, money, period,
  useApi, useDownloadPdf, useToast, WIRE_FIELDS, type Customer, type Invoice,
} from "./ui";

export function InvoicePage() {
  const api = useApi();
  const toast = useToast();
  const downloadPdf = useDownloadPdf();
  const navigate = useNavigate();
  const location = useLocation();
  const { contractor } = useAuth();
  const { id } = useParams();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [error, setError] = useState("");
  const [sendError, setSendError] = useState("");
  const [busy, setBusy] = useState<"" | "approve" | "send" | "delete">("");
  const [deleteError, setDeleteError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const delDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api<Invoice>(`/api/invoices/${id}`), api<Customer[]>("/api/customers").catch(() => [])])
      .then(([i, cs]) => {
        if (!live) return;
        setInv(i);
        setCustomer(cs.find((c) => c.id === i.customer_id) ?? null);
      })
      .catch((e) => live && setError(errText(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, id]);

  // The list's Send button lands here with state.send: open the confirmation once the invoice shows.
  const autoSend = (location.state as { send?: boolean } | null)?.send;
  useEffect(() => {
    if (!autoSend || inv?.status !== "approved") return;
    if (!dialog.current?.open) dialog.current?.showModal();
    navigate(location.pathname, { replace: true, state: null });
  }, [autoSend, inv, navigate, location.pathname]);

  if (error) return <><PageHead title="Invoice" crumb /><Alert kind="danger" title={error} /></>;
  if (!inv) return <><PageHead title="Invoice" crumb /><div className="card card-pad" aria-busy="true"><div className="skel" /></div></>;

  const total = inv.line_items.reduce((s, l) => s + lineTotal(l), 0);
  const email = customer?.email || "";

  async function approve() {
    setBusy("approve");
    setError("");
    try {
      const out = await api<Invoice>(`/api/invoices/${inv!.id}/approve`, { method: "POST" });
      setInv(out);
      toast(`${out.invoice_number} approved. Its PDF is ready.`);
    } catch (e) { toast(errText(e)); }
    setBusy("");
  }

  async function send() {
    setBusy("send");
    try {
      const out = await api<Invoice>(`/api/invoices/${inv!.id}/send`, { method: "POST" });
      dialog.current?.close();
      setInv(out);
      setSendError("");
      toast(`${out.invoice_number} sent to ${email}`);
    } catch (e) {
      dialog.current?.close();
      setSendError(errText(e));
    }
    setBusy("");
  }

  async function remove() {
    setBusy("delete");
    try {
      await api(`/api/invoices/${inv!.id}`, { method: "DELETE" });
      toast(`${inv!.invoice_number} deleted`);
      navigate("/invoices", { replace: true });
    } catch (e) {
      setDeleteError(errText(e));
      setBusy("");
    }
  }

  async function repeat(months: number) {
    try {
      await api("/api/recurring-schedules", { method: "POST", json: { invoice_id: inv!.id, interval_months: months } });
      setInv(await api<Invoice>(`/api/invoices/${inv!.id}`));
      toast(`A draft like ${inv!.invoice_number} will be made every ${months === 1 ? "month" : `${months} months`}`);
    } catch (e) { toast(errText(e)); }
  }

  const pdf = (
    <button className="btn" onClick={() => downloadPdf(inv.id, inv.invoice_number).catch((e) => toast(errText(e)))}>
      {ICON.down} Download PDF
    </button>
  );
  const wire = WIRE_FIELDS.filter(([k]) => inv.wire_details?.[k]);
  const editDelete = <>
    <Link className="btn" to={`/invoices/${inv.id}/edit`}>Edit</Link>
    <button className="btn ghost danger-text" onClick={() => { setDeleteError(""); delDialog.current?.showModal(); }}>Delete</button>
  </>;
  const canRepeat = !inv.recurring_schedule_id && inv.template_id && inv.billing_period_end;
  const history = [
    { label: "Draft created", when: fmtDate(inv.created_at), done: true },
    { label: "Approved", when: inv.status !== "draft" ? "PDF ready" : "Review and approve to make the PDF", done: inv.status !== "draft", now: inv.status === "draft" },
    { label: "Sent", when: inv.sent_at ? `${fmtDate(inv.sent_at)} to ${email}` : "Emailed to the customer with the PDF attached", done: !!inv.sent_at, now: inv.status === "approved" },
  ];

  return (
    <>
      <PageHead title={<>{inv.invoice_number} <Badge status={inv.status} /></>} sub={`${inv.customer_name} · ${money(total, inv.currency)}`} crumb />
      {sendError && (
        <Alert kind="danger" title="The email didn't go out"
          action={<button className="btn sm" onClick={() => dialog.current?.showModal()}>Try again</button>}>
          {sendError} The invoice stays Approved, so you can try again.
        </Alert>
      )}
      <div className="detail">
        <article className="paper" aria-label="Invoice preview">
          <div className="paper-head">
            <div><h2>Invoice</h2><div className="muted">{inv.invoice_number}</div></div>
            <dl className="meta">
              <dt>Issued</dt><dd>{fmtDate(inv.issue_date)}</dd>
              <dt>Due</dt><dd>{fmtDate(inv.due_date)}</dd>
              {inv.billing_period_start && <><dt>Period</dt><dd>{period(inv.billing_period_start, inv.billing_period_end)}</dd></>}
            </dl>
          </div>
          <div className="parties">
            <div><div className="k">From</div><strong>{contractor?.name}</strong><br />{contractor?.email}</div>
            <div><div className="k">Bill to</div><strong>{inv.customer_name}</strong>
              {customer?.address && <><br />{customer.address}</>}{email && <><br />{email}</>}</div>
          </div>
          <table>
            <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {inv.line_items.map((l, i) => (
                <tr key={i}><td>{l.description}</td><td className="num">{l.quantity}</td>
                  <td className="num">{money(l.unit_price, inv.currency)}</td><td className="num">{money(lineTotal(l), inv.currency)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="totals">
            <div><span>Subtotal</span><span>{money(total, inv.currency)}</span></div>
            <div className="grand"><span>Total due</span><span>{money(total, inv.currency)}</span></div>
          </div>
          {wire.length > 0 && (
            <section className="wire-block" aria-labelledby="wire-k">
              <div className="k" id="wire-k">Wire details</div>
              <dl className="wire">{wire.map(([k, label]) => <Fragment key={k}><dt>{label}</dt><dd>{inv.wire_details![k]}</dd></Fragment>)}</dl>
            </section>
          )}
          {inv.notes && <div className="notes">{inv.notes}</div>}
        </article>

        <aside className="card">
          <div className="side-title">Actions</div>
          <div className="side-actions">
            {inv.status === "draft" ? <>
              <button className="btn primary" onClick={approve} disabled={!!busy}>
                {busy === "approve" ? <><Spinner /> Approving…</> : <>{ICON.check} Approve</>}
              </button>
              {editDelete}
            </> : inv.status === "approved" ? <>
              <button className="btn primary" onClick={() => dialog.current?.showModal()}>{ICON.send} Send invoice</button>
              {email && <div className="hint center">To {email}</div>}
              {pdf}
              {editDelete}
            </> : <>
              {pdf}
              <div className="hint center">Sent invoices can't be edited or deleted.</div>
            </>}
          </div>
          {canRepeat ? <>
            <div className="side-title">Repeat</div>
            <div className="side-actions">
              <label className="sr" htmlFor="repeat">Repeat this invoice</label>
              <select className="input" id="repeat" value="" onChange={(e) => e.target.value && repeat(Number(e.target.value))}>
                <option value="">Make a draft like this every…</option>
                {[1, 2, 3, 6, 12].map((n) => <option key={n} value={n}>{n === 1 ? "month" : `${n} months`}</option>)}
              </select>
              <div className="hint">Each new draft waits for you to approve it.</div>
            </div>
          </> : inv.recurring_schedule_id ? <>
            <div className="side-title">Repeat</div>
            <p className="side-text"><span className="tag">↻ Recurring</span> <Link to="/recurring">Manage</Link></p>
          </> : null}
          <div className="side-title">History</div>
          <ol className="timeline">
            {history.map((t) => (
              <li key={t.label} className={t.done ? "done" : t.now ? "now" : ""}><span className="dot" aria-hidden="true" />
                <div>{t.label}<span>{t.when}</span></div></li>
            ))}
          </ol>
        </aside>
      </div>

      <dialog ref={delDialog} className="dialog" aria-labelledby="del-t" onCancel={(e) => busy === "delete" && e.preventDefault()}>
        <header><h2 id="del-t">Delete {inv.invoice_number}?</h2></header>
        <div className="content">
          The invoice{inv.status === "approved" ? " and its PDF are" : " is"} removed for good. You can't undo this.
          {inv.recurring_schedule_id ? " Its recurring schedule keeps running and won't make this billing period again." : ""}
          {deleteError && <Alert kind="danger" title={deleteError} />}
        </div>
        <footer>
          <button className="btn ghost" onClick={() => delDialog.current?.close()} disabled={busy === "delete"} autoFocus>Cancel</button>
          <button className="btn danger" onClick={remove} disabled={busy === "delete"}>
            {busy === "delete" ? <><Spinner /> Deleting…</> : "Delete invoice"}
          </button>
        </footer>
      </dialog>

      {/* Native modal: focus trap and Escape (cancel) come from the browser. */}
      <dialog ref={dialog} className="dialog" aria-labelledby="dlg-t" onCancel={(e) => busy && e.preventDefault()}>
        <header><h2 id="dlg-t">Send {inv.invoice_number}?</h2></header>
        <div className="content">
          The customer gets this email with the PDF attached. You can't unsend it.
          <div className="mail">
            <div><span className="k">To</span><strong>{email || "No email address on file"}</strong></div>
            <div><span className="k">Subject</span>Invoice {inv.invoice_number} from {contractor?.name}</div>
            <div><span className="k">Attached</span>{inv.invoice_number}.pdf · {money(total, inv.currency)}</div>
          </div>
        </div>
        <footer>
          <button className="btn ghost" onClick={() => dialog.current?.close()} disabled={busy === "send"}>Cancel</button>
          <button className="btn primary" onClick={send} disabled={busy === "send"} autoFocus>
            {busy === "send" ? <><Spinner /> Sending…</> : <>{ICON.send} Send invoice</>}
          </button>
        </footer>
      </dialog>
    </>
  );
}
