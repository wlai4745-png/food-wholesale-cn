"""Reversible Desk configuration for the existing local trial. Run with bench execute."""
import json
from pathlib import Path

import frappe
from frappe.utils import today

MODULE = "Food Wholesale CN"
HOME = "Commerce Hub"
FORMAT = "商贸A5销售送货单"
ENABLED = "food_desk_enabled"
JOURNAL = "desk_cn_changes"
WORDS = {
    "Source Warehouse":"发货仓库","Get Items From":"引用单据",
    "Last Edited By {0}":"最近修改人 {0}","Last Edited By You":"您最近修改",
    "Consumable":"消耗品","Select Items to Add":"批量选择商品","Batch No":"批号","New Payment Entry":"新建收付款单",
    "Items":"商品明细","Select Items":"选商品","Company":"公司","New":"新建","Set Warehouse":"发货仓库",
    "Permanently Submit {0}?":"确认审核过账 {0}？","Sales Return":"销售退货","Is Return (Credit Note)":"销售退货（红单）",
    HOME:"工作台", MODULE:"商贸进销存", "Item":"商品", "Item Code":"商品编码", "Item Name":"商品名称",
    "Item Group":"商品分类", "Sales Invoice":"销售单", "Sales Order":"销售订单", "Delivery Note":"销售出库单",
    "Purchase Receipt":"采购入库单", "Purchase Invoice":"采购结算单", "Payment Entry":"收付款单",
    "Stock Reconciliation":"库存盘点单", "Batch":"批次", "Warehouse":"仓库", "UOM":"单位",
    "Mode of Payment":"收款方式", "Stock Balance":"库存余额", "Stock Ledger":"库存流水",
    "Submit":"审核过账", "Cancel":"反审核作废", "Amend":"修改重审", "Draft":"草稿",
    "Unpaid":"未结清", "Paid":"已结清", "Submitted":"已审核", "Cancelled":"已作废",
    "Partly Paid":"部分结清", "Grand Total":"整单金额", "Outstanding Amount":"未结清金额",
    "Qty":"数量", "Rate":"单价", "Posting Date":"单据日期", "Sales Invoice Item":"销售单明细",
    "Purchase Receipt Item":"入库明细", "New Sales Invoice":"新建销售单",
}
GROUPS = {
 "销售":[("销售单","Sales Invoice"),("销售订单","Sales Order"),("销售出库单","Delivery Note"),
       ("客户资料","Customer"),("门店批发价","Item Price")],
 "采购":[("采购入库单","Purchase Receipt"),("采购结算单","Purchase Invoice"),("供应商资料","Supplier")],
 "库存":[("库存余额","Stock Balance"),("库存流水","Stock Ledger"),("批次与效期","Batch"),
       ("库存盘点单","Stock Reconciliation"),("仓库","Warehouse")],
 "资金":[("收付款单","Payment Entry"),("应收账款汇总","Accounts Receivable Summary"),
       ("应付账款汇总","Accounts Payable Summary")],
 "基础资料":[("商品档案","Item"),("商品分类","Item Group"),("计量单位","UOM"),("收款方式","Mode of Payment")]
}
REPORTS = {"Stock Balance","Stock Ledger","Accounts Receivable Summary","Accounts Payable Summary"}

def boot(info):
    if (frappe.local.site != "food.localhost" or str(frappe.db.get_default(ENABLED)) != "1"
            or not (frappe.session.user=="Administrator" or "System Manager" in frappe.get_roles())):
        return
    from .settings import default_company
    info.food_desk = dict(manager=True, company=default_company(), date=today())
    if MODULE in info.module_sidebars:
        info.home_shell = MODULE
        info.user.default_workspace = frappe._dict(name=HOME,title=HOME,public=1)
        for group in GROUPS.values():
            for _, name in group:
                kind = "Report" if name in REPORTS else "DocType"
                if name in info.canonical_shell.get(kind, {}):
                    info.canonical_shell[kind][name] = MODULE

def _guard():
    if frappe.local.site!="food.localhost" or frappe.session.user!="Administrator":
        frappe.throw("仅限本机体验站管理员。",frappe.PermissionError)

def _load():
    return json.loads(frappe.db.get_default(JOURNAL, MODULE) or "[]")

def _save(log):
    frappe.db.set_default(JOURNAL, json.dumps(log,ensure_ascii=False), MODULE)

def _matches(current, desired):
    if isinstance(desired,list):
        return len(current)==len(desired) and all(
            all(_matches(actual.get(k), v) for k,v in target.items())
            for actual,target in zip(current,desired)
        )
    return str(current if current is not None else "") == str(desired if desired is not None else "")

def _put(log, dt, match, data):
    # Record only this app's deltas. Never take over an unrelated named workspace or format.
    key = frappe.db.exists(dt, match)
    owned = next((r for r in log if r["type"]==dt and r["id"]==key),None) if key else None
    if key and not owned and dt not in ("Property Setter","Translation"):
        frappe.throw(f"已有同名配置 {dt} {key}，已停止。")
    if key:
        doc = frappe.get_doc(dt,key)
        delta = {k:v for k,v in data.items() if not _matches(doc.get(k),v)}
        if not delta:
            return
        if not owned:
            log.append(dict(type=dt,id=key,old={k:doc.get(k) for k in delta}))
        doc.update(delta)
        doc.save()
    else:
        doc = frappe.get_doc(dict(doctype=dt, **data))
        doc.insert()
        log.append(dict(type=dt,id=doc.name,old=None))

def _workspace(log):
    _put(log, "Workspace", HOME, dict(label=HOME,title=HOME,module=MODULE,public=1,
         roles=[dict(role="System Manager")],icon="house",content="[]"))
    rows=[dict(item_type="Workspace",label="工作台",link_to=HOME,icon="house")]
    for i,(label,links) in enumerate(GROUPS.items()):
        rows.append(dict(item_type="Section",label=label,collapsible=1,keep_closed=int(i>0),
                         icon=["shopping-cart","truck","package","wallet","folder"][i]))
        for title,target in links:
            options=json.dumps({"price_list":"门店批发价"},ensure_ascii=False) if target=="Item Price" else None
            rows.append(dict(item_type="Report" if target in REPORTS else "DocType",
                         label=title,link_to=target,child=1,route_options=options))
    # Sidebar is app-owned fixture content in Frappe 16.68. Workspace Sidebar is archival.
    previous=frappe.flags.in_fixtures
    try:
        frappe.flags.in_fixtures=True
        _put(log,"Sidebar",MODULE,dict(title=MODULE,module=MODULE,app="food_wholesale_cn",
                                      header_icon="storefront-duotone",items=rows))
    finally:
        frappe.flags.in_fixtures=previous

def _translations(log):
    for source,text in WORDS.items():
        _put(log,"Translation",dict(language="zh",source_text=source,context=["is","not set"]),
             dict(language="zh",source_text=source,translated_text=text))

HIDE = {
 "Sales Invoice": """posting_time set_posting_time currency_and_price_list customer_address address_display
     taxes_section tax_category taxes_and_charges shipping_rule incoterm
     disable_rounded_total use_company_roundoff_cost_center
     shipping_address_section company_address_section tax_id company_tax_id project cost_center
     campaign source commission_section sales_team_section utm_analytics_section subscription_section
     time_sheet_list pricing_rule_details is_debit_note apply_tds is_consolidated""",
 "Purchase Receipt": """currency_and_price_list address_and_contact_tab project cost_center transporter_info
     subscription_detail pricing_rule_details apply_putaway_rule subcontracting_receipt""",
 "Payment Entry": """paid_from_account_currency paid_to_account_currency source_exchange_rate target_exchange_rate
     cost_center project contact_email contact_person tax_withholding_category apply_tds auto_repeat_section""",
 "Item": """item_tax_section_break variants_section manufacturing quality_tab foreign_trade_details
     deferred_accounting_section is_fixed_asset is_customer_provided_item has_variants""",
 "Customer": """tax_id tax_tab sales_team_tab portal_users_tab default_currency
     loyalty_points_tab internal_customer_section company_restrictions_section""",
}
GRID = dict(item_code=3,uom=1,qty=1,rate=2,amount=2,custom_food_note=1)

def _fields(log):
    from frappe.custom.doctype.custom_field.custom_field import create_custom_field
    for dt in ("Sales Invoice","Purchase Receipt","Payment Entry","Purchase Invoice",
               "Sales Invoice Item","Purchase Receipt Item"):
        if dt.endswith(" Item"):
            options=dict(fieldname="custom_food_note",label="备注",fieldtype="Data",insert_after="amount")
        else:
            options=dict(fieldname="custom_food_handler",label="经手人",fieldtype="Link",
                         options="User",insert_after="posting_date",no_copy=1)
        before=frappe.db.get_value("Custom Field",dict(dt=dt,fieldname=options["fieldname"]))
        if before and not any(r["type"]=="Custom Field" and r["id"]==before for r in log):
            frappe.throw(f"已有同名自定义字段 {before}")
        if not before:
            field=create_custom_field(dt, options)
            log.append(dict(type="Custom Field",id=field.name,old=None))
            # Frappe performs DDL when creating a field. Journal it before the next DDL.
            _save(log)

def _set(log, dt, field, prop, value, kind="Check"):
    if field:
        df=frappe.get_meta(dt).get_field(field)
        if df is None or str(df.get(prop))==str(value):
            return
    match=dict(doc_type=dt,field_name=field or ["is","not set"],property=prop,
               doctype_or_field="DocField" if field else "DocType")
    data={**match,"field_name":field,"value":str(value),"property_type":kind,"is_system_generated":1}
    _put(log,"Property Setter",match,data)

def _layout(log):
    for dt,fields in HIDE.items():
        for field in fields.split():
            _set(log,dt,field,"hidden",1)
    for dt in ("Sales Invoice Item","Purchase Receipt Item"):
        meta=frappe.get_meta(dt)
        for df in meta.fields:
            if df.in_list_view and df.fieldname not in GRID:
                _set(log,dt,df.fieldname,"in_list_view",0)
        for field,width in GRID.items():
            _set(log,dt,field,"in_list_view",1)
            _set(log,dt,field,"columns",width,"Int")
        _set(log,dt,"item_code","label","商品","Data")
        # Place the six editable/list columns in trade order without moving section breaks.
        order=[d.fieldname for d in meta.fields]
        keys=iter(GRID)
        order=[next(keys) if f in GRID else f for f in order]
        _set(log,dt,None,"field_order",json.dumps(order),"Text")
    for dt in ("Sales Invoice","Purchase Receipt"):
        order=[d.fieldname for d in frappe.get_meta(dt).fields if d.fieldname!="remarks"]
        order.insert(order.index("is_return")+1,"remarks")
        if dt=="Sales Invoice":
            order.remove("custom_food_handler")
            order.insert(order.index("customer")+1,"custom_food_handler")
        _set(log,dt,None,"field_order",json.dumps(order),"Text")
        _set(log,dt,"remarks","label","备注","Data")

def apply():
    _guard()
    log=_load()
    _fields(log)
    _translations(log)
    _workspace(log)
    _layout(log)
    html=(Path(__file__).parent/"templates"/"commerce_a5.html").read_text(encoding="utf-8")
    _put(log,"Print Format", FORMAT, dict(name=FORMAT,doc_type="Sales Invoice",module=MODULE,
         standard="No",custom_format=1,print_format_type="Jinja",pdf_generator="chrome",html=html))
    _save(log)
    frappe.db.set_default(ENABLED, "1")
    frappe.clear_cache()
    return dict(enabled=True, managed=len(log))

def disable():
    _guard()
    log=_load()
    restored=len(log)
    frappe.db.set_default(ENABLED, "0")
    while log:
        row=log[-1]
        dt,name=row["type"],row["id"]
        if frappe.db.exists(dt,name):
            if row["old"] is None:
                frappe.delete_doc(dt,name,delete_permanently=True)
            else:
                doc=frappe.get_doc(dt,name)
                doc.update(row["old"])
                doc.save()
        log.pop()
        if dt=="Custom Field" or not log:
            _save(log)
    frappe.clear_cache()
    return dict(enabled=False, restored=restored)
