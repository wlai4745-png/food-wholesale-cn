"""Offline unit tests. Run python -m unittest discover -s food_wholesale_cn/tests.

ERPNext posting and balance checks also need an installed test site.
"""

import importlib.util
import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch


class Row(dict):
    __getattr__ = dict.get
    __setattr__ = dict.__setitem__


TODAY = date(2026, 6, 1)
TOMORROW = date(2026, 6, 2)


def getdate(value=None):
    return date.fromisoformat(value) if isinstance(value, str) else value or TODAY


def throw(message):
    raise ValueError(message)


def load_module():
    # Load a private copy. Never install or overwrite real site modules.
    modules = {
        "frappe": SimpleNamespace(_dict=Row, throw=throw, db=Mock(), get_cached_doc=Mock()),
        "frappe.utils": SimpleNamespace(getdate=getdate, now_datetime=datetime.now),
        "_food_sales_test": SimpleNamespace(settings=Mock()),
    }
    for path, names in {
        "accounts.doctype.payment_entry.payment_entry": ["get_payment_entry"],
        "selling.doctype.sales_order.sales_order": ["make_delivery_note"],
        "stock.doctype.delivery_note.delivery_note": ["make_sales_invoice"],
        "stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle": ["get_auto_batch_nos"],
        "stock.doctype.stock_reservation_entry.stock_reservation_entry": [
            "get_sre_details_for_voucher", "get_serial_batch_entries_for_voucher",
        ],
        "stock.serial_batch_bundle": ["SerialBatchCreation"],
    }.items():
        module = ModuleType("erpnext." + path)
        for name in names:
            setattr(module, name, Mock())
        modules[module.__name__] = module
    source = Path(__file__).resolve().parents[1] / "sales.py"
    spec = importlib.util.spec_from_file_location("_food_sales_test.sales", source)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, modules):
        spec.loader.exec_module(module)
    return module


class TestSales(unittest.TestCase):
    def setUp(self):
        self.sales = load_module()
        self.db = self.sales.frappe.db
        self.db.get_value.return_value = 0
        self.item = Row(name="A", stock_uom="盒", is_sales_item=1, is_stock_item=1,
                        has_batch_no=1, uoms=[Row(uom="箱", conversion_factor=12)])
        self.sales.frappe.get_cached_doc.return_value = self.item
        self.sales.settings.selling_price.side_effect = lambda customer, code, uom: (
            48 if uom == "箱" else 4.35
        )
        self.sales.settings.warehouse.return_value = "门店"
        self.box = {"item_code": "A", "uom": "箱", "qty": 1}
        self.loose = {"item_code": "A", "uom": "盒", "qty": 3}

    def test_customer_price_same_item_two_units(self):
        result = self.sales.quote("甲", [self.box, {**self.loose, "rate": 0.01}, self.loose])
        self.assertEqual(result["total"], 74.1)
        self.assertEqual([line["qty"] for line in result["lines"]], [1, 6])
        self.assertEqual([line["rate"] for line in result["lines"]], [48, 4.35])
        self.sales.settings.selling_price.assert_any_call("甲", "A", "盒")

    def test_bad_quantity_uom_and_case_size(self):
        for value in (True, "NaN", float("inf"), 0, -1, 1.2, None, "3盒"):
            with self.subTest(qty=value), self.assertRaises(ValueError):
                self.sales.quote("甲", [{**self.box, "qty": value}])
        with self.assertRaises(ValueError):
            self.sales.quote("甲", [{**self.box, "uom": "袋"}])
        for factor in [0, 1.5, -1]:
            self.item.uoms[0].conversion_factor = factor
            with self.subTest(factor=factor), self.assertRaises(ValueError):
                self.sales.quote("甲", [self.box])

    def test_unpriced_item_cannot_be_sold(self):
        self.sales.settings.selling_price.side_effect = None
        for price in [None, -3, 0, float("nan")]:
            self.sales.settings.selling_price.return_value = price
            with self.subTest(price=price), self.assertRaises(ValueError):
                self.sales.quote("甲", [self.loose])

    def test_earliest_valid_expiry_first_and_quantity_reservations(self):
        rows = self.sales._priced_rows("甲", [self.box, self.loose])
        self.db.get_value.return_value = Row(actual_qty=60, reserved_stock=40)
        self.sales.get_auto_batch_nos.return_value = [
            Row(batch_no=name, qty=10) for name in ("late", "bad", "early", "today", "unknown", "next")
        ]
        self.db.get_values.return_value = [
            Row(name="today", expiry_date=TODAY),
            Row(name="late", expiry_date="2026-07-01"),
            Row(name="bad", expiry_date="2026-06-02", disabled=1),
            Row(name="unknown", expiry_date=None),
            Row(name="early", expiry_date="2026-06-03"),
            Row(name="next", expiry_date="2026-06-04", manufacturing_date=TOMORROW),
        ]
        self.assertEqual(self.sales.available_qty("A"), 20)
        self.assertFalse(self.db.get_value.call_args.kwargs["for_update"])
        self.sales._allocate(rows, "门店", TOMORROW)
        self.assertEqual(rows[0].lots, {"early": 10, "late": 2})
        self.assertEqual(rows[1].lots, {"late": 3})
        self.assertEqual(self.sales.get_auto_batch_nos.call_args.args[0].expiry_from, TOMORROW)
        self.assertTrue(self.db.get_values.call_args.kwargs["for_update"])

    def test_mixed_uom_oversell_is_rejected_before_posting(self):
        self.sales._lots = Mock(return_value={"批一": 14})
        with self.assertRaisesRegex(ValueError, "缺 1 盒"):
            self.sales.checkout("甲", [self.box, self.loose], "现金")
        self.sales._lots.assert_called_once_with("A", "门店", TODAY, lock=True)

    def test_concurrent_write_invalidates_snapshot(self):
        self.db.get_value.side_effect = [
            0, Row(actual_qty=2, reserved_stock=1), Row(actual_qty=2, reserved_stock=0),
        ]
        with self.assertRaisesRegex(ValueError, "刷新"):
            self.sales.reserve("甲", [self.loose], TOMORROW)

    def test_partial_or_expired_reservation_never_delivered(self):
        order = SimpleNamespace(name="SO1", items=[Row(name="line1", stock_qty=3)], delivery_date=TODAY)
        self.sales._open_order = Mock(return_value=order)
        entry = Row(name="E1", warehouse="门店", item_code="A", voucher_detail_no="line1",
                    reservation_based_on="Serial and Batch", reserved_qty=2)
        self.sales.get_sre_details_for_voucher.return_value = [entry]
        self.sales.get_serial_batch_entries_for_voucher.return_value = [Row(batch_no="B", qty=2)]
        self.db.get_values.return_value = [Row(name="B", expiry_date=TOMORROW)]
        with self.assertRaisesRegex(ValueError, "未足量"):
            self.sales.pickup("SO1", "现金")
        self.db.get_values.return_value = [Row(name="B", expiry_date="2026-05-31")]
        with self.assertRaisesRegex(ValueError, "已过期"):
            self.sales.pickup("SO1", "现金")
        self.sales.make_delivery_note.assert_not_called()

    def test_unsettled_invoice_raises_to_request_boundary(self):
        invoice = Row(name="INV1", grand_total=10.32)
        self.sales.settings.payment_account.return_value = "现金户"
        payment = self.sales.get_payment_entry.return_value
        payment.paid_to = "现金户"
        payment.payment_type = "Receive"
        payment.received_amount = 10.32
        self.db.get_value.return_value = 0.01
        with self.assertRaisesRegex(ValueError, "未足额结清"):
            self.sales._settle(invoice, "现金")
        payment.submit.assert_called_once()
        self.db.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
