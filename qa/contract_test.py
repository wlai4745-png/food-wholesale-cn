"""Run with python qa/contract_test.py. FOOD_TEST_WRITES=1 creates a real test sale.

Set FOOD_TEST_USER and FOOD_TEST_PASSWORD for local acceptance tests.
FOOD_TEST_API may override the dotted staff module (default food_wholesale_cn.api).
"""

import json
import os
import unittest
from decimal import Decimal
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from uuid import uuid4


USER = os.getenv("FOOD_TEST_USER")
PASSWORD = os.getenv("FOOD_TEST_PASSWORD")
API = os.getenv("FOOD_TEST_API", "food_wholesale_cn.api")
PRODUCTS = ("原味牛奶", "海苔脆片")
TOTAL = 103


class Client:
    def __init__(self):
        self.headers = {"Content-Type": "application/json", "Accept": "application/json"}

    def post(self, method, body):
        # Direct connection only. Never follow redirects or use environment proxies.
        conn = HTTPConnection("127.0.0.1", 18169, timeout=30)
        try:
            conn.request("POST", "/api/method/" + method, json.dumps(body), self.headers)
            response = conn.getresponse()
            cookies = SimpleCookie()
            for field in response.headers.get_all("Set-Cookie", []):
                cookies.load(field)
            if "sid" in cookies:
                self.headers["Cookie"] = "sid=" + cookies["sid"].coded_value
            return response.status, json.loads(response.read(), parse_float=Decimal)
        finally:
            conn.close()

    def call(self, method, **fields):
        return self.post(f"{API}.{method}", {"payload": json.dumps(fields)})


@unittest.skipUnless(USER and PASSWORD, "需设置 FOOD_TEST_USER 和 FOOD_TEST_PASSWORD")
class StaffContract(unittest.TestCase):
    def test_anonymous_denied(self):
        status, body = Client().call("bootstrap")
        self.assertIn(status, (401, 403))
        if isinstance(body.get("message"), dict):
            self.assertNotIn("customers", body["message"])

    def success(self, method, **fields):
        status, body = self.client.call(method, **fields)
        self.assertEqual(status, 200, f"{method} HTTP {status}: {body.get('exc_type')}")
        self.assertIsInstance(body["message"], dict)
        return body["message"]

    def select_customer(self):
        self.client = Client()
        status, body = self.client.post("login", {"usr": USER, "pwd": PASSWORD})
        self.assertEqual(status, 200, "登录失败")
        self.assertIn("Cookie", self.client.headers)
        if body.get("csrf_token"):
            self.client.headers["X-Frappe-CSRF-Token"] = body["csrf_token"]
        info = self.success("bootstrap")
        self.assertTrue(info.get("demo"), "仅限本机演示站")
        self.assertIn("现金", info["payment_modes"])
        matches = [c["name"] for c in info["customers"] if c["customer_name"] == "惠民便利店"]
        self.assertEqual(len(matches), 1, "应唯一匹配惠民便利店")
        self.customer = matches[0]
        self.assertTrue(self.customer)

    def catalog(self):
        rows = self.success("catalog", customer=self.customer)["items"]
        products = {}
        for name in PRODUCTS:
            matches = [row for row in rows if row["item_name"] == name]
            self.assertEqual(len(matches), 1, f"应唯一匹配{name}")
            item = matches[0]
            self.assertTrue(item["item_code"])
            self.assertEqual(item["case_uom"], "箱")
            self.assertGreater(item["case_size"], 0)
            self.assertGreaterEqual(item["available"], 0)
            products[item["item_code"]] = item
        self.assertEqual(len(products), 2)
        return products

    def basket(self, products):
        # Prefer one case of milk, then loose milk and loose snacks.
        milk, snack = products.values()
        for boxed, other in ((milk, snack), (snack, milk)):
            case, unit, loose = boxed["case_price"], boxed["unit_price"], other["unit_price"]
            if not case or not loose or case <= 0 or loose <= 0:
                continue
            for boxes in range(1, int(TOTAL // case) + 1):
                for singles in range(int(boxed["case_size"])):
                    if singles and (not unit or unit <= 0):
                        break
                    remaining = TOTAL - boxes * case - singles * (unit or 0)
                    if remaining <= 0:
                        break
                    if remaining % loose:
                        continue
                    qty = int(remaining // loose)
                    required = {boxed["item_code"]: boxes * boxed["case_size"] + singles,
                                other["item_code"]: qty}
                    if any(products[k]["available"] < n for k, n in required.items()):
                        continue
                    lines = [{"item_code": boxed["item_code"], "uom": "箱", "qty": boxes}]
                    if singles:
                        lines.append({"item_code": boxed["item_code"],
                                      "uom": boxed["stock_uom"], "qty": singles})
                    lines.append({"item_code": other["item_code"],
                                  "uom": other["stock_uom"], "qty": qty})
                    return lines, required
        self.fail("报价或库存无法满足 103 元混合开单")

    def test_customer_catalog(self):
        self.select_customer()
        self.catalog()

    def assert_stock(self, expected):
        self.assertEqual({k: v["available"] for k, v in self.catalog().items()}, expected)

    @unittest.skipUnless(os.getenv("FOOD_TEST_WRITES") == "1", "需显式设置 FOOD_TEST_WRITES=1")
    def test_checkout(self):
        self.select_customer()
        products = self.catalog()
        lines, required = self.basket(products)
        before = {k: v["available"] for k, v in products.items()}
        after = {k: n - required[k] for k, n in before.items()}
        sale = dict(customer=self.customer, items=lines, payment_mode="现金")

        status, error = self.client.call("checkout", **sale, expected_total=TOTAL - 1,
                                         request_id=uuid4().hex)
        self.assertIn(status, (400, 409, 417, 422))
        reason = " ".join(str(error.get(key, "")) for key in
                          ("message", "exception", "_server_messages"))
        self.assertRegex(reason, r"金额|总价|合计|总额|(?i:total|amount)")
        self.assert_stock(before)

        sale.update(expected_total=TOTAL, request_id=uuid4().hex)
        first = self.success("checkout", **sale)
        self.assertTrue(first["invoice"])
        self.assertTrue(first["payment"])
        self.assertEqual(first["total"], TOTAL)
        self.assert_stock(after)
        retry = self.success("checkout", **sale)
        for field in ("invoice", "payment", "total"):
            self.assertEqual(retry[field], first[field])
        self.assert_stock(after)


if __name__ == "__main__":
    unittest.main(verbosity=2)
