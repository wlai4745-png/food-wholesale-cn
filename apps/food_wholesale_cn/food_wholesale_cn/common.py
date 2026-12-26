"""App-owned metadata is transactional. All stock and finance writes use ERPNext."""
from decimal import Decimal,InvalidOperation
import hashlib
import json
import re
import secrets
import frappe
from frappe.utils import getdate,now_datetime,today
from . import sales,settings

def parse(payload):
    if not isinstance(payload,str) or len(payload)>64000:
        frappe.throw("请求格式错误。")
    try:
        data=json.loads(payload)
    except ValueError:
        frappe.throw("提交内容不完整。")
    if not isinstance(data,dict):
        frappe.throw("请求格式错误。")
    return data

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def once(actor,action,data,fn):
    rid=data.get("request_id")
    if not isinstance(rid,str) or not re.fullmatch("[a-zA-Z0-9_.:-]{8,128}",rid):
        frappe.throw("缺少有效操作号，请刷新。")
    key=digest(actor+"|"+rid)
    fp=digest(action+json.dumps(data,sort_keys=True,separators=(",",":")))
    # An atomic insert serialises retries. A failed request rolls back the key as well.
    frappe.db.sql("""insert into `tabFood Event` (name, creation, modified, owner, modified_by,
        docstatus,idx,fingerprint,action,actor,business_day)
        values (%s,now(6),now(6),%s,%s,0,0,%s,%s,%s,%s)
        on duplicate key update name=name""",
        (key,frappe.session.user,frappe.session.user,fp,action,actor,today()))
    row=frappe.db.get_value("Food Event",key,["fingerprint","recorded"],as_dict=True,for_update=True)
    if row.fingerprint!=fp:
        frappe.throw("操作号已使用，请重新发起。")
    if row.recorded:
        return json.loads(row.recorded)
    result=fn()
    meta={"recorded":frappe.as_json(result),"total":result.get("total",0),"payment_mode":data.get("payment_mode")}
    if action in ("checkout","pickup"):
        meta["invoice"]=result["invoice"]
        result["created_at"]=str(now_datetime())[:19]
        meta["recorded"]=frappe.as_json(result)
    if action=="refund":
        meta["ref_invoice"]=data["invoice"]
    frappe.db.set_value("Food Event",key,meta)
    return result

def verify_amount(data,total):
    try:
        if Decimal(str(data.get("expected_total")))==Decimal(str(total)):
            return
    except InvalidOperation:
        pass
    frappe.throw("确认金额与当前价格不符，请重新核价。")

def quote(data,customer):
    rows=data.get("items")
    if not isinstance(rows,list) or not 1<=len(rows)<=150:
        frappe.throw("每单须有 1 至 150 行商品。")
    if any(not isinstance(row,dict) or set(row)!={"item_code","uom","qty"} for row in rows):
        frappe.throw("请仅提交商品、单位和数量。",frappe.PermissionError)
    q=sales.quote(customer,rows)
    verify_amount(data,q["total"])
    return q

def last_order(customer):
    if not customer:
        return []
    parent=frappe.db.get_value("Sales Invoice",dict(customer=customer,company=settings.default_company(),
        docstatus=1,is_return=0),"name",order_by="creation desc")
    if not parent:
        return []
    return frappe.get_all("Sales Invoice Item",filters={"parent":parent},fields=["item_code","uom","qty"],order_by="idx")

def catalog_data(customer,external=False):
    if customer:
        settings.assert_customer(customer)
    last=last_order(customer)
    recent={r.item_code for r in last}
    items=[]
    for code in frappe.get_all("Item",filters=dict(disabled=0,is_stock_item=1,is_sales_item=1,
            has_batch_no=1,has_serial_no=0),pluck="name",order_by="item_code"):
        product=frappe.get_cached_doc("Item",code)
        size=next((r.conversion_factor for r in product.uoms if r.uom=="箱"),0)
        if not size or size!=int(size) or size<1 or product.stock_uom=="箱":
            continue
        price=settings.selling_price(customer,code,product.stock_uom)
        case_price=settings.selling_price(customer,code,"箱")
        if external and not (price and case_price):
            continue
        available=sales.available_qty(code)
        entry=dict(item_code=code,item_name=product.item_name,stock_uom=product.stock_uom,case_uom="箱",case_size=int(size),
             case_price=case_price,unit_price=price,image=product.image or "",description=product.description or "",
             alias=product.get("custom_pinyin") or code.replace("SM-",""),frequent=code in recent)
        if external:
            entry["in_stock"]=available>0
        else:
            entry.update(available=available,barcodes=[dict(barcode=b.barcode,uom=b.uom) for b in product.barcodes])
        items.append(entry)
    return dict(items=items,last_items=last)

def lines_with_names(lines):
    return [dict(r,item_name=frappe.db.get_value("Item",r["item_code"],"item_name")) for r in lines]

def public(doc,external=False):
    data=dict(id=doc.name,customer=doc.customer,status=doc.status,pickup_date=str(doc.pickup_date),
        pickup_slot=doc.pickup_slot,total=doc.total,items=json.loads(doc.payload_json),created_at=str(doc.creation)[:19])
    if external and doc.status=="待提货":
        data["pickup_code"]=doc.pickup_code
    return data

def orders(customer=None,demo=False):
    filters={"customer":customer} if customer else {}
    rows=frappe.get_all("Food Booking",filters=filters,fields=["name","status","customer","pickup_date",
        "pickup_slot","total","payload_json","pickup_code","creation"],order_by="creation desc",
        limit_page_length=100 if customer else 0)
    result=[]
    for row in rows:
        if customer and row.name.startswith("DEMO-"):
            continue
        order=public(row,bool(customer))
        if demo and not customer and row.name.startswith("DEMO-") and row.status=="待提货":
            order["demo_pickup_code"]=row.pickup_code
        result.append(order)
    return {"orders":result}

def booking(data,states,customer=None):
    ref=data.get("id")
    if not isinstance(ref,str) or not ref:
        frappe.throw("缺少订单号。")
    filters={"name":ref}
    if customer:
        filters["customer"]=customer
    row=frappe.db.get_value("Food Booking",filters,"name",for_update=True)
    if not row:
        frappe.throw("订单不存在或无权操作。",frappe.PermissionError)
    doc=frappe.get_doc("Food Booking",row,for_update=True)
    if doc.status not in states:
        frappe.throw("订单状态已变化，请刷新。")
    return doc

def change(data,action):
    allowed={"accept":["待接单"],"cancel":["待接单","待提货"],"pickup":["待提货"]}
    doc=booking(data,allowed[action])
    if action=="accept":
        result=sales.reserve(doc.customer,json.loads(doc.payload_json),doc.pickup_date)
        verify_amount({"expected_total":doc.total},result["total"])
        doc.status="待提货"
        doc.pickup_code=f"{secrets.randbelow(1000000):06d}"
        doc.order_ref=result["order"]
    elif action=="cancel":
        if doc.order_ref:
            sales.cancel(doc.order_ref)
        doc.status="已取消"
        doc.pickup_code=""
    else:
        code=data.get("pickup_code")
        if not isinstance(code,str) or not re.fullmatch(r"[0-9]{6}",code) or not secrets.compare_digest(doc.pickup_code,code):
            frappe.throw("提货码不匹配，请核对原单。")
        verify_amount(data,doc.total)
        result=sales.pickup(doc.order_ref,data.get("payment_mode"))
        verify_amount(data,result["total"])
        doc.status="已提货"
        doc.invoice=result["invoice"]
        doc.pickup_code=""
    doc.save(ignore_permissions=True)
    return result if action=="pickup" else public(doc)
