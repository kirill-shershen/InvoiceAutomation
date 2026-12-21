import { test, expect } from "@playwright/test";
import { FULL, invoice, mockApi } from "./mock";

const WIRE = {
  beneficiary_name: "Maya Contractor", beneficiary_address: "5 Elm St, Berlin", bank_name: "Deutsche Bank",
  bank_address: "Taunusanlage 12, Frankfurt", account_number: "DE89370400440532013000", swift_bic: "DEUTDEFF",
  routing_number: null, payment_reference: "INV-0042",
};
const calls = (all: { method: string; path: string; body: unknown }[], method: string) => all.filter((c) => c.method === method);

test("an Approved invoice's wire details are edited and it stays Approved", async ({ page }) => {
  const all = await mockApi(page, { invoices: [invoice(42, "approved", { wire_details: WIRE })] });
  await page.goto("/invoices/42");
  const preview = page.getByRole("article", { name: "Invoice preview" });
  await test.step("The preview shows the wire details", async () => {
    const wire = preview.getByRole("region", { name: "Wire details" });
    await expect(wire).toContainText("SWIFT/BIC");
    await expect(wire).toContainText("DEUTDEFF");
    await expect(wire).not.toContainText("Routing number");
  });
  await test.step("Edit and save", async () => {
    await page.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/invoices\/42\/edit$/);
    await expect(page.getByText("Saving updates the PDF. The invoice stays approved")).toBeVisible();
    await page.getByLabel("SWIFT/BIC").fill("COBADEFF");
    await page.getByLabel("Routing number (ABA)").fill("021000021");
    await page.getByRole("button", { name: "Save changes" }).click();
  });
  await test.step("Back on the invoice page", async () => {
    await expect(page).toHaveURL(/\/invoices\/42$/);
    await expect(page.getByText("INV-0042 saved. Its PDF is updated.")).toBeVisible();
    await expect(page.locator(".page-head .badge")).toHaveText("Approved");
    await expect(preview).toContainText("COBADEFF");
    await expect(preview).toContainText("021000021");
  });
  const put = calls(all, "PUT");
  expect(put).toHaveLength(1);
  expect((put[0].body as { wire_details: Record<string, string> }).wire_details).toMatchObject({
    swift_bic: "COBADEFF", routing_number: "021000021", bank_name: "Deutsche Bank" });
});

test("a new invoice starts with the newest invoice's wire details, without its reference", async ({ page }) => {
  await mockApi(page, { invoices: [invoice(42, "sent", { wire_details: WIRE })] });
  await page.goto("/invoices/new");
  await expect(page.getByLabel("Account number / IBAN")).toHaveValue("DE89370400440532013000");
  await expect(page.getByLabel("Bank address")).toHaveValue("Taunusanlage 12, Frankfurt");
  await expect(page.getByLabel("Payment reference")).toHaveValue("");
});

test("an upload fills the wire details from the document's bank details", async ({ page }) => {
  await mockApi(page, { extract: { status: 201, body: { ...FULL,
    sender: { name: "Maya Contractor", address: "5 Elm St", bank_details: "IBAN: GB33BUKB20201555555555, SWIFT: BUKBGB22, Bank: Barclays" } } } });
  await page.goto("/upload");
  await page.locator("input[type=file]").setInputFiles({ name: "acme-november.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(page.getByLabel("Account number / IBAN")).toHaveValue("GB33BUKB20201555555555");
  await expect(page.getByLabel("SWIFT/BIC")).toHaveValue("BUKBGB22");
  await expect(page.getByLabel("Bank name")).toHaveValue("Barclays");
  await expect(page.getByLabel("Beneficiary name")).toHaveValue("Maya Contractor");
});

test("Delete asks for confirmation; Cancel and Escape delete nothing", async ({ page }) => {
  const all = await mockApi(page, { invoices: [invoice(44, "draft"), invoice(42, "approved")] });
  await page.goto("/invoices/44");
  const dialog = page.getByRole("dialog", { name: "Delete INV-0044?" });
  await test.step("Cancel and Escape", async () => {
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toContainText("You can't undo this");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Delete" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
  expect(calls(all, "DELETE")).toHaveLength(0);
  await test.step("Confirm", async () => {
    await page.getByRole("button", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete invoice" }).click();
    await expect(page).toHaveURL(/\/invoices$/);
    await expect(page.getByText("INV-0044 deleted")).toBeVisible();
    await expect(page.getByRole("link", { name: "INV-0044" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "INV-0042" })).toBeVisible();
  });
  expect(calls(all, "DELETE").map((c) => c.path)).toEqual(["/api/invoices/44"]);
});

test("a Sent invoice offers no Edit or Delete", async ({ page }) => {
  await mockApi(page, { invoices: [invoice(42, "sent", { sent_at: "2026-12-21T10:00:00" })] });
  await page.goto("/invoices/42");
  await expect(page.getByText("Sent invoices can't be edited or deleted.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
});
