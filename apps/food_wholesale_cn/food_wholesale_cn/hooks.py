app_name = "food_wholesale_cn"
app_title = "食品批发"
app_logo_url = "/assets/food_wholesale_cn/mark.svg"
app_publisher = "Food Wholesale CN"
app_description = "食品批发手机开单与自提"
app_email = "support@example.invalid"
app_license = "GPL-3.0-or-later"
required_apps = ["erpnext"]

boot_session = "food_wholesale_cn.desk_cn.boot"
app_include_css = [f"/assets/food_wholesale_cn/{name}.css" for name in ("desk", "hub", "forms", "goods")]
app_include_js = [f"/assets/food_wholesale_cn/{name}.js" for name in ("desk", "hub", "goods")]
doctype_js = {dt: "public/forms.js" for dt in (
    "Sales Invoice", "Purchase Receipt", "Payment Entry", "Item", "Customer", "Purchase Invoice"
)}
doctype_list_js = {dt: "public/lists.js" for dt in ("Sales Invoice", "Purchase Receipt", "Payment Entry")}
jinja = {"methods": [
    "food_wholesale_cn.desk_data.rmb_upper",
    "food_wholesale_cn.desk_data.customer_debt",
    "food_wholesale_cn.desk_data.delivery_lots",
]}

doc_events = {
    dt: {event: "food_wholesale_cn.trial.restrict"
         for event in ("before_validate", "before_cancel", "before_update_after_submit")}
    for dt in ("Batch", "Purchase Receipt", "Sales Invoice", "Payment Entry", "Sales Order",
               "Stock Reservation Entry", "Delivery Note", "Serial and Batch Bundle")
}
