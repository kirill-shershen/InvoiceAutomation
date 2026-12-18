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
}

const ACCEPTED_EXTENSIONS = [".pdf", ".docx"];

function FieldInput({
  label,
  value,
  readOnly,
  highlight,
  onChange,
}: {
  label: string;
  value: string;
  readOnly: boolean;
  highlight: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div style={{ marginBottom: 8 }}>
      <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>{label}</label>
      <input
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: "100%",
          padding: 6,
          border: `1px solid ${highlight ? "#f59e0b" : "#ccc"}`,
          borderRadius: 4,
          background: highlight ? "#fffbeb" : readOnly ? "#f5f5f5" : undefined,
          boxSizing: "border-box",
        }}
      />
    </div>
  );
}

function ExtractionForm({
  data,
  readOnly,
  status,
  saving,
  approving,
  onChange,
  onSave,
  onApprove,
}: {
  data: Record<string, unknown>;
  readOnly: boolean;
  status: string;
  saving: boolean;
  approving: boolean;
  onChange: (d: Record<string, unknown>) => void;
  onSave: () => void;
  onApprove: () => void;
}) {
  const customer = (data.customer ?? {}) as Record<string, string>;
  const sender = (data.sender ?? {}) as Record<string, string>;
  const lineItems = (Array.isArray(data.line_items) ? data.line_items : []) as Array<Record<string, unknown>>;

  function updateNested(section: string, field: string, value: string) {
    const current = ((data[section] as Record<string, unknown>) ?? {});
    onChange({ ...data, [section]: { ...current, [field]: value } });
  }

  function updateLineItem(index: number, field: string, value: string) {
    const items = [...lineItems];
    items[index] = { ...items[index], [field]: value };
    onChange({ ...data, line_items: items });
  }

  function updateField(field: string, value: string) {
    onChange({ ...data, [field]: value });
  }

  const isNull = (v: unknown) => v === null || v === undefined || v === "";

  return (
    <div style={{ marginTop: 24, padding: 16, border: "1px solid #ccc", borderRadius: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0 }}>Extracted data</h3>
        {status === "approved" && (
          <span style={{ background: "#dcfce7", color: "#166534", padding: "2px 10px", borderRadius: 12, fontWeight: 600, fontSize: 14 }}>
            Approved
          </span>
        )}
      </div>

      <h4>Customer</h4>
      <FieldInput label="Name" value={customer.name ?? ""} readOnly={readOnly} highlight={isNull(customer.name)} onChange={(v) => updateNested("customer", "name", v)} />
      <FieldInput label="Email" value={customer.email ?? ""} readOnly={readOnly} highlight={isNull(customer.email)} onChange={(v) => updateNested("customer", "email", v)} />
      <FieldInput label="Address" value={customer.address ?? ""} readOnly={readOnly} highlight={isNull(customer.address)} onChange={(v) => updateNested("customer", "address", v)} />

      <h4>Sender</h4>
      <FieldInput label="Name" value={sender.name ?? ""} readOnly={readOnly} highlight={isNull(sender.name)} onChange={(v) => updateNested("sender", "name", v)} />
      <FieldInput label="Email" value={sender.email ?? ""} readOnly={readOnly} highlight={isNull(sender.email)} onChange={(v) => updateNested("sender", "email", v)} />
      <FieldInput label="Address" value={sender.address ?? ""} readOnly={readOnly} highlight={isNull(sender.address)} onChange={(v) => updateNested("sender", "address", v)} />

      <h4>Line items</h4>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left", padding: 4, borderBottom: "1px solid #ccc" }}>Description</th>
            <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Qty</th>
            <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Unit price</th>
          </tr>
        </thead>
        <tbody>
          {lineItems.map((item, i) => (
            <tr key={i}>
              <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                {readOnly ? String(item.description ?? "") : (
                  <input value={String(item.description ?? "")} onChange={(e) => updateLineItem(i, "description", e.target.value)} style={{ width: "100%" }} />
                )}
              </td>
              <td style={{ padding: 4, borderBottom: "1px solid #eee", textAlign: "right" }}>
                {readOnly ? String(item.quantity ?? "") : (
                  <input value={String(item.quantity ?? "")} onChange={(e) => updateLineItem(i, "quantity", e.target.value)} style={{ width: 80, textAlign: "right" }} />
                )}
              </td>
              <td style={{ padding: 4, borderBottom: "1px solid #eee", textAlign: "right" }}>
                {readOnly ? String(item.unit_price ?? "") : (
                  <input value={String(item.unit_price ?? "")} onChange={(e) => updateLineItem(i, "unit_price", e.target.value)} style={{ width: 100, textAlign: "right" }} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ marginTop: 16 }}>
        <FieldInput label="Payment terms" value={String(data.payment_terms ?? "")} readOnly={readOnly} highlight={isNull(data.payment_terms)} onChange={(v) => updateField("payment_terms", v)} />
        <FieldInput label="Currency" value={String(data.currency ?? "")} readOnly={readOnly} highlight={isNull(data.currency)} onChange={(v) => updateField("currency", v)} />
        <FieldInput label="Contract reference" value={String(data.contract_reference ?? "")} readOnly={readOnly} highlight={isNull(data.contract_reference)} onChange={(v) => updateField("contract_reference", v)} />
      </div>

      {!readOnly && (
        <div style={{ marginTop: 16, display: "flex", gap: 12 }}>
          <button onClick={onSave} disabled={saving}>
            {saving ? "Saving…" : "Save edits"}
          </button>
          <button onClick={onApprove} disabled={approving} style={{ background: "#16a34a", color: "white", border: "none", padding: "8px 16px", borderRadius: 4, cursor: "pointer" }}>
            {approving ? "Approving…" : "Approve"}
          </button>
        </div>
      )}
    </div>
  );
}

function Home() {
  const { contractor, token, logout } = useAuth();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [extracting, setExtracting] = useState<number | null>(null);
  const [viewExtraction, setViewExtraction] = useState<ExtractionData | null>(null);
  const [editData, setEditData] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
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
  const [invDueDate, setInvDueDate] = useState("");
  const [invCurrency, setInvCurrency] = useState("USD");
  const [invNotes, setInvNotes] = useState("");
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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function extractDoc(docId: number) {
    setError("");
    setExtracting(docId);
    try {
      const res = await fetch(`/api/documents/${docId}/extract`, {
        method: "POST",
        headers: headers(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Extraction failed (${res.status})`);
      }
      setDocs((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, extraction_status: "pending" } : d)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Extraction failed");
    } finally {
      setExtracting(null);
    }
  }

  async function showExtraction(docId: number) {
    if (viewExtraction?.document_id === docId) {
      setViewExtraction(null);
      setEditData(null);
      return;
    }
    const res = await fetch(`/api/documents/${docId}/extraction`, {
      headers: headers(),
    });
    if (res.ok) {
      const ext: ExtractionData = await res.json();
      setViewExtraction(ext);
      setEditData(ext.status === "pending" ? structuredClone(ext.extracted_data) : null);
    }
  }

  async function saveExtraction() {
    if (!viewExtraction || !editData) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/documents/${viewExtraction.document_id}/extraction`, {
        method: "PUT",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ extracted_data: editData }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Save failed (${res.status})`);
      }
      const updated: ExtractionData = await res.json();
      setViewExtraction(updated);
      setEditData(structuredClone(updated.extracted_data));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function approveExtraction() {
    if (!viewExtraction) return;
    setApproving(true);
    setError("");
    try {
      const res = await fetch(`/api/documents/${viewExtraction.document_id}/extraction/approve`, {
        method: "POST",
        headers: headers(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Approve failed (${res.status})`);
      }
      const { extraction }: { extraction: ExtractionData } = await res.json();
      setViewExtraction(extraction);
      setEditData(null);
      setDocs((prev) =>
        prev.map((d) => (d.id === extraction.document_id ? { ...d, extraction_status: "approved" } : d)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approve failed");
    } finally {
      setApproving(false);
    }
  }

  async function openInvoiceForm() {
    setShowInvoiceForm(true);
    setError("");
    try {
      const res = await fetch("/api/customers", { headers: headers() });
      if (res.ok) setCustomers(await res.json());
    } catch {}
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
    setInvCustomerId(customerId);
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
    setInvDueDate(inv.due_date);
    setInvCurrency(inv.currency);
    setInvNotes(inv.notes ?? "");
  }

  function updateLineItem(index: number, field: keyof LineItemDraft, value: string) {
    setInvLineItems((prev) => prev.map((li, i) => i === index ? { ...li, [field]: value } : li));
  }

  function resetInvoiceForm() {
    setShowInvoiceForm(false);
    setEditingInvoiceId(null);
    setInvCustomerId("");
    setInvTemplateId("");
    setInvLineItems([{ description: "", quantity: "1", unit_price: "" }]);
    setInvBillingStart("");
    setInvBillingEnd("");
    setInvDueDate("");
    setInvCurrency("USD");
    setInvNotes("");
  }

  async function createInvoice() {
    setError("");
    if (!invCustomerId || !invDueDate) {
      setError("Customer and due date are required");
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
          line_items: invLineItems.filter((li) => li.description).map((li) => ({
            description: li.description,
            quantity: Number(li.quantity) || 1,
            unit_price: Number(li.unit_price) || 0,
          })),
          billing_period_start: invBillingStart || null,
          billing_period_end: invBillingEnd || null,
          ...(editingInvoiceId ? {} : { issue_date: new Date().toISOString().slice(0, 10) }),
          due_date: invDueDate,
          currency: invCurrency,
          notes: invNotes || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Save failed (${res.status})`);
      }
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
        {error && <p style={{ color: "red" }}>{error}</p>}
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
                  {extracting === d.id ? (
                    <span>Extracting…</span>
                  ) : d.extraction_status === "pending" || d.extraction_status === "approved" ? (
                    <>
                      {d.extraction_status === "approved" && (
                        <span style={{ color: "green", marginRight: 8, fontWeight: "bold" }}>Approved</span>
                      )}
                      <button onClick={() => showExtraction(d.id)}>
                        {viewExtraction?.document_id === d.id ? "Hide" : "View"} extraction
                      </button>
                    </>
                  ) : d.extraction_status === "failed" ? (
                    <span style={{ color: "red" }}>Failed</span>
                  ) : (
                    <button onClick={() => extractDoc(d.id)}>Extract</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {viewExtraction?.extracted_data && (
        <ExtractionForm
          data={viewExtraction.status === "pending" && editData ? editData : viewExtraction.extracted_data}
          readOnly={viewExtraction.status !== "pending"}
          status={viewExtraction.status}
          saving={saving}
          approving={approving}
          onChange={setEditData}
          onSave={saveExtraction}
          onApprove={approveExtraction}
        />
      )}

      <div style={{ marginTop: 32 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
          <h2 style={{ margin: 0 }}>Invoices</h2>
          <button onClick={() => { resetInvoiceForm(); openInvoiceForm(); }}>New invoice</button>
        </div>

        {showInvoiceForm && (
          <div style={{ padding: 16, border: "1px solid #ccc", borderRadius: 8, marginBottom: 24 }}>
            <h3 style={{ marginTop: 0 }}>{editingInvoiceId ? "Edit invoice" : "Create invoice"}</h3>

            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Customer</label>
              <select value={invCustomerId} onChange={(e) => onCustomerChange(e.target.value)} style={{ width: "100%", padding: 6 }}>
                <option value="">Select customer…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>

            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Template</label>
              <select value={invTemplateId} onChange={(e) => onTemplateChange(e.target.value)} disabled={!invCustomerId} style={{ width: "100%", padding: 6 }}>
                <option value="">No template</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>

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
                      <input value={li.description} onChange={(e) => updateLineItem(i, "description", e.target.value)} style={{ width: "100%" }} />
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      <input type="number" value={li.quantity} onChange={(e) => updateLineItem(i, "quantity", e.target.value)} style={{ width: 80, textAlign: "right" }} />
                    </td>
                    <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>
                      <input type="number" value={li.unit_price} onChange={(e) => updateLineItem(i, "unit_price", e.target.value)} style={{ width: 100, textAlign: "right" }} />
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
              <div>
                <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Billing period start</label>
                <input type="date" value={invBillingStart} onChange={(e) => setInvBillingStart(e.target.value)} style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Billing period end</label>
                <input type="date" value={invBillingEnd} onChange={(e) => setInvBillingEnd(e.target.value)} style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Due date *</label>
                <input type="date" value={invDueDate} onChange={(e) => setInvDueDate(e.target.value)} required style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Currency</label>
                <input value={invCurrency} onChange={(e) => setInvCurrency(e.target.value)} style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <label style={{ display: "block", fontWeight: 500, marginBottom: 2 }}>Notes</label>
              <textarea value={invNotes} onChange={(e) => setInvNotes(e.target.value)} rows={3} style={{ width: "100%", padding: 6, boxSizing: "border-box" }} />
            </div>

            <div style={{ marginTop: 16, display: "flex", gap: 12 }}>
              <button onClick={createInvoice} disabled={creatingInvoice} style={{ background: "#2563eb", color: "white", border: "none", padding: "8px 16px", borderRadius: 4, cursor: "pointer" }}>
                {creatingInvoice ? "Saving…" : editingInvoiceId ? "Save invoice" : "Create invoice"}
              </button>
              <button onClick={resetInvoiceForm}>Cancel</button>
            </div>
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
