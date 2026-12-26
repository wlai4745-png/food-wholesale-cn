"""Rollback-only transaction tests for the local demo database."""
import frappe
from frappe.utils import getdate,add_days

def run():
    assert frappe.local.site=="food.localhost" and frappe.session.user=="Administrator"
    from . import sales,returns
    try:
        lines=[dict(item_code="SM-NN",uom="箱",qty=1),dict(item_code="SM-NN",uom="盒",qty=3),dict(item_code="SM-HT",uom="袋",qty=2)]
        customer=frappe.db.get_value("Customer",{"customer_name":"惠民便利店"})
        def balance():
            return [sales.available_qty(item) for item in ("SM-NN","SM-HT")]
        print("available",balance(),flush=True)
        print("quote",sales.quote(customer,lines),flush=True)
        before=balance()
        live=sales.checkout(customer,lines,"现金")
        assert live["total"]==103
        print("checkout",live,balance(),flush=True)
        assert balance()==[before[0]-27,before[1]-2]
        so=sales.reserve(customer,lines,add_days(getdate(),1))
        print("reserve",so,balance(),flush=True)
        assert balance()==[before[0]-54,before[1]-4]
        sales.cancel(so["order"])
        assert balance()==[before[0]-27,before[1]-2]
        so=sales.reserve(customer,lines,add_days(getdate(),1))
        booked=sales.pickup(so["order"],"线下微信")
        print("pickup",booked,balance(),flush=True)
        assert balance()==[before[0]-54,before[1]-4]
        for doc,mode in [(live,"现金"),(booked,"线下微信")]:
            print("refund",returns.refund(doc["invoice"],mode),balance(),flush=True)
            assert balance()==[before[0]-54,before[1]-4]
        return "OK - rolled back"
    finally:
        frappe.db.rollback()
