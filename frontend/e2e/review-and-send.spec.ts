import { test, expect } from "@playwright/test";
import { invoice, mockApi } from "./mock";

const posts = (calls: { method: string; path: string }[], suffix: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(suffix));

test("a Draft is reviewed on its invoice page and approved once", async ({ page }) => {
  const calls = await mockApi(page, { invoices: [invoice(44, "draft")] });
  await page.goto("/invoices");
  await test.step("Review opens the invoice page", async () => {
    await page.getByRole("link", { name: "Review" }).click();
    await expect(page).toHaveURL(/\/invoices\/44$/);
    await expect(page.getByRole("article", { name: "Invoice preview" })).toContainText("Development");
  });
  await test.step("Approve", async () => {
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.locator(".page-head .badge")).toHaveText("Approved");
  });
  expect(posts(calls, "/approve")).toHaveLength(1);
});

test("Send asks for confirmation; Cancel and Escape send nothing", async ({ page }) => {
  const calls = await mockApi(page, { invoices: [invoice(42, "approved")] });
  await page.goto("/invoices/42");
  const dialog = page.getByRole("dialog", { name: "Send INV-0042?" });

  await test.step("Cancel", async () => {
    await page.getByRole("button", { name: "Send invoice" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("billing@acme.test");
    await expect(dialog).toContainText("INV-0042.pdf");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });
  await test.step("Escape", async () => {
    await page.getByRole("button", { name: "Send invoice" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
  expect(posts(calls, "/send")).toHaveLength(0);

  await test.step("Confirm", async () => {
    await page.getByRole("button", { name: "Send invoice" }).click();
    await dialog.getByRole("button", { name: "Send invoice" }).click();
    await expect(page.locator(".page-head .badge")).toHaveText("Sent");
    await expect(page.getByText("INV-0042 sent to billing@acme.test")).toBeVisible();
  });
  expect(posts(calls, "/send")).toHaveLength(1);
});

test("Send in the invoice list opens the confirmation on the invoice page", async ({ page }) => {
  const calls = await mockApi(page, { invoices: [invoice(42, "approved")] });
  await page.goto("/invoices");
  await page.getByRole("link", { name: "Send" }).click();
  await expect(page).toHaveURL(/\/invoices\/42$/);
  await expect(page.getByRole("dialog", { name: "Send INV-0042?" })).toBeVisible();
  expect(posts(calls, "/send")).toHaveLength(0);
});

test("a failed send keeps the invoice Approved and offers Try again", async ({ page }) => {
  await mockApi(page, { invoices: [invoice(42, "approved")],
    send: { status: 502, body: { detail: "Email delivery failed: timed out" } } });
  await page.goto("/invoices/42");
  await page.getByRole("button", { name: "Send invoice" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send invoice" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The email didn't go out");
  await expect(alert).toContainText("Email delivery failed: timed out");
  await expect(page.locator(".page-head .badge")).toHaveText("Approved");
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("dialog", { name: "Send INV-0042?" })).toBeVisible();
});

test("no screen scrolls sideways at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, { invoices: [invoice(44, "draft"), invoice(42, "approved")] });
  for (const path of ["/invoices", "/upload", "/invoices/new", "/invoices/42", "/invoices/44/edit", "/invoices/42/edit", "/documents", "/recurring"]) {
    await page.goto(path);
    await page.locator("main h1").waitFor();
    await page.waitForLoadState("networkidle");
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, path).toBeLessThanOrEqual(390);
  }
});
