"""Run using bench execute. No external login or retained trial orders."""
import json
from uuid import uuid4
import frappe
from frappe.utils import add_days,getdate

def run():
    assert frappe.local.site=="food.localhost" and frappe.session.user=="Administrator"
    from . import api,common,mini
    def call(fn,**data):
        return fn(payload=json.dumps(dict(request_id=uuid4().hex,**data)))
    who=frappe.db.get_value("Customer",{"customer_name":"惠民便利店"})
    other=frappe.db.get_value("Customer",{"customer_name":"青禾超市"})
    sku=[dict(item_code="SM-NN",uom="箱",qty=1),dict(item_code="SM-NN",uom="盒",qty=3),dict(item_code="SM-HT",uom="袋",qty=2)]
    data=dict(customer=who,items=sku,expected_total=103)
    dt=str(add_days(getdate(),1))
    def counts():
        return {p["item_code"]:p["available"] for p in common.catalog_data(who)["items"]}
    try:
        before=counts()
        assert api.bootstrap()["demo"]
        key=json.dumps(dict(request_id=uuid4().hex,**data,payment_mode="现金"))
        first=api.checkout(payload=key)
        assert first==api.checkout(payload=key)
        print("deduplication",first["total"],counts(),flush=True)
        assert counts()["SM-NN"]==before["SM-NN"]-27
        assert api.daily()["sales"][0]["invoice"]==first["invoice"]
        ref=call(api.refund,invoice=first["invoice"])
        assert ref["total"]==103 and api.daily()["sales"][0]["refunded"]
        assert counts()["SM-NN"]==before["SM-NN"]-27
        print("refund, quarantine and daily report OK",flush=True)
        request=dict(**data,pickup_date=dt,pickup_slot="下午")
        record=call(api.demo_submit,**request)
        assert record["status"]=="待接单" and record["id"].startswith("DEMO-")
        assert call(api.accept,id=record["id"])["status"]=="待提货"
        booking=api.bookings()["orders"][0]
        assert not any(r["id"]==record["id"] for r in common.orders(who)["orders"])
        assert counts()["SM-NN"]==before["SM-NN"]-54
        result=call(api.pickup,id=record["id"],pickup_code=booking["demo_pickup_code"],payment_mode="支付宝",expected_total=103)
        assert result["total"]==103 and counts()["SM-NN"]==before["SM-NN"]-54
        print("pickup OK",flush=True)
        invite=call(api.invite,customer=other)
        assert frappe.db.exists("Food Invitation",common.digest(invite["code"]))
        print("invite OK",flush=True)
        real=mini._place(who,{k:v for k,v in request.items() if k!="customer"})
        assert real["id"] in {r["id"] for r in common.orders(who)["orders"]}
        assert real["id"] not in {r["id"] for r in common.orders(other)["orders"]}
        call(api.accept,id=real["id"])
        assert api.bookings()["orders"][0].get("demo_pickup_code") is None
        assert common.orders(who)["orders"][0]["pickup_code"]
        assert call(api.cancel,id=real["id"])["status"]=="已取消"
        assert counts()["SM-NN"]==before["SM-NN"]-54
        print("binding, ownership and release OK",flush=True)
    finally:
        frappe.db.rollback()
    assert counts()==before
    return "OK, stock restored"
