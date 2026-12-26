from decimal import Decimal, InvalidOperation
import re
import frappe
from frappe.utils import getdate
from . import settings


def receive(data):
    try:
        cases, cost = Decimal(str(data.get("cases"))), Decimal(str(data.get("case_rate")))
        if not (cases.is_finite() and cost.is_finite() and 0 < cases <= 100000
                and cases == int(cases) and 0 < cost < 10000000 and cost == cost.quantize(Decimal(".01"))):
            raise ValueError
    except (ValueError, InvalidOperation):
        frappe.throw("箱数须为正整数，整箱进价必须大于零且最多两位小数。")
    code, supplier = data.get("item_code"), data.get("supplier")
    if not isinstance(supplier, str) or not supplier or frappe.db.get_value("Supplier",supplier,"disabled") != 0:
        frappe.throw("供应商无效。")
    if not isinstance(code,str) or not code:
        frappe.throw("请选择商品。")
    item=frappe.get_doc("Item",code)
    size=next((u.conversion_factor for u in item.uoms if u.uom=="箱"),0)
    if (item.disabled or not item.has_batch_no or not item.is_purchase_item or not item.is_stock_item
            or item.has_serial_no or item.stock_uom == "箱" or size<1 or size!=int(size)):
        frappe.throw("请先设置按盒或袋管理的批次商品及正确箱规。")
    batch=str(data.get("batch_no") or "").strip()
    if not re.fullmatch(r"[\w.-]{1,60}",batch) or not data.get("manufacturing_date") or not data.get("expiry_date"):
        frappe.throw("请填写批号、生产日期和到期日。")
    produced, expiry=getdate(data["manufacturing_date"]), getdate(data["expiry_date"])
    if not produced<=getdate()<expiry:
        frappe.throw("生产日期不得晚于今天，到期日必须晚于今天。")
    if frappe.db.exists("Batch",batch):
        lot=frappe.get_doc("Batch",batch)
        if lot.item!=code or lot.disabled or lot.manufacturing_date!=produced or lot.expiry_date!=expiry or lot.supplier!=supplier:
            frappe.throw("已有相同批号，但商品、供应商或日期不匹配，请核实。")
    else:
        lot=frappe.get_doc(dict(doctype="Batch",batch_id=batch,item=code,
                                manufacturing_date=produced,expiry_date=expiry,supplier=supplier)).insert()
    wh=settings.warehouse()
    doc=frappe.new_doc("Purchase Receipt")
    doc.update(dict(company=settings.default_company(),supplier=supplier,posting_date=getdate(),
                    set_warehouse=wh,currency="CNY",conversion_rate=1,ignore_pricing_rule=1))
    doc.append("items",dict(item_code=code,uom="箱",stock_uom=item.stock_uom,
                conversion_factor=int(size),qty=int(cases),received_qty=int(cases),
                rate=float(cost),warehouse=wh,use_serial_batch_fields=1,batch_no=lot.name))
    doc.insert()
    row=doc.items[0]
    if row.stock_qty!=int(cases*int(size)) or Decimal(str(row.rate))!=cost:
        frappe.throw("入库数量或进价与确认数不符。")
    doc.submit()
    return dict(receipt=doc.name,batch=lot.name,stock_qty=int(row.stock_qty))
