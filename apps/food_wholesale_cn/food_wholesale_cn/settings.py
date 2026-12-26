"""Configuration and pricing for a single, explicitly selected store."""
from decimal import Decimal
import frappe
from frappe.utils import getdate

MODES = ("现金", "线下微信", "支付宝", "银行转账")

def check_staff(manager=False):
    user = frappe.session.user
    roles = set(frappe.get_roles(user))
    if user == "Guest" or not (user == "Administrator" or "System Manager" in roles
                               or (not manager and "食品批发店员" in roles)):
        frappe.throw("需要门店操作权限。", frappe.PermissionError)

def default_company():
    value = frappe.conf.get("food_company") or frappe.db.get_single_value("Global Defaults","default_company")
    if not value:
        frappe.throw("未设置默认公司。")
    return value

def _wh(key, label):
    filters = dict(company=default_company(), is_group=0, disabled=0)
    if frappe.conf.get(key):
        filters.update(name=frappe.conf.get(key))
    else:
        filters.update(warehouse_name=label)
    value = frappe.db.get_value("Warehouse",filters,"name")
    if not value:
        frappe.throw("未配置仓库 "+label)
    return value

def warehouse():
    return _wh("food_warehouse","门店可售仓")

def quarantine():
    name = _wh("food_quarantine","退货待验仓")
    if name == warehouse():
        frappe.throw("退货待验仓必须与可售仓分开。")
    return name

def price_list():
    return frappe.conf.get("food_price_list") or "门店批发价"

def payment_account(mode):
    if mode not in MODES or not frappe.db.get_value("Mode of Payment",mode,"enabled"):
        frappe.throw("收款方式无效。")
    value = frappe.db.get_value("Mode of Payment Account",{"parent":mode,"company":default_company()},"default_account")
    if not value:
        frappe.throw("请先设置收款科目。")
    return value

def assert_customer(customer):
    if not isinstance(customer,str) or not customer or frappe.db.get_value("Customer",customer,"disabled")!=0:
        frappe.throw("无有效的购货客户。")
    return customer

def selling_price(customer,item_code,uom):
    today=getdate()
    options=[price_list()]
    if customer:
        pl=frappe.db.get_value("Customer",customer,"default_price_list")
        if pl and pl not in options and frappe.db.get_value("Price List",pl,"currency")=="CNY":
            options.insert(0,pl)
    rows=frappe.get_all("Item Price",filters={
        "item_code":item_code,"selling":1,"uom":uom,"price_list":["in",options],"currency":"CNY"
    },fields=["customer","price_list_rate","price_list","valid_from","valid_upto","batch_no","packing_unit","modified"],order_by="valid_from desc, modified desc")
    for client in ([customer,""] if customer else [""]):
        for pl in options:
            for row in rows:
                if (row.customer or "")!=client or row.price_list!=pl or row.batch_no or (row.packing_unit or 0)>1:
                    continue
                if (row.valid_from and row.valid_from>today) or (row.valid_upto and row.valid_upto<today):
                    continue
                value=Decimal(str(row.price_list_rate))
                return float(value) if value>0 and value==value.quantize(Decimal("0.01")) else None
    return None
