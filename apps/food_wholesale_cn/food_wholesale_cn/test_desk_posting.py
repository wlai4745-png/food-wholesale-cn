"""Native invoice, stock reservation and picker checks. All writes are rolled back."""

from unittest.mock import patch
from uuid import uuid4

import frappe
from frappe.utils import add_days, getdate

from erpnext.stock.doctype.stock_entry.stock_entry_utils import make_stock_entry

from . import desk_data, sales, settings


def _check_plain_goods(customer, warehouse):
    """Exercise real non-batch Bin stock, primary box units and per-side item flags."""
    supplier = frappe.db.get_value("Supplier", {"supplier_name": "示例食品供应商"})
    assert supplier
    group = frappe.db.get_value("Item", "SM-BG", "item_group")
    prefix = "QA-" + uuid4().hex[:12]
    # Suffix, primary unit, sale/purchase flags, on-hand quantity.
    cases = [("UNIT", "盒", 1, 1, 7), ("BOX", "箱", 1, 1, 2),
             ("BUY", "盒", 0, 1, 0), ("SELL", "盒", 1, 0, 0)]
    for suffix, unit, sell, buy, qty in cases:
        code = f"{prefix}-{suffix}"
        frappe.get_doc(dict(
            doctype="Item", item_code=code, item_name=code, item_group=group, stock_uom=unit,
            is_stock_item=1, has_batch_no=0, has_serial_no=0, is_sales_item=sell, is_purchase_item=buy,
            uoms=[dict(uom=unit, conversion_factor=1)], barcodes=[dict(barcode=code + "-1", uom=unit)],
        )).insert()
        if qty:
            receipt = make_stock_entry(item_code=code, qty=qty, rate=5, to_warehouse=warehouse)
            assert receipt.docstatus == 1

    selling = {r["item_code"]: r for r in desk_data.goods(customer=customer)}
    buying = {r["item_code"]: r for r in desk_data.goods(supplier=supplier)}
    for suffix, unit, sell, buy, qty in cases:
        code = f"{prefix}-{suffix}"
        for catalogue, allowed in ((selling, sell), (buying, buy)):
            assert (code in catalogue) == bool(allowed), suffix
            if allowed:
                row = catalogue[code]
                assert not row["has_batch_no"] and row["case_size"] == 0
                assert row["stock_uom"] == unit and row["available"] == qty
                assert row["barcodes"] == [dict(barcode=code + "-1", uom=unit)]
    assert all(r["unit_price"] is None and r["case_price"] is None for r in buying.values())
    return dict(checked=len(cases), unit_stock=selling[prefix + "-UNIT"]["available"],
                box_stock=selling[prefix + "-BOX"]["available"], side_filters=True)


def _check_expired_stock(warehouse):
    """Only the new rollback fixture changes expiry. Existing batches stay untouched."""
    code = "QA-EXP-" + uuid4().hex[:12]
    day = getdate()
    frappe.get_doc(dict(
        doctype="Item", item_code=code, item_name=code, stock_uom="盒",
        item_group=frappe.db.get_value("Item", "SM-BG", "item_group"),
        is_stock_item=1, has_batch_no=1, has_expiry_date=1, create_new_batch=0,
    )).insert()
    batch = frappe.get_doc(dict(
        doctype="Batch", item=code, batch_id=code, manufacturing_date=add_days(day, -10),
        expiry_date=add_days(day, 31),
    )).insert()
    make_stock_entry(item_code=code, qty=6, rate=5, to_warehouse=warehouse, batch_no=batch.name)
    assert sales.available_qty(code) == 6
    assert not any(r["item"] == code for r in desk_data._alerts(day))
    for disabled in (0, 1):
        batch.db_set({"expiry_date": add_days(day, -2), "disabled": disabled}, notify=False)
        rows = [r for r in desk_data._alerts(day) if r["batch"] == batch.name]
        assert len(rows) == 1 and rows[0]["days"] == -2 and rows[0]["qty"] == 6
        assert sales.available_qty(code) == 0
    return dict(days=-2, on_hand=6, sellable=0, disabled_checked=True)


def _check_supplier_advance():
    company = settings.default_company()
    supplier = frappe.db.get_value("Supplier", {"supplier_name": "示例食品供应商"})
    def ledger():
        return desk_data.party("Supplier", supplier)

    before = ledger()
    payment = frappe.get_doc(dict(
        doctype="Payment Entry", payment_type="Pay", party_type="Supplier", party=supplier,
        company=company, posting_date=getdate(), mode_of_payment="现金",
        paid_from=settings.payment_account("现金"),
        paid_to=frappe.get_cached_value("Company", company, "default_payable_account"),
        paid_amount=11.25, received_amount=11.25, source_exchange_rate=1, target_exchange_rate=1,
    )).insert()
    assert ledger() == before  # drafts do not enter the history
    payment.submit()
    after = ledger()
    last = after["history"][0]
    assert last["doctype"] == "Payment Entry" and last["name"] == payment.name
    assert last["payment_type"] == "Pay" and last["amount"] == 11.25
    assert after["balance"] == before["balance"] - 11.25
    return last["amount"]


def run():
    if (frappe.local.site != "food.localhost" or frappe.session.user != "Administrator"
            or not frappe.db.get_default("food_demo_seeded")
            or str(frappe.db.get_default("food_desk_enabled")) != "1"):
        frappe.throw("仅允许在已启用商贸工作台的本机体验站运行。", frappe.PermissionError)
    warehouse = settings.warehouse()
    code = "SM-BG"
    customer = frappe.db.get_value("Customer", {"customer_name": "惠民便利店"})
    assert customer and frappe.get_meta("Sales Invoice").has_field("custom_food_handler")
    assert frappe.get_meta("Sales Invoice Item").has_field("custom_food_note")

    def stock():
        actual, reserved = frappe.db.get_value("Bin", {"item_code": code, "warehouse": warehouse},
                                               ["actual_qty", "reserved_stock"])
        return actual, reserved or 0, sales.available_qty(code)

    def lines(qty):
        return [dict(item_code=code, qty=qty, uom="盒")]

    def native_invoice(qty, update_stock):
        rows = sales._priced_rows(customer, lines(qty))
        inv = sales._document("Sales Invoice", customer, rows, warehouse)
        inv.posting_date = inv.due_date = getdate()
        inv.update_stock = update_stock
        inv.is_pos = 0
        inv.custom_food_handler = frappe.session.user
        inv.items[0].custom_food_note = "商贸工作台回滚测试"
        # Deliberately leave batch picking to ERPNext's own automatic allocator.
        return inv

    def snapshot():
        return {dt: frappe.db.count(dt) for dt in (
            "Sales Invoice", "Sales Order", "Stock Reservation Entry", "Serial and Batch Bundle",
            "GL Entry", "Stock Ledger Entry", "Item", "Item Barcode", "UOM Conversion Detail",
            "Stock Entry", "Stock Entry Detail", "Bin", "Batch", "Serial and Batch Entry",
            "Payment Entry", "Payment Ledger Entry",
        )}

    before = stock()
    counts = snapshot()
    assert before[2] >= 2
    states = []
    with patch.object(frappe.db, "commit", side_effect=AssertionError("Commit forbidden in rollback test")):
        try:
            plain_goods = _check_plain_goods(customer, warehouse)
            expired = _check_expired_stock(warehouse)
            advance = _check_supplier_advance()
            invoice = native_invoice(1, 0)
            for expected, action in enumerate((invoice.insert, invoice.submit, invoice.cancel)):
                action()
                saved = frappe.get_doc("Sales Invoice", invoice.name)
                assert saved.docstatus == expected and saved.update_stock == 0
                assert saved.custom_food_handler == frappe.session.user
                assert saved.items[0].custom_food_note == "商贸工作台回滚测试"
                assert stock() == before
                states.append(int(saved.docstatus))

            sales.reserve(customer, lines(before[2] - 1), getdate())
            actual, reserved, free = stock()
            assert actual == before[0] and reserved == before[1] + before[2] - 1 and free == 1
            competing = native_invoice(2, 1)
            try:
                competing.insert()
                competing.submit()
            except frappe.ValidationError as error:
                message = str(error).lower()
                if not any(word in message for word in (
                    "available qty", "insufficient stock", "reserved for", "预留", "库存不足", "可用数量",
                )):
                    raise
                blocked = type(error).__name__
            else:
                raise AssertionError("Native invoice consumed stock reserved for another order")
        finally:
            frappe.db.rollback()
    assert stock() == before and snapshot() == counts
    return dict(docstatus=states, no_stock_change=True, actual=actual, reserved=reserved,
                available=free, requested=2, rejected=blocked, restored=before[2],
                plain_goods=plain_goods, expired=expired, supplier_advance=advance, rolled_back=True)
