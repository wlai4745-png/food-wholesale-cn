"""Explicit provisioning for the existing isolated trial only."""
import frappe
from . import api

USER = "clerk@example.com"

def provision():
    import sys
    if frappe.session.user != "Administrator" or not api._demo():
        frappe.throw("仅限本机试用站管理员")
    if frappe.db.exists("User", USER):
        frappe.throw("已有该账号，禁止覆盖")
    password = sys.stdin.readline().strip()
    if len(password) < 24:
        frappe.throw("请提供随机初始密码")
    user = frappe.new_doc("User")
    user.update(dict(email=USER, first_name="试用店员", send_welcome_email=0, language="zh",
                     new_password=password, roles=[dict(role="食品批发店员")]))
    user.insert()
    return "OK"

def exercise():
    import json
    from uuid import uuid4
    from frappe.utils import today, add_days
    assert api._demo() and frappe.session.user == "Administrator"
    frappe.set_user(USER)
    def call(fn, **kw):
        return fn(json.dumps(dict(request_id=uuid4().hex, **kw)))
    try:
        boot = api.bootstrap()
        assert not boot["is_manager"]
        for fn in (api.refund, api.invite):
            try:
                call(fn)
            except frappe.PermissionError:
                continue
            raise AssertionError("manager permission")
        call(api.receive, supplier=boot["suppliers"][0]["name"], item_code="SM-NN",
             cases=1, case_rate=70, batch_no="QA-"+uuid4().hex[:12],
             manufacturing_date=today(), expiry_date=add_days(today(),90))
        print("receive OK")
        data=dict(customer="惠民便利店", items=[dict(item_code="SM-NN",uom="盒",qty=1)],expected_total=4)
        call(api.checkout, **data, payment_mode="现金")
        print("checkout OK")
        for cancel in (True,False):
            ref=call(api.demo_submit, **data, pickup_slot="上午", pickup_date=add_days(today(),1))["id"]
            call(api.accept,id=ref)
            if cancel:
                call(api.cancel,id=ref)
                print("cancel OK")
            else:
                code=next(o["demo_pickup_code"] for o in api.bookings()["orders"] if o["id"]==ref)
                call(api.pickup,id=ref,pickup_code=code,expected_total=4,payment_mode="现金")
                print("pickup OK")
    finally:
        frappe.db.rollback()
        frappe.set_user("Administrator")

def permissions():
    from frappe.permissions import add_permission
    if frappe.session.user != "Administrator" or not api._demo():
        frappe.throw("仅限本机试用站管理员")
    for dt in ("Supplier","Customer","Item","Item Price","Account"):
        add_permission(dt,"食品批发店员")
        frappe.clear_cache(doctype=dt)
    for dt in ("Batch", "Purchase Receipt", "Sales Invoice", "Payment Entry", "Sales Order",
               "Stock Reservation Entry", "Delivery Note", "Serial and Batch Bundle"):
        role="食品批发店员"
        name=add_permission(dt, role)
        if name:
            rights=dict(create=1,write=1)
            if dt!="Batch":
                rights["submit"]=1
            if dt in ("Sales Order","Stock Reservation Entry"):
                rights["cancel"]=1
            frappe.db.set_value("Custom DocPerm",name,rights)
        frappe.clear_cache(doctype=dt)

def restrict(doc, method=None):
    roles=frappe.get_roles()
    if ("食品批发店员" in roles and "System Manager" not in roles
            and frappe.session.user!="Administrator" and not frappe.flags.food_store_action):
        frappe.throw("试用店员请通过门店开单操作。",frappe.PermissionError)

def finish_setup():
    from frappe.desk.page.setup_wizard.setup_wizard import enable_setup_wizard_complete
    from .setup import COMPANY
    if (not api._demo() or frappe.session.user!="Administrator"
            or api.cfg.default_company()!=COMPANY or not frappe.db.get_default("food_demo_stock")):
        frappe.throw("仅限已初始化的本机体验站")
    for app in ("frappe","erpnext"):
        enable_setup_wizard_complete(app)
    if not frappe.is_setup_complete():
        frappe.throw("请检查应用安装状态")
    frappe.db.set_single_value("System Settings","setup_complete",1)
    frappe.clear_cache()
    return "OK"
