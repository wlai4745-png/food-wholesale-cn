"""Offline checks for full refunds. The ERPNext document methods are test doubles."""

import importlib.util
import sys
import unittest
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class Row(SimpleNamespace):
    def get(self, name):
        return getattr(self, name, None)


def throw(message):
    raise ValueError(message)


def load_returns():
    modules = {
        "frappe": Row(db=Mock(), get_doc=Mock(), throw=throw),
        "frappe.utils": Row(getdate=lambda: "2026-05-01", nowtime=lambda: "09:10:21"),
        "erpnext.accounts.doctype.payment_entry.payment_entry": Row(get_payment_entry=Mock()),
        "erpnext.controllers.sales_and_purchase_return": Row(make_return_doc=Mock()),
        "erpnext.stock.serial_batch_bundle": Row(get_batch_nos=Mock()),
        "_food_return_test": Row(settings=Mock()),
        "_food_return_test.sales": Row(_money=lambda x: Decimal(str(x)).quantize(Decimal("0.01"))),
    }
    path = Path(__file__).resolve().parents[1] / "returns.py"
    spec = importlib.util.spec_from_file_location("_food_return_test.returns", path)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, modules):
        spec.loader.exec_module(module)
    return module


def voucher(doctype, name, *, original=None):
    sign = -1 if original else 1
    items = []
    for idx, (uom, qty, factor, rate) in enumerate([("箱", 1, 12, 48), ("盒", 2, 1, 4.35)]):
        line = Row(name=name + str(idx), item_code="A", uom=uom, qty=sign * qty,
                   conversion_factor=factor, stock_qty=sign * qty * factor, rate=rate,
                   dn_detail=None, delivery_note=None, warehouse="门店")
        if original:
            field = "sales_invoice_item" if doctype == "Sales Invoice" else "dn_detail"
            setattr(line, field, original.items[idx].name)
        items.append(line)
    return Row(
        name=name, doctype=doctype, is_return=bool(original), customer="甲", company="公司",
        currency="CNY", docstatus=1, is_pos=0, outstanding_amount=0, grand_total=sign * 56.7,
        return_against=original.name if original else None, items=items, update_stock=1,
        insert=Mock(), submit=Mock(),
    )


class TestRefund(unittest.TestCase):
    def setUp(self):
        self.mod = load_returns()
        self.mod.settings.default_company.return_value = "公司"
        self.mod.settings.payment_account.return_value = "现金户"
        self.mod.settings.quarantine.return_value = "待验"
        self.mod.settings.warehouse.return_value = "门店"
        self.sale = voucher("Sales Invoice", "SI")
        self.credit = voucher("Sales Invoice", "CN", original=self.sale)
        self.dn = voucher("Delivery Note", "DN")
        self.rdn = voucher("Delivery Note", "RDN", original=self.dn)
        self.receipt = Row(docstatus=1, company="公司", party_type="Customer", party="甲",
                           payment_type="Receive", mode_of_payment="现金", received_amount=56.7, paid_to="现金户")
        self.payment = Row(name="REFUND", payment_type="Pay", paid_from="现金户", party="甲",
                           paid_amount=56.7, unallocated_amount=0, insert=Mock(), submit=Mock())
        self.mod.get_payment_entry.return_value = self.payment
        self.docs = {"SI": self.sale, "CN": self.credit, "DN": self.dn, "RDN": self.rdn, "PE": self.receipt}
        self.mod.frappe.get_doc.side_effect = lambda dt, name, for_update: self.docs[name]
        self.mod.make_return_doc.side_effect = lambda dt, name: {"SI": self.credit, "DN": self.rdn}[name]
        self.db = self.mod.frappe.db
        self.db.get_value.return_value = 0
        self.db.get_values.side_effect = self.lookup
        self.mod.get_batch_nos.side_effect = self.batches

    def lookup(self, doctype, filters, *args, **kwargs):
        if doctype == "Payment Entry Reference":
            return [Row(parent="PE", allocated_amount=56.70)]
        self.assertEqual(doctype, "Stock Ledger Entry")
        doc = self.docs[filters["voucher_no"]]
        return [
            Row(voucher_detail_no=r.name, item_code="A", warehouse=r.warehouse,
                actual_qty=-r.stock_qty, serial_and_batch_bundle=r.name)
            for r in doc.items
        ]

    def batches(self, bundle):
        sign = 1 if bundle.startswith(("CN", "RDN")) else -1
        if bundle.endswith("0"):
            return {"一": Row(qty=5 * sign), "二": Row(qty=7 * sign)}
        return {"二": Row(qty=2 * sign)}

    def pickup_path(self):
        self.sale.update_stock = 0
        for line, source in zip(self.sale.items, self.dn.items, strict=True):
            line.delivery_note = self.dn.name
            line.dn_detail = source.name

    def test_counter_sale_returns_to_quarantine(self):
        result = self.mod.refund("SI", "现金")
        self.assertEqual(result, {"credit_note": "CN", "refund_payment": "REFUND", "total": 56.7})
        self.assertEqual(self.credit.update_stock, 1)
        self.assertEqual(self.credit.update_outstanding_for_self, 1)
        self.assertTrue(all(line.warehouse == "待验" for line in self.credit.items))
        self.assertEqual(self.payment.mode_of_payment, "现金")
        self.payment.submit.assert_called_once()
        self.rdn.submit.assert_not_called()
        self.db.commit.assert_not_called()

    def test_pickup_uses_return_delivery_note_only_for_stock(self):
        self.pickup_path()
        self.mod.refund("SI", "现金")
        self.rdn.submit.assert_called_once()
        self.assertEqual(self.rdn.issue_credit_note, 0)
        self.assertEqual(self.credit.update_stock, 0)
        self.credit.submit.assert_called_once()
        self.assertTrue(all(line.warehouse == "待验" for line in self.rdn.items))

    def test_duplicate_refund(self):
        self.db.get_value.return_value = "EXISTING"
        with self.assertRaisesRegex(ValueError, "重复"):
            self.mod.refund("SI", "现金")
        self.mod.make_return_doc.assert_not_called()

    def test_different_mode_or_partial_settlement(self):
        with self.assertRaisesRegex(ValueError, "原收款"):
            self.mod.refund("SI", "银行转账")
        self.sale.outstanding_amount = 0.01
        with self.assertRaisesRegex(ValueError, "已结清"):
            self.mod.refund("SI", "现金")
        self.mod.make_return_doc.assert_not_called()

    def test_incomplete_mapping(self):
        self.pickup_path()
        self.sale.items[1].dn_detail = self.sale.items[0].dn_detail
        with self.assertRaisesRegex(ValueError, "关联"):
            self.mod.refund("SI", "现金")
        self.mod.make_return_doc.assert_not_called()

    def test_different_batch_rejected_even_if_quantity_matches(self):
        self.mod.get_batch_nos.side_effect = lambda key: (
            {"其他": Row(qty=2)} if key == "CN1" else self.batches(key)
        )
        with self.assertRaisesRegex(ValueError, "批次"):
            self.mod.refund("SI", "现金")
        self.payment.submit.assert_not_called()

    def test_unallocated_refund_raises_and_never_commits(self):
        self.payment.unallocated_amount = 0.01
        with self.assertRaisesRegex(ValueError, "未完整核销"):
            self.mod.refund("SI", "现金")
        self.db.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
