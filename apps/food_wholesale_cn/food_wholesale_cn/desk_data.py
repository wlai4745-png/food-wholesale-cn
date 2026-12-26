"""Read-only views for the local, single-company CNY Desk."""

from decimal import Decimal, ROUND_HALF_UP

import frappe
from frappe.desk.reportview import validate_filters
from frappe.query_builder.functions import Count, IfNull, Sum
from frappe.utils import add_days, date_diff, getdate, now_datetime
from pypika import Case

from erpnext.stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle import get_auto_batch_nos
from erpnext.accounts.utils import get_balance_on

from . import sales, settings


_LIST_FIELDS = {
    "Sales Invoice": ("grand_total", "outstanding_amount"),
    "Purchase Receipt": ("grand_total", "per_billed"),
    "Payment Entry": ("paid_amount", "unallocated_amount"),
}


def _company():
    settings.check_staff(manager=True)
    if frappe.local.site != "food.localhost" or str(frappe.db.get_default("food_desk_enabled")) != "1":
        frappe.throw("商贸工作台未启用。", frappe.PermissionError)
    company = settings.default_company()
    frappe.has_permission("Company", "read", company, throw=True)
    return company


def _party_name(kind, name):
    if kind not in ("Customer", "Supplier") or not isinstance(name, str) or not name:
        frappe.throw("请选择客户或供应商。")
    frappe.has_permission(kind, "read", name, throw=True)
    return name


def _sum(doctype, filters, field):
    result = frappe.get_list(
        doctype, fields=[{"SUM": field, "as": "total"}], filters=filters, order_by=None
    )
    return (result[0].total or 0) if result else 0


def _balance(kind, name, company):
    # Include unallocated advances and credit notes, not only unpaid invoice rows.
    frappe.has_permission("GL Entry", "read", throw=True)
    balance = get_balance_on(party_type=kind, party=name, company=company,
                             in_account_currency=False, date=getdate(), apply_gl_entry_permissions=True)
    return balance if kind == "Customer" else -balance


def _alerts(day):
    warehouse = settings.warehouse()
    frappe.has_permission("Warehouse", "read", warehouse, throw=True)
    batches = frappe.get_list(
        "Batch", fields=["name", "item", "expiry_date"],
        filters=[["expiry_date", "is", "set"], ["expiry_date", "<=", add_days(day, 30)]],
        order_by="expiry_date asc, name asc", limit=0,
    )
    if not batches:
        return []
    # One stock-level lookup for all visible batches. Expired, disabled and
    # reserved stock still needs attention until it physically leaves the store.
    levels = get_auto_batch_nos(frappe._dict(
        warehouse=warehouse, batch_no=[b.name for b in batches], posting_datetime=now_datetime(),
        for_stock_levels=True, ignore_reserved_stock=True,
    ))
    on_hand = {row.batch_no: row.qty for row in levels}
    return [
        dict(batch=b.name, item=b.item, expiry=b.expiry_date,
             days=date_diff(b.expiry_date, day), qty=on_hand[b.name])
        for b in batches if on_hand.get(b.name, 0) > 0
    ]


@frappe.whitelist(methods=["POST"])
def metrics():
    company = _company()
    day = getdate()
    posted = dict(company=company, docstatus=1)
    today = dict(posted, posting_date=day)
    receipts = dict(today, party_type="Customer")
    # Counter sales create Payment Entries. POS invoices can also carry their own cash settlement.
    received = (
        _sum("Payment Entry", dict(receipts, payment_type="Receive"), "base_received_amount")
        - _sum("Payment Entry", dict(receipts, payment_type="Pay"), "base_paid_amount")
        + _sum("Sales Invoice", dict(today, is_pos=1), "base_paid_amount")
        - _sum("Sales Invoice", dict(today, is_pos=1), "base_change_amount")
    )
    rows = frappe.get_list(
        "Sales Invoice", filters=posted,
        fields=["name", "customer_name", "grand_total", "status", "posting_date"],
        order_by="posting_date desc, creation desc", limit=6,
    )
    alerts = _alerts(day)
    return dict(
        sales=_sum("Sales Invoice", today, "base_grand_total"),
        received=received,
        unpaid=_sum("Sales Invoice", posted, "outstanding_amount"),
        pending=len(frappe.get_list("Food Booking", filters={"status": "待接单"}, limit=0)),
        date=day, expiring=len(alerts), alerts=alerts,
        recent=[dict(name=r.name, customer=r.customer_name, amount=r.grand_total,
                     status=r.status, date=r.posting_date) for r in rows],
    )


def _last_prices(company, customer, supplier):
    if not (customer or supplier):
        return {}
    filters = dict(company=company, docstatus=1, is_return=0)
    filters["customer" if customer else "supplier"] = customer or supplier
    rows = frappe.get_list(
        "Sales Invoice" if customer else "Purchase Receipt",
        filters=filters,
        fields=["posting_date", "items.item_code", "items.uom", "items.base_rate"],
        order_by="posting_date desc, creation desc, items.idx asc", limit=0,
    )
    result = {}
    for row in rows:
        result.setdefault(row.item_code, row)
    return result


@frappe.whitelist(methods=["POST"])
def goods(customer="", supplier=""):
    company = _company()
    if customer and supplier:
        frappe.throw("仅可选择一个往来单位。")
    if customer:
        _party_name("Customer", customer)
    if supplier:
        _party_name("Supplier", supplier)
    warehouse = settings.warehouse()
    frappe.has_permission("Warehouse", "read", warehouse, throw=True)
    for dt in ("Item", "Batch"):
        frappe.has_permission(dt, "read", throw=True)
    if not supplier:
        frappe.has_permission("Item Price", "read", throw=True)
    last = _last_prices(company, customer, supplier)
    filters = dict(disabled=0, is_stock_item=1, has_serial_no=0)
    filters["is_purchase_item" if supplier else "is_sales_item"] = 1
    items = frappe.get_list("Item", filters=filters, fields=["name", "has_batch_no"],
                            order_by="item_code", limit=0)
    plain = [item.name for item in items if not item.has_batch_no]
    # The counter's FEFO allocator deliberately returns zero without batches.
    # Plain stock only needs its warehouse balance minus stock reservations.
    free = {}
    if plain:
        bins = frappe.get_list("Bin", filters={"warehouse": warehouse, "item_code": ["in", plain]},
                               fields=["item_code", "actual_qty", "reserved_stock"], limit=0)
        free = {b.item_code: max(0, b.actual_qty - (b.reserved_stock or 0)) for b in bins}
    result = []
    for entry in items:
        code = entry.name
        item = frappe.get_cached_doc("Item", code)
        size = next((u.conversion_factor for u in item.uoms if u.uom == "箱"), 0) or 0
        if size < 1 or size != int(size) or item.stock_uom == "箱":
            size = 0
        row = last.get(code) or frappe._dict()
        result.append(dict(
            item_code=code, item_name=item.item_name, item_group=item.item_group,
            stock_uom=item.stock_uom, case_size=int(size), has_batch_no=item.has_batch_no,
            available=sales.available_qty(code) if item.has_batch_no else free.get(code, 0),
            unit_price=None if supplier else settings.selling_price(customer, code, item.stock_uom),
            case_price=None if supplier or not size else settings.selling_price(customer, code, "箱"),
            barcodes=[dict(barcode=b.barcode, uom=b.uom) for b in item.barcodes],
            last_price=row.base_rate, last_uom=row.uom, last_date=row.posting_date,
        ))
    return result


@frappe.whitelist(methods=["POST"])
def party(party_type, party):
    company = _company()
    name = _party_name(party_type, party)
    invoice = "Sales Invoice" if party_type == "Customer" else "Purchase Invoice"
    filters = {"company": company, "docstatus": 1, party_type.lower(): name}
    history = []
    for dt in ([invoice] if party_type == "Customer" else [invoice, "Purchase Receipt"]):
        fields = ["name", "posting_date", "creation", "grand_total"]
        if dt == invoice:
            fields.append("outstanding_amount")
        rows = frappe.get_list(dt, filters=filters, fields=fields,
                               order_by="posting_date desc, creation desc", limit=10)
        for row in rows:
            history.append(dict(date=row.posting_date, name=row.name, doctype=dt, amount=row.grand_total,
                                outstanding=row.outstanding_amount, creation=row.creation))
    payments = frappe.get_list(
        "Payment Entry", filters=dict(company=company, docstatus=1, party_type=party_type,
                                      party=name, payment_type=["in", ["Receive", "Pay"]]),
        fields=["name", "posting_date", "creation", "payment_type", "base_received_amount", "base_paid_amount"],
        order_by="posting_date desc, creation desc", limit=10,
    )
    for row in payments:
        amount = row.base_received_amount if row.payment_type == "Receive" else row.base_paid_amount
        history.append(dict(date=row.posting_date, name=row.name, doctype="Payment Entry",
                            payment_type=row.payment_type, amount=amount, outstanding=None, creation=row.creation))
    history.sort(key=lambda r: (r["date"], r["creation"]), reverse=True)
    return dict(balance=_balance(party_type, name, company), history=history[:10])


@frappe.whitelist(methods=["POST"])
def list_total(doctype, filters=None):
    company = _company()
    if not isinstance(doctype, str) or doctype not in _LIST_FIELDS:
        frappe.throw("不支持此列表。")
    filters = frappe.parse_json(filters) if isinstance(filters, str) else filters
    if filters is None:
        filters = []
    if not isinstance(filters, list) or any(
        not isinstance(f, list) or len(f) not in (3, 4, 5) for f in filters
    ):
        frappe.throw("请检查列表筛选条件。")
    filters = [f[:4] for f in filters]
    validate_filters(frappe._dict(doctype=doctype), filters)
    amount, balance = _LIST_FIELDS[doctype]
    # Preserve Frappe's field & row permission predicates. DISTINCT by document
    # before aggregation avoids double counting when several item rows match.
    visible = frappe.get_list(
        doctype, fields=["name", "docstatus", amount, balance],
        filters=[*filters, [doctype, "company", "=", company]], distinct=True,
        order_by=None, limit=0, run=False,
    ).as_("visible")
    value = visible[amount]
    remaining = IfNull(visible[balance], 0)
    if doctype == "Purchase Receipt":
        remaining = value * (100 - remaining) / 100
    unpaid = Case().when(visible.docstatus == 1, remaining).else_(0)
    return frappe.qb.from_(visible).select(
        Count("*").as_("count"), IfNull(Sum(value), 0).as_("amount"),
        IfNull(Sum(unpaid), 0).as_("unpaid"),
    ).run(as_dict=True)[0]


@frappe.whitelist(methods=["POST"])
def neighbor(doctype, name, direction):
    company = _company()
    if (not isinstance(doctype, str) or doctype not in (*_LIST_FIELDS, "Purchase Invoice", "Customer", "Item")
            or direction not in ("prev", "next") or not isinstance(name, str) or not name):
        frappe.throw("单据或方向无效。")
    base = {} if doctype in ("Customer", "Item") else {"company": company}
    here = frappe.get_list(doctype, filters=dict(base, name=name), pluck="creation", limit=1)
    if not here:
        frappe.throw("单据不存在或不可见。", frappe.PermissionError)
    op, order = ("<", "desc") if direction == "prev" else (">", "asc")
    for where in (dict(creation=here[0], name=[op, name]), dict(creation=[op, here[0]])):
        matches = frappe.get_list(doctype, filters=dict(base, **where), pluck="name",
                                  order_by=f"creation {order}, name {order}", limit=1)
        if matches:
            return matches[0]
    return None


def customer_debt(customer, company):
    """Jinja helper. Never expose account balances to users without Desk finance access."""
    if not customer or (frappe.session.user != "Administrator" and "System Manager" not in frappe.get_roles()):
        return None
    if str(frappe.db.get_default("food_desk_enabled")) != "1" or company != _company():
        return None
    _party_name("Customer", customer)
    return _balance("Customer", customer, company)


def delivery_lots(row):
    """Batch and expiry for a readable invoice line, including delivery-based sales."""
    if (frappe.local.site != "food.localhost" or row.doctype != "Sales Invoice Item"
            or not frappe.has_permission("Batch", "read")
            or not frappe.has_permission("Sales Invoice", "read", row.parent)):
        return ""
    source = row
    if row.dn_detail and row.delivery_note and frappe.has_permission("Delivery Note", "read", row.delivery_note):
        source = frappe.db.get_value("Delivery Note Item", {"name": row.dn_detail, "parent": row.delivery_note},
                                     ["batch_no", "serial_and_batch_bundle"], as_dict=True) or row
    batches = [source.batch_no] if source.batch_no else []
    if source.serial_and_batch_bundle and frappe.has_permission("Serial and Batch Bundle", "read", source.serial_and_batch_bundle):
        batches = frappe.get_all("Serial and Batch Entry", filters={"parent": source.serial_and_batch_bundle},
                                 pluck="batch_no") or batches
    if not batches:
        return ""
    lots = frappe.get_list("Batch", filters={"name": ["in", batches], "item": row.item_code},
                           fields=["name", "expiry_date"], order_by="expiry_date", limit=0)
    return "、".join(f"{lot.name} 至 {lot.expiry_date}" if lot.expiry_date else lot.name for lot in lots)


def rmb_upper(amount):
    """Chinese financial numerals rounded to fen without binary float arithmetic."""
    digits = "零壹贰叁肆伍陆柒捌玖"
    value = Decimal(str(amount or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    yuan, fraction = divmod(int(abs(value) * 100), 100)
    groups = []
    while yuan:
        yuan, block = divmod(yuan, 10000)
        groups.append(block)
    text = ""
    skipped = False
    for level, block in reversed(list(enumerate(groups))):
        if not block:
            skipped = True
            continue
        if text and (skipped or block < 1000):
            text += "零"
        segment = ""
        skipped = False
        for position in range(3, -1, -1):
            digit = block // (10**position) % 10
            if digit:
                if skipped:
                    segment += "零"
                segment += digits[digit] + ("", "拾", "佰", "仟")[position]
                skipped = False
            elif segment:
                skipped = True
        text += segment + ("", "万", "亿", "万亿", "亿亿", "万亿亿", "亿亿亿")[level]
        skipped = False
    text = ("负" if value < 0 else "") + (text or "零") + "元"
    jiao, fen = divmod(fraction, 10)
    if not fraction:
        return text + "整"
    if jiao:
        text += digits[jiao] + "角"
    elif groups:
        text += "零"
    if fen:
        text += digits[fen] + "分"
    return text
