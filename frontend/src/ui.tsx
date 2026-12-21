import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "./auth";

// ---------- API types (unchanged endpoints) ----------
export interface Doc {
  id: number;
  filename: string;
  content_type: string;
  uploaded_at: string;
  extraction_status: string | null;
}
export interface InvoiceListItem {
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
export interface LineItem { description: string; quantity: number; unit_price: number; line_total?: number }
export const WIRE_FIELDS = [
  ["beneficiary_name", "Beneficiary name"],
  ["beneficiary_address", "Beneficiary address"],
  ["bank_name", "Bank name"],
  ["bank_address", "Bank address"],
  ["account_number", "Account number / IBAN"],
  ["swift_bic", "SWIFT/BIC"],
  ["routing_number", "Routing number (ABA)"],
  ["payment_reference", "Payment reference"],
] as const;
export type WireKey = (typeof WIRE_FIELDS)[number][0];
export type WireDetails = Partial<Record<WireKey, string | null>>;
export interface Invoice extends InvoiceListItem {
  customer_id: number;
  billing_period_start: string | null;
  currency: string;
  notes: string | null;
  wire_details: WireDetails | null;
  line_items: LineItem[];
}
export interface Customer { id: number; name: string; email: string; address: string | null }
export interface Template {
  id: number;
  name: string;
  static_fields: { line_items?: LineItem[]; currency?: string; [key: string]: unknown };
}
export interface Schedule {
  id: number;
  customer_name: string;
  template_name: string;
  interval_months: number;
  next_run_at: string | null;
  is_active: boolean;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// fetch with the bearer token; throws ApiError with the API's detail text; logs out on 401.
export function useApi() {
  const { token, logout } = useAuth();
  return useCallback(async <T = unknown,>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> => {
    const { json, ...rest } = init;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (json !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body });
    if (res.status === 401) logout();
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(res.status, typeof err.detail === "string" ? err.detail : `Request failed (${res.status})`);
    }
    return res.status === 204 ? (undefined as T) : res.json();
  }, [token, logout]);
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

export function useDownloadPdf() {
  const { token } = useAuth();
  return async (id: number, number: string) => {
    const res = await fetch(`/api/invoices/${id}/pdf`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ApiError(res.status, `Download failed (${res.status})`);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `${number}.pdf`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
}

// ---------- Formatting ----------
export function money(n: number, currency?: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(n || 0);
  } catch {
    return `${(n || 0).toFixed(2)} ${currency}`; // a code Intl doesn't know
  }
}
export const amount = (n: number) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtDate = (s?: string | null) =>
  s ? new Date(s.slice(0, 10) + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
export const period = (a?: string | null, b?: string | null) =>
  a && b ? `${fmtDate(a).replace(/ \d{4}$/, "")} – ${fmtDate(b)}` : "";
export const today = () => new Date().toISOString().slice(0, 10);
export const lineTotal = (li: { quantity: number | string; unit_price: number | string }) =>
  (Number(li.quantity) || 0) * (Number(li.unit_price) || 0);

// ---------- Pieces ----------
const BADGE: Record<string, [string, string]> = {
  draft: ["draft", "Draft"], approved: ["approved", "Approved"], sent: ["sent", "Sent"],
  pending: ["pending", "Needs review"], failed: ["failed", "Couldn't read"], approved_doc: ["approved", "Invoice saved"],
  unread: ["draft", "Not read"],
};
export function Badge({ status }: { status: string }) {
  const [cls, label] = BADGE[status] ?? ["draft", status];
  return <span className={`badge ${cls}`}>{label}</span>;
}

export function PageHead({ title, sub, actions, crumb }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumb?: boolean }) {
  return (
    <div className="page-head">
      <div>
        {crumb && <div className="crumbs"><Link to="/invoices">Invoices</Link> /</div>}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Alert({ kind, title, children, action }: { kind: "warn" | "danger" | "info"; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === "danger" ? "alert" : undefined}>
      <div className="body"><strong>{title}</strong>{children}</div>
      {action}
    </div>
  );
}

export const Spinner = () => <span className="spin" aria-hidden="true" />;

const svg = (d: string, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const ICON = {
  up: svg("M10 13V3m-4 4 4-4 4 4M4 13v3h12v-3"),
  down: svg("M10 3v10m-4-4 4 4 4-4M4 16h12"),
  plus: svg("M10 4v12M4 10h12"),
  x: svg("M5 5l10 10M15 5 5 15"),
  check: svg("m4 10 4 4 8-8"),
  send: svg("M3 10 17 3l-4 14-3-6z"),
  doc: svg("M5 2h7l4 4v12H5z M12 2v4h4 M8 10h5 M8 13h5", 24),
  folder: svg("M3 5h5l2 2h7v9H3z", 18),
  repeat: svg("M4 10a6 6 0 0 1 10-4.5L16 7M16 3v4h-4M16 10a6 6 0 0 1-10 4.5L4 13M4 17v-4h4", 18),
  invoices: svg("M5 2h7l4 4v12H5z M12 2v4h4 M8 10h5 M8 13h5", 18),
};

export const FileIcon = ({ name, small }: { name: string; small?: boolean }) => {
  const docx = name.toLowerCase().endsWith(".docx");
  return <div className={`file-ic ${docx ? "docx" : ""} ${small ? "sm" : ""}`} aria-hidden="true">{docx ? "DOCX" : "PDF"}</div>;
};

// ---------- Toasts ----------
const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; msg: string }[]>([]);
  const push = useCallback((msg: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="toast">{t.msg}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
