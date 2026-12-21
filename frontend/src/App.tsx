import { useState, useEffect, useRef, useCallback, type FormEvent, type DragEvent } from "react";
import { Routes, Route, Link, useNavigate } from "react-router-dom";
import { useAuth, RequireAuth } from "./auth";

function Signup() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const fd = new FormData(e.currentTarget);
    const password = fd.get("password") as string;
    if (password !== fd.get("confirm")) {
      setError("Passwords do not match");
      return;
    }
    try {
      await signup(
        fd.get("email") as string,
        fd.get("name") as string,
        password,
      );
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signup failed");
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Sign up</h1>
      {error && <p style={{ color: "red" }}>{error}</p>}
      <div>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
      </div>
      <div>
        <label>
          Name
          <input name="name" required />
        </label>
      </div>
      <div>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
      </div>
      <div>
        <label>
          Confirm password
          <input name="confirm" type="password" required />
        </label>
      </div>
      <button type="submit">Sign up</button>
      <p>
        Already have an account? <Link to="/login">Log in</Link>
      </p>
    </form>
  );
}

function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const fd = new FormData(e.currentTarget);
    try {
      await login(fd.get("email") as string, fd.get("password") as string);
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Log in</h1>
      {error && <p style={{ color: "red" }}>{error}</p>}
      <div>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
      </div>
      <div>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
      </div>
      <button type="submit">Log in</button>
      <p>
        No account? <Link to="/signup">Sign up</Link>
      </p>
    </form>
  );
}

interface ExtractionData {
  id: number;
  document_id: number;
  status: string;
  extracted_data: Record<string, unknown> | null;
  approved_at: string | null;
  created_at: string;
}

interface Doc {
  id: number;
  filename: string;
  content_type: string;
  uploaded_at: string;
  extraction_status: string | null;
}

interface InvoiceListItem {
  id: number;
  invoice_number: string;
  customer_name: string;
  template_id: number | null;
  recurring_schedule_id: number | null;
  billing_period_end: string | null;
  status: string;
  total_amount: number;
  issue_date: string;
  due_date: string;
  sent_at: string | null;
  created_at: string;
}

interface RecurringSchedule {
  id: number;
  customer_name: string;
  template_name: string;
  interval_months: number;
  next_run_at: string | null;
  is_active: boolean;
}

interface CustomerOption {
  id: number;
  name: string;
  email: string;
}

interface TemplateOption {
  id: number;
  name: string;
  static_fields: {
    line_items?: { description: string; quantity: number; unit_price: number }[];
    currency?: string;
    [key: string]: unknown;
  };
}

interface LineItemDraft {
  description: string;
  quantity: string;
  unit_price: string;
  missing?: string[];
}

interface NewCustomer {
  name: string;
  email: string;
  address: string;
}

const ACCEPTED_EXTENSIONS = [".pdf", ".docx"];
const NOT_FOUND = "Not found in the document";
const AMBER = { border: "1px solid #f59e0b", background: "#fffbeb" };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const today = () => new Date().toISOString().slice(0, 10);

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

function NotFound({ show }: { show: boolean }) {
  return show ? <div style={{ color: "#b45309", fontSize: 12 }}>{NOT_FOUND}</div> : null;
}

function Home() {
  const { contractor, token, logout } = useAuth();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reading, setReading] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [invCustomerId, setInvCustomerId] = useState("");
  const [invTemplateId, setInvTemplateId] = useState("");
  const [invLineItems, setInvLineItems] = useState<LineItemDraft[]>([{ description: "", quantity: "1", unit_price: "" }]);
  const [invBillingStart, setInvBillingStart] = useState("");
  const [invBillingEnd, setInvBillingEnd] = useState("");
  const [invIssueDate, setInvIssueDate] = useState(today);
  const [invDueDate, setInvDueDate] = useState("");
  const [invCurrency, setInvCurrency] = useState("USD");
  const [invNotes, setInvNotes] = useState("");
  // Upload mode: the form was opened from a Document and Save approves its Extraction.
  const [invDoc, setInvDoc] = useState<Doc | null>(null);
  const [extractError, setExtractError] = useState("");
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [newCustomer, setNewCustomer] = useState<NewCustomer | null>(null);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [editingInvoiceId, setEditingInvoiceId] = useState<number | null>(null);
  const [invoiceBusy, setInvoiceBusy] = useState<number | null>(null);
  const [schedules, setSchedules] = useState<RecurringSchedule[]>([]);

  const headers = useCallback(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );

  const loadInvoices = useCallback(() => {
    fetch("/api/invoices", { headers: headers() })
      .then((r) => r.ok ? r.json() : [])
      .then(setInvoices)
      .catch(() => {});
    fetch("/api/recurring-schedules", { headers: headers() })
      .then((r) => r.ok ? r.json() : [])
      .then(setSchedules)
      .catch(() => {});
  }, [headers]);

  useEffect(() => {
    fetch("/api/documents", { headers: headers() })
      .then((r) => {
        if (r.status === 401) { logout(); return []; }
        return r.json();
      })
      .then(setDocs)
      .catch(() => {});
    loadInvoices();
  }, [headers, logout, loadInvoices]);

  async function upload(file: File) {
    setError("");
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!ACCEPTED_EXTENSIONS.includes(ext)) {
      setError("Unsupported file type. Please upload a PDF or DOCX file.");
      return;
    }
    setUploading(true);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/documents/upload", {
        method: "POST",
        headers: headers(),
        body: fd,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${res.status})`);
      }
      const doc: Doc = await res.json();
      setDocs((prev) => [doc, ...prev]);
      if (fileRef.current) fileRef.current.value = "";
      setUploading(false);
      await openFromDocument(doc);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  function setDocStatus(docId: number, status: string) {
    setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, extraction_status: status } : d)));
  }

  // Opens the invoice form filled from a Document: reads its pending Extraction,
  // or runs the extraction (again, when it failed).
  async function openFromDocument(doc: Doc) {
    resetInvoiceForm();
    setError("");
    setInvDoc(doc);
    setReading(doc.id);
    const customerList = await openInvoiceForm();
    try {
      const pending = doc.extraction_status === "pending";
      const res = await fetch(`/api/documents/${doc.id}/${pending ? "extraction" : "extract"}`, {
        method: pending ? "GET" : "POST",
        headers: headers(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (!pending) setDocStatus(doc.id, "failed");
        throw new Error(typeof err.detail === "string" ? err.detail : `Extraction failed (${res.status})`);
      }
      const ext: ExtractionData = await res.json();
      setDocStatus(doc.id, ext.status);
      fillFromExtraction(ext.extracted_data ?? {}, customerList);
    } catch (e) {
      setExtractError(e instanceof Error ? e.message : "Extraction failed");
      fillFromExtraction(null, customerList);
    } finally {
      setReading(null);
    }
  }

  // Fills every form field the extraction read; marks the ones it did not. null = extraction failed.
  function fillFromExtraction(data: Record<string, unknown> | null, customerList: CustomerOption[]) {
    const d = data ?? {};
    const miss = new Set<string>();
    const val = (key: string, v: string) => { if (!v) miss.add(key); return v; };

    const cust = (d.customer && typeof d.customer === "object" ? d.customer : {}) as Record<string, unknown>;
    const name = text(cust.name);
    const match = name ? customerList.find((c) => sameName(c.name, name)) : undefined;
    if (match) setInvCustomerId(String(match.id));
    else if (name) setNewCustomer({ name, email: text(cust.email), address: text(cust.address) });
    else miss.add("customer");

    const items = (Array.isArray(d.line_items) ? d.line_items : [])
      .filter((li): li is Record<string, unknown> => !!li && typeof li === "object")
      .map((li) => {
        const row = { description: text(li.description), quantity: num(li.quantity), unit_price: num(li.unit_price) };
        return { ...row, missing: (Object.keys(row) as (keyof typeof row)[]).filter((k) => !row[k]) };
      });
    setInvLineItems(items.length ? items
      : [{ description: "", quantity: "", unit_price: "", missing: ["description", "quantity", "unit_price"] }]);

    setInvIssueDate(val("issue_date", isoDate(d.issue_date)));
    setInvDueDate(val("due_date", isoDate(d.due_date)));
    setInvBillingStart(val("billing_period_start", isoDate(d.billing_period_start)));
    setInvBillingEnd(val("billing_period_end", isoDate(d.billing_period_end)));
    const currency = text(d.currency).toUpperCase();
    setInvCurrency(val("currency", /^[A-Z]{3}$/.test(currency) ? currency : ""));
    setInvNotes(val("notes", text(d.notes)));
    setMissing(miss);
  }

  // Wraps a field setter so typing a value clears its "Not found" mark.
  function marked(key: string, set: (v: string) => void) {
    return (v: string) => {
      set(v);
      if (v) setMissing((prev) => { const next = new Set(prev); next.delete(key); return next; });
    };
  }
  const amber = (key: string) => (missing.has(key) ? AMBER : {});

  async function addCustomer() {
    if (!newCustomer) return;
    setError("");
    const res = await fetch("/api/customers", {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify(newCustomer),
    });
    if (!res.ok && res.status !== 409) {
      const err = await res.json().catch(() => ({}));
      setError(typeof err.detail === "string" ? err.detail : `Add customer failed (${res.status})`);
      return;
    }
    // 409: the Contractor already has it, so select that one.
    const list = await openInvoiceForm();
    const added = list.find((c) => sameName(c.name, newCustomer.name));
    if (added) marked("customer", setInvCustomerId)(String(added.id));
    setNewCustomer(null);
  }

  async function openInvoiceForm(): Promise<CustomerOption[]> {
    setShowInvoiceForm(true);
    setError("");
    try {
      const res = await fetch("/api/customers", { headers: headers() });
      if (res.ok) {
        const list: CustomerOption[] = await res.json();
        setCustomers(list);
        return list;
      }
    } catch {}
    return [];
  }

  async function loadTemplates(customerId: string) {
    setTemplates([]);
    if (!customerId) return;
    try {
      const res = await fetch(`/api/templates?customer_id=${customerId}`, { headers: headers() });
      if (res.ok) setTemplates(await res.json());
    } catch {}
  }

  function onCustomerChange(customerId: string) {
    marked("customer", setInvCustomerId)(customerId);
    setNewCustomer(null);
    setInvTemplateId("");
    loadTemplates(customerId);
  }

  function onTemplateChange(templateId: string) {
    setInvTemplateId(templateId);
    const fields = templates.find((t) => String(t.id) === templateId)?.static_fields;
    if (fields?.line_items?.length) {
      setInvLineItems(fields.line_items.map((li) => ({
        description: li.description,
        quantity: String(li.quantity),
        unit_price: String(li.unit_price),
      })));
    }
    if (fields?.currency) setInvCurrency(fields.currency);
  }

  async function editInvoice(id: number) {
    setError("");
    const res = await fetch(`/api/invoices/${id}`, { headers: headers() });
    if (!res.ok) {
      setError(`Could not load invoice (${res.status})`);
      return;
    }
    const inv = await res.json();
    await openInvoiceForm();
    setEditingInvoiceId(id);
    setInvCustomerId(String(inv.customer_id));
    await loadTemplates(String(inv.customer_id));
    setInvTemplateId(inv.template_id ? String(inv.template_id) : "");
    setInvLineItems(inv.line_items.map((li: { description: string; quantity: number; unit_price: number }) => ({
      description: li.description,
      quantity: String(li.quantity),
      unit_price: String(li.unit_price),
    })));
    setInvBillingStart(inv.billing_period_start ?? "");
    setInvBillingEnd(inv.billing_period_end ?? "");
    setInvIssueDate(inv.issue_date);
    setInvDueDate(inv.due_date);
    setInvCurrency(inv.currency);
    setInvNotes(inv.notes ?? "");
  }

  function updateLineItem(index: number, field: keyof LineItemDraft, value: string) {
    setInvLineItems((prev) => prev.map((li, i) => i !== index ? li : {
      ...li, [field]: value, missing: value ? li.missing?.filter((m) => m !== field) : li.missing,
    }));
  }

  function resetInvoiceForm() {
    setShowInvoiceForm(false);
    setEditingInvoiceId(null);
    setInvCustomerId("");
    setInvTemplateId("");
    setInvLineItems([{ description: "", quantity: "1", unit_price: "" }]);
    setInvBillingStart("");
    setInvBillingEnd("");
    setInvIssueDate(today());
    setInvDueDate("");
    setInvCurrency("USD");
    setInvNotes("");
    setInvDoc(null);
    setExtractError("");
    setMissing(new Set());
    setNewCustomer(null);
  }

  async function createInvoice() {
    setError("");
    const empty = [
      !invCustomerId && "Customer",
      !invIssueDate && "Issue date",
      !invDueDate && "Due date",
      !invLineItems.some((li) => li.description.trim()) && "a line item with a description",
    ].filter(Boolean);
    if (empty.length) {
      setError(`Fill in: ${empty.join(", ")}`);
      return;
    }
    setCreatingInvoice(true);
    try {
      const res = await fetch(editingInvoiceId ? `/api/invoices/${editingInvoiceId}` : "/api/invoices", {
        method: editingInvoiceId ? "PUT" : "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_id: Number(invCustomerId),
          template_id: invTemplateId ? Number(invTemplateId) : null,
          ...(invDoc ? { document_id: invDoc.id } : {}),
          line_items: invLineItems.filter((li) => li.description).map((li) => ({
            description: li.description,
            quantity: Number(li.quantity) || 1,
            unit_price: Number(li.unit_price) || 0,
          })),
          billing_period_start: invBillingStart || null,
          billing_period_end: invBillingEnd || null,
          issue_date: invIssueDate,
          due_date: invDueDate,
          currency: invCurrency || undefined,
          notes: invNotes || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(typeof err.detail === "string" ? err.detail : `Save failed (${res.status})`);
      }
      if (invDoc) setDocStatus(invDoc.id, "approved");
      resetInvoiceForm();
      loadInvoices();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setCreatingInvoice(false);
    }
  }

  async function invoiceAction(id: number, action: "approve" | "send") {
    setInvoiceBusy(id);
    setError("");
    try {
      const res = await fetch(`/api/invoices/${id}/${action}`, { method: "POST", headers: headers() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `${action} failed (${res.status})`);
      }
      loadInvoices();
    } catch (e) {
      setError(e instanceof Error ? e.message : `${action} failed`);
    } finally {
      setInvoiceBusy(null);
    }
  }

  async function scheduleRequest(url: string, method: string, body: object) {
    setError("");
    try {
      const res = await fetch(url, {
        method,
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(typeof err.detail === "string" ? err.detail : `Request failed (${res.status})`);
      }
      loadInvoices();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    }
  }

  async function downloadPdf(inv: InvoiceListItem) {
    const res = await fetch(`/api/invoices/${inv.id}/pdf`, { headers: headers() });
    if (!res.ok) { setError(`Download failed (${res.status})`); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `${inv.invoice_number}.pdf`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) upload(file);
  }

  function onFileChange(e: FormEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (file) upload(file);
  }

  return (
    <div>
      <h1>Invoice Automation</h1>
      <p>Welcome, {contractor?.name}</p>
      <button onClick={logout}>Log out</button>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        style={{
          border: `2px dashed ${dragging ? "#2563eb" : "#ccc"}`,
          borderRadius: 8,
          padding: 24,
          textAlign: "center",
          marginTop: 24,
          background: dragging ? "#eff6ff" : undefined,
        }}
      >
        <p>Drag a PDF or DOCX file here, or choose one below</p>
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.docx"
          onChange={onFileChange}
        />
        {uploading && <p>Uploading…</p>}
        {error && !showInvoiceForm && <p style={{ color: "red" }}>{error}</p>}
      </div>

      {docs.length > 0 && (
        <table style={{ marginTop: 24, width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Filename</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Type</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Uploaded</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Extraction</th>
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{d.filename}</td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{d.content_type}</td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                  {new Date(d.uploaded_at).toLocaleString()}
                </td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                  {reading === d.id ? (
                    <span>Reading…</span>
                  ) : d.extraction_status === "approved" ? (
                    <span style={{ color: "green", fontWeight: "bold" }}>Invoice created</span>
                  ) : d.extraction_status === "failed" ? (
                    <>
                      <span style={{ color: "red", marginRight: 8 }}>Failed</span>
                      <button onClick={() => openFromDocument(d)}>Retry extraction</button>
                    </>
                  ) : (
                    <button onClick={() => openFromDocument(d)}>Open invoice</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={{ marginTop: 32 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
          <h2 style={{ margin: 0 }}>Invoices</h2>
          <button onClick={() => { resetInvoiceForm(); openInvoiceForm(); }}>New invoice</button>
        </div>

        {showInvoiceForm && (
          <div style={{ padding: 16, border: "1px solid #ccc", borderRadius: 8, marginBottom: 24 }}>
            <h3 style={{ marginTop: 0 }}>
              {editingInvoiceId ? "Edit invoice" : invDoc ? `Invoice from ${invDoc.filename}` : "Create invoice"}
            </h3>
            {error && <p style={{ color: "red" }}>{error}</p>}
            {invDoc && reading === invDoc.id ? <p>Reading {invDoc.filename}…</p> : <>
            {extractError && (
              <p style={{ color: "#b45309" }}>
                {extractError}{" "}
                <button onClick={() => openFromDocument({ ...invDoc!, extraction_status: "failed" })}>Retry extraction</button>
              </p>
            )}

            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Customer</label>
              <select aria-label="Customer" value={invCustomerId} onChange={(e) => onCustomerChange(e.target.value)} style={{ width: "100%", padding: 6, ...amber("customer") }}>
                <option value="">Select customer…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <NotFound show={missing.has("customer")} />
            </div>

            {newCustomer && (
              <div style={{ padding: 12, border: "1px solid #93c5fd", background: "#eff6ff", borderRadius: 6, marginBottom: 8 }}>
                <p style={{ marginTop: 0 }}>The document bills a customer you don't have yet.</p>
                {(["name", "email", "address"] as const).map((f) => (
                  <label key={f} style={{ display: "block", marginBottom: 6 }}>
                    {f[0].toUpperCase() + f.slice(1)}
                    <input value={newCustomer[f]} onChange={(e) => setNewCustomer({ ...newCustomer, [f]: e.target.value })}
                      style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
                  </label>
                ))}
                <button onClick={addCustomer} disabled={!newCustomer.name.trim()}>Add customer</button>
              </div>
            )}

            {!invDoc && <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Template</label>
              <select value={invTemplateId} onChange={(e) => onTemplateChange(e.target.value)} disabled={!invCustomerId} style={{ width: "100%", padding: 6 }}>
                <option value="">No template</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>}

            <h4>Line items</h4>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: 4, borderBottom: "1px solid #ccc" }}>Description</th>
                  <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Qty</th>
                  <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Unit price</th>
                  <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Total</th>
                  <th style={{ padding: 4, borderBottom: "1px solid #ccc" }}></th>
                </tr>
              </thead>
              <tbody>
                {invLineItems.map((li, i) => (
                  <tr key={i}>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      <input aria-label={`Description ${i + 1}`} value={li.description} onChange={(e) => updateLineItem(i, "description", e.target.value)} style={{ width: "100%", ...(li.missing?.includes("description") ? AMBER : {}) }} />
                      <NotFound show={!!li.missing?.includes("description")} />
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      <input aria-label={`Quantity ${i + 1}`} type="number" value={li.quantity} onChange={(e) => updateLineItem(i, "quantity", e.target.value)} style={{ width: 80, textAlign: "right", ...(li.missing?.includes("quantity") ? AMBER : {}) }} />
                      <NotFound show={!!li.missing?.includes("quantity")} />
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      <input aria-label={`Unit price ${i + 1}`} type="number" value={li.unit_price} onChange={(e) => updateLineItem(i, "unit_price", e.target.value)} style={{ width: 100, textAlign: "right", ...(li.missing?.includes("unit_price") ? AMBER : {}) }} />
                      <NotFound show={!!li.missing?.includes("unit_price")} />
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee", textAlign: "right" }}>
                      {((Number(li.quantity) || 0) * (Number(li.unit_price) || 0)).toFixed(2)}
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      {invLineItems.length > 1 && (
                        <button onClick={() => setInvLineItems((prev) => prev.filter((_, j) => j !== i))}>Remove</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
              <button onClick={() => setInvLineItems((prev) => [...prev, { description: "", quantity: "1", unit_price: "" }])}>
                Add line item
              </button>
              <strong>
                Total: {invLineItems
                  .reduce((sum, li) => sum + (Number(li.quantity) || 0) * (Number(li.unit_price) || 0), 0)
                  .toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {invCurrency}
              </strong>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
              {([
                ["issue_date", "Issue date *", "date", invIssueDate, setInvIssueDate],
                ["due_date", "Due date *", "date", invDueDate, setInvDueDate],
                ["billing_period_start", "Billing period start", "date", invBillingStart, setInvBillingStart],
                ["billing_period_end", "Billing period end", "date", invBillingEnd, setInvBillingEnd],
                ["currency", "Currency", "text", invCurrency, setInvCurrency],
              ] as const).map(([key, label, type, value, set]) => (
                <label key={key} style={{ display: "block", fontWeight: 500 }}>
                  {label}
                  <input type={type} value={value} onChange={(e) => marked(key, set)(e.target.value)}
                    style={{ display: "block", width: "100%", padding: 6, boxSizing: "border-box", fontWeight: "normal", ...amber(key) }} />
                  <NotFound show={missing.has(key)} />
                </label>
              ))}
            </div>

            <label style={{ display: "block", fontWeight: 500, marginTop: 12 }}>
              Notes
              <textarea value={invNotes} onChange={(e) => marked("notes", setInvNotes)(e.target.value)} rows={3}
                style={{ display: "block", width: "100%", padding: 6, boxSizing: "border-box", ...amber("notes") }} />
              <NotFound show={missing.has("notes")} />
            </label>

            <div style={{ marginTop: 16, display: "flex", gap: 12 }}>
              <button onClick={createInvoice} disabled={creatingInvoice} style={{ background: "#2563eb", color: "white", border: "none", padding: "8px 16px", borderRadius: 4, cursor: "pointer" }}>
                {creatingInvoice ? "Saving…" : editingInvoiceId || invDoc ? "Save invoice" : "Create invoice"}
              </button>
              <button onClick={resetInvoiceForm}>Cancel</button>
            </div>
            </>}
          </div>
        )}

        {invoices.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Number</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Customer</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Status</th>
                <th style={{ textAlign: "right", borderBottom: "1px solid #ccc", padding: 8 }}>Total</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Issue date</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Due date</th>
                <th style={{ borderBottom: "1px solid #ccc", padding: 8 }} />
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => (
                <tr key={inv.id}>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{inv.invoice_number}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{inv.customer_name}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                    <span style={{
                      padding: "2px 10px",
                      borderRadius: 12,
                      fontSize: 13,
                      fontWeight: 600,
                      background: inv.status === "approved" ? "#dcfce7" : inv.status === "sent" ? "#dbeafe" : "#f3f4f6",
                      color: inv.status === "approved" ? "#166534" : inv.status === "sent" ? "#1e40af" : "#374151",
                    }}>
                      {inv.status}
                    </span>
                    {inv.sent_at && <span style={{ marginLeft: 8, fontSize: 13, color: "#6b7280" }}>{inv.sent_at.slice(0, 10)}</span>}
                    {inv.recurring_schedule_id && <span style={{ marginLeft: 8, fontSize: 13, color: "#7c3aed" }}>Recurring</span>}
                  </td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee", textAlign: "right" }}>{Number(inv.total_amount).toFixed(2)}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{inv.issue_date}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{inv.due_date}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee", textAlign: "right", whiteSpace: "nowrap" }}>
                    {inv.status === "draft" && (
                      <button onClick={() => editInvoice(inv.id)} style={{ marginRight: 8 }}>Edit</button>
                    )}
                    {inv.status === "draft" && (
                      <button onClick={() => invoiceAction(inv.id, "approve")} disabled={invoiceBusy === inv.id}>
                        {invoiceBusy === inv.id ? "Approving…" : "Approve"}
                      </button>
                    )}
                    {inv.status === "approved" && (
                      <button onClick={() => invoiceAction(inv.id, "send")} disabled={invoiceBusy === inv.id} style={{ marginRight: 8 }}>
                        {invoiceBusy === inv.id ? "Sending…" : "Send"}
                      </button>
                    )}
                    {inv.status !== "draft" && <button onClick={() => downloadPdf(inv)}>Download PDF</button>}
                    {!inv.recurring_schedule_id && inv.template_id && inv.billing_period_end && (
                      <select
                        aria-label={`Repeat ${inv.invoice_number}`}
                        value=""
                        onChange={(e) => scheduleRequest("/api/recurring-schedules", "POST",
                          { invoice_id: inv.id, interval_months: Number(e.target.value) })}
                        style={{ marginLeft: 8 }}
                      >
                        <option value="" disabled>Repeat…</option>
                        {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                          <option key={n} value={n}>Every {n === 1 ? "month" : `${n} months`}</option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {schedules.length > 0 && (
        <div style={{ marginTop: 32 }}>
          <h2>Recurring schedules</h2>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Customer</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Template</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Every</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Next draft</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Active</th>
              </tr>
            </thead>
            <tbody>
              {schedules.map((s) => (
                <tr key={s.id}>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{s.customer_name}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{s.template_name}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{s.interval_months === 1 ? "month" : `${s.interval_months} months`}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{s.next_run_at?.slice(0, 10) ?? "—"}</td>
                  <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                    <input
                      type="checkbox"
                      aria-label={`Active: ${s.customer_name}, ${s.template_name}`}
                      checked={s.is_active}
                      onChange={(e) => scheduleRequest(`/api/recurring-schedules/${s.id}`, "PATCH", { is_active: e.target.checked })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/signup" element={<Signup />} />
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Home />
          </RequireAuth>
        }
      />
    </Routes>
  );
}
