(() => {
 const cfg = frappe.boot.food_desk;
 const D = window.FoodDesk = {
  enabled: !!cfg, manager: !!cfg?.manager,
  esc: value => frappe.utils.escape_html(String(value ?? "")),
  money: n => '¥' + Number(n || 0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}),
  call: (method,args={}) => frappe.call({method:'food_wholesale_cn.desk_data.'+method,args}).then(r=>r.message)
 };
 if (!D.enabled) {
  if(localStorage.getItem('session_last_route')==='commerce-hub')localStorage.removeItem('session_last_route');
  return;
 }
 // Native Desk consumes the one-shot startup route. Preserve explicit deep links.
 if (/^\/desk\/?$/.test(location.pathname) && !location.search && !location.hash &&
     !localStorage.getItem('session_last_route')) localStorage.setItem('session_last_route','commerce-hub');
 document.body.classList.add('food-desk');
 const links = ['Sales Invoice','Purchase Receipt','Payment Entry','Item','Customer','Purchase Invoice'];
 const bar=document.createElement('div');
 bar.id='food-quick';
 bar.innerHTML='<a class="quick-home" href="/desk/commerce-hub">工作台</a><a class="quick-sale" href="/store" target="_blank" rel="noopener">＋ 极速开单</a><a href="/desk/sales-invoice">销售单</a><a href="/desk/purchase-receipt">采购入库</a><a href="/desk/payment-entry">收付款</a><div class="recent"></div>';
 let recent=[];
 const key='food.recent.'+frappe.boot.user.name;
 try {recent=JSON.parse(sessionStorage.getItem(key)||'[]').filter(x=>links.includes(x[0]) && typeof x[1]==='string').slice(0,4)} catch{}
 function update(){
  const [kind,dt,id]=frappe.get_route() || [];
  if(!kind)return;
  const host=$('.page-container:visible .page-head')[0];
  if(host && bar.nextElementSibling!==host)host.before(bar);
  if(kind==='Form' && links.includes(dt) && id && !id.startsWith('new-')){
   recent=[[dt,id],...recent.filter(([d,n])=>d!==dt||n!==id)].slice(0,4);
   try{sessionStorage.setItem(key,JSON.stringify(recent))}catch{}
  }
  bar.querySelector('.recent').innerHTML=recent.length?'<small>最近</small>'+recent.map(([d,n],i)=>'<button data-i="'+i+'" title="'+D.esc(__(d))+'">'+D.esc(n)+'</button>').join(''):'';
  D.showHub?.(kind==='Workspaces' && dt==='Commerce Hub');
 }
 bar.addEventListener('click',e=>{
  const b=e.target.closest('[data-i]');
  if (b) frappe.set_route('Form',...recent[b.dataset.i]);
 });
 $(document).on('app_ready page-change',()=>setTimeout(update,0));
 frappe.router.on('change',()=>setTimeout(update,30));
 $(update);
})();
