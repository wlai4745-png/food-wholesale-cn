"""Full offline refunds for store sales. One request, one Frappe transaction.

The caller authorizes the original store sale and confirms an offline refund.
No cash transfer or payment-platform request is made here.
"""

import frappe
from frappe.utils import getdate, nowtime

from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.controllers.sales_and_purchase_return import make_return_doc
from erpnext.stock.serial_batch_bundle import get_batch_nos

from . import settings
from .sales import _money


def _original(doctype, name):
    if not isinstance(name, str) or not name:
        frappe.throw("缺少原始单号。")
    doc = frappe.get_doc(doctype, name, for_update=True)
    if (
        doc.docstatus != 1 or doc.is_return or doc.company != settings.default_company()
        or doc.currency != "CNY" or not doc.items or _money(doc.grand_total) <= 0
    ):
        frappe.throw("仅支持本店已提交的正向销售单据。")
    prior = frappe.db.get_value(
        doctype, {"return_against": doc.name, "is_return": 1, "docstatus": ["<", 2]},
        "name", for_update=True,
    )
    if prior:
        frappe.throw("原单已有退货记录或退货草稿，不能重复整退。")
    return doc


def _receipt_account(sale, mode):
    if sale.is_pos or _money(sale.outstanding_amount) != 0:
        frappe.throw("仅支持本店已结清的线下整单销售。")
    refs = frappe.db.get_values(
        "Payment Entry Reference",
        {"parenttype": "Payment Entry", "reference_doctype": "Sales Invoice",
         "reference_name": sale.name, "docstatus": 1},
        ["parent", "allocated_amount"], as_dict=True, for_update=True,
    )
    payments = {ref.parent for ref in refs}
    total = _money(sale.grand_total)
    if len(payments) != 1 or sum(_money(ref.allocated_amount) for ref in refs) != total:
        frappe.throw("原单无唯一足额收款记录，请先核查收款。")
    receipt = frappe.get_doc("Payment Entry", payments.pop(), for_update=True)
    if (
        receipt.docstatus != 1 or receipt.company != sale.company
        or receipt.payment_type != "Receive" or receipt.party_type != "Customer"
        or receipt.party != sale.customer or receipt.mode_of_payment != mode
        or _money(receipt.received_amount) != total or receipt.paid_to != settings.payment_account(mode)
    ):
        frappe.throw("退款方式、科目或金额与原收款不匹配。")
    return receipt.paid_to


def _check_rows(source, target, reference, sign):
    """Check a bijection by original row id, including same SKU in two UOMs."""
    remaining = {line.name: line for line in source.items}
    for line in target.items:
        original = remaining.pop(line.get(reference), None)
        if (
            not original or line.item_code != original.item_code or line.uom != original.uom
            or line.qty != sign * original.qty or line.conversion_factor != original.conversion_factor
            or _money(line.rate) != _money(original.rate)
        ):
            frappe.throw("单据关联、原价或原数量不一致，无法整单退货。")
    if remaining:
        frappe.throw("原单明细不完整，无法整单退货。")


def _delivery(sale):
    notes = {line.delivery_note for line in sale.items if line.delivery_note}
    if sale.update_stock:
        if notes or any(line.dn_detail for line in sale.items):
            frappe.throw("现售单与出库单重复关联，请核查原单。")
        return None
    if len(notes) != 1 or any(not line.delivery_note for line in sale.items):
        frappe.throw("无法唯一确定原自提出库单。")
    delivery = _original("Delivery Note", notes.pop())
    if delivery.customer != sale.customer or _money(delivery.grand_total) != _money(sale.grand_total):
        frappe.throw("原自提出库单与销售单不匹配。")
    _check_rows(delivery, sale, "dn_detail", 1)
    return delivery


def _stock_batches(doc, warehouse, reference=None):
    """Read the posted ledger, including every batch of a split line."""
    ledgers = frappe.db.get_values(
        "Stock Ledger Entry",
        {"voucher_type": doc.doctype, "voucher_no": doc.name, "is_cancelled": 0},
        ["voucher_detail_no", "item_code", "warehouse", "actual_qty", "serial_and_batch_bundle"],
        as_dict=True,
    )
    remaining = {line.name: line for line in doc.items}
    result = {}
    for entry in ledgers:
        line = remaining.pop(entry.voucher_detail_no, None)
        if (
            not line or entry.warehouse != warehouse or entry.item_code != line.item_code
            or not entry.serial_and_batch_bundle or entry.actual_qty != -line.stock_qty
        ):
            frappe.throw("原单与库存流水不匹配，请核查仓库、批次和数量。")
        batches = get_batch_nos(entry.serial_and_batch_bundle)
        if not batches or sum(row.qty for row in batches.values()) != entry.actual_qty:
            frappe.throw("库存批次数量与原单不一致。")
        key = line.get(reference) if reference else line.name
        result[key] = {name: abs(row.qty) for name, row in batches.items()}
    if remaining:
        frappe.throw("原单缺少批次库存流水。")
    return result


def _reverse(source, quarantine, stock):
    credit = make_return_doc(source.doctype, source.name)
    reference = "dn_detail" if source.doctype == "Delivery Note" else "sales_invoice_item"
    credit.posting_date = getdate()
    credit.posting_time = nowtime()
    credit.set_posting_time = 1
    if source.doctype == "Delivery Note":
        credit.issue_credit_note = 0  # issue one linked credit against the paid invoice below
    else:
        credit.is_pos = 0
        credit.update_stock = int(stock)
        credit.update_outstanding_for_self = 1
        credit.disable_rounded_total = 1
        credit.due_date = credit.posting_date
    if stock:
        credit.set_warehouse = quarantine
        for line in credit.items:
            line.warehouse = quarantine
            # ERPNext creates a fresh inward bundle from the referenced source
            # row at submit, preserving quantities and original valuation.
            line.serial_and_batch_bundle = None
            line.use_serial_batch_fields = 0
            line.batch_no = line.serial_no = None
    credit.insert()
    _check_rows(source, credit, reference, -1)
    if (
        not credit.is_return or credit.return_against != source.name
        or _money(credit.grand_total) != -_money(source.grand_total)
    ):
        frappe.throw("退货金额或关联单据与原单不符。")
    credit.submit()
    if stock:
        before = _stock_batches(source, settings.warehouse())
        if _stock_batches(credit, quarantine, reference) != before:
            frappe.throw("待验仓入库批次与原销售批次不符。")
    return credit


def refund(invoice, payment_mode):
    """Reverse stock once, issue one credit, then settle it on the original account."""
    sale = _original("Sales Invoice", invoice)
    account = _receipt_account(sale, payment_mode)
    delivery = _delivery(sale)
    quarantine = settings.quarantine()
    if delivery:
        _reverse(delivery, quarantine, stock=True)
    credit = _reverse(sale, quarantine, stock=delivery is None)
    total = _money(sale.grand_total)
    payment = get_payment_entry("Sales Invoice", credit.name, bank_account=account)
    if (
        payment.payment_type != "Pay" or payment.paid_from != account
        or payment.party != sale.customer or _money(payment.paid_amount) != total
    ):
        frappe.throw("退款凭证与原单不一致。")
    payment.mode_of_payment = payment_mode
    payment.reference_no = credit.name
    payment.reference_date = getdate()
    payment.insert()
    payment.submit()
    outstanding = frappe.db.get_value("Sales Invoice", credit.name, "outstanding_amount")
    if _money(outstanding) != 0 or _money(payment.unallocated_amount) != 0:
        frappe.throw("退款未完整核销，请核查结算。")
    return {"credit_note": credit.name, "refund_payment": payment.name, "total": float(total)}
