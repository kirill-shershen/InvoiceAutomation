import { test, expect, type Page } from "@playwright/test";
import { FULL, invoice, mockApi } from "./mock";

async function upload(page: Page) {
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles({
    name: "acme-november.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
}

const notFound = (page: Page) => page.getByText("Not found in the document", { exact: true });

test("upload opens a pre-filled editor and Save and approve creates an Approved invoice", async ({ page }) => {
  const calls = await mockApi(page);
  await test.step("Upload the example", async () => {
    await upload(page);
    await expect(page.getByRole("heading", { name: "Reading acme-november.pdf" })).toBeVisible();
  });
  await test.step("Editor is filled from the document", async () => {
    await expect(page).toHaveURL(/\/invoices\/new\?document=7$/);
    await expect(page.getByRole("heading", { name: "Check the invoice" })).toBeVisible();
    await expect(page.getByText("Filled in from acme-november.pdf.")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Customer", exact: true })).toHaveValue("1");
    await expect(page.getByLabel("Description, line 1")).toHaveValue("Development");
    await expect(page.getByLabel("Unit price, line 2")).toHaveValue("120");
    await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
    await expect(page.getByLabel("Issue date")).toHaveValue("2026-11-30");
    await expect(page.getByLabel("Due date")).toHaveValue("2026-12-30");
    await expect(page.getByLabel("Billing period start")).toHaveValue("2026-11-01");
    await expect(page.getByLabel("Billing period end")).toHaveValue("2026-11-30");
    await expect(notFound(page)).toHaveCount(0);
    await expect(page.getByLabel("Template")).toHaveCount(0);
  });
  await test.step("Save and approve", async () => {
    await page.getByRole("button", { name: "Save and approve" }).click();
    await expect(page).toHaveURL(/\/invoices\/50$/);
    await expect(page.locator(".page-head .badge")).toHaveText("Approved");
    await expect(page.getByText("INV-0050 saved and approved. Its PDF is ready.")).toBeVisible();
  });
  expect(calls.filter((c) => c.path === "/api/documents/7/extract")).toHaveLength(1);
  const save = calls.find((c) => c.method === "POST" && c.path === "/api/invoices")!.body as Record<string, unknown>;
  expect(save).toMatchObject({
    document_id: 7, customer_id: 1, currency: "EUR", issue_date: "2026-11-30", due_date: "2026-12-30",
    billing_period_start: "2026-11-01", billing_period_end: "2026-11-30", notes: "Thank you for your business",
  });
  expect(save.line_items).toHaveLength(2);
});

test("values the document lacks are listed, highlighted, and block Save until filled", async ({ page }) => {
  const calls = await mockApi(page, { extract: { status: 201, body: {
    ...FULL, due_date: null, line_items: [FULL.line_items[0], { description: "Hosting", quantity: 1 }],
  } } });
  await upload(page);
  const due = page.getByLabel("Due date");
  await expect(page.getByText("2 things need you.")).toBeVisible();
  const todo = page.getByRole("complementary", { name: "Invoice summary" }).getByRole("listitem");
  await expect(todo).toHaveText(["Due date", "Line 2: unit price"]);
  await expect(due).toHaveValue("");
  await expect(notFound(page)).toHaveCount(1);
  await expect(page.getByText("Not found", { exact: true })).toHaveCount(1);
  await expect(due).toHaveCSS("border-color", "rgb(240, 180, 41)");

  await test.step("Save with the due date empty sends nothing", async () => {
    await page.getByRole("button", { name: "Save and approve" }).click();
    await expect(page.getByText("Enter the due date.")).toBeVisible();
    await page.getByRole("alert").getByRole("button", { name: "Due date" }).click();
    await expect(due).toBeFocused();
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/invoices")).toBe(false);
  });

  await due.fill("2026-12-30");
  await expect(notFound(page)).toHaveCount(0);
  await page.getByLabel("Unit price, line 2").fill("120");
  await expect(page.getByText("Not found", { exact: true })).toHaveCount(0);
  await expect(todo).toHaveCount(0);
});

test("an unknown customer can be added from the editor", async ({ page }) => {
  const calls = await mockApi(page, { extract: { status: 201, body: {
    ...FULL, customer: { name: "Beta GmbH", email: "ap@beta.test", address: "Berlin" },
  } } });
  await upload(page);
  await expect(page.getByText("isn't one of your customers yet")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Beta GmbH");
  await expect(page.getByLabel("Billing email")).toHaveValue("ap@beta.test");
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("Berlin");
  await page.getByRole("button", { name: "Add customer" }).click();
  await expect(page.getByRole("combobox", { name: "Customer", exact: true })).toHaveValue("2");
  await expect(page.getByRole("button", { name: "Add customer" })).toHaveCount(0);
  expect(calls.find((c) => c.path === "/api/customers" && c.method === "POST")!.body)
    .toEqual({ name: "Beta GmbH", email: "ap@beta.test", address: "Berlin" });
});

test("a failed extraction opens the editor with Retry reading and every field highlighted", async ({ page }) => {
  await mockApi(page, { extract: { status: 502, body: { detail: "LLM extraction failed: overloaded" } } });
  await upload(page);
  await expect(page.getByText("We couldn't read acme-november.pdf")).toBeVisible();
  await expect(page.getByText("LLM extraction failed: overloaded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry reading" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Customer", exact: true })).toHaveValue("");
  // Customer, 4 dates, currency, notes; and the 3 line item cells.
  await expect(notFound(page)).toHaveCount(7);
  await expect(page.getByText("Not found", { exact: true })).toHaveCount(3);
});

test("a duplicate refusal keeps the form and names the existing invoice", async ({ page }) => {
  await mockApi(page, {
    invoices: [invoice(3, "sent")],
    createInvoice: { status: 409, body: { detail: "Duplicate of invoice INV-0003 (same customer, billing period and amount)" } },
  });
  await upload(page);
  await page.getByRole("button", { name: "Save and approve" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("This looks like a duplicate of INV-0003");
  await expect(alert).toContainText("Duplicate of invoice INV-0003 (same customer, billing period and amount)");
  await expect(alert.getByRole("link", { name: "Open INV-0003" })).toHaveAttribute("href", "/invoices/3");
  await expect(page).toHaveURL(/\/invoices\/new\?document=7$/);
  await expect(page.getByLabel("Description, line 1")).toHaveValue("Development");
});
