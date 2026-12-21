import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Alert, ApiError, FileIcon, ICON, PageHead, Spinner, errText, fmtDate, lineTotal, money, period, today,
  useApi, useToast, WIRE_FIELDS, type Customer, type Doc, type Invoice, type InvoiceListItem, type Template,
  type WireDetails, type WireKey,
} from "./ui";

// ---------- Upload ----------
const ACCEPTED = /\.(pdf|docx)$/i;

function ReadingScreen({ name, step }: { name: string; step: number }) {
  const steps = [`Uploading ${name}`, "Reading the document", "Filling in the invoice"];
  return (
    <>
      <PageHead title="Upload an example" crumb />
      <div className="card card-pad reading" role="status">
        <FileIcon name={name} />
        <h2>Reading {name}</h2>
        <p className="muted">This usually takes 10–20 seconds. You can leave this page; the document stays in Documents.</p>
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={s} className={i < step ? "done" : i === step ? "active" : ""}>
              <span className="dot" aria-hidden="true">{i < step ? "✓" : ""}</span>{s}
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}

export function Upload() {
  const api = useApi();
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState("");

  async function start(file: File) {
    setError("");
    if (!ACCEPTED.test(file.name)) return setError(`${file.name} is not a PDF or DOCX file.`);
    setUploading(file.name);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const doc = await api<Doc>("/api/documents/upload", { method: "POST", body: fd });
      navigate(`/invoices/new?document=${doc.id}`, { state: { doc } });
    } catch (e) {
      setError(errText(e));
      setUploading("");
    }
  }

  if (uploading) return <ReadingScreen name={uploading} step={0} />;
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) start(f); };
  return (
    <>
      <PageHead title="Upload an example" crumb sub="Upload an invoice or contract you sent before. We open a filled-in invoice for you to check and save." />
      <div className={`dropzone ${over ? "over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)} onDrop={onDrop}>
        <div className="icon">{ICON.up}</div>
        <h2>Drop a PDF or DOCX here</h2>
        <p>The original stays in Documents.</p>
        <div className="actions center">
          <label className="btn primary">Choose file
            <input type="file" accept=".pdf,.docx" className="sr" onChange={(e) => { const f = e.target.files?.[0]; if (f) start(f); }} />
          </label>
        </div>
        {error && <div className="dz-error"><Alert kind="danger" title={error}>Upload a PDF or DOCX file instead.</Alert></div>}
      </div>
      <p className="muted center">No document? <Link to="/invoices/new">Start an invoice from scratch</Link></p>
    </>
  );
}

// ---------- Editor ----------
interface Line { description: string; quantity: string; unit_price: string; missing?: string[] }
interface Form {
  customer_id: string; template_id: string; lines: Line[]; issue_date: string; due_date: string;
  ps: string; pe: string; currency: string; notes: string; wire: Wire;
}
type Wire = Record<WireKey, string>;
interface NewCustomer { name: string; email: string; address: string }
type Mode = "new" | "edit" | "upload";

const CURRENCIES = ["USD", "EUR", "GBP", "SEK"];
const NOT_FOUND = "Not found in the document";
const blankLine = (): Line => ({ description: "", quantity: "1", unit_price: "" });
const wireFrom = (w?: WireDetails | null): Wire =>
  Object.fromEntries(WIRE_FIELDS.map(([k]) => [k, w?.[k] ?? ""])) as Wire;
const hasWire = (w: Wire) => Object.values(w).some((v) => v.trim());
const blankForm = (): Form => ({
  customer_id: "", template_id: "", lines: [blankLine()], issue_date: today(), due_date: "",
  ps: "", pe: "", currency: "USD", notes: "", wire: wireFrom(),
});

// Extracted bank details come as an object with free-form keys, or as "IBAN: …, SWIFT: …" text.
// Each key goes to the first wire field whose pattern it matches; order matters.
const BANK_KEYS: [RegExp, WireKey][] = [
  [/(benef|holder|payee).*addr/, "beneficiary_address"], [/benef|holder|payee/, "beneficiary_name"],
  [/swift|bic/, "swift_bic"], [/routing|aba/, "routing_number"], [/iban|account/, "account_number"],
  [/bank.*addr|branch/, "bank_address"], [/bank/, "bank_name"], [/ref/, "payment_reference"],
];
function wireFromBank(bank: unknown, sender?: unknown): Wire {
  const w = wireFrom();
  const pairs: [string, unknown][] = typeof bank === "string"
    ? bank.split(/[\n;]|,(?=[\w ()/-]+:)/).map((p) => p.split(/:(.*)/s)).filter((p) => p.length > 1).map(([k, v]) => [k, v])
    : bank && typeof bank === "object" ? Object.entries(bank) : [];
  for (const [k, v] of pairs) {
    const key = BANK_KEYS.find(([re]) => re.test(k.toLowerCase().trim()))?.[1];
    if (key && !w[key]) w[key] = text(v);
  }
  if (!hasWire(w)) return w;
  // The sender is the one being paid, so it is the beneficiary unless the bank details name one.
  const s = (sender && typeof sender === "object" ? sender : {}) as Record<string, unknown>;
  w.beneficiary_name ||= text(s.name);
  w.beneficiary_address ||= text(s.address);
  return w;
}
const LABEL: Record<string, string> = {
  customer: "Customer", issue_date: "Issue date", due_date: "Due date", billing_period_start: "Billing period start",
  billing_period_end: "Billing period end", currency: "Currency", notes: "Notes", lines: "Line items",
};
const LINE_LABEL: Record<string, string> = { description: "Description", quantity: "Quantity", unit_price: "Unit price" };
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Reads an extracted value as text; "" when missing or the wrong shape.
function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}
function isoDate(v: unknown): string {
  const s = text(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) ? s : "";
}
function num(v: unknown): string {
  const s = text(v).replace(/,/g, "");
  return s !== "" && Number.isFinite(Number(s)) ? String(Number(s)) : "";
}

// Remounts on every URL change, so /invoices/new and /invoices/new?document=7 never share state.
export function Editor() {
  const loc = useLocation();
  return <EditorPage key={loc.pathname + loc.search} />;
}

function EditorPage() {
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams();
  const [params] = useSearchParams();
  const docId = Number(params.get("document")) || null;
  const mode: Mode = id ? "edit" : docId ? "upload" : "new";

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [f, setF] = useState<Form>(blankForm);
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<{ message: string; dup?: { number: string; id?: number } } | null>(null);
  const [newCustomer, setNewCustomer] = useState<NewCustomer | null>(null);
  const [doc, setDoc] = useState<Doc | null>((location.state as { doc?: Doc } | null)?.doc ?? null);
  const [extractFailed, setExtractFailed] = useState("");
  const [reading, setReading] = useState(mode === "upload");
  const [loading, setLoading] = useState(mode === "edit");
  const [number, setNumber] = useState("");
  const [status, setStatus] = useState("");
  const lastWire = useRef<Wire>(wireFrom());
  const [saving, setSaving] = useState(false);
  const started = useRef(false);

  async function loadCustomers(): Promise<Customer[]> {
    const list = await api<Customer[]>("/api/customers").catch(() => []);
    setCustomers(list);
    return list;
  }
  async function loadTemplates(customerId: string) {
    setTemplates([]);
    if (customerId) setTemplates(await api<Template[]>(`/api/templates?customer_id=${customerId}`).catch(() => []));
  }

  // Fills every field the extraction read and marks the ones it did not. null = extraction failed.
  function fillFromExtraction(data: Record<string, unknown> | null, list: Customer[]) {
    const d = data ?? {};
    const miss = new Set<string>();
    const val = (key: string, v: string) => { if (!v) miss.add(key); return v; };
    const cust = (d.customer && typeof d.customer === "object" ? d.customer : {}) as Record<string, unknown>;
    const name = text(cust.name);
    const match = name ? list.find((c) => sameName(c.name, name)) : undefined;
    if (!match && name) setNewCustomer({ name, email: text(cust.email), address: text(cust.address) });
    else if (!match) miss.add("customer");
    const lines = (Array.isArray(d.line_items) ? d.line_items : [])
      .filter((li): li is Record<string, unknown> => !!li && typeof li === "object")
      .map((li) => {
        const row = { description: text(li.description), quantity: num(li.quantity), unit_price: num(li.unit_price) };
        return { ...row, missing: (Object.keys(row) as (keyof typeof row)[]).filter((k) => !row[k]) };
      });
    const currency = text(d.currency).toUpperCase();
    const sender = d.sender && typeof d.sender === "object" ? d.sender as Record<string, unknown> : {};
    const wire = wireFromBank(sender.bank_details ?? d.bank_details, sender);
    setF({
      customer_id: match ? String(match.id) : "",
      template_id: "",
      lines: lines.length ? lines : [{ description: "", quantity: "", unit_price: "", missing: ["description", "quantity", "unit_price"] }],
      issue_date: val("issue_date", isoDate(d.issue_date)),
      due_date: val("due_date", isoDate(d.due_date)),
      ps: val("billing_period_start", isoDate(d.billing_period_start)),
      pe: val("billing_period_end", isoDate(d.billing_period_end)),
      currency: val("currency", /^[A-Z]{3}$/.test(currency) ? currency : ""),
      notes: val("notes", text(d.notes)),
      wire: hasWire(wire) ? wire : lastWire.current,
    });
    setMissing(miss);
  }

  // Reads the Document's pending Extraction, or runs the extraction (again, when it failed).
  async function read(d: Doc, list: Customer[]) {
    setReading(true);
    setExtractFailed("");
    setNewCustomer(null);
    const pending = d.extraction_status === "pending";
    try {
      const ext = await api<{ status: string; extracted_data: Record<string, unknown> | null }>(
        `/api/documents/${d.id}/${pending ? "extraction" : "extract"}`, { method: pending ? "GET" : "POST" });
      setDoc({ ...d, extraction_status: ext.status });
      fillFromExtraction(ext.extracted_data ?? {}, list);
    } catch (e) {
      setDoc({ ...d, extraction_status: pending ? "pending" : "failed" });
      setExtractFailed(errText(e));
      fillFromExtraction(null, list);
    } finally {
      setReading(false);
    }
  }

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; POST /extract must run once
    started.current = true;
    (async () => {
      const list = await loadCustomers();
      // New invoices start with the wire details of the Contractor's most recent invoice.
      if (mode !== "edit") {
        const newest = (await api<InvoiceListItem[]>("/api/invoices").catch(() => []))[0];
        // The payment reference belongs to that one invoice, so it is not carried over.
        if (newest) lastWire.current = { ...wireFrom((await api<Invoice>(`/api/invoices/${newest.id}`).catch(() => null))?.wire_details), payment_reference: "" };
        if (mode === "new") setF((p) => ({ ...p, wire: lastWire.current }));
      }
      if (mode === "edit") {
        try {
          const inv = await api<Invoice>(`/api/invoices/${id}`);
          setNumber(inv.invoice_number);
          setStatus(inv.status);
          setF({
            customer_id: String(inv.customer_id), template_id: inv.template_id ? String(inv.template_id) : "",
            lines: inv.line_items.map((li) => ({ description: li.description, quantity: String(li.quantity), unit_price: String(li.unit_price) })),
            issue_date: inv.issue_date, due_date: inv.due_date, ps: inv.billing_period_start ?? "", pe: inv.billing_period_end ?? "",
            currency: inv.currency, notes: inv.notes ?? "", wire: wireFrom(inv.wire_details),
          });
          await loadTemplates(String(inv.customer_id));
        } catch (e) { setSaveError({ message: errText(e) }); }
        setLoading(false);
      } else if (mode === "upload") {
        const d = doc ?? (await api<Doc[]>("/api/documents").catch(() => [])).find((x) => x.id === docId);
        if (!d) { setReading(false); setSaveError({ message: "Document not found" }); return; }
        setDoc(d);
        await read(d, list);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (reading) return <ReadingScreen name={doc?.filename ?? "the document"} step={1} />;
  if (loading) return <><PageHead title="Edit invoice" crumb /><div className="card card-pad"><div className="skel" /></div></>;

  // ----- Field updates -----
  const unmark = (key: string) => {
    setMissing((p) => { if (!p.has(key)) return p; const n = new Set(p); n.delete(key); return n; });
    setErrors((p) => { if (!(key in p)) return p; const n = { ...p }; delete n[key]; return n; });
  };
  const set = (key: keyof Form, mark: string) => (v: string) => { setF((p) => ({ ...p, [key]: v })); if (v) unmark(mark); };
  function setLine(i: number, k: keyof Line, v: string) {
    setF((p) => ({ ...p, lines: p.lines.map((li, j) => j !== i ? li
      : { ...li, [k]: v, missing: v ? li.missing?.filter((m) => m !== k) : li.missing }) }));
    if (k === "description" && v) unmark("lines");
  }
  function onCustomer(v: string) {
    setF((p) => ({ ...p, customer_id: v, template_id: "" }));
    if (v) { unmark("customer"); setNewCustomer(null); }
    loadTemplates(v);
  }
  function onTemplate(v: string) {
    const t = templates.find((x) => String(x.id) === v);
    const sf = t?.static_fields ?? {};
    const sender = sf.sender && typeof sf.sender === "object" ? sf.sender as Record<string, unknown> : {};
    const wire = wireFromBank(sender.bank_details ?? sf.bank_details, sender);
    setF((p) => ({
      ...p, template_id: v,
      ...(t?.static_fields.line_items?.length ? { lines: t.static_fields.line_items.map((li) => ({
        description: li.description, quantity: String(li.quantity), unit_price: String(li.unit_price) })) } : {}),
      ...(t?.static_fields.currency ? { currency: t.static_fields.currency } : {}),
      ...(hasWire(wire) ? { wire } : {}),
    }));
    if (t) toast(`Filled from “${t.name}”`);
  }
  async function addCustomer() {
    if (!newCustomer?.name.trim()) return;
    setSaveError(null);
    try {
      await api("/api/customers", { method: "POST", json: newCustomer });
    } catch (e) {
      // 409: the Contractor already has it, so select that one.
      if (!(e instanceof ApiError && e.status === 409)) return setSaveError({ message: errText(e) });
    }
    const added = (await loadCustomers()).find((c) => sameName(c.name, newCustomer.name));
    if (added) onCustomer(String(added.id));
    setNewCustomer(null);
    toast(`${newCustomer.name} added to your customers`);
  }
  function jump(key: string) {
    const el = document.getElementById(key.startsWith("line-") ? key : key === "customer" && newCustomer ? "nc-name" : `in-${key}`);
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }

  // ----- Save -----
  async function save() {
    const e: Record<string, string> = {};
    if (!f.customer_id) e.customer = newCustomer ? "Add this customer first, or pick one." : "Pick a customer.";
    if (!f.issue_date) e.issue_date = "Enter the issue date.";
    if (!f.due_date) e.due_date = "Enter the due date.";
    else if (f.issue_date && f.due_date < f.issue_date) e.due_date = "The due date is before the issue date.";
    if (!f.lines.some((l) => l.description.trim())) e.lines = "Add at least one line with a description.";
    setErrors(e);
    setSaveError(null);
    if (Object.keys(e).length) { window.scrollTo(0, 0); return; }
    setSaving(true);
    try {
      const inv = await api<Invoice>(mode === "edit" ? `/api/invoices/${id}` : "/api/invoices", {
        method: mode === "edit" ? "PUT" : "POST",
        json: {
          customer_id: Number(f.customer_id),
          template_id: f.template_id ? Number(f.template_id) : null,
          ...(doc && mode === "upload" ? { document_id: doc.id } : {}),
          line_items: f.lines.filter((l) => l.description.trim()).map((l) => ({
            description: l.description, quantity: Number(l.quantity) || 1, unit_price: Number(l.unit_price) || 0,
          })),
          billing_period_start: f.ps || null,
          billing_period_end: f.pe || null,
          issue_date: f.issue_date,
          due_date: f.due_date,
          currency: f.currency || undefined,
          notes: f.notes || null,
          wire_details: hasWire(f.wire) ? f.wire : null,
        },
      });
      toast(mode === "upload" ? `${inv.invoice_number} saved and approved. Its PDF is ready.`
        : mode === "edit" ? `${inv.invoice_number} saved${inv.status === "approved" ? ". Its PDF is updated." : ""}`
        : `${inv.invoice_number} saved as a draft`);
      navigate(`/invoices/${inv.id}`);
    } catch (err) {
      const dupNumber = err instanceof ApiError && err.status === 409 ? /INV-\d+/.exec(err.message)?.[0] : undefined;
      const dupId = dupNumber
        ? (await api<{ id: number; invoice_number: string }[]>("/api/invoices").catch(() => [])).find((i) => i.invoice_number === dupNumber)?.id
        : undefined;
      setSaveError({ message: errText(err), dup: dupNumber ? { number: dupNumber, id: dupId } : undefined });
      window.scrollTo(0, 0);
    } finally {
      setSaving(false);
    }
  }

  // ----- Render -----
  const todo: { key: string; label: string }[] = [...missing].filter((k) => k !== "notes").map((k) => ({ key: k, label: LABEL[k] }));
  f.lines.forEach((li, i) => (li.missing ?? []).forEach((m) =>
    todo.push({ key: `line-${i}-${m}`, label: `Line ${i + 1}: ${LINE_LABEL[m].toLowerCase()}` })));
  if (newCustomer) todo.unshift({ key: "customer", label: `Add ${newCustomer.name} as a customer` });
  const errKeys = Object.keys(errors);
  const cur = f.currency || "USD";
  const fileName = doc?.filename ?? "the document";

  let banner: ReactNode = null;
  if (saveError) banner = (
    <Alert kind="danger" title={saveError.dup ? `This looks like a duplicate of ${saveError.dup.number}` : "The invoice wasn't saved"}
      action={saveError.dup?.id ? <Link className="btn sm" to={`/invoices/${saveError.dup.id}`}>Open {saveError.dup.number}</Link> : undefined}>
      {saveError.message}
    </Alert>
  );
  else if (errKeys.length) banner = (
    <Alert kind="danger" title={errKeys.length === 1 ? "Fix this field to save" : `Fix these ${errKeys.length} fields to save`}>
      <ul>{errKeys.map((k) => <li key={k}><button className="link" onClick={() => jump(k === "lines" ? "line-0-description" : k)}>{LABEL[k]}</button></li>)}</ul>
    </Alert>
  );
  else if (extractFailed) banner = (
    <Alert kind="danger" title={`We couldn't read ${fileName}`}
      action={<button className="btn sm" onClick={() => read({ ...doc!, extraction_status: "failed" }, customers)}>Retry reading</button>}>
      {extractFailed} Retry, or fill in the invoice yourself.
    </Alert>
  );
  else if (mode === "upload" && todo.length) banner = (
    <Alert kind="warn" title={`Filled in from ${fileName}. ${todo.length} ${todo.length === 1 ? "thing needs" : "things need"} you.`}>
      Fields we couldn't find are highlighted. Check the rest before you save.
    </Alert>
  );
  else if (mode === "upload") banner = (
    <Alert kind="info" title={`Filled in from ${fileName}.`}>Every field was found. Check the values before you save.</Alert>
  );

  const field = (key: string, label: string, input: ReactNode, req?: boolean, full?: boolean) => (
    <div className={`field ${missing.has(key) ? "missing" : ""} ${errors[key] ? "invalid" : ""} ${full ? "full" : ""}`}>
      <label htmlFor={`in-${key}`}>{label}{req && <span className="req" aria-hidden="true"> *</span>}</label>
      {input}
      {errors[key] ? <div className="hint error" id={`err-${key}`}>{errors[key]}</div>
        : missing.has(key) ? <div className="hint warn">{NOT_FOUND}</div> : null}
    </div>
  );
  const inputProps = (key: string) => ({
    id: `in-${key}`, className: "input", "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `err-${key}` : undefined,
  });
  const dateIn = (key: string, fk: keyof Form) =>
    <input {...inputProps(key)} type="date" value={f[fk] as string} onChange={(e) => set(fk, key)(e.target.value)} />;
  const currencies = f.currency && !CURRENCIES.includes(f.currency) ? [...CURRENCIES, f.currency] : CURRENCIES;

  return (
    <>
      <PageHead title={mode === "edit" ? `Edit ${number}` : mode === "upload" ? "Check the invoice" : "New invoice"} crumb />
      {banner}
      <div className="editor">
        <div className="card">
          <section className="section" aria-labelledby="h-cust">
            <h2 id="h-cust">Bill to</h2>
            <div className="grid2">
              {field("customer", "Customer", (
                <select {...inputProps("customer")} value={f.customer_id} onChange={(e) => onCustomer(e.target.value)}>
                  <option value="">Select a customer…</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ), true)}
              {mode !== "upload" && (
                <div className="field">
                  <label htmlFor="in-template">Template</label>
                  <select className="input" id="in-template" value={f.template_id} disabled={!f.customer_id} onChange={(e) => onTemplate(e.target.value)}>
                    <option value="">{f.customer_id ? (templates.length ? "No template" : "This customer has no templates") : "Pick a customer first"}</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <div className="hint">Fills line items and currency.</div>
                </div>
              )}
            </div>
            {newCustomer && (
              <div className="callout">
                <p><strong>{newCustomer.name || "This customer"}</strong> isn't one of your customers yet. Check the details and add them.</p>
                <div className="grid2">
                  {(["name", "email", "address"] as const).map((k) => (
                    <div key={k} className={`field ${k === "address" ? "full" : ""}`}>
                      <label htmlFor={`nc-${k}`}>{k === "email" ? "Billing email" : k[0].toUpperCase() + k.slice(1)}</label>
                      <input className="input" id={`nc-${k}`} type={k === "email" ? "email" : "text"} value={newCustomer[k]}
                        onChange={(e) => setNewCustomer({ ...newCustomer, [k]: e.target.value })} />
                    </div>
                  ))}
                </div>
                <div className="actions">
                  <button className="btn primary sm" onClick={addCustomer} disabled={!newCustomer.name.trim()}>Add customer</button>
                  <button className="btn ghost sm" onClick={() => { setNewCustomer(null); document.getElementById("in-customer")?.focus(); }}>Pick an existing one instead</button>
                </div>
              </div>
            )}
          </section>

          <section className="section" aria-labelledby="h-lines">
            <h2 id="h-lines">Line items</h2>
            {errors.lines && <div className="hint error lines-error">{errors.lines}</div>}
            <table className="lines">
              <thead><tr><th>Description</th><th className="num qty">Qty</th><th className="num price">Unit price</th><th className="num amt">Amount</th><th><span className="sr">Remove</span></th></tr></thead>
              <tbody>
                {f.lines.map((li, i) => {
                  const cell = (k: "description" | "quantity" | "unit_price") => {
                    const miss = li.missing?.includes(k);
                    return <>
                      <input className={`input ${k === "description" ? "" : "num"} ${miss ? "missing" : ""}`} id={`line-${i}-${k}`}
                        aria-label={`${LINE_LABEL[k]}, line ${i + 1}`} value={li[k]} onChange={(e) => setLine(i, k, e.target.value)}
                        {...(k === "description" ? {} : { type: "number", step: "any", inputMode: "decimal" as const })} />
                      {miss && <div className="hint warn">Not found</div>}
                    </>;
                  };
                  return (
                    <tr key={i}>
                      <td>{cell("description")}</td><td>{cell("quantity")}</td><td>{cell("unit_price")}</td>
                      <td className="total amt">{money(lineTotal(li), cur)}</td>
                      <td>{f.lines.length > 1 && (
                        <button className="icon-btn" aria-label={`Remove line ${i + 1}`}
                          onClick={() => setF((p) => ({ ...p, lines: p.lines.filter((_, j) => j !== i) }))}>{ICON.x}</button>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button className="btn ghost sm add-line" onClick={() => {
              setF((p) => ({ ...p, lines: [...p.lines, blankLine()] }));
              setTimeout(() => document.getElementById(`line-${f.lines.length}-description`)?.focus());
            }}>{ICON.plus} Add line</button>
          </section>

          <section className="section" aria-labelledby="h-dates">
            <h2 id="h-dates">Dates and currency</h2>
            <div className="grid2">
              {field("issue_date", "Issue date", dateIn("issue_date", "issue_date"), true)}
              {field("due_date", "Due date", dateIn("due_date", "due_date"), true)}
              {field("billing_period_start", "Billing period start", dateIn("billing_period_start", "ps"))}
              {field("billing_period_end", "Billing period end", dateIn("billing_period_end", "pe"))}
              {field("currency", "Currency", (
                <select {...inputProps("currency")} value={f.currency} onChange={(e) => set("currency", "currency")(e.target.value)}>
                  <option value="">Select…</option>
                  {currencies.map((c) => <option key={c}>{c}</option>)}
                </select>
              ))}
            </div>
          </section>

          <section className="section" aria-labelledby="h-wire">
            <h2 id="h-wire">Wire details</h2>
            <p className="hint">Printed on the invoice so the customer can pay by bank transfer. Leave blank to leave it off.</p>
            <div className="grid2">
              {WIRE_FIELDS.map(([k, label]) => (
                <div key={k} className={`field ${k.endsWith("address") ? "full" : ""}`}>
                  <label htmlFor={`wire-${k}`}>{label}</label>
                  <input className="input" id={`wire-${k}`} value={f.wire[k]} autoComplete="off"
                    maxLength={k === "swift_bic" ? 11 : k === "routing_number" ? 9 : k === "account_number" ? 64 : k.endsWith("address") ? 500 : 255}
                    onChange={(e) => setF((p) => ({ ...p, wire: { ...p.wire, [k]: e.target.value } }))} />
                </div>
              ))}
            </div>
          </section>

          <section className="section" aria-labelledby="h-notes">
            <h2 id="h-notes">Notes</h2>
            {field("notes", "Shown at the bottom of the invoice", (
              <textarea {...inputProps("notes")} rows={3} value={f.notes} placeholder="Payment terms or a thank-you"
                onChange={(e) => set("notes", "notes")(e.target.value)} />
            ))}
          </section>
        </div>

        <aside className="card summary" aria-label="Invoice summary">
          {doc && mode === "upload" && (
            <div className="source"><FileIcon name={doc.filename} />
              <div className="min0"><div className="cell-main ellipsis">{doc.filename}</div><div className="cell-sub">Uploaded {fmtDate(doc.uploaded_at)}</div></div>
            </div>
          )}
          {todo.length > 0 && <>
            <div className="side-title">Needs your input</div>
            <ul className="checklist">{todo.map((t) => <li key={t.key}><button className="link" onClick={() => jump(t.key)}>{t.label}</button></li>)}</ul>
          </>}
          <div className="rows">
            <div className="row"><span>Lines</span><span>{f.lines.filter((l) => l.description).length}</span></div>
            <div className="row"><span>Billing period</span><span>{period(f.ps, f.pe) || "—"}</span></div>
            <div className="row"><span>Due</span><span>{fmtDate(f.due_date)}</span></div>
          </div>
          <div className="grand"><span>Total</span><strong>{money(f.lines.reduce((s, l) => s + lineTotal(l), 0), cur)}</strong></div>
          <div className="foot">
            <button className="btn primary" onClick={save} disabled={saving}>
              {saving ? <><Spinner /> Saving…</> : mode === "upload" ? "Save and approve" : mode === "edit" ? "Save changes" : "Save as draft"}
            </button>
            <button className="btn ghost" onClick={() => navigate(mode === "edit" ? `/invoices/${id}` : "/invoices")}>Cancel</button>
            <div className="hint center">{mode === "upload" ? "Saving approves the invoice and makes its PDF. Nothing is emailed yet."
              : status === "approved" ? "Saving updates the PDF. The invoice stays approved and nothing is emailed."
              : "Drafts are not sent. You approve and send from the invoice page."}</div>
          </div>
        </aside>
      </div>
    </>
  );
}
