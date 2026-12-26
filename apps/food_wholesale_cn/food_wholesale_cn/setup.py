"""One-time fixtures only for the dedicated local demonstration site."""
import frappe
from frappe.utils import getdate,add_days
from erpnext.setup.setup_wizard.setup_wizard import setup_complete
from .settings import MODES

COMPANY="食贸批发体验店"
def insert(dt,**fields):
    return frappe.get_doc(dict(doctype=dt,**fields)).insert()

def demo():
    if frappe.local.site != "food.localhost" or frappe.session.user!="Administrator":
        frappe.throw("示例初始化仅限本地体验站。")
    if frappe.db.count("Company") and not frappe.db.exists("Company",COMPANY):
        frappe.throw("检测到其他公司，拒绝写入。")
    if frappe.db.get_default("food_demo_seeded"):
        return "示例资料已就绪"
    if not frappe.db.exists("Company",COMPANY):
        year=getdate().year
        setup_complete(frappe._dict(company_name=COMPANY,company_abbr="SM",country="China",
            currency="CNY",timezone="Asia/Shanghai",language="zh",domain="Distribution",
            chart_of_accounts="Standard",fy_start_date=f"{year}-01-01",fy_end_date=f"{year}-12-31",
            bank_account="门店结算账户"))
    frappe.db.set_single_value("System Settings",{"time_zone":"Asia/Shanghai","language":"zh","setup_complete":1})
    frappe.db.set_value("User","Administrator",{"language":"zh","time_zone":"Asia/Shanghai"})
    frappe.db.set_single_value("Selling Settings",{"allow_multiple_items":1,"so_required":"No","dn_required":"No","cust_master_name":"Customer Name","dont_reserve_sales_order_qty_on_sales_return":1})
    frappe.db.set_single_value("Buying Settings",{"po_required":"No","supplier_master_name":"Supplier Name"})
    frappe.db.set_single_value("Stock Settings",{
        "enable_serial_and_batch_no_for_item":1,"enable_stock_reservation":1,"auto_reserve_stock":0,"allow_partial_reservation":0,
        "auto_reserve_serial_and_batch":1,"pick_serial_and_batch_based_on":"Expiry",
        "auto_create_serial_and_batch_bundle_for_outward":1,"allow_negative_stock":0,
        "auto_insert_price_list_rate_if_missing":0})
    if not frappe.db.exists("Role","食品批发店员"):
        insert("Role",role_name="食品批发店员",desk_access=1)
    for unit in ("箱","盒","袋"):
        if not frappe.db.exists("UOM",unit):
            insert("UOM",uom_name=unit,must_be_whole_number=1)
    for label in ("门店可售仓","退货待验仓"):
        if not frappe.db.exists("Warehouse",{"warehouse_name":label,"company":COMPANY}):
            insert("Warehouse",warehouse_name=label,company=COMPANY,
                   parent_warehouse=frappe.db.get_value("Warehouse",{"company":COMPANY,"is_group":1},"name"))
    if not frappe.db.exists("Price List","门店批发价"):
        insert("Price List",price_list_name="门店批发价",selling=1,currency="CNY",enabled=1,price_not_uom_dependent=0)
    for mode in MODES:
        if frappe.db.exists("Mode of Payment",mode):
            continue
        kind="Cash" if mode=="现金" else "Bank"
        account=frappe.db.get_value("Account",{"company":COMPANY,"is_group":0,"account_type":kind},"name")
        if not account:
            frappe.throw("缺少收款科目 "+kind)
        insert("Mode of Payment",mode_of_payment=mode,type=kind,enabled=1,accounts=[dict(company=COMPANY,default_account=account)])
    for name in ("惠民便利店","青禾超市"):
        if not frappe.db.exists("Customer",{"customer_name":name}):
            insert("Customer",customer_name=name,customer_type="Company",customer_group=frappe.db.get_value("Customer Group",{"is_group":0}),
                   territory=frappe.db.get_value("Territory",{"is_group":0}),default_price_list="门店批发价")
    if not frappe.db.exists("Supplier",{"supplier_name":"示例食品供应商"}):
        insert("Supplier",supplier_name="示例食品供应商",supplier_group=frappe.db.get_value("Supplier Group",{"is_group":0}),supplier_type="Company")
    for idx,(code,label,unit,size,case,each) in enumerate([
            ("SM-NN","原味牛奶","盒",24,84,4),("SM-HT","海苔脆片","袋",20,60,3.5),
            ("SM-BG","燕麦饼干","盒",12,108,10),("SM-MB","全麦面包","袋",16,64,4.5)]):
        if not frappe.db.exists("Item",code):
            insert("Item",item_code=code,item_name=label,description="试用商品，禁止用于真实销售",stock_uom=unit,
                   purchase_uom="箱",sales_uom=unit,is_stock_item=1,item_group=frappe.db.get_value("Item Group",{"is_group":0}),
                   has_batch_no=1,has_expiry_date=1,create_new_batch=0,is_sales_item=1,is_purchase_item=1,
                   uoms=[dict(uom=unit,conversion_factor=1),dict(uom="箱",conversion_factor=size)],
                   barcodes=[dict(barcode=f"SM{idx+1}01",uom=unit),dict(barcode=f"SM{idx+1}02",uom="箱")])
        for uom,rate in [("箱",case),(unit,each)]:
            if not frappe.db.exists("Item Price",{"item_code":code,"price_list":"门店批发价","uom":uom}):
                insert("Item Price",item_code=code,price_list="门店批发价",uom=uom,price_list_rate=rate)
    frappe.db.set_default("food_demo_seeded",1)
    frappe.clear_cache()
    return "示例商品及客户已就绪"

def stock():
    if frappe.local.site!="food.localhost" or not frappe.db.get_default("food_demo_seeded"):
        frappe.throw("仅对已初始化的体验库执行")
    if frappe.db.get_default("food_demo_stock"):
        return "已导入样品库存"
    from .purchases import receive
    supplier=frappe.db.get_value("Supplier",{"supplier_name":"示例食品供应商"})
    for i,(code,cases,rate) in enumerate([("SM-NN",2,70),("SM-NN",8,72),("SM-HT",6,45),("SM-BG",3,82),("SM-MB",4,50)]):
        receive(dict(item_code=code,supplier=supplier,cases=cases,case_rate=rate,
                    batch_no=f"DEMO-{i+1}",manufacturing_date=str(add_days(getdate(),-28+i)),expiry_date=str(add_days(getdate(),25+20*i))))
    frappe.db.set_default("food_demo_stock",1)
    return "批次库存已导入"
