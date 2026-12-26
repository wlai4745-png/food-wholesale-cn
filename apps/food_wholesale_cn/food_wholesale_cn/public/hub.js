(() => {
 const D=window.FoodDesk;
 if(!D?.enabled)return;
 const {esc,money}=D;
 const icon=(name)=>frappe.utils.icon(name,"md","","","current-color",true);
 const actions=[
  ["shopping-cart","门店开单","箱零混开","/store"],
  ["file-plus","新建销售单","登记销售","Sales Invoice"],
  ["truck","采购入库","按批收货","Purchase Receipt"],
  ["wallet","收付款登记","收款与付款","Payment Entry"],
  ["package","库存查询","仓库余额","Stock Balance"],
  ["users","客户对账","应收账款汇总","Accounts Receivable Summary"]
 ];
 function lot(r) {
  const due=r.days<0 ? `已过期 ${-r.days} 天` : r.days===0 ? '今日到期' : `剩 ${r.days} 天`;
  return `<a class="fh-lot${r.days<0?' expired':''}" href="/desk/batch/${encodeURIComponent(r.batch)}"><span>${esc(r.item)} · ${esc(r.batch)}<small>实存 ${esc(r.qty)} · ${esc(r.expiry)} 到期</small></span><b>${esc(due)}</b></a>`;
 }
 const paint=(data)=>{
  const stats=[
   ["今日销售额",money(data.sales),"已审核 · 含退货","/desk/sales-invoice"],
   ["今日实收",money(data.received),"客户收款减退款","/desk/payment-entry"],
   ["未结清应收",money(data.unpaid),"已审核销售单未收款","/desk/query-report/Accounts%20Receivable%20Summary"],
   ["待接单",data.pending+" 单","预约自提","/store"],
   ["临期及过期",data.expiring+" 批","可售仓 · 含未来 30 天","/desk/batch"]
  ];
  return `<div class="fh-stats">${stats.map(([title,value,sub,href])=>`<a href="${href}" ${href==="/store"?'target="_blank" rel="noopener"':''}><span>${title}</span><b>${esc(value)}</b><small>${sub}</small></a>`).join("")}</div>
  <section><h3>业务快捷入口</h3><div class="fh-links">${actions.map(([i,t,s],n)=>`<button data-entry="${n}"><i>${icon(i)}</i><span>${t}<small>${s}</small></span></button>`).join('')}</div></section>
  <div class="fh-tables"><section><h3>最近销售<a href="/desk/sales-invoice">全部销售单 ›</a></h3>
  <table><thead><tr><th>客户 / 单号</th><th>日期</th><th>状态</th><th>金额（元）</th></tr></thead><tbody>
  ${data.recent.map(r=>`<tr><td><a href="/desk/sales-invoice/${encodeURIComponent(r.name)}">${esc(r.customer)}<small>${esc(r.name)}</small></a></td><td>${esc(r.date)}</td><td><span class="fh-badge ${r.amount<0?'credit':''}">${esc(__(r.status))}</span></td><td>${money(r.amount)}</td></tr>`).join("") || '<tr><td colspan="4">暂无销售</td></tr>'}</tbody></table></section>
  <section><h3>临期提醒<a href="/desk/batch">批次管理 ›</a></h3>${data.alerts.map(lot).join('')||'<p>可售仓暂无临期或过期库存</p>'}</section></div>`;
 };
 let seq=0;
 D.showHub=async function(on){
  const token=++seq;
  const prev=document.querySelector('#food-hub');
  if(!on){prev?.remove(); document.querySelector('.food-home')?.classList.remove('food-home');return}
  let parent;
  for(let i=0;i<60&&!parent;i++){
   parent=$('.page-container:visible .editor-js-container').parent()[0];
   if(!parent)await new Promise(r=>setTimeout(r,60));
  }
  if(!parent||token!==seq)return;
  parent.classList.add('food-home');
  const node=prev||document.createElement('div');
  node.id='food-hub';
  parent.prepend(node);
  node.innerHTML=`<header><div><h2>经营概览</h2><span>${esc(frappe.boot.food_desk.company)}　·　${esc(frappe.boot.food_desk.date)}</span></div><button data-refresh>↻　刷新</button></header><main>正在汇总…</main>`;
  node.onclick=e=>{
   if(e.target.closest('[data-refresh]')){D.showHub(true);return}
   const b=e.target.closest('[data-entry]'); if(!b)return;
   const target=actions[Number(b.dataset.entry)][3];
   if(target==='/store')window.open(target,'_blank','noopener');
   else if(Number(b.dataset.entry)<4)frappe.new_doc(target);
   else frappe.set_route('query-report',target);
  };
  try{
   const data=await D.call('metrics');
   if(seq===token){
    node.querySelector('header span').textContent=frappe.boot.food_desk.company+'　·　'+data.date;
    node.querySelector('main').innerHTML=paint(data);
   }
  }catch(err){if(seq===token)node.querySelector('main').textContent='无法汇总，请刷新重试。';console.error(err)}
 };
})();
