// Food Desk: scoped to the active native form. No route or document lifecycle overrides.
(() => {
  'use strict';
  const desk = window.FoodDesk;
  const SALE = 'Sales Invoice', RECEIPT = 'Purchase Receipt';
  const labels = { [SALE]: '销售单', [RECEIPT]: '采购入库单', 'Purchase Invoice': '采购结算单' };
  const payments = {Receive: {label:'收款单', amount:'实收'}, Pay: {label:'付款单', amount:'实付'}};
  const keyOf = frm => frm.doctype === SALE ? 'customer' : 'supplier';
  const esc = value => desk.esc(String(value ?? ''));
  const money = value => value == null ? '—' : desk.money(Number(value));
  const ready = frm => desk.enabled && desk.manager && [SALE, RECEIPT].includes(frm.doctype);
  const active = (frm, doc) => window.cur_frm === frm && frm.doc === doc && ready(frm);
  const editing = frm => !frm.doc.docstatus && !frm.doc.is_return && !frm.doc.is_pos &&
    (frm.is_new() ? frm.perm[0]?.create : frm.perm[0]?.write);
  const watched = new Set(), busy = new WeakSet(), barcodes = new Map();
  desk.caseSizes = new Map();

  function panel(className, title, html) {
    const el = document.createElement('dialog');
    el.className = 'fd-panel ' + className;
    el.setAttribute('aria-label', title);
    el.innerHTML = `<header><strong>${esc(title)}</strong><button type="button" aria-label="关闭">×</button></header>${html}`;
    document.body.append(el);
    el.querySelector('header button').onclick = () => el.close();
    el.addEventListener('close', () => el.remove(), {once:true});
    el.addEventListener('click', e => {
      if (e.target !== el) return;
      const box = el.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
        el.close();
    });
    el.showModal();
    return el;
  }

  function transaction(row) {
    const payment = row.doctype === 'Payment Entry' && payments[row.payment_type];
    const label = payment ? payment.label : esc(labels[row.doctype] || row.doctype);
    const amount = (payment ? payment.amount + ' ' : '') + money(row.amount);
    const detail = row.doctype === RECEIPT ? '入库记录' :
      row.outstanding == null ? '' : Number(row.outstanding) === 0 ? '已结清' : '未结清 ' + money(row.outstanding);
    return {label, amount, detail, date:esc(row.date), name:esc(row.name)};
  }

  async function ledger(frm) {
    const doc = frm.doc, party = doc[keyOf(frm)];
    const main = frm.page.main;
    main.find('.fd-party').remove();
    if (!ready(frm) || !party) return;
    const link = $('<button type="button" class="fd-party">正在查询往来…</button>');
    const actions = main.find('.fd-actions').first();
    if (actions.length) actions.after(link); else main.prepend(link);
    const buying = frm.doctype === RECEIPT;
    try {
      const data = await desk.call('party', {party_type:buying ? 'Supplier' : 'Customer', party});
      if (!active(frm, doc) || party !== doc[keyOf(frm)]) return;
      const history = data.history.map(transaction), last = history[0];
      const title = buying ? '应付余额' : '客户欠款';
      link.html(`<span>${esc(party)}</span><span>${title} <b>${money(data.balance)}</b></span>
        <span>${last ? `最近交易　${last.date} · ${last.label} ${last.name}　${last.amount}` : '暂无历史交易'}</span>
        <strong>往来明细 ›</strong>`);
      link.on('click', () => {
        panel('fd-ledger', '往来明细', `<section><h3>${esc(party)}</h3>
          ${title}<strong>${money(data.balance)}</strong></section>
          <div class="fd-ledger-list"><p>最近交易 · 已审核</p>${history.map(row =>
            `<article><div>${row.label} · ${row.date}<b>${row.amount}</b></div>
            <div>${row.name}<span>${row.detail}</span></div></article>`
          ).join('') || '<p>暂无已审核的交易。</p>'}</div>`);
      });
    } catch {
      link.text('查询往来失败，点击重试').on('click', () => ledger(frm));
    }
  }

  function validParty(frm) {
    if (!frm.doc[keyOf(frm)] || !frm.doc.company) {
      frappe.show_alert({message:frm.doctype === SALE ? '请先选择公司和客户' : '请先选择公司和供应商',indicator:'orange'});
      return false;
    }
    return true;
  }

  async function catalog(frm) {
    const customer = frm.doctype === SALE ? frm.doc.customer : '';
    const supplier = frm.doctype === RECEIPT ? frm.doc.supplier : '';
    const items = await desk.call('goods',{customer,supplier});
    const codes = new Set();
    items.forEach(p => {
      desk.caseSizes.set(p.item_code, p.case_size);
      for (const b of p.barcodes || []) codes.add(b.barcode.toUpperCase());
    });
    barcodes.set(frm.doctype, codes);
    return items;
  }

  // v16's process_item_selection resolves the item's defaults, accounts, UOM, stock
  // and price rules on the unsaved document. Keep the selected UOM instead of resetting it.
  async function append(frm, lines, target) {
    const doc = frm.doc, party = doc[keyOf(frm)];
    if (!active(frm, doc) || !editing(frm) || !validParty(frm) || busy.has(frm)) return;
    busy.add(frm);
    let done = 0;
    frappe.dom.freeze('正在写入商品明细');
    try {
      await frappe.after_ajax();
      for (const {p, uom, qty} of lines) {
        if (!active(frm, doc) || doc[keyOf(frm)] !== party || !editing(frm)) throw Error();
        const row = target || doc.items.find(r => !r.item_code && !r.description && !r.custom_food_note && !r.barcode)
          || frm.add_child('items');
        const factor = uom === p.stock_uom ? 1 : p.case_size;
        Object.assign(row, {item_code:p.item_code, qty, uom, stock_uom:p.stock_uom,
          stock_qty:qty*factor, conversion_factor:factor, warehouse:doc.set_warehouse || row.warehouse});
        if (frm.doctype === RECEIPT) row.received_qty = qty;
        frm.dirty();
        await frappe.call({doc, method:'process_item_selection',
          args:{item_idx:row.idx, parentfield:'items', reset_item_details:false}});
        const saved = frm.doc.items.find(r => r.idx === row.idx);
        if (!saved || saved.uom !== uom || Number(saved.conversion_factor) !== Number(factor)) throw Error();
        // No retail prices on receipts. Use the supplier's previous same-UOM rate
        // only if the native purchasing price list had no rate.
        const fallback = frm.doctype === SALE ? (uom === p.stock_uom ? p.unit_price : p.case_price)
          : (uom === p.last_uom ? p.last_price : null);
        if (!saved.rate && fallback && doc.currency === 'CNY' && !saved.is_free_item)
          await frappe.model.set_value(saved.doctype, saved.name, 'rate', fallback);
        done++;
      }
      const check = lines.some(({p}) => p.has_batch_no) ? '单价和批次' : '单价';
      frappe.show_alert({message:'已添加 ' + done + ' 行，请核对' + check,indicator:'green'});
    } catch {
      frappe.msgprint('已处理 ' + done + ' 行。后续商品未能完成核价，请核对当前草稿明细，避免重复添加。');
    } finally {
      busy.delete(frm);
      frappe.dom.unfreeze();
      if (active(frm, doc)) {
        frm.refresh_fields();
        frm.dirty();
      }
    }
  }

  function stock(p) {
    const n = Number(p.available || 0), size = Number(p.case_size);
    return `${n}${esc(p.stock_uom)}${size > 0 ? '<small>' + Math.floor(n/size) + '箱' + (n%size) + esc(p.stock_uom) + '</small>' : ''}`;
  }

  function salePrice(p) {
    const unit = money(p.unit_price) + ' / ' + esc(p.stock_uom);
    return p.case_size ? `${money(p.case_price)}<small>${unit}</small>` : unit;
  }

  async function picker(frm) {
    const doc = frm.doc, party = doc[keyOf(frm)];
    if (!validParty(frm) || busy.has(frm)) return;
    const goods = await catalog(frm).catch(() => null);
    if (!goods) return frappe.show_alert({message:'商品加载失败，请重试',indicator:'orange'});
    if (!active(frm,doc) || doc[keyOf(frm)] !== party) return;
    const selling = frm.doctype === SALE;
    const groups = ['全部商品', ...new Set(goods.map(p=>p.item_group).filter(Boolean))];
    const el = panel('fd-picker','批量选商品',`
      <div class="fd-picker-query"><input type="search" placeholder="搜索商品、编码或条码" aria-label="搜索商品、编码或条码" autofocus>
        <span>${esc(party)} · ${selling ? '销售开单' : '采购入库'}</span></div>
      <div class="fd-picker-main"><nav>${groups.map((g,i)=>`<button type="button" data-group="${i}" aria-pressed="${!i}">${esc(__(g))}</button>`).join('')}</nav>
        <div class="fd-picker-table"><table><thead><tr><th>商品 / 编码</th><th>箱规</th><th>门店可售</th>
        ${selling ? '<th>箱价 / 零售价</th><th>上次成交价</th>' : '<th>上次采购价</th>'}
        <th>箱数</th><th>零散 / 主单位数</th></tr></thead>
        <tbody>${goods.map((p,i)=>`<tr data-idx="${i}"><td><b>${esc(p.item_name)}</b><small>${esc(p.item_code)}</small></td>
          <td>${p.case_size ? '1箱='+Number(p.case_size)+esc(p.stock_uom) : '—'}</td><td>${stock(p)}</td>
          ${selling ? '<td>' + salePrice(p) + '</td>' : ''}
          <td>${p.last_price == null ? '—' : money(p.last_price) + '/' + esc(p.last_uom)}<small>${esc(p.last_date)}</small></td>
          <td><input type="number" min="0" step="1" max="100000" data-pack="0" aria-label="${esc(p.item_name)}整箱数"
            ${p.case_size ? 'placeholder="0"' : 'placeholder="—" disabled'}></td>
          <td><input type="number" min="0" step="1" max="100000" placeholder="0" data-pack="1"
            aria-label="${esc(p.item_name)}${esc(p.stock_uom)}数"><span class="fd-unit">${esc(p.stock_uom)}</span></td></tr>`).join('')}</tbody></table>
          <p hidden>未找到商品，请尝试别的名称或条码。</p></div></div>
      <footer><span></span><button class="btn btn-primary" type="button" disabled>加入明细</button></footer>`);
    const query = el.querySelector('[type=search]'), rows = [...el.querySelectorAll('tbody tr')];
    const inputs = [...el.querySelectorAll('tbody input')], submit = el.querySelector('footer button');
    let group = 0;
    function filter() {
      const term = query.value.trim().toLowerCase();
      rows.forEach((row,i) => {
        const p = goods[i];
        row.hidden = (group && groups[group] !== p.item_group) ||
          ![p.item_name,p.item_code,...(p.barcodes || []).map(b=>b.barcode)].some(x=>String(x).toLowerCase().includes(term));
      });
      el.querySelector('.fd-picker-table p').hidden = rows.some(row=>!row.hidden);
    }
    function selected() {
      return inputs.filter(input=>!input.disabled && Number(input.value)>0).map(input=>{
        const p = goods[Number(input.closest('tr').dataset.idx)];
        return {p,uom:input.dataset.pack==='0'?'箱':p.stock_uom,qty:Number(input.value)};
      });
    }
    el.querySelectorAll('nav button').forEach(btn=>btn.onclick=()=>{
      group = Number(btn.dataset.group);
      el.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',String(btn===b)));
      filter();
    });
    query.oninput = filter;
    el.oninput = () => {
      const lines = selected(), invalid = inputs.some(i=>!i.validity.valid);
      submit.disabled = !lines.length || invalid;
      el.querySelector('footer span').textContent = invalid ? '请输入 0 至 100000 的整数' :
        '已选 ' + new Set(lines.map(l=>l.p.item_code)).size + ' 种 · ' + lines.length + ' 行（含其他分类）';
    };
    el.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input')) return;
      e.preventDefault();
      const visible = inputs.filter(i=>!i.disabled&&!i.closest('tr').hidden);
      (visible[visible.indexOf(e.target)+1] || submit).focus();
    };
    submit.onclick = () => {
      const lines = selected();
      el.close();
      if (active(frm, doc) && party === doc[keyOf(frm)]) append(frm, lines);
    };
    filter(); el.oninput(); query.focus();
  }

  async function scan(frm, input, target) {
    const code = input.value.trim(), doc = frm.doc, party = doc[keyOf(frm)];
    if (!code || !validParty(frm) || busy.has(frm)) return;
    input.value = '';
    const goods = await catalog(frm).catch(() => null);
    if (!goods) return frappe.show_alert({message:'条码查询失败，请重试',indicator:'orange'});
    if (!active(frm,doc) || doc[keyOf(frm)] !== party) return;
    const match = b => b.barcode.toUpperCase()===code.toUpperCase();
    const p = goods.find(item=>(item.barcodes || []).some(match));
    const uom = p?.barcodes.find(match)?.uom || p?.stock_uom;
    if (!p || (uom !== p.stock_uom && !(uom === '箱' && p.case_size > 0))) {
      frappe.show_alert({message:'条码未登记或包装单位不匹配',indicator:'orange'});
      return;
    }
    await append(frm,[{p,uom,qty:1}],target);
    if (!target && input.isConnected) input.focus();
  }

  function enter(frm,e) {
    if (!editing(frm) || e.key!=='Enter' || e.isComposing || e.ctrlKey || e.altKey) return;
    const input = e.target, field = input.dataset.fieldname, rowEl = input.closest('.grid-body .grid-row');
    if (!rowEl || !input.matches('input, textarea')) return;
    const order = ['item_code','uom','qty','rate','custom_food_note'];
    if (!order.includes(field)) return;
    const grid = frm.fields_dict.items.grid;
    const row = grid.grid_rows_by_docname[rowEl.dataset.name];
    if (!row) return;
    if (field==='item_code' && !row.doc.item_code && barcodes.get(frm.doctype)?.has(input.value.trim().toUpperCase())) {
      e.preventDefault(); e.stopImmediatePropagation();
      input.value = input.value.toUpperCase();
      scan(frm,input,row.doc);
      return;
    }
    if (input.getAttribute('aria-expanded')==='true' || input.closest('.awesomplete')?.querySelector('ul:not([hidden])')) return;
    const next = order[order.indexOf(field)+(e.shiftKey?-1:1)];
    if (e.shiftKey && !next) return;
    e.preventDefault(); e.stopImmediatePropagation();
    input.blur();
    setTimeout(async () => {
      await frappe.after_ajax();
      if (window.cur_frm!==frm) return;
      let dest = grid.grid_rows_by_docname[row.doc.name];
      if (!next) {
        dest = grid.grid_rows.find(r=>r.doc.idx === row.doc.idx+1);
        if (!dest) { grid.add_new_row(); dest = grid.grid_rows.at(-1); }
      }
      dest?.toggle_editable_row(true);
      dest?.columns[next || 'item_code']?.field?.$input?.focus().select();
    },100);
  }

  async function registerBatch(frm) {
    const doc = frm.doc;
    const pending = r => r.item_code && !r.batch_no && !r.serial_and_batch_bundle;
    const codes = [...new Set(doc.items.filter(pending).map(r=>r.item_code))];
    // Native rows can also be keyed in manually and do not persist has_batch_no.
    const items = codes.length ? await frappe.db.get_list('Item', {
      filters:{name:['in', codes], has_batch_no:1}, fields:['name'], limit:codes.length
    }).catch(()=>null) : [];
    if (!active(frm, doc) || !editing(frm)) return;
    if (!items) return frappe.show_alert({message:'查询商品批次设置失败，请重试',indicator:'orange'});
    const batches = new Set(items.map(r=>r.name));
    const item = doc.items.find(r=>pending(r) && batches.has(r.item_code));
    if (!item) return frappe.show_alert('没有需要登记批次的商品');
    if (!item.warehouse) return frappe.show_alert('请先选择入库仓库');
    frm.script_manager.trigger('add_serial_batch_bundle',item.doctype,item.name);
  }

  desk.goodsForm = frm => {
    if (!ready(frm)) return;
    if (!watched.has(frm.doctype)) {
      frappe.ui.form.on(frm.doctype,{[keyOf(frm)]:frm=>{
        if(ready(frm) && editing(frm) && frm.doc[keyOf(frm)]) catalog(frm).catch(()=>{});
        return ledger(frm);
      }});
      watched.add(frm.doctype);
    }
    ledger(frm);
    const grid = frm.fields_dict.items.grid;
    grid.grid_custom_buttons.find('.fd-tools').remove();
    if (!editing(frm)) return;
    if(frm.doc[keyOf(frm)] && !barcodes.has(frm.doctype)) catalog(frm).catch(()=>{});
    const tools = $('<div class="fd-tools"><button type="button" class="btn btn-primary btn-sm">批量选商品</button>'+
      '<input type="text" placeholder="输入条码后回车" aria-label="输入商品条码" autocomplete="off"></div>');
    tools.prependTo(grid.grid_custom_buttons);
    if (frm.doctype===RECEIPT) {
      $('<button type="button" class="btn btn-default btn-sm">登记批次</button>')
        .appendTo(tools).on('click',()=>registerBatch(frm));
    } else {
      $('<small>仅勾选「更新库存」才同时出库。柜台现销请用极速开单。</small>').appendTo(tools);
    }
    tools.find('button').first().on('click',()=>picker(frm));
    tools.find('input').on('keydown',e=>{
      if (e.key==='Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); scan(frm,e.target); }
    });
    if (!grid._foodEnter) {
      grid._foodEnter = e=>enter(frm,e);
      grid.wrapper[0].addEventListener('keydown',grid._foodEnter,true);
    }
  };
})();
