import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Routes, Route, Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth, RequireAuth } from "./auth";
import {
  Alert, Badge, FileIcon, ICON, PageHead, errText, fmtDate, amount, today, useApi, useDownloadPdf, useToast,
  ToastProvider, type Doc, type InvoiceListItem, type Schedule,
} from "./ui";
import { Editor, Upload } from "./Editor";
import { InvoicePage } from "./InvoicePage";
import "./app.css";

// ---------- Log in / Sign up ----------
function AuthCard({ title, error, onSubmit, children, foot }: {
  title: string; error: string; onSubmit: (fd: FormData) => void; children: ReactNode; foot: ReactNode;
}) {
  return (
    <div className="auth">
      <form className="card card-pad auth-card" onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); onSubmit(new FormData(e.currentTarget)); }}>
        <div className="brand"><span className="brand-mark" aria-hidden="true">IA</span><span>Invoice Automation</span></div>
        <h1>{title}</h1>
        {error && <Alert kind="danger" title={error} />}
        {children}
        <button className="btn primary" type="submit">{title}</button>
        <p className="muted">{foot}</p>
      </form>
    </div>
  );
}
const Field = ({ label, name, type = "text" }: { label: string; name: string; type?: string }) => (
  <div className="field">
    <label htmlFor={`a-${name}`}>{label}</label>
    <input className="input" id={`a-${name}`} name={name} type={type} required />
  </div>
);

function Signup() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  async function submit(fd: FormData) {
    setError("");
    const password = fd.get("password") as string;
    if (password !== fd.get("confirm")) return setError("Passwords do not match");
    try {
      await signup(fd.get("email") as string, fd.get("name") as string, password);
      navigate("/");
    } catch (err) { setError(errText(err)); }
  }
  return (
    <AuthCard title="Sign up" error={error} onSubmit={submit} foot={<>Already have an account? <Link to="/login">Log in</Link></>}>
      <Field label="Email" name="email" type="email" />
      <Field label="Name" name="name" />
      <Field label="Password" name="password" type="password" />
      <Field label="Confirm password" name="confirm" type="password" />
    </AuthCard>
  );
}

function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  async function submit(fd: FormData) {
    setError("");
    try {
      await login(fd.get("email") as string, fd.get("password") as string);
      navigate("/");
    } catch (err) { setError(errText(err)); }
  }
  return (
    <AuthCard title="Log in" error={error} onSubmit={submit} foot={<>No account? <Link to="/signup">Sign up</Link></>}>
      <Field label="Email" name="email" type="email" />
      <Field label="Password" name="password" type="password" />
    </AuthCard>
  );
}

// ---------- Shell ----------
function Shell() {
  const { contractor, logout } = useAuth();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  // Move focus to the page on navigation, so screen readers and Tab start from the new content.
  useEffect(() => { main.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [pathname]);
  const initials = (contractor?.name ?? "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="shell">
        <aside className="sidebar" aria-label="Main navigation">
          <div className="brand"><span className="brand-mark" aria-hidden="true">IA</span><span>Invoice Automation</span></div>
          <nav>
            <NavLink className="nav-item" to="/invoices">{ICON.invoices}Invoices</NavLink>
            <NavLink className="nav-item" to="/documents">{ICON.folder}Documents</NavLink>
            <NavLink className="nav-item" to="/recurring">{ICON.repeat}Recurring</NavLink>
          </nav>
          <div className="sidebar-foot">
            <div className="avatar" aria-hidden="true">{initials}</div>
            <div className="who"><strong>{contractor?.name}</strong><span>{contractor?.email}</span></div>
            <button className="btn ghost sm" onClick={logout}>Log out</button>
          </div>
        </aside>
        <main id="main" tabIndex={-1} ref={main}><Outlet /></main>
      </div>
    </>
  );
}

function Loading() {
  return <div className="card card-pad" aria-busy="true"><div className="skel" /><div className="skel" /><div className="skel" /></div>;
}

// ---------- Invoices ----------
const FILTERS = ["all", "draft", "approved", "sent"] as const;

function Invoices() {
  const api = useApi();
  const toast = useToast();
  const downloadPdf = useDownloadPdf();
  const [list, setList] = useState<InvoiceListItem[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    api<InvoiceListItem[]>("/api/invoices").then(setList).catch((e) => { setError(errText(e)); setList([]); });
  }, [api]);

  const actions = <>
    <Link className="btn" to="/upload">{ICON.up} Upload example</Link>
    <Link className="btn primary" to="/invoices/new">{ICON.plus} New invoice</Link>
  </>;
  if (!list) return <><PageHead title="Invoices" actions={actions} /><Loading /></>;
  if (!list.length && !error) return (
    <>
      <PageHead title="Invoices" sub="Upload an earlier invoice and we fill in the next one for you." />
      <div className="card empty">
        <div className="icon">{ICON.doc}</div>
        <h2>No invoices yet</h2>
        <p>Upload an invoice or contract you sent before. We read the customer, line items and dates, and open a filled-in invoice for you to check.</p>
        <div className="actions center">
          <Link className="btn primary" to="/upload">{ICON.up} Upload an example</Link>
          <Link className="btn" to="/invoices/new">Start from scratch</Link>
        </div>
      </div>
    </>
  );

  const by = (s: string) => list.filter((i) => i.status === s);
  const month = today().slice(0, 7);
  const sentThisMonth = list.filter((i) => i.sent_at?.startsWith(month));
  const sum = (arr: InvoiceListItem[]) => arr.length ? `${amount(arr.reduce((s, i) => s + i.total_amount, 0))} total` : "—";
  const q = query.trim().toLowerCase();
  const rows = list.filter((i) => (filter === "all" || i.status === filter) &&
    (!q || i.invoice_number.toLowerCase().includes(q) || i.customer_name.toLowerCase().includes(q)));
  const monthName = new Date().toLocaleDateString("en-GB", { month: "long" });

  return (
    <>
      <PageHead title="Invoices" actions={actions} />
      {error && <Alert kind="danger" title={error} />}
      <div className="tiles">
        {([["draft", "Drafts to review", by("draft")], ["approved", "Approved, not sent", by("approved")],
           ["sent", `Sent in ${monthName}`, sentThisMonth]] as const).map(([f, label, arr]) => (
          <button key={f} className="tile" onClick={() => setFilter(f)}>
            <div className="label">{label}</div><div className="value">{arr.length}</div><div className="sub">{sum(arr)}</div>
          </button>
        ))}
      </div>
      <div className="card">
        <div className="toolbar">
          <div className="tabs" role="tablist" aria-label="Filter by status">
            {FILTERS.map((f) => (
              <button key={f} className="tab" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
                {f === "all" ? "All" : f[0].toUpperCase() + f.slice(1)}
                <span className="count">{f === "all" ? list.length : by(f).length}</span>
              </button>
            ))}
          </div>
          <input className="search" type="search" placeholder="Search number or customer" aria-label="Search invoices"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {rows.length ? (
          <table>
            <thead><tr><th>Invoice</th><th className="hide-sm">Customer</th><th>Status</th><th className="hide-sm">Due</th><th className="num">Amount</th><th className="hide-sm"><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td><Link className="cell-main row-link" to={`/invoices/${i.id}`}>{i.invoice_number}</Link><div className="cell-sub show-sm">{i.customer_name}</div><div className="cell-sub">{fmtDate(i.issue_date)}</div></td>
                  <td className="hide-sm"><div className="cell-main">{i.customer_name}</div></td>
                  <td>
                    <Badge status={i.status} />
                    {i.recurring_schedule_id && <span className="tag">↻ Recurring</span>}
                    {i.sent_at && <div className="cell-sub">Sent {fmtDate(i.sent_at)}</div>}
                  </td>
                  <td className="hide-sm">
                    {fmtDate(i.due_date)}
                    {i.status === "approved" && i.due_date < today() && <div className="cell-sub overdue">Overdue</div>}
                  </td>
                  <td className="num cell-main">{amount(i.total_amount)}</td>
                  <td className="hide-sm"><div className="row-actions">
                    {i.status === "draft" ? <Link className="btn sm" to={`/invoices/${i.id}`}>Review</Link>
                      : i.status === "approved" ? <Link className="btn sm primary" to={`/invoices/${i.id}`} state={{ send: true }}>Send</Link>
                      : <button className="btn sm ghost" aria-label={`Download ${i.invoice_number} PDF`}
                          onClick={() => downloadPdf(i.id, i.invoice_number).catch((e) => toast(errText(e)))}>{ICON.down} PDF</button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="empty"><p>No invoices match{q ? ` “${query}”` : " this filter"}.</p></div>}
      </div>
    </>
  );
}

// ---------- Documents ----------
function Documents() {
  const api = useApi();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<Doc[]>("/api/documents").then(setDocs).catch((e) => { setError(errText(e)); setDocs([]); }); }, [api]);
  const upload = <Link className="btn primary" to="/upload">{ICON.up} Upload</Link>;
  return (
    <>
      <PageHead title="Documents" sub="Invoices and contracts you uploaded. Originals are kept." actions={upload} />
      {error && <Alert kind="danger" title={error} />}
      {!docs ? <Loading /> : <div className="card">
        {docs.length ? (
          <table>
            <thead><tr><th>Document</th><th className="hide-sm">Uploaded</th><th>Status</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {docs.map((d) => {
                const s = d.extraction_status;
                return (
                  <tr key={d.id}>
                    <td><div className="doc-name"><FileIcon name={d.filename} small /><span className="cell-main">{d.filename}</span></div></td>
                    <td className="hide-sm">{new Date(d.uploaded_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                    <td><Badge status={s === "approved" ? "approved_doc" : s ?? "unread"} /></td>
                    <td><div className="row-actions">
                      {s === "approved" ? null
                        : s === "failed" ? <Link className="btn sm" to={`/invoices/new?document=${d.id}`}>Retry reading</Link>
                        : <Link className="btn sm primary" to={`/invoices/new?document=${d.id}`}>Check invoice</Link>}
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="empty"><div className="icon">{ICON.up}</div><h2>No documents yet</h2>
            <p>Upload an invoice or contract and we fill in an invoice from it.</p>
            <Link className="btn primary" to="/upload">Upload a document</Link></div>
        )}
      </div>}
    </>
  );
}

// ---------- Recurring ----------
function Recurring() {
  const api = useApi();
  const toast = useToast();
  const [list, setList] = useState<Schedule[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<Schedule[]>("/api/recurring-schedules").then(setList).catch((e) => { setError(errText(e)); setList([]); }); }, [api]);

  async function toggle(s: Schedule, is_active: boolean) {
    setError("");
    try {
      const out = await api<Schedule>(`/api/recurring-schedules/${s.id}`, { method: "PATCH", json: { is_active } });
      setList((l) => l!.map((x) => (x.id === s.id ? out : x)));
      toast(`${s.customer_name}: ${is_active ? "resumed" : "paused"}`);
    } catch (e) { setError(errText(e)); }
  }

  return (
    <>
      <PageHead title="Recurring" sub="Each schedule makes a draft for the next billing period. Nothing is sent until you approve it." />
      {error && <Alert kind="danger" title={error} />}
      {!list ? <Loading /> : <div className="card">
        {list.length ? (
          <table>
            <thead><tr><th>Customer</th><th className="hide-sm">Template</th><th>Every</th><th>Next draft</th><th>Active</th></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td className="cell-main">{s.customer_name}</td>
                  <td className="hide-sm">{s.template_name}</td>
                  <td>{s.interval_months === 1 ? "Month" : `${s.interval_months} months`}</td>
                  <td>{s.is_active ? fmtDate(s.next_run_at) : <span className="muted">Paused</span>}</td>
                  <td><label className="switch">
                    <input type="checkbox" role="switch" checked={s.is_active} onChange={(e) => toggle(s, e.target.checked)}
                      aria-label={`Active: ${s.customer_name}, ${s.template_name}`} /><span />
                  </label></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty"><div className="icon">{ICON.repeat}</div><h2>No recurring invoices</h2>
            <p>Open an approved invoice that has a billing period and choose how often to repeat it.</p>
            <Link className="btn" to="/invoices">Go to invoices</Link></div>
        )}
      </div>}
    </>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <Routes>
        <Route path="/signup" element={<Signup />} />
        <Route path="/login" element={<Login />} />
        <Route element={<RequireAuth><Shell /></RequireAuth>}>
          <Route path="/" element={<Navigate to="/invoices" replace />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/invoices/new" element={<Editor />} />
          <Route path="/invoices/:id" element={<InvoicePage />} />
          <Route path="/invoices/:id/edit" element={<Editor />} />
          <Route path="/upload" element={<Upload />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/recurring" element={<Recurring />} />
          <Route path="*" element={<Navigate to="/invoices" replace />} />
        </Route>
      </Routes>
    </ToastProvider>
  );
}
