"""Native WeChat customer endpoints. No Desk session or client-supplied customer IDs."""
import re
import secrets
import requests
import frappe
from frappe.utils import now_datetime,getdate,add_days
from . import common as c,settings

def _exchange(code):
    app=frappe.conf.get("food_wechat_appid")
    secret=frappe.conf.get("food_wechat_secret")
    if not (app and secret):
        frappe.throw("门店尚未配置微信登录。")
    if not isinstance(code,str) or not 1<=len(code)<=256:
        frappe.throw("请重新登录微信。")
    try:
        res=requests.get("https://api.weixin.qq.com/sns/jscode2session",
            params=dict(appid=app,secret=secret,js_code=code,grant_type="authorization_code"),
            timeout=6,allow_redirects=False)
        answer=res.json() if res.status_code==200 else {}
    except (requests.RequestException,ValueError):
        answer={}
    if not isinstance(answer,dict) or not answer.get("openid") or answer.get("errcode"):
        frappe.throw("微信登录失败，请重试。")
    return c.digest(str(app)+"|"+answer["openid"])

def _auth():
    token=frappe.get_request_header("X-Food-Session") or ""
    identity=frappe.cache.get_value("food-token:"+c.digest(token)) if 32<=len(token)<128 else None
    client=frappe.db.get_value("Food Identity",{"name":identity,"disabled":0},"customer") if identity else None
    if not client:
        frappe.throw("登录过期，请重新登录。",frappe.AuthenticationError)
    return identity,settings.assert_customer(client)

def _limited(prefix,limit):
    key="food-limit:"+prefix+":"+str(frappe.local.request_ip or "local")
    hits=frappe.cache.incr(key)
    if hits==1:
        frappe.cache.expire(key,60)
    if hits>limit:
        frappe.throw("操作频繁，请稍后再试。")

@frappe.whitelist(allow_guest=True,methods=["POST"])
def login(payload):
    _limited("login",30)
    data=c.parse(payload)
    identity=_exchange(data.get("code"))
    client=frappe.db.get_value("Food Identity",{"name":identity,"disabled":0},"customer")
    if not client:
        if frappe.db.exists("Food Identity",identity):
            frappe.throw("请联系门店确认绑定状态。",frappe.PermissionError)
        code=str(data.get("invite_code") or "").strip().upper()
        if not code:
            return dict(needs_invite=True)
        invite=frappe.db.get_value("Food Invitation",c.digest(code),["name","customer","expires_at","consumed"],
                                   as_dict=True,for_update=True)
        if not invite or invite.consumed or invite.expires_at<=now_datetime():
            frappe.throw("绑定码无效或已过期，请联系店员。")
        client=invite.customer
        frappe.get_doc(dict(doctype="Food Identity",customer=client,disabled=0)).insert(
            ignore_permissions=True,set_name=identity)
        frappe.db.set_value("Food Invitation",invite.name,"consumed",1)
    settings.assert_customer(client)
    token=secrets.token_urlsafe(36)
    frappe.cache.set_value("food-token:"+c.digest(token),identity,expires_in_sec=7200)
    return dict(token=token,customer_name=frappe.db.get_value("Customer",client,"customer_name"),company=settings.default_company())

@frappe.whitelist(allow_guest=True,methods=["POST"])
def catalog(payload="{}"):
    _,customer=_auth()
    result=c.catalog_data(customer,external=True)
    result.update(company=settings.default_company(),customer_name=frappe.db.get_value("Customer",customer,"customer_name"),
        store_address=frappe.conf.get("food_store_address",""),license_url=frappe.conf.get("food_license_url",""))
    return result

def _place(customer,data,demo=False):
    if set(data)-{"items","request_id","pickup_slot","pickup_date","expected_total"}:
        frappe.throw("订单中包含不允许的字段。",frappe.PermissionError)
    slot=data.get("pickup_slot")
    cutoff={"上午":12,"下午":18,"晚上":21}
    now=now_datetime()
    if not isinstance(slot,str) or slot not in cutoff or not re.fullmatch(r"\d{4}-\d\d-\d\d",str(data.get("pickup_date"))):
        frappe.throw("请选择自提时间。")
    day=getdate(data["pickup_date"])
    if not now.date()<=day<=add_days(now.date(),6) or (day==now.date() and now.hour>=cutoff[slot]):
        frappe.throw("自提时间已过或超出可预约日期。")
    q=c.quote(data,customer)
    doc=frappe.get_doc(dict(doctype="Food Booking",customer=customer,status="待接单",pickup_date=day,
            pickup_slot=slot,total=q["total"],payload_json=frappe.as_json(c.lines_with_names(q["lines"]))))
    doc.insert(ignore_permissions=True,set_name="DEMO-"+secrets.token_hex(5) if demo else None)
    return c.public(doc,True)

@frappe.whitelist(allow_guest=True,methods=["POST"])
def submit(payload):
    identity,customer=_auth()
    _limited("order",60)
    data=c.parse(payload)
    return c.once("mini:"+identity,"submit",data,lambda:_place(customer,data))

@frappe.whitelist(allow_guest=True,methods=["POST"])
def orders(payload="{}"):
    _,customer=_auth()
    return c.orders(customer)

@frappe.whitelist(allow_guest=True,methods=["POST"])
def cancel(payload):
    identity,customer=_auth()
    data=c.parse(payload)
    def execute():
        doc=c.booking(data,["待接单"],customer)
        doc.status="已取消"
        doc.save(ignore_permissions=True)
        return c.public(doc,True)
    return c.once("mini:"+identity,"cancel",data,execute)
