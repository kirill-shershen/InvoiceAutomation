from pathlib import Path

from fpdf import FPDF

from app.models import Invoice

FONT_DIR = Path("/usr/share/fonts/truetype/dejavu")


def _lines(value, labels: bool = False) -> list[str]:
    """Flatten an extracted static field (str, dict or None) into printable lines."""
    if not value:
        return []
    if isinstance(value, dict):
        return [
            f"{k.replace('_', ' ').capitalize()}: {v}" if labels else str(v)
            for k, v in value.items()
            if v and not isinstance(v, dict)
        ]
    return [str(value)]


WIRE_LABELS = {
    "beneficiary_name": "Beneficiary",
    "beneficiary_address": "Beneficiary address",
    "bank_name": "Bank",
    "bank_address": "Bank address",
    "account_number": "Account / IBAN",
    "swift_bic": "SWIFT/BIC",
    "routing_number": "Routing (ABA)",
    "payment_reference": "Reference",
}


def wire_lines(wire: dict | None) -> list[str]:
    return [f"{label}: {wire[k]}" for k, label in WIRE_LABELS.items() if wire and wire.get(k)]


def render_invoice_pdf(invoice: Invoice) -> bytes:
    pdf = FPDF()
    pdf.add_page()
    if (FONT_DIR / "DejaVuSans.ttf").exists():
        pdf.add_font("Body", "", FONT_DIR / "DejaVuSans.ttf")
        pdf.add_font("Body", "B", FONT_DIR / "DejaVuSans-Bold.ttf")
        font, clean = "Body", str
    else:
        # ponytail: Helvetica is Latin-1 only; non-Latin text prints as "?" outside the Docker image
        font, clean = "Helvetica", lambda s: str(s).encode("latin-1", "replace").decode("latin-1")

    def text(s, size=10, bold=False, h=6):
        pdf.set_font(font, "B" if bold else "", size)
        pdf.multi_cell(0, h, clean(s), new_x="LMARGIN", new_y="NEXT")

    def block(title, lines):
        if lines:
            pdf.ln(3)
            text(title, bold=True)
            for line in lines:
                text(line)

    static = (invoice.template.static_fields if invoice.template else None) or {}
    sender = static.get("sender")
    sender_lines = [str(sender.get(k)) for k in ("name", "email", "address") if sender.get(k)] \
        if isinstance(sender, dict) else _lines(sender)
    bank = (sender.get("bank_details") if isinstance(sender, dict) else None) or static.get("bank_details")
    customer = invoice.customer

    text(f"Invoice {invoice.invoice_number}", size=20, bold=True, h=10)
    header = [f"Issue date: {invoice.issue_date}", f"Due date: {invoice.due_date}"]
    if invoice.billing_period_start and invoice.billing_period_end:
        header.append(f"Billing period: {invoice.billing_period_start} – {invoice.billing_period_end}")
    header += [f"Contract: {line}" for line in _lines(static.get("contract_reference"))]
    for line in header:
        text(line)

    block("From", sender_lines)
    block("Bill to", [x for x in (customer.name, customer.email, customer.address) if x])

    pdf.ln(4)
    pdf.set_font(font, "", 10)
    with pdf.table(col_widths=(90, 25, 35, 40), text_align=("LEFT", "RIGHT", "RIGHT", "RIGHT")) as table:
        table.row([clean(h) for h in ("Description", "Quantity", "Unit price", "Total")])
        for li in invoice.line_items:
            table.row([clean(li.description), f"{float(li.quantity):g}",
                       f"{float(li.unit_price):,.2f}", f"{float(li.line_total):,.2f}"])
    pdf.ln(2)
    pdf.set_font(font, "B", 12)
    pdf.cell(0, 8, clean(f"Total: {float(invoice.total_amount):,.2f} {invoice.currency}"),
             align="R", new_x="LMARGIN", new_y="NEXT")

    # Invoices saved before wire details existed fall back to the Template's extracted bank details.
    wire = wire_lines(invoice.wire_details) or _lines(bank, labels=True)
    block("Wire details", wire)
    block("Payment terms", _lines(static.get("payment_terms")))
    block("Notes", _lines(invoice.notes))
    return bytes(pdf.output())
