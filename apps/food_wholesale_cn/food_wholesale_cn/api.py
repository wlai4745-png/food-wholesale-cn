"""Store API. Never grant desk access using a customer mini-program session."""
import secrets
import frappe
from frappe.utils import today,now_datetime,add_to_date
from . import common as c, settings as cfg, sales, purchases, returns

def _input(payload,manager=False):
    cfg.check_staff(manager)
    return c.parse(payload)

def _mutate(action,data,fn):
    previous = frappe.flags.food_store_action
    try:
        frappe.flags.food_store_action = action
        return c.once("store:"+frappe.session.user,action,data,fn)
    finally:
        frappe.flags.food_store_action = previous

def _demo():
    return bool(frappe.local.site=="food.localhost" and frappe.db.get_default("food_demo_seeded")
                and not frappe.conf.get("food_wechat_appid") and not frappe.conf.get("food_disable_demo"))

@frappe.whitelist(methods=["POST"])
def bootstrap(payload="{}"):
    _input(payload)
    return dict(user=frappe.session.user,company=cfg.default_company(),warehouse=cfg.warehouse(),demo=_demo(),
        is_manager="System Manager" in frappe.get_roles() or frappe.session.user=="Administrator",
        customers=frappe.get_all("Customer",filters={"disabled":0},fields=["name","customer_name"],order_by="customer_name"),
        suppliers=frappe.get_all("Supplier",filters={"disabled":0},fields=["name","supplier_name"],order_by="supplier_name"),
        payment_modes=list(cfg.MODES),today=today())

@frappe.whitelist(methods=["POST"])
def catalog(payload="{}"):
    return c.catalog_data(_input(payload).get("customer") or "")

@frappe.whitelist(methods=["POST"])
def checkout(payload):
    data=_input(payload)
    def post():
        customer=cfg.assert_customer(data.get("customer"))
        c.quote(data,customer)
        result=sales.checkout(customer,data["items"],data.get("payment_mode"))
        c.verify_amount(data,result["total"])
        return result
    return _mutate("checkout",data,post)

@frappe.whitelist(methods=["POST"])
def receive(payload):
    data=_input(payload)
    return _mutate("receive",data,lambda:purchases.receive(data))

@frappe.whitelist(methods=["POST"])
def bookings(payload="{}"):
    _input(payload)
    return c.orders(demo=_demo())

@frappe.whitelist(methods=["POST"])
def demo_submit(payload):
    from .mini import _place
    data=_input(payload)
    if not _demo():
        frappe.throw("此功能只限本机试用站。",frappe.PermissionError)
    client=cfg.assert_customer(data.get("customer"))
    fields={k:v for k,v in data.items() if k!="customer"}
    return _mutate("demo_submit",data,lambda:_place(client,fields,demo=True))

def _change(action,payload):
    data=_input(payload)
    return _mutate(action,data,lambda:c.change(data,action))

@frappe.whitelist(methods=["POST"])
def accept(payload):
    return _change("accept",payload)

@frappe.whitelist(methods=["POST"])
def cancel(payload):
    return _change("cancel",payload)

@frappe.whitelist(methods=["POST"])
def pickup(payload):
    return _change("pickup",payload)

@frappe.whitelist(methods=["POST"])
def invite(payload):
    data=_input(payload,manager=True)
    def issue():
        customer=cfg.assert_customer(data.get("customer"))
        code=secrets.token_hex(6).upper()
        expires=add_to_date(now_datetime(),minutes=15)
        frappe.get_doc(dict(doctype="Food Invitation",customer=customer,expires_at=expires,consumed=0)).insert(
            ignore_permissions=True,set_name=c.digest(code))
        return dict(code=code,expires_at=str(expires)[:19])
    return _mutate("invite",data,issue)

@frappe.whitelist(methods=["POST"])
def refund(payload):
    data=_input(payload,manager=True)
    def post():
        invoice=data.get("invoice")
        if not isinstance(invoice,str) or not invoice:
            frappe.throw("请指定原销售单。")
        mode=frappe.db.get_value("Food Event",{"invoice":invoice,"action":["in",["checkout","pickup"]]},"payment_mode",for_update=True)
        if not mode or frappe.db.exists("Food Event",{"ref_invoice":invoice}):
            frappe.throw("未找到可退款的门店销售单。")
        return returns.refund(invoice,mode)
    return _mutate("refund",data,post)

@frappe.whitelist(methods=["POST"])
def daily(payload="{}"):
    _input(payload)
    events=frappe.get_all("Food Event",filters={"business_day":today(),"action":["in",["checkout","pickup","refund"]]},
        fields=["action","invoice","ref_invoice","total","payment_mode","creation"],order_by="creation desc")
    refunded={e.ref_invoice for e in events if e.action=="refund"}
    rows=[]
    for event in events:
        if event.action=="refund":
            continue
        inv=frappe.get_doc("Sales Invoice",event.invoice)
        items=[{k:r.get(k) for k in ("item_code","item_name","qty","rate","uom","amount")} for r in inv.items]
        rows.append(dict(invoice=inv.name,customer=inv.customer,total=event.total,payment_mode=event.payment_mode,
                    created_at=str(inv.creation)[:19],items=items,refunded=inv.name in refunded))
    return dict(sales=rows,total=round(sum(row["total"] for row in rows),2),
                refund_total=round(sum(e.total for e in events if e.action=="refund"),2))
