import frappe
from frappe.sessions import get_csrf_token

no_cache = 1

def get_context(context):
    if frappe.session.user == "Guest":
        frappe.local.flags.redirect_location = "/login?redirect-to=%2Fstore"
        raise frappe.Redirect
    from food_wholesale_cn.settings import check_staff
    check_staff()
    context.no_cache = 1
    context.csrf_token = get_csrf_token()
    context.title = "门店开单"
