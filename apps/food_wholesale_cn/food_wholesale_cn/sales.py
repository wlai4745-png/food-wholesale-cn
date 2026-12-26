"""Sales posting for one food store. The caller owns auth, idempotency and the transaction.

All exceptions must escape the request so Frappe rolls back every document in it.
No writes to the stock ledger, Bin or accounting ledgers are made by this app.
"""

from collections import defaultdict
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

import frappe
from frappe.utils import getdate, now_datetime

from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice
from erpnext.stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle import get_auto_batch_nos
from erpnext.stock.doctype.stock_reservation_entry.stock_reservation_entry import (
    get_serial_batch_entries_for_voucher,
    get_sre_details_for_voucher,
)
from erpnext.stock.serial_batch_bundle import SerialBatchCreation

from . import settings


def _money(value):
    try:
        amount = Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if amount.is_finite():
            return amount
    except InvalidOperation:
        pass
    frappe.throw("无有效金额，请检查商品价格。")


def _positive_integer(value, label):
    try:
        number = Decimal(str(value))
        if number.is_finite() and 0 < number <= 2_147_483_647 and number == number.to_integral_value():
            return int(number)
    except InvalidOperation:
        pass
    frappe.throw(f"{label}必须为正整数。")


def _factor(item, uom):
    if uom == item.stock_uom and uom != "箱":
        return 1
    if uom == "箱" and item.stock_uom != "箱":
        sizes = [u.conversion_factor for u in item.uoms if u.uom == "箱"]
        if len(sizes) == 1:
            return _positive_integer(sizes[0], "箱规")
    frappe.throw(f"商品 {item.name} 未配置该销售单位或箱规。")


def _priced_rows(customer, items):
    if (
        not isinstance(customer, str)
        or not customer
        or frappe.db.get_value("Customer", customer, "disabled") != 0
    ):
        frappe.throw("客户不存在或已停用。")
    if not isinstance(items, list) or not items:
        frappe.throw("请先选择商品。")

    # Combine duplicate scans only within one commercial unit. Box and piece
    # prices are independent, even if two rows refer to the same stock item.
    quantities = defaultdict(int)
    for row in items:
        if not isinstance(row, dict) or not all(
            isinstance(row.get(k), str) and row[k].strip() for k in ("item_code", "uom")
        ):
            frappe.throw("商品或销售单位无效。")
        quantities[row["item_code"], row["uom"]] += _positive_integer(row.get("qty"), "销售数量")

    rows = []
    for (code, uom), qty in quantities.items():
        item = frappe.get_cached_doc("Item", code)
        if (
            item.disabled or not item.is_sales_item or not item.is_stock_item
            or not item.has_batch_no or item.has_serial_no
        ):
            frappe.throw(f"商品 {code} 不是可销售的批次食品。")
        factor = _factor(item, uom)
        stock_qty = _positive_integer(qty * factor, "折算数量")
        rate = _money(settings.selling_price(customer, code, uom))
        if rate <= 0:
            frappe.throw(f"商品 {code} 未设置有效售价。")
        rows.append(frappe._dict(
            item_code=code, uom=uom, qty=qty, rate=float(rate), amount=float(rate * qty),
            stock_uom=item.stock_uom, conversion_factor=factor, stock_qty=stock_qty,
        ))
    return rows


def _total(rows):
    return float(sum(_money(row.amount) for row in rows))


def quote(customer, items):
    rows = _priced_rows(customer, items)
    keys = ("item_code", "uom", "qty", "rate", "amount")
    return {"total": _total(rows), "lines": [{k: row[k] for k in keys} for row in rows]}


def _bin(code, warehouse, lock):
    filters = {"item_code": code, "warehouse": warehouse}
    fields = ["actual_qty", "reserved_stock", "modified"]
    current = frappe.db.get_value("Bin", filters, fields, as_dict=True, for_update=lock)
    if lock and current:
        # An earlier nonlocking read can have established a repeatable-read
        # snapshot before a competing checkout committed. Never plan batches
        # against such a stale snapshot.
        snapshot = frappe.db.get_value("Bin", filters, fields, as_dict=True)
        if current != snapshot:
            frappe.throw("库存刚刚发生变化，请刷新后重试。")
    return current


def _eligible_batches(code, names, pickup_day, *, lock):
    if not names:
        return {}
    batches = frappe.db.get_values(
        "Batch", {"item": code, "name": ["in", sorted(names)]},
        ["name", "disabled", "manufacturing_date", "expiry_date"],
        order_by="name", as_dict=True, for_update=lock,
    )
    return {
        lot.name: getdate(lot.expiry_date) for lot in batches
        if not lot.disabled and lot.expiry_date and getdate(lot.expiry_date) >= pickup_day
        and (not lot.manufacturing_date or getdate(lot.manufacturing_date) <= getdate())
    }


def _lots(code, warehouse, pickup_day, *, lock):
    balance = _bin(code, warehouse, lock)
    if not balance:
        return {}
    # Bin.reserved_stock includes quantity-only reservations too. The batch
    # API has already deducted batch-specific reservations from each lot.
    limit = int(balance.actual_qty - (balance.reserved_stock or 0))
    if limit <= 0:
        return {}
    batches = get_auto_batch_nos(frappe._dict(
        company=settings.default_company(), item_code=code, warehouse=warehouse,
        based_on="Expiry", expiry_from=pickup_day, posting_datetime=now_datetime(),
    ))
    by_name = {batch.batch_no: int(batch.qty) for batch in batches}
    expiry = _eligible_batches(code, by_name, pickup_day, lock=lock)
    result = {}
    for name in sorted(expiry, key=lambda key: (expiry[key], key)):
        qty = min(limit, by_name[name])
        if qty > 0:
            result[name] = qty
            limit -= qty
        if not limit:
            break
    return result


def available_qty(item_code):
    """Sellable whole stock units today, without reserving or locking them."""
    return sum(_lots(item_code, settings.warehouse(), getdate(), lock=False).values())


def _allocate(rows, warehouse, pickup_day):
    # All writers lock Bin in the same order. Both UOM rows consume a shared
    # pool so one unit can never be promised twice in a mixed order.
    pools = {
        code: _lots(code, warehouse, pickup_day, lock=True)
        for code in sorted({row.item_code for row in rows})
    }
    for row in rows:
        pool = pools[row.item_code]
        need = row.stock_qty
        row.lots = {}
        for batch, available in pool.items():
            take = min(need, available)
            if take:
                row.lots[batch] = take
                pool[batch] -= take
                need -= take
            if not need:
                break
        if need:
            frappe.throw(f"商品 {row.item_code} 可售库存不足，缺 {need} {row.stock_uom}，请核对预留及到期日。")


def _document(doctype, customer, rows, warehouse):
    doc = frappe.new_doc(doctype)
    doc.update({
        "company": settings.default_company(), "customer": customer, "set_warehouse": warehouse,
        "currency": "CNY", "price_list_currency": "CNY", "conversion_rate": 1, "plc_conversion_rate": 1,
        "selling_price_list": settings.price_list(), "ignore_pricing_rule": 1, "disable_rounded_total": 1,
    })
    for row in rows:
        doc.append("items", {
            "item_code": row.item_code, "qty": row.qty, "uom": row.uom,
            "stock_uom": row.stock_uom, "conversion_factor": row.conversion_factor,
            "rate": row.rate, "price_list_rate": row.rate, "warehouse": warehouse,
        })
    return doc


def _post(doc, expected_total):
    doc.insert()
    if doc.currency != "CNY" or _money(doc.grand_total) != _money(expected_total):
        frappe.throw("单据金额与确认价不一致，请检查售价、税费和折扣。")
    doc.submit()
    if _money(doc.grand_total) != _money(expected_total):
        frappe.throw("提交后金额发生变化，本次操作已中止。")


def _settle(invoice, payment_mode):
    account = settings.payment_account(payment_mode)
    payment = get_payment_entry("Sales Invoice", invoice.name, bank_account=account)
    if payment.paid_to != account or payment.payment_type != "Receive":
        frappe.throw("收款科目与收款方式不符。")
    payment.mode_of_payment = payment_mode
    # The reference identifies the store receipt, not a gateway transaction.
    payment.reference_no = invoice.name
    payment.reference_date = getdate()
    payment.insert()
    payment.submit()
    remaining = frappe.db.get_value("Sales Invoice", invoice.name, "outstanding_amount")
    if (
        _money(remaining) != 0 or _money(payment.received_amount) != _money(invoice.grand_total)
        or _money(payment.unallocated_amount) != 0
    ):
        frappe.throw("本单未足额结清，请核对实收金额。")
    return {"invoice": invoice.name, "payment": payment.name, "total": float(_money(invoice.grand_total))}


def checkout(customer, items, payment_mode):
    rows = _priced_rows(customer, items)
    warehouse = settings.warehouse()
    _allocate(rows, warehouse, getdate())
    invoice = _document("Sales Invoice", customer, rows, warehouse)
    invoice.is_pos = 0
    invoice.update_stock = 1
    invoice.posting_date = invoice.due_date = getdate()
    for line, row in zip(invoice.items, rows, strict=True):
        bundle = SerialBatchCreation({
            "company": invoice.company, "item_code": row.item_code, "warehouse": warehouse,
            "voucher_type": "Sales Invoice", "type_of_transaction": "Outward",
            "qty": row.stock_qty, "batches": row.lots, "do_not_submit": True,
        }).make_serial_and_batch_bundle()
        line.use_serial_batch_fields = 0
        line.serial_and_batch_bundle = bundle.name
    _post(invoice, _total(rows))
    return _settle(invoice, payment_mode)


def _verify_reserved(order):
    reserved = defaultdict(int)
    needed_until = max(getdate(), getdate(order.delivery_date))
    for entry in get_sre_details_for_voucher("Sales Order", order.name):
        if entry.warehouse != settings.warehouse() or entry.reservation_based_on != "Serial and Batch":
            frappe.throw("预留仓库或批次不匹配，请重新接单。")
        lots = get_serial_batch_entries_for_voucher(entry.name)
        names = {lot.batch_no for lot in lots}
        valid = _eligible_batches(entry.item_code, names, needed_until, lock=True)
        if names != set(valid) or sum(lot.qty for lot in lots) != entry.reserved_qty:
            frappe.throw("预留批次已过期、停用或数量不足，请重新接单。")
        reserved[entry.voucher_detail_no] += entry.reserved_qty
    if reserved != {row.name: row.stock_qty for row in order.items}:
        frappe.throw("订单未足量预留，不能确认或提货。")


def reserve(customer, items, delivery_date):
    day = getdate(delivery_date)
    if not delivery_date or not day or day < getdate():
        frappe.throw("请选择今天或以后的自提日期。")
    rows = _priced_rows(customer, items)
    warehouse = settings.warehouse()
    _allocate(rows, warehouse, day)
    order = _document("Sales Order", customer, rows, warehouse)
    order.order_type = "Sales"
    order.transaction_date = getdate()
    order.delivery_date = day
    for line in order.items:
        line.delivery_date = day
        line.reserve_stock = 1
    order.insert()
    # ERPNext's automatic reservation selects by today's expiry. Defer the
    # reservation until after submit to assign lots still valid on pickup day.
    order.reserve_stock = 0
    order.submit()
    if _money(order.grand_total) != _money(_total(rows)):
        frappe.throw("订单金额与报价不一致，请核对价格。")
    for line, row in zip(order.items, rows, strict=True):
        entry = frappe.new_doc("Stock Reservation Entry")
        entry.update({
            "company": order.company, "warehouse": warehouse, "item_code": row.item_code,
            "voucher_type": order.doctype, "voucher_no": order.name, "voucher_detail_no": line.name,
            "stock_uom": row.stock_uom, "available_qty": row.stock_qty, "voucher_qty": row.stock_qty,
            "reserved_qty": row.stock_qty, "has_batch_no": 1, "reservation_based_on": "Serial and Batch",
        })
        for batch, qty in row.lots.items():
            entry.append("sb_entries", {"batch_no": batch, "qty": qty, "warehouse": warehouse})
        entry.insert()
        entry.submit()
    _verify_reserved(order)
    return {"order": order.name, "total": _total(rows)}


def _open_order(name):
    order = frappe.get_doc("Sales Order", name, for_update=True)
    if (order.docstatus != 1 or order.company != settings.default_company()
            or order.status in {"Closed", "On Hold", "Completed"} or order.per_delivered or order.per_billed):
        frappe.throw("订单状态已变化，不能重复提货或取消。")
    for code in sorted({row.item_code for row in order.items}):
        _bin(code, settings.warehouse(), True)
    return order


def pickup(order, payment_mode):
    order = _open_order(order)
    _verify_reserved(order)
    delivery = make_delivery_note(order.name, kwargs={"for_reserved_stock": True})
    delivered = defaultdict(int)
    for row in delivery.items:
        if row.warehouse != settings.warehouse() or row.against_sales_order != order.name:
            frappe.throw("提货仓库与预留订单不符。")
        delivered[row.so_detail] += row.qty * row.conversion_factor
    if delivered != {row.name: row.stock_qty for row in order.items}:
        frappe.throw("仅支持整单提货，请核对出库数量。")
    _post(delivery, order.grand_total)
    if get_sre_details_for_voucher("Sales Order", order.name):
        frappe.throw("出库后仍有未核销的预留库存，请核对提货数量。")
    invoice = make_sales_invoice(delivery.name)
    invoice.is_pos = 0
    invoice.update_stock = 0
    invoice.disable_rounded_total = 1
    _post(invoice, order.grand_total)
    return {**_settle(invoice, payment_mode), "delivery": delivery.name}


def cancel(order):
    order = _open_order(order)
    order.cancel()
    if get_sre_details_for_voucher("Sales Order", order.name):
        frappe.throw("订单预留未释放，请核对库存。")
    return {"order": order.name}
