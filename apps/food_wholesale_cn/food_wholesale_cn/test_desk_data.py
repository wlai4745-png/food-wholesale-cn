"""Read-only integration checks for the existing local trial with Desk enabled."""

from datetime import datetime, time, timedelta
from math import isclose
from unittest.mock import patch

import frappe
from frappe.utils import getdate
from erpnext.stock.doctype.batch.batch import get_batch_qty

from . import desk_data as data, settings


def _assert_totals(doctype, company):
    amount, pending = data._LIST_FIELDS[doctype]
    fields = ["name", "docstatus", amount, pending, "posting_date"]
    docs = frappe.get_list(doctype, filters={"company": company}, fields=fields,
                           order_by="creation asc, name asc", limit=0)
    assert docs, f"No fixtures for {doctype}"
    day = str(docs[-1].posting_date)
    for filters, rows in (
        ([], docs),
        ([[doctype, "docstatus", "=", 1, False], [doctype, "posting_date", "between", [day, day]]],
         [d for d in docs if d.docstatus == 1 and str(d.posting_date) == day]),
        ([[doctype, "name", "=", "__NO_SUCH_FOOD_DEMO_DOC__"]], []),
    ):
        result = data.list_total(doctype, frappe.as_json(filters))
        assert result["count"] == len(rows)
        assert isclose(result.amount, sum(d[amount] for d in rows), abs_tol=0.001)
        unpaid = sum(
            d[amount] * (1 - (d[pending] or 0) / 100) if doctype == "Purchase Receipt" else d[pending] or 0
            for d in rows if d.docstatus == 1
        )
        assert isclose(result.unpaid, unpaid, abs_tol=0.001)
    assert data.neighbor(doctype, docs[0].name, "prev") is None
    if len(docs) > 1:
        assert data.neighbor(doctype, docs[0].name, "next") == docs[1].name
    return len(docs)


def _check_expiry():
    # Move only the query clock. Do not change dates or quantities on live batches.
    batch = "DEMO-2"  # already stocked 31 days before expiry
    expiry = frappe.db.get_value("Batch", batch, "expiry_date")
    expected = get_batch_qty(warehouse=settings.warehouse(), batch_no=batch,
                             for_stock_levels=True, ignore_reserved_stock=True)
    assert expected > 0
    for days in (31, 30, 0, -1):
        day = expiry - timedelta(days=days)
        with patch.object(data, "now_datetime", return_value=datetime.combine(day, time.max)):
            found = [row for row in data._alerts(day) if row["batch"] == batch]
        if days > 30:
            assert not found
        else:
            assert len(found) == 1 and found[0]["days"] == days and found[0]["qty"] == expected


def _check_payments(company, customer, history):
    rows = history["history"]
    assert len(rows) <= 10
    assert rows == sorted(rows, key=lambda r: (r["date"], r["creation"]), reverse=True)
    payments = {r["name"]: r for r in rows if r["doctype"] == "Payment Entry"}
    expected = frappe.get_list("Payment Entry", filters=dict(company=company, party_type="Customer",
                               party=customer, docstatus=1),
                               fields=["name", "payment_type", "base_received_amount", "base_paid_amount"])
    assert {p.payment_type for p in expected} == {"Receive", "Pay"}
    for p in expected:
        row = payments[p.name]
        assert row["outstanding"] is None and row["payment_type"] == p.payment_type
        assert row["amount"] == (p.base_received_amount if p.payment_type == "Receive" else p.base_paid_amount)
    assert set(payments) == {p.name for p in expected}
    return len(payments)


def _check_print():
    from .desk_cn import FORMAT
    doc = frappe.get_doc("Sales Invoice", "ACC-SINV-2026-00001")
    html = frappe.render_template(frappe.db.get_value("Print Format", FORMAT, "html"), {"doc": doc})
    assert "制单人　试用店员" in html and "经手人　试用店员" in html and "clerk@example.com" not in html
    assert "1箱　3盒　2袋" in html and "壹佰零叁元整" in html


def run():
    assert frappe.local.site == "food.localhost" and frappe.session.user == "Administrator"
    manager = frappe.session.user
    try:
        company = settings.default_company()
        counts = {dt: _assert_totals(dt, company) for dt in data._LIST_FIELDS}
        dashboard = data.metrics()
        net = frappe.get_list("Sales Invoice",
                              filters=dict(company=company, posting_date=getdate(), docstatus=1),
                              pluck="base_grand_total", limit=0)
        assert isclose(dashboard["sales"], sum(net), abs_tol=0.001)
        assert dashboard["expiring"] == len(dashboard["alerts"])
        assert all(a["qty"] > 0 for a in dashboard["alerts"])
        _check_expiry()
        _check_print()
        customer = "惠民便利店"
        supplier = frappe.get_list("Purchase Receipt", filters=dict(company=company, docstatus=1),
                                    pluck="supplier", limit=1)[0]
        history = data.party("Customer", customer)
        assert history["history"] and history["balance"] == data.customer_debt(customer, company)
        payment_count = _check_payments(company, customer, history)
        assert data.party("Supplier", supplier)["history"]
        milk = next(p for p in data.goods(customer=customer) if p["item_code"] == "SM-NN")
        assert milk["case_size"] == 24 and milk["last_price"] is not None
        assert {b["barcode"] for b in milk["barcodes"]} >= {"SM101", "SM102"}
        assert any(p["last_price"] for p in data.goods(supplier=supplier))
        assert data.rmb_upper(103) == "壹佰零叁元整"
        assert data.rmb_upper(-100000001.01) == "负壹亿零壹元零壹分"
        assert data.rmb_upper("1.995") == "贰元整"
        frappe.set_user("clerk@example.com")
        assert data.customer_debt(customer, company) is None
        blocked = 0
        for fn, args in ((data.party, ("Customer", customer)), (data.goods, (customer,)),
                         (data.metrics, ()), (data.list_total, ("Sales Invoice",)),
                         (data.neighbor, ("Customer", customer, "next"))):
            try:
                fn(*args)
            except frappe.PermissionError:
                blocked += 1
            else:
                raise AssertionError(f"Clerk access to {fn.__name__}")
        return dict(checked=counts, sales=dashboard["sales"], received=dashboard["received"],
                    unpaid=dashboard["unpaid"], expiring=dashboard["expiring"], expiry_days=[31, 30, 0, -1],
                    ledger_payments=payment_count, a5_name_and_units=True, clerk_denied=blocked)
    finally:
        frappe.set_user(manager)
        frappe.db.rollback()
