// Loaded as doctype_js. Keep the original Form and DocType controllers in charge.
;(() => {
  const desk = window.FoodDesk;
  if (!desk?.enabled || desk.formsInstalled) return;
  desk.formsInstalled = true;
  const bills = ["Sales Invoice", "Purchase Receipt", "Purchase Invoice", "Payment Entry"];
  const units = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
  const qty = (value) => units.format(value);
  const number = (v) => Number(v) || 0;

  function quantities(items) {
    const entered = new Map(), stock = new Map(), packs = new Map();
    const add = (map, uom, count) => map.set(uom, (map.get(uom) || 0) + count);
    for (const r of items || []) {
      if (!r.item_code || !r.qty) continue;
      add(entered, r.uom || "", number(r.qty));
      const key = r.item_code;
      const factor = number(r.conversion_factor) || 1;
      if (r.uom === "箱" && factor > 1) packs.set(key, factor);
      if (!stock.has(key)) stock.set(key, { uom: r.stock_uom || r.uom || "", count: 0 });
      stock.get(key).count += number(r.qty) * factor;
    }
    const folded = new Map();
    for (const [code, { uom, count }] of stock) {
      const size = packs.get(code) || desk.caseSizes?.get(code);
      const boxes = size > 1 ? Math.trunc(count / size) : 0;
      if (boxes) add(folded, "箱", boxes);
      const loose = count - boxes * (size || 0);
      if (loose) add(folded, uom, loose);
    }
    const format = (map) => [...map].map(([unit, n]) => qty(n) + unit).join(" + ");
    const raw = format(entered) || "0", equivalent = format(folded);
    const base = new Map();
    for (const { uom, count } of stock.values()) add(base, uom, count);
    const expansion = [equivalent, format(base)].filter((v) => v && v !== raw);
    return [raw, ...new Set(expansion)].join(" ＝ ");
  }

  function metrics(doc) {
    const posted = doc.docstatus === 1;
    const value = number(doc.grand_total);
    if (doc.doctype === "Payment Entry") {
      return [[doc.payment_type === "Receive" ? "收款金额" : "付款金额", doc.paid_amount],
        ["已分配", doc.total_allocated_amount], ["未核销", doc.unallocated_amount]];
    }
    if (doc.doctype === "Purchase Receipt") {
      // A receipt is a stock movement. Payment belongs to the purchase invoice.
      const billed = posted ? value * number(doc.per_billed) / 100 : 0;
      return [["入库金额", value], ["已结算", billed], ["待结算", value - billed]];
    }
    const side = doc.doctype === "Sales Invoice" ? "收" : "付";
    const net = number(doc.rounded_total) || value;
    const due = posted ? number(doc.outstanding_amount) : net - number(doc.paid_amount) - number(doc.total_advance);
    const result = [["整单金额", net], ["已" + side + " / 抵扣", net - due], ["未" + side, due]];
    if (doc.doctype === "Sales Invoice" && number(doc.total_taxes_and_charges)) {
      result.splice(1, 0, ["其中税费", doc.total_taxes_and_charges]);
    }
    return result;
  }

  function summary(frm) {
    if (!bills.includes(frm.doctype)) return;
    const doc = frm.doc;
    const footer = frm.page.main.children(".fd-bill-total");
    // The native tax grid is in a separate section from the hidden template selector.
    frm.page.main.toggleClass("fd-no-sales-tax", doc.doctype === "Sales Invoice" &&
      !doc.taxes?.length && !number(doc.total_taxes_and_charges));
    const parts = [];
    if (doc.doctype !== "Payment Entry") parts.push(["数量", quantities(doc.items)]);
    if (doc.docstatus === 2) {
      parts.push(["已作废", "不计入账"], ["原单金额", desk.money(doc.grand_total ?? doc.paid_amount)]);
    } else {
      for (const [name, amount] of metrics(doc)) parts.push([name, desk.money(number(amount))]);
    }
    footer.empty();
    for (const [name, text] of parts) {
      const pair = $("<span>").text(name).appendTo(footer);
      $("<b>").text(text).attr("title", text).appendTo(pair);
    }
  }

  function submit(frm, button) {
    // savesubmit runs the native confirmation and before_submit/on_submit hooks.
    const confirmSubmit = (name) => {
      if (window.cur_frm === frm && name === frm.doc.name &&
          frappe.get_route()[0] === "Form" && frm.toolbar.can_submit()) frm.savesubmit(button);
    };
    if (frm.toolbar.can_submit()) return confirmSubmit(frm.doc.name);
    frm.save("Save", (response) => {
      if (response.exc) return;
      const name = response.docs?.find(row => row.doctype === frm.doctype)?.name || frm.doc.name;
      frappe.after_ajax(() => confirmSubmit(name));
    }, button);
  }

  function clean(frm) {
    if (!frm.is_dirty()) return true;
    frappe.show_alert({ message: "请先保存当前修改", indicator: "orange" });
    return false;
  }

  async function adjacent(frm, direction) {
    if (!clean(frm)) return;
    const name = frm.docname;
    const other = await desk.call("neighbor", { doctype: frm.doctype, name, direction });
    if (window.cur_frm !== frm || frm.docname !== name || frm.is_dirty() || frappe.get_route()[0] !== "Form") return;
    if (other) frappe.set_route("Form", frm.doctype, other);
    else frappe.show_alert("已到" + (direction === "prev" ? "第一张" : "最后一张"));
  }

  function handlerLabel(doc) {
    const user = doc.custom_food_handler || doc.owner || frappe.session.user;
    const name = frappe.boot.user_info?.[user]?.fullname || frappe.utils.get_link_title("User", user);
    return "经手人　" + (name || user);
  }

  function actions(frm) {
    const doc = frm.doc, type = frm.doctype, saved = !frm.is_new();
    const block = $('<div class="fd-actions" role="toolbar" aria-label="常用单据操作">');
    frm.page.main.children(".fd-actions").remove();
    frm.page.main.prepend(block);
    function add(label, action, accent = false) {
      return $('<button type="button">').text(label).toggleClass("fd-primary", accent)
        .on("click", (event) => action(event.currentTarget)).appendTo(block);
    }
    if (desk.manager && doc.docstatus === 0 && bills.includes(type) &&
        frm.perm[0]?.submit && !frm.save_disabled && !frm.toolbar.has_workflow()) {
      add("保存并审核", (button) => submit(frm, button), true)
        .attr("title", "先保存为草稿，再由您确认审核过账");
    }
    if (desk.manager && doc.docstatus === 1) {
      if (["Sales Invoice", "Purchase Invoice"].includes(type) && number(doc.outstanding_amount) &&
          frappe.model.can_create("Payment Entry")) {
        const inbound = (type === "Sales Invoice") === (doc.outstanding_amount > 0);
        add(inbound ? "去收款" : "去付款", () => {
          if (clean(frm)) frm.cscript.make_payment_entry();
        }, true);
      }
      if (type === "Purchase Receipt" && !doc.is_return && doc.status !== "Closed") {
        if (number(doc.per_billed) < 100 && frappe.model.can_create("Purchase Invoice")) {
          add("去结算", () => {
            if (clean(frm)) frappe.model.open_mapped_doc({
              method: "erpnext.stock.doctype.purchase_receipt.purchase_receipt.make_purchase_invoice", frm
            });
          }, true).attr("title", "由入库单生成采购结算单，审核后再付款");
        }
        if (number(doc.per_billed) > 0 && frappe.model.can_read("Purchase Invoice")) {
          add("去付款", () => {
            if (!clean(frm)) return;
            frappe.route_options = { "Purchase Invoice Item.purchase_receipt": doc.name, docstatus: 1 };
            frappe.set_route("List", "Purchase Invoice");
          });
        }
      }
    }
    if (saved && type === "Sales Invoice" && frm.perm[0]?.print) {
      add("打印送货单", () => {
        if (!clean(frm)) return;
        const params = new URLSearchParams({ doctype: type, name: doc.name, format: "商贸A5销售送货单", no_letterhead: 1 });
        window.open("/printview?" + params, "_blank", "noopener");
      });
    }
    if (saved && desk.manager && frappe.model.can_create(type) && !frm.meta.allow_copy) {
      add(bills.includes(type) ? "复制单据" : "复制资料", () => frm.copy_doc());
    }
    if (saved && desk.manager) {
      block.addClass("fd-has-neighbors");
      add("上一张", () => adjacent(frm, "prev"));
      add("下一张", () => adjacent(frm, "next"));
    }
    if (bills.includes(type)) {
      $("<small>").text(handlerLabel(doc)).appendTo(block);
    }
    if (!block.children().length) block.remove();
  }

  function refresh(frm) {
    if (!desk.enabled || frm.in_dialog) return;
    actions(frm);
    if (bills.includes(frm.doctype)) {
      // ERPNext refreshes the same new form after fetching party defaults.
      // refresh() detached its own unload listener even though edits remain.
      if (frm.is_new() && frm.is_dirty() && !emptyBill(frm.doc) && !frappe.boot.developer_mode) {
        window.addEventListener("beforeunload", frm.beforeUnloadListener, {capture:true});
      }
      if (!frm.page.main.children(".fd-bill-total").length) {
        frm.page.main.addClass("fd-has-total").append('<div class="fd-bill-total" aria-live="polite"></div>');
      }
      const update = frappe.utils.debounce(() => summary(frm), 90);
      frm.$wrapper.off("dirty.foodDesk").on("dirty.foodDesk", update);
      summary(frm);
    }
    if (["Sales Invoice", "Purchase Receipt"].includes(frm.doctype)) desk.goodsForm?.(frm);
  }

  // v16 also calls dirty() when applying the initial accounting defaults.
  // Only settle a brand new, empty form once. Never silence edits or mapped bills.
  const opening = new WeakMap();
  function emptyBill(doc) {
    return !doc.customer && !doc.supplier && !doc.party && !doc.remarks && !doc.is_return &&
      !doc.paid_amount && !doc.received_amount && !doc.references?.length &&
      !doc.items?.some(r => r.item_code || r.qty || r.description || r.custom_food_note);
  }
  function watchOpening(frm) {
    const doc = frm.doc;
    if (!emptyBill(doc)) return;
    const guard = new AbortController();
    const stop = () => guard.abort();
    for (const event of ["pointerdown", "keydown", "input", "change"]) {
      frm.wrapper.addEventListener(event, stop, {capture:true, signal:guard.signal});
    }
    opening.set(doc, guard);
  }
  function finishOpening(frm) {
    const doc = frm.doc, guard = opening.get(doc);
    if (!guard) return;
    opening.delete(doc);
    requestAnimationFrame(() => frappe.after_ajax(() => {
      if (!guard.signal.aborted && frm.beforeUnloadListener && frm === window.cur_frm && frm.doc === doc &&
          frm.is_new() && emptyBill(doc) && doc.custom_food_handler === frappe.session.user) {
        doc.__unsaved = 0;
        frm.toolbar.set_indicator();
        frm.toolbar.show_title_as_dirty();
        window.removeEventListener("beforeunload", frm.beforeUnloadListener, {capture:true});
        // The next real edit uses frm.dirty(), which reinstalls this form's listener.
      }
      guard.abort();
    }));
  }

  for (const type of [...bills, "Customer", "Item"]) {
    frappe.ui.form.on(type, {
      refresh,
      onload(frm) {
        if (desk.enabled && desk.manager && frm.is_new() && frm.fields_dict.custom_food_handler &&
            !frm.doc.custom_food_handler) {
          // Seed before the first render. set_value would trigger dirty() and its unload guard.
          frm.doc.custom_food_handler = frappe.session.user;
          watchOpening(frm);
        }
      },
      onload_post_render: finishOpening,
      custom_food_handler(frm) {
        frm.page.main.children(".fd-actions").find("small").text(handlerLabel(frm.doc));
      }
    });
  }
})();
