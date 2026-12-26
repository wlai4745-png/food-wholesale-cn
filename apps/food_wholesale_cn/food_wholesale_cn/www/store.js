(() => {
"use strict";
if (window.foodStoreLoaded) return;
window.foodStoreLoaded = true;

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const num = (n) => Number.isFinite(Number(n)) ? Number(n) : 0;
const cents = (n) => Math.round((num(n) + Number.EPSILON) * 100);
const money = (n) => n == null ? "未定价" : "¥" + num(n).toLocaleString("zh-CN", {minimumFractionDigits:2, maximumFractionDigits:2});
const match = (key, ...fields) => fields.join(" ").toLowerCase().includes(key.trim().toLowerCase());
// 通过浏览器的拼音排序得到首字母。多音字和特殊读法仍可由商品助记码补充。
const collator = typeof Intl!=="undefined" && Intl.Collator ? new Intl.Collator("zh-CN-u-co-pinyin") : null;
const initialsCache = new Map();
function initials(name) {
  if (!name || !collator) return "";
  if (initialsCache.has(name)) return initialsCache.get(name);
  const starts="阿芭嚓哒妸发旮哈丌咔垃妈拏噢妑七呥仨他屲夕丫帀";
  const letters="ABCDEFGHJKLMNOPQRSTWXYZ";
  const sequence=Array.from(name,ch=>{
    if (!/[\u4e00-\u9fff]/.test(ch)) return ch;
    let lo=0, hi=starts.length;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (collator.compare(ch,starts[mid])<0) hi=mid;
      else lo=mid+1;
    }
    return letters[lo-1] || ch;
  }).join("");
  initialsCache.set(name,sequence);
  return sequence;
}
const keyOf = (i) => encodeURIComponent(i).replace(/'/g,"%27");
const icons = {
  sale:"M6 3h12a2 2 0 0 1 2 2v16l-4-2-4 2-4-2-4 2V5a2 2 0 0 1 2-2 M8 8h8M8 13h5",
  orders:"M4 7h16l1 13H3L4 7ZM8 9V6a4 4 0 1 1 8 0v3",
  receive:"M3 12v8h18v-8M7 9l5 5 5-5M12 14V3",
  stock:"M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  daily:"M4 3v18h17M9 16v-5M14 16V5M19 16V8",
  desk:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  user:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 8 0 0 1 16 0",
  find:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  scan:"M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M3 12h18M8 7v2M12 7v2M16 7v2M8 15v2M12 15v2M16 15v2",
  arrow:"m9 5 7 7-7 7",close:"M6 6l12 12M18 6 6 18",refresh:"M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  yes:"M4 12l5 5L20 6",hold:"M8 5h2v14H8zM14 5h2v14h-2z",
  print:"M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z",
  bin:"M4 6h16M9 3h6M6 6l1 15h10l1-15M10 10v7M14 10v7",
  cart:"M2 4h3l3 12h11l3-9H6M9 20h1M17 20h1", time:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
};
const icon = (k) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[k]}"/></svg>`;
const pages = {sale:["销售开单","开单"],orders:["微信订单","接单"],receive:["进货入库","进货"],stock:["库存查询","库存"],daily:["今日流水","流水"],desk:["基础资料","资料"]};
let boot, customer = "", view = "sale", products = [], last = [], cart = new Map(), holds = [], pending;
let filter = "all", query = "", mode = "", orders = [], tab = "待接单", daily;
let purchase = {}, loading = false, sequence = 0, busy = false, dialog = "", picker = "", camera = null, timer;
const currentCustomer = (code) => boot.customers.find(c=>c.name === code)?.customer_name || code || "选择客户";
const goods = code => products.find(p => p.item_code === code);
const avail = p => Math.max(0, Math.floor(num(p.available)));
const counts = code => cart.get(code) || [0,0];
const needed = p => counts(p.item_code)[0] * p.case_size + counts(p.item_code)[1];
const amount = p => counts(p.item_code)[0] * cents(p.case_price) + counts(p.item_code)[1] * cents(p.unit_price);
const total = () => Array.from(cart.keys()).reduce((sum,code)=>sum+amount(goods(code)),0)/100;
const saleItems = () => Array.from(cart.entries()).flatMap(([item_code,qs])=>qs.map((qty,k)=>({item_code,uom:k?goods(item_code).stock_uom:goods(item_code).case_uom,qty}))).filter(i=>i.qty>0);
const rowOf = i => {
  const p = goods(i.item_code);
  const rate = i.uom === p.stock_uom ? p.unit_price : p.case_price;
  return {...i,item_name:p.item_name,rate,amount:cents(rate)*i.qty/100};
};
const modalOpen = () => !$("shade").hidden;
function notice(t) {
  clearTimeout(timer);
  $("toast").textContent = t;
  $("toast").hidden = false;
  timer = setTimeout(()=>$("toast").hidden=true,3500);
}
function stopCamera() {
  if (camera) camera.getTracks().forEach(t=>t.stop());
  camera = null;
}
function dismiss(force = false) {
  if (!force && (busy || pending)) return;
  stopCamera();
  $("app").inert = false;
  $("shade").hidden = true;
  $("modal").innerHTML = "";
  document.body.classList.remove("covered");
  dialog = "";
}
function popup(kind, title, body, foot = "", locked = false) {
  stopCamera();
  dialog = kind;
  $("modal").innerHTML = `<div class="mt"><h2 id="mt">${esc(title)}</h2>${locked?"":`<button class="bare" data-act="close" aria-label="关闭">${icon("close")}</button>`}</div>
    <div class="mb">${body}</div>${foot?`<div class="mf">${foot}</div>`:""}`;
  $("shade").hidden = false;
  $("app").inert = true;
  document.body.classList.add("covered");
  $("modal").focus({preventScroll:true});
}
function confirmAction(title, body, action, label, danger = false) {
  popup("confirm",title,body,`<button data-act="close">返回</button><button class="${danger?"danger":"primary"}" data-act="${action}">${label}</button>`);
}
function serverError(obj) {
  let messages = [];
  try {
    messages = JSON.parse(obj?._server_messages || "[]").map(raw=>{
      try {return JSON.parse(raw).message || raw;} catch {return raw;}
    });
  } catch {}
  return messages.join("；").replace(/<[^>]+>/g,"").slice(0,360);
}
async function api(method, data = {}) {
  const ctrl = new AbortController();
  const timeout = setTimeout(()=>ctrl.abort(),40000);
  try {
    const res = await fetch("/api/method/food_wholesale_cn.api."+method,{
      method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-Frappe-CSRF-Token":window.csrf_token},
      body:JSON.stringify({payload:JSON.stringify(data)}),signal:ctrl.signal
    });
    const obj = await res.json();
    if (!res.ok || obj.exc_type || obj.exception || obj.message == null) {
      const error = new Error(serverError(obj) || (res.status === 403 || res.status === 401 ? "登录已失效或没有操作权限，请重新登录。" : "门店未返回有效结果，请核对网络与权限。"));
      error.definite = !!obj.exc_type && res.status >= 400 && res.status < 500 && ![401,403,408,429].includes(res.status);
      error.denied = res.status===403 && obj.exc_type==="PermissionError";
      throw error;
    }
    return obj.message;
  } catch(e) {
    if ("definite" in e) throw e;
    throw new Error("连接中断或请求超时，请检查网络。");
  } finally { clearTimeout(timeout); }
}
const storageKey = name => "food-store-v1:"+JSON.stringify([boot.user,boot.company,boot.warehouse,name]);
function read(name,fallback) {
  try {return JSON.parse(localStorage.getItem(storageKey(name))) ?? fallback;} catch {return fallback;}
}
function save(name,data) {
  try {
    if (data == null) localStorage.removeItem(storageKey(name));
    else localStorage.setItem(storageKey(name),JSON.stringify(data));
    return true;
  } catch {
    notice("无法写入本机，请允许站点使用浏览器存储。");
    return false;
  }
}
function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b=>b.toString(16).padStart(2,"0")).join("");
}
const demoEnabled = () => boot?.demo===true && !!boot.user && boot.user!=="Guest";
const demoOrder = order => demoEnabled() && String(order.id).startsWith("DEMO-");
const pendingKey = method => method==="demo_submit" ? "pending-demo" : "pending";
const storedJob = () => read("pending",null) || (demoEnabled() ? read("pending-demo",null) : null);
const descriptions = {checkout:"柜台收款",receive:"进货入库",accept:"接单预留",cancel:"取消订单",pickup:"提货收款",invite:"生成绑定码",refund:"原单全额退款",demo_submit:"模拟客户订货"};
function describe(job) {
  const d = job.data;
  return `<p>${esc([descriptions[job.method],d.customer && currentCustomer(d.customer),d.invoice,d.id,d.item_code,d.cases && d.cases+" 箱",d.expected_total != null && money(d.expected_total)].filter(Boolean).join(" · "))}</p><small>操作号 ${esc(d.request_id)}</small>`;
}
function uncertain(reason) {
  popup("uncertain","请核实本次操作",describe(pending)+`<p class="warn">${esc(reason)} 结果尚未确认，请勿重新开单。重试会沿用同一个操作号。</p>`,
    `<button data-act="reload">刷新登录</button><button class="primary" data-act="retry">核对并重试</button>`,true);
}
async function commit(method, data, detail) {
  if (busy || pending) return;
  const previous = storedJob();
  if (previous) {
    pending=previous;
    return uncertain("有一笔未核实的操作。");
  }
  const job = {method, data:{...data, request_id:requestId()},detail};
  if (!save(pendingKey(method),job)) return;
  pending = job;
  await submitPending(true);
}
async function submitPending(firstAttempt=false) {
  if (!pending || busy) return;
  const job = pending;
  busy = true;
  popup("busy","正在办理",describe(job)+`<div class="progress"></div>`,"",true);
  let result;
  try {result = await api(job.method,job.data);}
  catch(e) {
    busy = false;
    if (!e.definite && !(firstAttempt && e.denied)) {
      uncertain(e.message);
      return;
    }
    pending = null;
    save(pendingKey(job.method),null);
    popup("error","未能完成操作",`<p>${esc(e.message)}</p>`,`<button data-act="close">返回修改</button><button class="primary" data-act="sync">刷新数据</button>`);
    return;
  }
  pending = null;
  busy = false;
  save(pendingKey(job.method),null);
  finish(job,result);
}
function nav() {
  document.title = pages[view][0]+" · "+boot.company;
  $("company").textContent = boot.company;
  $("nav").innerHTML = Object.entries(pages).map(([k,[full,short]])=>`<button class="bare ${k===view?"on":""}" data-act="go" data-key="${k}" ${k===view?'aria-current="page"':""}>${icon(k)}<span class="large">${full}</span><span class="small">${short}</span></button>`).join("");
  $("account").innerHTML = `${icon("user")}<span>${esc(boot.user)}</span>${icon("arrow")}`;
}
function failure(message,action="sync") {
  return `<div class="empty"><p>${esc(message)}</p><button class="primary" data-act="${action}">重新加载</button> <a class="btn" href="/login?redirect-to=/store">重新登录</a></div>`;
}
async function start() {
  try {
    boot = await api("bootstrap");
    mode = boot.payment_modes[0] || "";
    if (boot.customers.length===1) customer = boot.customers[0].name;
    holds = read("holds",[]);
    pending = storedJob();
    await go(view);
    if (pending) uncertain("上次离开时未收到结果。");
  } catch(e) { $("page").innerHTML = failure(e.message,"reload"); }
}
function empty(message, k = "find") {
  return `<div class="empty">${icon(k)}<p>${esc(message)}</p></div>`;
}
function heading(label,subtitle = boot.warehouse) {
  return `<div class="heading"><div><h1>${esc(label)}</h1><span>${esc(subtitle)}</span></div><button data-act="sync">${icon("refresh")}刷新</button></div>`;
}
async function go(next = view, restore = null) {
  if (busy || loading) return;
  if (next !== view) { query = ""; filter = "all"; }
  view = next;
  nav();
  const id = ++sequence;
  loading = true;
  $("page").className = next;
  $("page").innerHTML = `<div class="empty">正在读取${pages[next][0]}…<div class="progress"></div></div>`;
  try {
    if (["sale","stock","receive"].includes(next)) {
      const data = await api("catalog",{customer:next==="sale" ? customer : ""});
      if (id !== sequence) return;
      products = data.items;
      last = data.last_items || [];
    }
    if (next === "sale") {
      const lines = restore ? restore.items : null;
      if (lines) {
        if (!restoreLines(lines)) notice("有商品已下架或单位改变，挂单仍保留。");
        else if (restore.held) removeHold(restore.held);
      } else {
        for (const code of cart.keys()) if (!goods(code)) {cart.delete(code);notice("清单中有商品已下架，请核对。");}
      }
      renderSale();
    }
    if (next === "orders") {orders = (await api("bookings")).orders; renderOrders();}
    if (next === "daily") {daily = await api("daily"); renderDaily();}
    if (next === "receive") renderReceive();
    if (next === "stock") renderStock();
    if (next === "desk") renderDesk();
    window.scrollTo(0,0);
  } catch(e) {$("page").innerHTML = failure(e.message);}
  finally {loading = false;}
}

function searchBox(placeholder="商品名、拼音首字母或条码") {
  return `<div class="searchrow"><label class="search">${icon("find")}<input id="query" autocomplete="off" type="search" enterkeyhint="search" placeholder="${placeholder}" value="${esc(query)}"></label><button data-act="scan" class="tint">${icon("scan")}扫码</button></div>`;
}
function renderSale() {
  $("page").innerHTML = `<div class="salegrid"><section class="catalog">
    <div class="salehead">
      <div class="between">
        <button data-act="customer" class="customer bare">${icon("user")}<b>${esc(currentCustomer(customer))}</b>${icon("arrow")}</button>
        <div class="park"><button data-act="hold" class="bare">${icon("hold")}挂单</button><button data-act="holds" class="bare">取单 <b id="held">${holds.length}</b></button></div>
      </div>
      ${searchBox()}
      <div class="between tabs"><div><button data-act="filter" data-key="all" class="bare ${filter==="all"?"on":""}">全部商品</button><button data-act="filter" data-key="frequent" class="bare ${filter==="frequent"?"on":""}">客户常购</button><button data-act="repeat" class="bare">${icon("time")}上次单</button></div><button data-act="sync" class="bare muted" aria-label="刷新报价和库存">${icon("refresh")}</button></div>
    </div>
    <div id="list"></div>
  </section><aside id="basket"></aside></div><div id="paybar"></div>`;
  renderList();
  updateCart();
}
function restoreLines(lines) {
  const fresh = new Map();
  for (const {item_code,uom,qty} of lines) {
    const p = goods(item_code);
    if (!p || ![p.stock_uom,p.case_uom].includes(uom) || !Number.isSafeInteger(Number(qty)) || Number(qty)<=0) return false;
    const a = fresh.get(item_code) || [0,0];
    a[Number(p.stock_uom===uom)] += Number(qty);
    fresh.set(item_code,a);
  }
  cart = fresh;
  return true;
}
function stockLabel(p) {
  const n = avail(p), size = num(p.case_size);
  const u = esc(p.stock_uom);
  const detail = size > 1 && n >= size ? `（折合 ${Math.floor(n/size)} 箱${n%size?" "+n%size+u:""}）`:"";
  return `<span class="${n?"":"warn"}">可售 ${n} ${u}${detail}</span>`;
}
function packLabel(p) {
  return `${esc(p.item_code)} · ${num(p.case_size)} ${esc(p.stock_uom)}/箱`;
}
function matching(p,q) {
  return !q || match(q,p.item_name,p.item_code,p.alias,...(p.barcodes||[]).map(b=>b.barcode)) ||
    match(q,initials(p.item_name));
}
function units(p,k,idx) {
  const qty = counts(p.item_code)[k], rate = k?p.unit_price:p.case_price, u = esc(k?p.stock_uom:p.case_uom);
  const blocked = rate == null || avail(p)<(k?1:p.case_size);
  const aria = esc(p.item_name)+u;
  return `<div class="unit"><span class="price">${money(rate)}<small>/${u}</small></span>
    <div class="step" data-index="${idx}" data-unit="${k}">
      <button data-act="minus" aria-label="减少${aria}" ${qty?"":"disabled"}>−</button>
      <input inputmode="numeric" pattern="[0-9]*" maxlength="6" aria-label="${aria}数量" value="${qty}" ${blocked&&!qty?"disabled":""}>
      <button data-act="plus" aria-label="增加${aria}" ${blocked?"disabled":""}>＋</button>
    </div></div>`;
}
function productRow(p,i) {
  const chosen = needed(p)>0;
  const intro = `<div class="goods-info"><strong>${esc(p.item_name)}</strong><small>${packLabel(p)}</small></div>`;
  if (view==="stock") return `<div class="stockrow">${intro}<div>${stockLabel(p)}</div></div>`;
  return `<article id="row-${i}" class="product ${chosen?"picked":""}">
    <div class="intro">${intro}<small>${stockLabel(p)}</small></div>
    <div class="units">${units(p,0,i)}${units(p,1,i)}</div>
  </article>`;
}
let pageSize = 60;
function renderList(reset = true) {
  if (!$("list")) return;
  if (reset) pageSize = 60;
  let n = 0;
  const html = [];
  products.forEach((p,i)=>{
    if ((view==="stock"||filter==="all"||p.frequent) && matching(p,query)) {
      n++;
      if (n<=pageSize) html.push(productRow(p,i));
    }
  });
  $("list").innerHTML = html.join("") || empty(query ? "未找到商品，请核对名称或条码" : filter==="frequent" ? "该客户还没有常购记录" : "暂无商品，请在基础资料中建档","stock");
  if (n>pageSize) $("list").insertAdjacentHTML("beforeend",`<button data-act="more" class="more">显示更多商品（还剩 ${n-pageSize} 种）</button>`);
}
function changeQty(i,k,qty,input=null) {
  const p = products[i];
  if (!p || busy) return;
  const a = [...counts(p.item_code)];
  const max = k ? avail(p)-a[0]*p.case_size : Math.floor((avail(p)-a[1])/p.case_size);
  if (qty>0 && (k?p.unit_price:p.case_price)==null) { notice("该单位还没有售价。"); qty=0; }
  if (qty>Math.max(0,max) && qty>a[k]) {
    notice(`可售量不足，当前可售 ${avail(p)} ${p.stock_uom}。`);
    qty = a[k];
  }
  a[k] = Math.max(0,Math.floor(qty));
  if (a[0]||a[1]) cart.set(p.item_code,a);
  else cart.delete(p.item_code);
  const row = $("row-"+i);
  if (row) {
    row.classList.toggle("picked", !!needed(p));
    row.querySelectorAll(".step").forEach((step,j)=>{
      const el=step.querySelector("input");
      if (input!==el || el.value!=="" || a[j]) el.value = a[j];
      step.querySelector('[data-act="minus"]').disabled = !a[j];
    });
  }
  updateCart();
}
function cartHTML() {
  if (!cart.size) return empty("点击商品旁的 ＋ 加入清单","cart");
  return Array.from(cart.keys()).map((code)=>{
    const p=goods(code), a=counts(code);
    const lines=[a[0] ? a[0]+" 箱" : "",a[1] ? a[1]+" "+p.stock_uom : ""].filter(Boolean);
    const invalid=needed(p)>avail(p)||(a[0]&&p.case_price==null)||(a[1]&&p.unit_price==null);
    return `<div class="cartrow"><div><b>${esc(p.item_name)}</b><small>${esc(lines.join(" ＋ "))} · 共 ${needed(p)} ${esc(p.stock_uom)}</small>${invalid?'<small class="warn">库存或价格有变，请修改</small>':""}</div>
      <strong>${money(amount(p)/100)}</strong><button data-act="remove" data-key="${keyOf(code)}" class="bare muted" aria-label="移除${esc(p.item_name)}">${icon("close")}</button></div>`;
  }).join("");
}
function summary() {
  return `<span><small>共 ${cart.size} 种商品</small><strong class="sum">${money(total())}</strong></span>`;
}
function updateCart() {
  const disabled = cart.size?"":"disabled";
  $("basket").innerHTML = `<div class="between"><h2>${icon("cart")}开单清单</h2><button class="bare muted" data-act="clear" ${disabled}>${icon("bin")}清空</button></div>
    <div class="cartlist">${cartHTML()}</div>
    <div class="asidefoot"><div class="between"><span>合计 · ${cart.size} 种</span><strong class="sum">${money(total())}</strong></div>
      <button class="primary wide" data-act="checkout" ${disabled}>去收款</button></div>`;
  $("paybar").innerHTML = `<button class="bare" data-act="review" ${disabled}>${icon("cart")}${summary()}</button><button class="primary" data-act="checkout" ${disabled}>去收款 ${icon("arrow")}</button>`;
  if (dialog==="review") review();
}
function review() {
  popup("review","开单清单",cartHTML(),`<button data-act="clear" ${cart.size?"":"disabled"}>清空</button><button class="primary" data-act="checkout" ${cart.size?"":"disabled"}>去收款 ${money(total())}</button>`);
}
function hold() {
  if (!cart.size) return notice("先添加商品再挂单。");
  const data = [{id:requestId(),customer,items:saleItems(),date:new Date().toLocaleString("zh-CN"),total:total()},...holds];
  if (save("holds",data)) {holds=data;cart.clear();renderSale();notice("已挂在本机，可从取单恢复。");}
}
function removeHold(id) {
  const next = holds.filter(h=>h.id!==id);
  if (save("holds",next)) holds=next;
}
function listHolds() {
  popup("holds","本机挂单",holds.map((h,i)=>`<div class="record">
    <div class="between"><b>${esc(currentCustomer(h.customer))}</b>${money(h.total)}</div><small>${esc(h.date)} · 取单时更新单价和库存</small>
    <div class="actions"><button data-act="delhold" data-key="${i}">删除</button><button data-act="restore" data-key="${i}" class="primary">取单</button></div></div>`).join("") || empty("本机还没有挂单","time"));
}
function paymentOptions() {
  return `<h3>已在线下收款</h3><div class="modes">${boot.payment_modes.map((m,i)=>`<button data-act="mode" data-key="${i}" class="${mode===m?"selected":""}">${esc(m)}</button>`).join("")}</div><small>请核对到账金额。此处仅记录收款方式。</small>`;
}
function itemTable(items) {
  return `<div class="ticketitems">${items.map(i=>`<div class="between"><div><b>${esc(i.item_name || i.item_code)}</b><small>${money(i.rate)} × ${num(i.qty)} ${esc(i.uom)}</small></div><b>${money(i.amount)}</b></div>`).join("")}</div>`;
}
function checkout() {
  if (!cart.size) return;
  if (!customer) return choose("customer");
  if (saleItems().length>150) return notice("每笔销售最多 150 行，箱和散件分开计行，请拆单。");
  for (const code of cart.keys()) {
    const p=goods(code), a=counts(code);
    if (needed(p)>avail(p) || (a[0]&&p.case_price==null) || (a[1]&&p.unit_price==null)) {
      notice(p.item_name+" 库存或报价有变，请修改数量。"); return;
    }
  }
  const demo = demoEnabled() ? `<div class="demo-action"><button class="tint wide" data-act="demo-order">${icon("orders")}模拟客户订货</button><small>仅在本机试用。先下预约单，提货时再收款。</small></div>` : "";
  popup("checkout","确认收款并出库",`<p>${esc(currentCustomer(customer))}</p>${itemTable(saleItems().map(rowOf))}${demo}${paymentOptions()}`,
      `<strong class="sum">${money(total())}</strong><button data-act="pay" class="primary">确认已收款</button>`);
}
function demoDate(days) {
  // 用门店营业日计算自然日，避免手机时区导致日期偏移。
  const d=new Date(boot.today+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
function demoBooking() {
  if (!demoEnabled() || !customer || !cart.size) return;
  const slots=["上午","下午","晚上"];
  popup("demo","模拟客户订货",`<div class="demo-note">本机试用 · 提交后到微信订单接单，核销会记入本机库存和流水。</div>
    <p>${esc(currentCustomer(customer))}</p>${itemTable(saleItems().map(rowOf))}
    <div class="between">预约金额<strong class="sum">${money(total())}</strong></div>
    <label class="field">自提日期<input required type="date" id="demoDay" min="${demoDate(0)}" max="${demoDate(6)}" value="${demoDate(1)}"></label>
    <fieldset class="slots"><legend>自提时段</legend>${slots.map((s,i)=>`<label><input type="radio" name="slot" value="${s}" ${i?"":"checked"}><span>${s}</span></label>`).join("")}</fieldset>`,
    `<button data-act="checkout">返回</button><button class="primary" data-act="submit-demo">提交模拟订单</button>`);
}
function submitDemo() {
  if (!demoEnabled() || dialog!=="demo" || !customer || !cart.size) return;
  const day=$("demoDay"), slot=$("modal").querySelector('input[name="slot"]:checked');
  if (!day.checkValidity() || !slot) return notice("请选择今天起 7 天内的自提日期和时段。");
  return commit("demo_submit",{customer,items:saleItems(),expected_total:total(),pickup_date:day.value,pickup_slot:slot.value});
}
function demoCode(o) {
  if (!demoOrder(o) || o.status!=="待提货" || !/^[0-9]{6}$/.test(o.demo_pickup_code)) return "";
  return `<div class="demo-note">试用提货码 <b>${esc(o.demo_pickup_code)}</b></div>`;
}
function showReceipt(s) {
  const content=`<article class="ticket"><h2>${esc(boot.company)}</h2>
    <div>单号　${esc(s.invoice)}</div><div>客户　${esc(currentCustomer(s.customer))}</div>
    ${s.created_at?`<div>时间　${esc(s.created_at)}</div>`:""}
    ${s.delivery?`<div>出库　${esc(s.delivery)}</div>`:""}
    ${s.payment?`<div>收款　${esc(s.payment)}</div>`:""}
    ${itemTable(s.items)}
    <div class="between"><span>${esc(s.payment_mode)} · ${s.refunded?"已全额退款":"实收"}</span><strong class="sum">${money(s.total)}</strong></div></article>`;
  $("paper").innerHTML=content;
  popup("receipt",s.payment?"收款成功":"销售小票",content,`<button data-act="print">${icon("print")}打印小票</button><button class="primary" data-act="close">完成</button>`);
}

function renderOrders() {
  const tabs = ["待接单","待提货","已提货","已取消"];
  const emptyState = demoEnabled() && tab==="待接单"
    ? `<div class="empty">${icon("orders")}<p>暂无待接单的订单</p><button class="tint" data-act="go" data-key="sale">去开单页模拟订货</button><p>选好客户和商品后，点击「去收款」再选「模拟客户订货」。</p></div>`
    : empty("暂无"+tab+"的订单","orders");
  $("page").innerHTML = heading("微信订单",demoEnabled()?"本机模拟 · 未连接微信":boot.warehouse)+`<div class="panel">
    <div class="tabs status"><div>${tabs.map(t=>`<button class="bare ${tab===t?"on":""}" data-act="tab" data-key="${t}">${t} ${orders.filter(o=>o.status===t).length}</button>`).join("")}</div></div>
    ${orders.map((o,i)=>o.status!==tab?"":`<article class="record">
      <div class="between"><b>${esc(currentCustomer(o.customer))}</b><strong class="price">${money(o.total)}</strong></div>
      <small>${demoOrder(o)?"模拟订货 · ":""}${esc(o.id)} · ${esc(o.created_at)}</small>
      <p>预约提货　${esc(o.pickup_date)} ${esc(o.pickup_slot)}</p>${demoCode(o)}
      <details><summary>${esc(o.items.map(r=>r.item_name+" × "+r.qty+r.uom).join("、"))}</summary>${itemTable(o.items)}</details>
      ${["待接单","待提货"].includes(tab)?`<div class="actions"><button data-act="cancel" data-key="${i}">取消订单</button>
      ${tab==="待接单"?`<button class="primary" data-act="accept" data-key="${i}">接单并预留</button>`:`<button class="primary" data-act="pickup" data-key="${i}">提货核销</button>`}</div>`:""}
    </article>`).join("") || emptyState}</div>`;
}
function orderModal(action,i) {
  const o = orders[i];
  const intro=`<p>${esc(currentCustomer(o.customer))} · ${esc(o.id)}</p>${itemTable(o.items)}<div class="between">订单金额<strong class="sum">${money(o.total)}</strong></div>`;
  const cancel = action==="cancel";
  if (action==="pickup") {
    popup("pickup","提货核销",intro+demoCode(o)+`<label class="field">客户提货码<input id="pickupCode" placeholder="请客户出示 6 位提货码" inputmode="numeric" autocomplete="off" maxlength="6"></label>${paymentOptions()}`,
      `<button class="primary" data-act="do-pickup" data-key="${i}">已收 ${money(o.total)}，确认出库</button>`);
  } else {
    popup("order",cancel?"取消订单":"接单并预留",intro+(cancel?'<p class="warn">取消后将释放已预留的库存。</p>':"<p>确认接单后为客户预留商品，到店提货时再扣库存。</p>"),
      `<button data-act="close">返回</button><button class="${cancel?"danger":"primary"}" data-act="do-${action}" data-key="${i}">${cancel?"确认取消":"确认接单"}</button>`);
  }
}
function renderStock() {
  $("page").innerHTML = heading("库存查询")+`<div class="panel"><div class="inset">${searchBox()}</div><div id="list"></div></div>`;
  renderList();
}
const supplier = () => boot.suppliers.find(s=>s.name===purchase.supplier)?.supplier_name || purchase.supplier;
function renderReceive() {
  const p=goods(purchase.item_code);
  const field = (k,name,type,extra="")=>`<label class="field">${name}<input required name="${k}" type="${type}" value="${esc(purchase[k])}" ${extra}></label>`;
  $("page").innerHTML=heading("进货入库")+`<form id="intake" class="panel inset">
    <p>每次登记一种商品的一个批次。</p>
    <button type="button" class="wide choose" data-act="supplier"><span>供应商</span><b>${esc(supplier()||"选择供应商")}</b>${icon("arrow")}</button>
    <div class="searchrow"><button type="button" class="wide choose" data-act="product"><span>商品</span><b>${esc(p?.item_name||"选择商品")}</b>${icon("arrow")}</button>
    <button type="button" class="tint" data-act="scan">${icon("scan")}扫码</button></div>
    <div class="fields">
      ${field("cases","进货箱数","number",'min="1" max="100000" step="1" inputmode="numeric"')}
      ${field("case_rate","进价（元/箱）","number",'min="0.01" max="9999999.99" step="0.01" inputmode="decimal"')}
    </div>
    ${field("batch_no","包装批号","text",'maxlength="60" placeholder="按外包装录入"')}
    <div class="fields">
      ${field("manufacturing_date","生产日期","date",'max="'+esc(boot.today)+'"')}
      ${field("expiry_date","到期日期","date",'min="'+esc(boot.today)+'"')}
    </div>
    <div id="subtotal"></div>
    <button type="submit" class="primary wide">核对入库</button></form>`;
  purchaseTotal();
}
function purchaseTotal() {
  const p=goods(purchase.item_code);
  $("subtotal").innerHTML=`<div class="between"><span>${p?`${num(p.case_size)} ${esc(p.stock_uom)}/箱 · 共 ${num(purchase.cases)*num(p.case_size)} ${esc(p.stock_uom)}`:"进货金额"}</span><strong class="sum">${money(cents(purchase.case_rate)*num(purchase.cases)/100)}</strong></div>`;
}
function confirmIntake() {
  const p = goods(purchase.item_code);
  if (!purchase.supplier) return choose("supplier");
  if (!p) return choose("product");
  if (!purchase.batch_no?.trim()) return notice("请按包装填写批号。");
  if (purchase.expiry_date<=boot.today) return notice("到期日期应晚于今天。");
  if (purchase.expiry_date<=purchase.manufacturing_date) return notice("到期日期应晚于生产日期。");
  confirmAction("确认入库",`<p>${esc(supplier())} → ${esc(boot.warehouse)}</p><b>${esc(p.item_name)} · ${num(purchase.cases)} 箱</b>
    <p>批号　${esc(purchase.batch_no)}<br>生产　${esc(purchase.manufacturing_date)}<br>到期　${esc(purchase.expiry_date)}</p>${$("subtotal").innerHTML}`,"do-receive","确认入库");
}
function renderDaily() {
  $("page").innerHTML=heading("今日流水",daily.today || boot.today)+`<div class="panel">
    <div class="between totalrow"><div><h2>共 ${daily.sales.length} 笔</h2><small>销售 ${money(daily.total)} · 已退 ${money(daily.refund_total ?? 0)}</small></div><div><small>净收款</small><strong class="sum">${money((cents(daily.total)-cents(daily.refund_total))/100)}</strong></div></div>
    ${daily.sales.map((s,i)=>`<div class="record"><div class="between"><b>${esc(currentCustomer(s.customer))}</b><strong class="price">${money(s.total)}</strong></div>
      <small>${esc(s.created_at)} · ${esc(s.invoice)} · ${esc(s.payment_mode)}</small><div class="actions">
      ${s.refunded?'<span class="warn">已全额退款</span>':boot.is_manager?`<button data-act="refund" data-key="${i}">整单退款</button>`:""}
      <button data-act="receipt" data-key="${i}">${icon("print")}查看 / 补打</button></div></div>`).join("") || empty("今天还没有销售流水","daily")}</div>`;
}
function refund(i, final) {
  const s=daily.sales[i];
  if (!boot.is_manager || s.refunded) return;
  const id=`<p>${esc(currentCustomer(s.customer))} · ${esc(s.invoice)}</p>`;
  const amount=`<div class="between">${esc(s.payment_mode)}<strong class="sum">${money(s.total)}</strong></div>`;
  popup("refund",final?"确认原路退款":"核对整单退货",id+(final?"":itemTable(s.items))+amount+
    (final?'<p class="warn">请先在线下按原收款方式退回全款。确认后将登记退款，商品转入退货待验仓。</p>':"<p>请核对原单和退回的全部商品。退回商品需验收后才能恢复销售。</p>"),
    `<button data-act="close">返回</button><button data-act="${final?"do-refund":"refund-final"}" data-key="${i}" class="${final?"danger":"primary"}">${final?"已退款，确认登记":"核对无误，下一步"}</button>`);
}
function renderDesk() {
  const links={"item":"商品档案","item-price":"商品价格","customer":"客户资料","supplier":"供应商资料","batch":"批次管理","sales-invoice":"销售结算单","purchase-receipt":"采购入库单","payment-entry":"收付款单"};
  $("page").innerHTML=heading("基础资料",boot.company)+`<section class="panel inset desklinks">
      ${demoEnabled()?`<p class="demo-note">未配置微信。请在开单页选择客户和商品，点「去收款」→「模拟客户订货」。</p>`:boot.is_manager?`<button class="tint" data-act="invite">生成客户小程序绑定码 ${icon("arrow")}</button>`:""}
    ${Object.entries(links).map(([path,t])=>`<a href="/desk/${path}" target="_blank" rel="noopener">${t}${icon("arrow")}</a>`).join("")}
    <a href="/desk" target="_blank" rel="noopener">ERPNext 工作台 ${icon("arrow")}</a></section>`;
}
function choose(type) {
  picker = type;
  const title = {customer:"选择客户",supplier:"选择供应商",product:"选择商品",invite:"选择绑定客户"}[type];
  popup("picker",title,`<label class="search">${icon("find")}<input id="pickquery" type="search" placeholder="输入名称或编号" autocomplete="off"></label><div id="options"></div>`);
  pickerOptions("");
  $("pickquery").focus();
}
function pickerOptions(q) {
  const customerPicker = picker==="customer"||picker==="invite";
  const data = customerPicker ? boot.customers : picker==="product" ? products : boot.suppliers;
  $("options").innerHTML = data.map((d,i)=>{
    const name = d.customer_name || d.supplier_name || d.item_name;
    const id = d.item_code || d.name;
    if (!(picker==="product"?matching(d,q):match(q,name,id)||match(q,initials(name)))) return "";
    return `<button data-act="select" data-key="${i}" class="option"><span>${esc(name)}${name!==id?`<small>${esc(id)}</small>`:""}</span>${icon(customerPicker&&customer===id?"yes":"arrow")}</button>`;
  }).join("") || empty(q?"没有匹配的记录":"暂无记录，请先在基础资料中建档");
}
function select(i) {
  dismiss();
  if (picker==="product") {purchase.item_code=products[i].item_code;renderReceive();}
  if (picker==="supplier") {purchase.supplier=boot.suppliers[i].name;renderReceive();}
  if (picker==="customer") {
    customer=boot.customers[i].name;
    if (cart.size) notice("已切换客户，将按新客户的价格重新计算。");
    go();
  }
  if (picker==="invite") {
    const c=boot.customers[i];
    popup("invite","生成绑定码",`<p>为 ${esc(c.customer_name)} 生成一次性绑定码。请仅交给该客户。</p>`,`<button data-act="do-invite" data-key="${i}" class="primary">生成绑定码</button>`);
  }
}
function finish(job,result) {
  dismiss(true);
  const d=job.data;
  switch (job.method) {
    case "demo_submit":
      cart.clear(); customer=boot.customers.length===1?boot.customers[0].name:"";query="";filter="all";
      tab="待接单";
      notice("模拟订单 "+result.id+" 已提交，请接单并预留。");
      return go("orders");
    case "checkout":
    case "pickup":
      if (job.method==="checkout") {
        cart.clear(); customer=boot.customers.length===1?boot.customers[0].name:""; query="";filter="all";
      }
      showReceipt({...result,...job.detail,payment_mode:d.payment_mode});
      break;
    case "receive":
      purchase={supplier:d.supplier};
      popup("receipt","入库成功",`<p>入库单　${esc(result.receipt)}<br>批次　${esc(result.batch)}</p><b>${esc(job.detail.item_name)} · ${num(result.stock_qty)} ${esc(job.detail.stock_uom)}</b>`,`<button class="primary" data-act="close">完成</button>`);
      break;
    case "invite":
      popup("invited","一次性绑定码",`<p>${esc(currentCustomer(d.customer))}</p><div class="code">${esc(result.code)}</div><p>有效期至 ${esc(result.expires_at)}</p>`);
      return;
    case "refund":
      popup("refunded","整单退款已登记",`<p>原单　${esc(d.invoice)}<br>退货单　${esc(result.credit_note)}<br>退款单　${esc(result.refund_payment)}</p><strong class="sum">${money(result.total)}</strong><p>退货已入待验仓。</p>`,`<button data-act="close" class="primary">完成</button>`);
      break;
    case "accept": tab="待提货";notice("已接单，库存已预留。");break;
    case "cancel": notice("订单已取消。");break;
  }
  go();
}
function scanValue(raw) {
  const code = raw.trim();
  if (!code) return;
  const i=products.findIndex(p=>(p.barcodes||[]).some(b=>String(b.barcode)===code));
  if (i<0) return notice("条码未登记，请核对商品档案。");
  const p=products[i], uom=p.barcodes.find(b=>String(b.barcode)===code).uom;
  dismiss();
  if (view==="receive") {purchase.item_code=p.item_code;renderReceive();return;}
  query=code; filter="all";
  if (view==="sale") {
    const k=uom===p.case_uom?0:uom===p.stock_uom?1:-1;
    if (k!==-1) {
      const old=counts(p.item_code)[k];
      changeQty(i,k,old+1);
      if (counts(p.item_code)[k]>old) notice(`已加入 ${p.item_name} 1 ${uom}`);
      query="";
    } else notice("该条码没有对应的销售单位，请手动选数量。");
    renderSale();
  } else { $("query").value=query;renderList(); }
  if (matchMedia("(pointer:fine)").matches) $("query")?.focus();
}
async function scan() {
  popup("scan","扫描商品条码",`<div class="searchrow"><input id="barcode" type="text" inputmode="text" autocomplete="off" placeholder="输入条码或使用扫码枪"><button class="primary" data-act="barcode">确认</button></div>
    <p id="hint">相机正在启动…</p><video id="preview" muted playsinline autoplay hidden></video>`);
  const hint=$("hint"), video=$("preview");
  if (!window.BarcodeDetector || !navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
    hint.textContent="当前浏览器或连接不支持相机识码，请手填或使用扫码枪。";
    $("barcode").focus();return;
  }
  try {
    const detector = new BarcodeDetector();
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
    if ($("preview")!==video) {stream.getTracks().forEach(t=>t.stop());return;}
    camera=stream; video.hidden=false;video.srcObject=stream;
    hint.textContent="将条码放在画面中央。";
    await video.play();
    while (camera === stream) {
      const codes=await detector.detect(video);
      if (camera!==stream) break;
      if (codes.length) {
        stopCamera();video.hidden=true;hint.textContent="已读取条码，请核对。";
        $("barcode").value=codes[0].rawValue;
        scanValue(codes[0].rawValue);return;
      }
      await new Promise(r=>setTimeout(r,180));
    }
  } catch {
    if ($("preview")===video) { stopCamera();video.hidden=true;hint.textContent="无法使用相机，请检查相机权限，或手填条码。"; }
  }
}

document.addEventListener("click",e=>{
  if (e.target===$("shade")) {dismiss();return;}
  const el=e.target.closest("[data-act]");
  if (!el || busy || el.disabled || (modalOpen()&&!$("modal").contains(el))) return;
  const a=el.dataset.act, key=el.dataset.key, i=Number(key);
  const order=orders[i];
  if (pending && !["retry","reload"].includes(a)) return;
  switch(a) {
    case "go": return go(key);
    case "close": return dismiss();
    case "sync": dismiss();return go();
    case "reload": return location.reload();
    case "retry": return submitPending();
    case "account":
      return popup("account","当前门店",`<h3>${esc(boot.company)}</h3><p>${esc(boot.warehouse)}</p><small>${esc(boot.user)}</small>`,`<a class="btn" href="/?cmd=web_logout">退出登录</a><button data-act="reload" class="primary">刷新资料</button>`);
    case "customer":case "supplier":case "product":case "invite":return choose(a);
    case "select":return select(i);
    case "do-invite":return commit("invite",{customer:boot.customers[i].name});
    case "filter":
      if (key==="frequent"&&!customer) return choose("customer");
      filter=key;query="";return renderSale();
    case "repeat":
      if (!customer) return choose("customer");
      if (!last.length) return notice("这位客户还没有历史单据。");
      return confirmAction("按上次购买数量开单",`<p>${cart.size?"将替换当前清单，":""}按最新价格重新计算，请核对后收款。</p>`,"copy","载入上次单");
    case "copy":
      dismiss();
      if (!restoreLines(last)) return notice("上次单含下架商品或单位有变化，请手动选品。");
      filter="all";query="";return renderSale();
    case "minus":case "plus": {
      const s=el.closest(".step"), idx=Number(s.dataset.index), k=Number(s.dataset.unit);
      return changeQty(idx,k,counts(products[idx].item_code)[k]+(a==="plus"?1:-1));
    }
    case "more":pageSize+=60;return renderList(false);
    case "hold":return hold();
    case "holds":return listHolds();
    case "delhold":
      if (window.confirm("确定删除本机这张挂单？")) {removeHold(holds[i].id);$("held").textContent=holds.length;listHolds();}return;
    case "restore": {
      if (cart.size) return notice("请先挂起或清空当前清单。");
      const h=holds[i];customer=h.customer;query="";filter="all";
      dismiss();return go("sale",{held:h.id,items:h.items});
    }
    case "remove":cart.delete(decodeURIComponent(key));renderList();return updateCart();
    case "clear":return confirmAction("清空开单清单","<p>确认移除当前已选商品？</p>","empty","清空",true);
    case "empty":dismiss();cart.clear();return renderSale();
    case "review":return review();
    case "checkout":return checkout();
    case "demo-order":return demoBooking();
    case "submit-demo":return submitDemo();
    case "mode":
      mode=boot.payment_modes[i];
      document.querySelectorAll(".modes button").forEach(b=>b.classList.toggle("selected",b===el));return;
    case "pay": {
      if (!mode) return notice("请先配置收款方式。");
      const items=saleItems();
      return commit("checkout",{customer,items,expected_total:total(),payment_mode:mode},{customer,items:items.map(rowOf)});
    }
    case "tab":tab=key;return renderOrders();
    case "accept":case "cancel":case "pickup":return orderModal(a,i);
    case "do-accept":case "do-cancel":return commit(a.slice(3),{id:order.id});
    case "do-pickup": {
      const pickup_code=$("pickupCode").value.trim();
      if (!/^[0-9]{6}$/.test(pickup_code)) return notice("请录入客户出示的 6 位提货码。");
      if (!mode) return notice("请先配置收款方式。");
      return commit("pickup",{id:order.id,pickup_code,payment_mode:mode,expected_total:num(order.total)},{customer:order.customer,items:order.items});
    }
    case "do-receive": {
      const p=goods(purchase.item_code);
      return commit("receive",{...purchase,cases:Number(purchase.cases),case_rate:Number(purchase.case_rate),batch_no:purchase.batch_no.trim()},{item_name:p.item_name,stock_uom:p.stock_uom});
    }
    case "scan":return scan();
    case "barcode":return scanValue($("barcode").value);
    case "receipt":return showReceipt(daily.sales[i]);
    case "refund":return refund(i,false);
    case "refund-final":return refund(i,true);
    case "do-refund":
      if (boot.is_manager && !daily.sales[i].refunded) return commit("refund",{invoice:daily.sales[i].invoice});
      return;
    case "print":return window.print();
  }
});
document.addEventListener("submit",e=>{
  if (e.target.id==="intake") {e.preventDefault();if (!modalOpen()) confirmIntake();}
});
document.addEventListener("input",e=>{
  const input=e.target, step=input.closest(".step");
  if (step) {
    input.value=input.value.replace(/\D/g,"");
    changeQty(Number(step.dataset.index),Number(step.dataset.unit),Number(input.value),input);
  }
  if (input.id==="query") {query=input.value;renderList();}
  if (input.id==="pickquery") pickerOptions(input.value);
  if (input.closest("#intake") && input.name) {purchase[input.name]=input.value;purchaseTotal();}
});
document.addEventListener("focusin",e=>{if(e.target.matches(".step input")) e.target.select();});
document.addEventListener("focusout",e=>{if(e.target.matches(".step input") && !e.target.value)e.target.value="0";});
document.addEventListener("keydown",e=>{
  if (e.isComposing) return;
  if (e.key==="Escape" && modalOpen()) {e.preventDefault();dismiss();return;}
  if (e.key==="Enter") {
    if(e.target.id==="barcode") {e.preventDefault();scanValue(e.target.value);}
    if(e.target.id==="query") {
      e.preventDefault();
      const raw=e.target.value.trim();
      if(products.some(p=>(p.barcodes||[]).some(b=>String(b.barcode)===raw))) scanValue(raw);
    }
  }
});
window.addEventListener("pagehide",stopCamera);
window.addEventListener("pageshow",e=>{if (e.persisted) location.reload();});
start();
})();
