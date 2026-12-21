import type { Page, Route } from "@playwright/test";

export const ACME = { id: 1, name: "Acme Ltd", email: "billing@acme.test", address: "1 Main St" };
export const FULL = {
  customer: { name: "ACME LTD", email: "billing@acme.test", address: "1 Main St" },
  line_items: [
    { description: "Development", quantity: 40, unit_price: 85 },
    { description: "Hosting", quantity: 1, unit_price: 120 },
  ],
  currency: "EUR",
  issue_date: "2026-11-30",
  due_date: "2026-12-30",
  billing_period_start: "2026-11-01",
  billing_period_end: "2026-11-30",
  notes: "Thank you for your business",
};

export function invoice(id: number, status: string, extra: Record<string, unknown> = {}) {
  return {
    id, invoice_number: `INV-${String(id).padStart(4, "0")}`, customer_id: 1, customer_name: "Acme Ltd",
    template_id: 9, recurring_schedule_id: null, status, billing_period_start: "2026-11-01",
    billing_period_end: "2026-11-30", issue_date: "2026-11-30", due_date: "2026-12-30", currency: "EUR",
    notes: null, total_amount: 3520, sent_at: null, created_at: "2026-11-30T10:00:00",
    line_items: [{ id: 1, description: "Development", quantity: 40, unit_price: 88, line_total: 3520 }],
    ...extra,
  };
}

type Reply = { status: number; body: unknown };
export interface MockOptions {
  extract?: Reply;
  invoices?: ReturnType<typeof invoice>[];
  createInvoice?: Reply;
  send?: Reply;
}

// In-memory API. Records every request; answers from the options and the invoices it holds.
export async function mockApi(page: Page, opts: MockOptions = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const customers = [ACME];
  const invoices = [...(opts.invoices ?? [])];
  await page.addInitScript(() => {
    localStorage.setItem("token", "t");
    localStorage.setItem("contractor", JSON.stringify({ id: 1, email: "me@x.test", name: "Maya Contractor" }));
  });
  await page.route("**/api/**", async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const body = ["POST", "PUT", "PATCH"].includes(method) && !path.endsWith("upload") ? req.postDataJSON() : null;
    calls.push({ method, path, body });
    const json = (status: number, data: unknown) => route.fulfill({ status, json: data });
    const byId = (id: string) => invoices.find((i) => i.id === Number(id));

    if (path === "/api/documents/upload")
      return json(201, { id: 7, filename: "acme-november.pdf", content_type: "application/pdf",
                         uploaded_at: "2026-12-01T10:00:00", extraction_status: null });
    if (path === "/api/documents/7/extract") {
      await new Promise((r) => setTimeout(r, 300)); // the model call takes a moment
      const ex = opts.extract ?? { status: 201, body: FULL };
      return json(ex.status, ex.status === 201
        ? { id: 1, document_id: 7, status: "pending", extracted_data: ex.body, approved_at: null, created_at: "" }
        : ex.body);
    }
    if (path === "/api/customers" && method === "POST") {
      const c = { id: customers.length + 1, ...(body as object) };
      customers.push(c as typeof ACME);
      return json(201, c);
    }
    if (path === "/api/customers") return json(200, customers);
    if (path === "/api/invoices" && method === "POST") {
      if (opts.createInvoice) return json(opts.createInvoice.status, opts.createInvoice.body);
      const inv = invoice(50, "approved");
      invoices.push(inv);
      return json(201, inv);
    }
    if (path === "/api/invoices") return json(200, invoices);
    let m = path.match(/^\/api\/invoices\/(\d+)$/);
    if (m && !byId(m[1])) return json(404, { detail: "Invoice not found" });
    if (m && method === "PUT") {
      const { line_items, ...rest } = body as Record<string, unknown>;
      Object.assign(byId(m[1])!, rest, line_items ? { line_items } : {});
      return json(200, byId(m[1]));
    }
    if (m && method === "DELETE") {
      invoices.splice(invoices.indexOf(byId(m[1])!), 1);
      return route.fulfill({ status: 204 });
    }
    if (m) return json(200, byId(m[1]));
    m = path.match(/^\/api\/invoices\/(\d+)\/approve$/);
    if (m) { Object.assign(byId(m[1])!, { status: "approved" }); return json(200, byId(m[1])); }
    m = path.match(/^\/api\/invoices\/(\d+)\/send$/);
    if (m) {
      await new Promise((r) => setTimeout(r, 200));
      if (opts.send) return json(opts.send.status, opts.send.body);
      Object.assign(byId(m[1])!, { status: "sent", sent_at: "2026-12-21T10:00:00" });
      return json(200, byId(m[1]));
    }
    return json(200, []);
  });
  return calls;
}
