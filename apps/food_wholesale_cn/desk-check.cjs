// node qa/browser.cjs deskcheck uses manager credentials from the process environment.
// A new demo starts with products and incoming stock but no sales or payment history.
// FOOD_TEST_FIXTURES=legacy requires the original sale, return and payment examples.
const assert=require('node:assert/strict');
module.exports=async function check(p, origin, legacy){
 assert.equal(p.url(),origin+'/store');
 const errors=[],assets={};
 const capture=async(name, page=p)=>{
  if(process.env.FOOD_DESK_EVIDENCE==='1'){
   const fs=require('node:fs');fs.mkdirSync(__dirname+'/evidence',{recursive:true});
   await page.screenshot({path:__dirname+'/evidence/'+name+'.png'});
  }
 };
 p.context().on('console',m=>{if(m.type()==='error')errors.push('console')});
 p.context().on('weberror',event=>errors.push(event.error().name));
 p.context().on('response',r=>{const path=new URL(r.url()).pathname;if(path.startsWith('/assets/food_wholesale_cn/'))assets[path.split('/').at(-1)]=r.status();if(r.status()>=400){console.log('http',r.status(),path);errors.push(path)}});
 await p.setViewportSize({width:1280,height:850});
 p.setDefaultTimeout(9500);
 const loc=s=>p.locator(s),goto=async(path)=>{await p.goto(origin+path,{waitUntil:'domcontentloaded'});await p.waitForTimeout(2000)};
 await goto('/desk');
 await loc('#food-hub .fh-stats a').first().waitFor();
 assert.equal(await loc('#food-hub .fh-stats a').count(),5);
 assert.equal(await loc('#food-hub [data-entry]').count(),6);
 assert((await loc('.body-sidebar:visible').first().innerText()).includes('基础资料'));
 console.log('home',await loc('.fh-stats b').allTextContents());
 assert(await loc('.fh-stats small').evaluateAll(nodes=>nodes.every(n=>n.offsetHeight<25)));
 await capture('home');
 // Exercise all three labels on an in-memory response only, after capturing the live dashboard.
 const boundary=await p.evaluate(async()=>{
  const call=FoodDesk.call;
  const sample=await call('metrics');
  const redraw=async()=>{
   await FoodDesk.showHub(true);
   return [...document.querySelectorAll('.fh-lot b')].map(b=>[b.innerText,getComputedStyle(b).color]);
  };
  try{
   FoodDesk.call=async()=>({...sample,alerts:[-2,0,30].map(days=>({days,item:'测试',batch:'演示',qty:1,expiry:frappe.datetime.add_days(sample.date,days)}))});
   return await redraw();
  }finally{FoodDesk.call=call;await redraw()}
 });
 assert.deepEqual(boundary.map(r=>r[0]),['已过期 2 天','今日到期','剩 30 天']);
 assert.equal(boundary[0][1],'rgb(185, 28, 28)');
 console.log('expiry labels (memory)',boundary);
 for(const file of ['desk.css','forms.css','goods.css','hub.css','desk.js','goods.js','hub.js','forms.js','lists.js','mark.svg']){
  const response=await p.request.get(origin+'/assets/food_wholesale_cn/'+file);
  assert.equal(response.status(),200,file);
  assert((await response.body()).equals(require('node:fs').readFileSync(__dirname+'/food_wholesale_cn/public/'+file)),file);
  if(!['forms.js','lists.js','mark.svg'].includes(file))assert([200,304].includes(assets[file]),file);
 }
 console.log('10 nginx assets HTTP 200, exact contents');
 await loc('#food-quick a[href="/desk/sales-invoice"]').click();
 const filters=loc('.fd-filters:visible'),stats=loc('.fd-list-total:visible');
 async function checkColumns(pending){
  assert.equal(await filters.locator('[data-group=status]').nth(3).innerText(),pending);
  assert((await stats.innerText()).includes(pending));
  const cells=loc('.list-row:visible .list-row-col[data-fieldname="name"]:visible');
   if(!legacy && parseInt(await stats.locator('b').first().innerText())===0){
    assert.equal(await cells.count(),0);
    console.log(pending,'empty list');
    return;
   }
  await cells.first().waitFor();
  const widths=await cells.evaluateAll(nodes=>nodes.map(c=>[c.clientWidth,c.scrollWidth]));
  assert(widths.every(([width,needed])=>width>0 && width>=needed),JSON.stringify(widths));
  console.log(pending, widths.length,'full IDs, width',widths[0][0]);
 }
 await filters.waitFor();await stats.locator('b').first().waitFor();await capture('list');
 await checkColumns('未结清');
 for(const term of ['已审核','今天','昨天','本周','上月','本月','未结清','已作废','草稿','全部','不限日期']){
  await filters.getByText(term,{exact:true}).click();
  await p.waitForTimeout(400);
  await p.evaluate(()=>frappe.after_ajax());
  await stats.locator('b').first().waitFor();
  const values=await stats.locator('b').allTextContents();
  const rows=await p.evaluate(()=>cur_list.data.map(d=>[d.docstatus,Number(d.grand_total),Number(d.outstanding_amount)]));
  assert.equal(parseInt(values[0]),rows.length); // current local fixture is a single page
  const total=rows.reduce((s,r)=>s+r[1],0);
  assert.equal(Number(values[1].replace(/[^0-9.-]/g,'')),total);
  console.log('filter',term,values.join(' '));
 }
 for(const [path,expected] of [['purchase-receipt','1,432.00'],['payment-entry','110.00']]){
  await goto('/desk/'+path);await stats.locator('b').first().waitFor();
  await checkColumns(path==='purchase-receipt'?'未结算':'未核销');
  if(legacy) assert((await stats.innerText()).includes(expected));
  console.log(path,(await stats.textContent()));
 }
 const paths=['customer/'+encodeURIComponent('惠民便利店'),'item/SM-NN'];
 if(legacy) paths.push('payment-entry/ACC-PAY-2026-00001','purchase-receipt/MAT-PRE-2026-00001');
 for(const path of paths){
  await goto('/desk/'+path);await loc('.fd-actions:visible').waitFor();
  console.log('form',path,await loc('.fd-actions:visible button').allTextContents());
 }
 if(legacy){
  await goto('/desk/sales-invoice/ACC-SINV-2026-00001');
  await loc('.fd-party:visible strong').waitFor();
  assert((await loc('.fd-bill-total').innerText()).includes('103.00'));
  assert.match(await loc('.fd-actions:visible small').innerText(),/试用店员/);
  assert.equal(await loc('.page-head .prev-doc:visible,.page-head .next-doc:visible').count(),0);
  const side=await loc('.layout-side-section:visible').first().boundingBox();
  assert(side.width<=194);
  const id=loc('.form-name-copy:visible .ellipsis');
  assert.equal(await id.innerText(),'ACC-SINV-2026-00001');
  assert(await id.evaluate(el=>el.scrollWidth<=el.clientWidth));
  console.log('sales sidebar',side.width,'px, one navigation pair, 试用店员');
  await capture('sale');
  const [preview]=await Promise.all([p.waitForEvent('popup'),loc('.fd-actions').getByText('打印送货单').click()]);
  await preview.waitForLoadState('domcontentloaded');await preview.locator('.a5-cn').waitFor();
  const text=await preview.locator('.a5-cn').innerText();
  assert(text.includes('壹佰零叁元整')&&text.includes('客户累计欠款')&&text.includes('DEMO-'));
  assert.match(text,/合计数量\s*1箱\s+3盒\s+2袋/);
  assert.match(text,/制单人\s*试用店员\s*经手人\s*试用店员/);
  assert(!text.includes('clerk@example.com'));
  const pdf=await preview.pdf({preferCSSPageSize:true});
  const boxes=pdf.toString('latin1').match(/\/MediaBox\s*\[[^\]]+\]/g);
  assert.equal(boxes.length,1);assert.match(boxes[0],/59[45].*42[01]/);
  console.log('A5, 壹佰零叁元整, 1箱 3盒 2袋, 试用店员',boxes);
  await capture('a5',preview);await preview.close();
  await loc('.fd-actions').getByText('下一张').click();
  await p.waitForFunction(()=>cur_frm.doc.name==='ACC-SINV-2026-00002');
  await loc('#food-quick .recent button').filter({hasText:'ACC-SINV-2026-00001'}).click();
  await p.waitForFunction(()=>cur_frm.doc.name==='ACC-SINV-2026-00001');
 }else console.log('SKIP historical document IDs, A5 and neighbor navigation (legacy fixtures only)');
 // All following form input remains in new unsaved client-side drafts.
 const state=()=>p.evaluate(()=>[cur_frm.is_dirty(),!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))]);
 async function blank(){
  await p.evaluate(()=>frappe.after_ajax());
  await p.waitForFunction(()=>cur_frm.is_new() && !cur_frm.is_dirty());
  assert(await p.evaluate(()=>cur_frm.doc.custom_food_handler===frappe.session.user));
  assert.deepEqual(await state(),[false,false]);
  assert.equal(await p.evaluate(()=>cur_frm.wrapper.dataset.state),'clean');
  console.log('blank',await p.evaluate(()=>cur_frm.doctype),'no unload warning');
 }
 await goto('/desk');await loc('[data-entry="3"]').click();await loc('.fd-actions:visible').waitFor();await blank();
 await goto('/desk');await loc('[data-entry="2"]').click();await loc('.fd-tools input').waitFor();await p.waitForTimeout(650);
 await blank();
 await p.evaluate(async()=>{await cur_frm.set_value('supplier','示例食品供应商');await cur_frm.set_value('set_warehouse','门店可售仓 - SM');await frappe.after_ajax()});
 await loc('.fd-party strong').waitFor();await p.evaluate(()=>frappe.after_ajax());
 await loc('.fd-party:visible strong').waitFor();console.log(await loc('.fd-party:visible').innerText());
 await loc('.fd-tools button:visible').first().click();
 const row=loc('.fd-picker tbody tr').filter({hasText:'SM-NN'});await row.waitFor();console.log(await row.innerText());
 const buyingHeader=await loc('.fd-picker thead').innerText();
 assert.match(buyingHeader,/上次采购价/);assert.doesNotMatch(buyingHeader,/箱价|零售价|成交价/);
 await capture('purchase');
 await row.locator('[data-pack="0"]').fill('1');await loc('.fd-picker footer button').click();
 await p.waitForTimeout(1300);
 const receipt=await p.evaluate(()=>[cur_frm.doc.items.map(x=>[x.item_code,x.uom,x.qty,x.received_qty,x.rate,x.conversion_factor,x.amount]), cur_frm.doc.grand_total,cur_frm.is_new(),$('.modal:visible').text().trim().slice(0,100)]);
 assert.equal(receipt[0].length,1);
 assert.deepEqual(receipt[0][0].slice(0,4),['SM-NN','箱',1,1]);
 assert.equal(receipt[0][0][5],24);
 assert(receipt[0][0][4]>0);
 assert.equal(receipt[1],receipt[0][0][4]);
 if(legacy)assert.equal(receipt[1],72);
 console.log('purchase',receipt);
 await loc('.fd-tools').getByText('登记批次').click();
 await p.waitForTimeout(450);
 await loc('.modal:visible').first().waitFor({timeout:3000});assert((await loc('.modal:visible').first().innerText()).includes('批号'));console.log('native batch dialog OK');
 await p.keyboard.press('Escape');
 await goto('/desk');await loc('[data-entry="1"]').click();await loc('.fd-tools input').waitFor();await p.waitForTimeout(500);
 await blank();
 assert(await p.evaluate(()=>['taxes_section','tax_category','taxes_and_charges','shipping_rule','incoterm','disable_rounded_total','use_company_roundoff_cost_center'].every(f=>cur_frm.fields_dict[f].df.hidden)));
 assert.deepEqual(await p.evaluate(()=>[__('Source Warehouse'),__('Get Items From')]),['发货仓库','引用单据']);
 await p.evaluate(async()=>{await cur_frm.set_value('customer','惠民便利店');await frappe.after_ajax()});await p.waitForTimeout(800);
 assert.deepEqual(await state(),[true,true]);
 assert.equal(await loc('.fd-has-total .frappe-control[data-fieldname="taxes"]:visible').count(),0);
 console.log('customer input restores dirty state and unload guard');
 console.log('action,party',await loc('.fd-actions:visible').innerText(),await loc('.fd-party:visible').innerText());
 await loc('.fd-party:visible strong').waitFor();await loc('.fd-party:visible').click();
 const ledger=loc('.fd-ledger:visible');await ledger.waitFor();
 await ledger.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
 assert.equal(await ledger.evaluate(el=>getComputedStyle(el).opacity),'1');
 const entries=await ledger.locator('article').allInnerTexts();
 if(legacy){
  assert(entries.some(s=>/收款单.*实收\s*¥103\.00/s.test(s)));
  assert(entries.some(s=>/付款单.*实付\s*¥3\.50/s.test(s)));
  assert(entries.some(s=>/销售单.*已结清/s.test(s)));
 }else{
  assert(entries.length<=10);
  console.log('SKIP historical payment amounts (legacy fixtures only)');
 }
 await capture('ledger');console.log('ledger entries',entries.length);await p.keyboard.press('Escape');
 // Mirror the two rollback-only unit cases in the dialog. Never send these rows to ERPNext.
 await p.evaluate(async()=>{
  const call=FoodDesk.call;
  const items=['盒','箱'].map((stock_uom,i)=>({item_code:'QA-'+i,item_name:'测试'+stock_uom,
   item_group:'测试',stock_uom,case_size:0,has_batch_no:0,available:i?2:7,barcodes:[]}));
  try{
   FoodDesk.call=(method,args)=>method==='goods'?Promise.resolve(items):call(method,args);
   document.querySelector('.fd-tools button').click();
  }finally{FoodDesk.call=call}
 });
 const plain=loc('.fd-picker tbody tr');await plain.first().waitFor();
 assert.equal(await plain.count(),2);
 for(const [i,unit] of ['盒','箱'].entries()){
  const tr=plain.nth(i);
  assert(await tr.locator('[data-pack="0"]').isDisabled());
  assert.equal(await tr.locator('.fd-unit').innerText(),unit);
  await tr.locator('[data-pack="1"]').fill('2');
 }
 assert(await loc('.fd-picker footer button').isEnabled());
 await p.keyboard.press('Escape');await loc('.fd-picker').waitFor({state:'detached'});
 console.log('picker (memory) ordinary stock and primary 箱, no secondary conversion');
 await loc('.fd-tools button:visible').click();
 const milk=loc('.fd-picker tbody tr').filter({hasText:'SM-NN'});await milk.waitFor();await loc('.fd-picker [type=search]').fill('SM102');assert.equal(await loc('.fd-picker tbody tr:visible').count(),1);await loc('.fd-picker [type=search]').fill('');console.log('milk',await milk.innerText());
 assert.match(await loc('.fd-picker thead').innerText(),/箱价.*零售价.*上次成交价/s);
 await milk.locator('[data-pack="0"]').fill("1");await milk.locator('[data-pack="1"]').fill("3");
 await loc('.fd-picker tbody tr').filter({hasText:'SM-HT'}).locator('[data-pack="1"]').fill("2");
 await capture('picker');await loc('.fd-picker footer button').click();await p.waitForTimeout(2400);
 const draft=()=>p.evaluate(()=>({items:cur_frm.doc.items.map(i=>[i.item_code,i.qty,i.uom,i.conversion_factor,i.rate,i.amount]),total:cur_frm.doc.grand_total,local:cur_frm.is_new(),price:cur_frm.doc.selling_price_list,shown:$('.modal:visible').text().trim().slice(0,240)}));
 console.log(await draft());
 assert.equal((await draft()).total,103);assert((await draft()).local);
 for(const code of ['SM101','SM102']){
  const scan=loc('.fd-tools input:visible');await scan.fill(code);await scan.press('Enter');await p.waitForTimeout(950);
 }
 console.log('scan',await draft());
 console.log('grid',await p.evaluate(()=>Array.from(document.querySelectorAll('[data-fieldname=items] .grid-body .grid-row')).map(r=>[r.getBoundingClientRect().height,r.getBoundingClientRect().top]).slice(0,6)));
 assert.equal((await draft()).total,191);
 const rows=loc('.fd-has-total [data-fieldname="items"] .grid-body .grid-row:visible');
 await rows.first().locator('.grid-static-col[data-fieldname=qty]').click({timeout:3000});
 console.log('keyboard',await p.evaluate(()=>[document.activeElement.tagName,document.activeElement.dataset.fieldname]));
 await p.keyboard.press('Enter');await p.waitForTimeout(450);
 console.log('after Enter',await p.evaluate(()=>[document.activeElement.tagName,document.activeElement.dataset.fieldname]));
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.fieldname),"rate");await p.setViewportSize({width:1920,height:1080});
 await p.evaluate(()=>{for(let i=0;i<10;i++){const row=cur_frm.add_child('items');Object.assign(row,{item_code:'SM-NN',item_name:'原味牛奶',qty:1,rate:4,uom:'盒',amount:4,conversion_factor:1,stock_uom:'盒'})}cur_frm.refresh_field('items');window.scrollTo(0,0)});
 await p.waitForTimeout(400);
 console.log(await rows.evaluateAll(rows=>({count:rows.length,heights:rows.map(r=>r.getBoundingClientRect().height),visible:rows.filter(r=>r.getBoundingClientRect().bottom<=document.querySelector('.fd-bill-total').getBoundingClientRect().top).length,first:rows[0].getBoundingClientRect().top,last:rows.at(-1).getBoundingClientRect().bottom})));
 assert(await rows.evaluateAll(rows=>rows.filter(r=>r.getBoundingClientRect().bottom<=document.querySelector('.fd-bill-total').getBoundingClientRect().top).length>=12));
 // A configured tax row must remain visible even with the compact blank template.
 await p.evaluate(()=>{
  cur_frm.add_child('taxes',{charge_type:'Actual',description:'测试税费',tax_amount:1});
  cur_frm.refresh_field('taxes');
 });
 await loc('.fd-has-total .frappe-control[data-fieldname="taxes"]:visible').waitFor();
 console.log('nonempty native tax grid visible in memory');
 assert.equal(errors.length,0);
 console.log('PASS. No failed resources or console / page errors. Drafts not saved.');
};
