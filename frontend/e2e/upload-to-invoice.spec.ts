import { test, expect, type Page, type Route } from "@playwright/test";

const ACME = { id: 1, name: "Acme Ltd", email: "billing@acme.test", address: "1 Main St" };
const FULL = {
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

// In-memory API: records every request body, answers /extract from the given fixture.
async function mockApi(page: Page, extract: { status: number; body: unknown }) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const customers = [ACME];
  const invoices: unknown[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("token", "t");
    localStorage.setItem("contractor", JSON.stringify({ id: 1, email: "me@x.test", name: "Contractor" }));
  });
  await page.route("**/api/**", async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.method() === "POST" && !path.endsWith("upload") ? req.postDataJSON() : null;
    calls.push({ method: req.method(), path, body });
    const json = (status: number, data: unknown) => route.fulfill({ status, json: data });
    if (path === "/api/documents/upload")
      return json(201, { id: 7, filename: "acme-november.pdf", content_type: "application/pdf",
                         uploaded_at: "2026-12-01T10:00:00", extraction_status: null });
    if (path === "/api/documents/7/extract") {
      await new Promise((r) => setTimeout(r, 300)); // the model call takes a moment
      return json(extract.status, extract.status === 201
        ? { id: 1, document_id: 7, status: "pending", extracted_data: extract.body, approved_at: null, created_at: "" }
        : extract.body);
    }
    if (path === "/api/customers" && req.method() === "POST") {
      const c = { id: customers.length + 1, ...(body as object) };
      customers.push(c as typeof ACME);
      return json(201, c);
    }
    if (path === "/api/customers") return json(200, customers);
    if (path === "/api/invoices" && req.method() === "POST") {
      const inv = { id: 50, invoice_number: "INV-0001", customer_name: "Acme Ltd", template_id: 9,
        recurring_schedule_id: null, billing_period_end: "2026-11-30", status: "approved", total_amount: 3520,
        issue_date: "2026-11-30", due_date: "2026-12-30", sent_at: null, created_at: "" };
      invoices.push(inv);
      return json(201, inv);
    }
    if (path === "/api/invoices") return json(200, invoices);
    return json(200, []);
  });
  return calls;
}

async function upload(page: Page) {
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles({
    name: "acme-november.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
}

const notFound = (page: Page) => page.getByText("Not found in the document");

test("upload opens a pre-filled form and Save creates an Approved invoice", async ({ page }) => {
  const calls = await mockApi(page, { status: 201, body: FULL });
  await test.step("Upload the example", async () => {
    await upload(page);
    await expect(page.getByText("Reading acme-november.pdf…")).toBeVisible();
  });
  await test.step("Form is filled from the document", async () => {
    await expect(page.getByRole("heading", { name: "Invoice from acme-november.pdf" })).toBeVisible();
    await expect(page.getByLabel("Customer")).toHaveValue("1");
    await expect(page.getByLabel("Description 1")).toHaveValue("Development");
    await expect(page.getByLabel("Unit price 2")).toHaveValue("120");
    await expect(page.getByLabel("Currency")).toHaveValue("EUR");
    await expect(page.getByLabel("Issue date *")).toHaveValue("2026-11-30");
    await expect(page.getByLabel("Due date *")).toHaveValue("2026-12-30");
    await expect(page.getByLabel("Billing period start")).toHaveValue("2026-11-01");
    await expect(page.getByLabel("Billing period end")).toHaveValue("2026-11-30");
    await expect(notFound(page)).toHaveCount(0);
    await expect(page.getByLabel("Template")).toHaveCount(0);
  });
  await test.step("Save", async () => {
    await page.getByRole("button", { name: "Save invoice" }).click();
    await expect(page.getByRole("heading", { name: "Invoice from acme-november.pdf" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.getByText("Invoice created")).toBeVisible();
  });
  const save = calls.find((c) => c.method === "POST" && c.path === "/api/invoices")!.body as Record<string, unknown>;
  expect(save).toMatchObject({
    document_id: 7, customer_id: 1, currency: "EUR", issue_date: "2026-11-30", due_date: "2026-12-30",
    billing_period_start: "2026-11-01", billing_period_end: "2026-11-30", notes: "Thank you for your business",
  });
  expect(save.line_items).toHaveLength(2);
});

test("values the document lacks are highlighted until typed", async ({ page }) => {
  await mockApi(page, { status: 201, body: {
    ...FULL, due_date: null, line_items: [FULL.line_items[0], { description: "Hosting", quantity: 1 }],
  } });
  await upload(page);
  const due = page.getByLabel("Due date *");
  await expect(due).toHaveValue("");
  await expect(page.getByLabel("Unit price 2")).toHaveValue("");
  await expect(notFound(page)).toHaveCount(2);
  await expect(due).toHaveCSS("border-color", "rgb(245, 158, 11)");
  await due.fill("2026-12-30");
  await expect(notFound(page)).toHaveCount(1);
  await page.getByLabel("Unit price 2").fill("120");
  await expect(notFound(page)).toHaveCount(0);
});

test("an unknown customer can be added from the form", async ({ page }) => {
  const calls = await mockApi(page, { status: 201, body: {
    ...FULL, customer: { name: "Beta GmbH", email: "ap@beta.test", address: "Berlin" },
  } });
  await upload(page);
  await expect(page.getByText("The document bills a customer you don't have yet.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Beta GmbH");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("ap@beta.test");
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("Berlin");
  await page.getByRole("button", { name: "Add customer" }).click();
  await expect(page.getByLabel("Customer")).toHaveValue("2");
  await expect(page.getByRole("button", { name: "Add customer" })).toHaveCount(0);
  expect(calls.find((c) => c.path === "/api/customers" && c.method === "POST")!.body)
    .toEqual({ name: "Beta GmbH", email: "ap@beta.test", address: "Berlin" });
});

test("a failed extraction opens an empty form with Retry", async ({ page }) => {
  await mockApi(page, { status: 502, body: { detail: "LLM extraction failed: overloaded" } });
  await upload(page);
  await expect(page.getByText("LLM extraction failed: overloaded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry extraction" }).first()).toBeVisible();
  await expect(page.getByLabel("Customer")).toHaveValue("");
  // Customer, 3 line item cells, 4 dates, currency, notes.
  await expect(notFound(page)).toHaveCount(10);
});
