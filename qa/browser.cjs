// Run from project root with FOOD_TEST_USER and FOOD_TEST_PASSWORD set for one test role.
// Example: node qa/browser.cjs menus clerk. Write jobs use a disposable demo site only.
const assert=require('node:assert/strict');
const origin='http://127.0.0.1:18169';
const job=process.argv[2]||'menus';
const clerk=process.argv.includes('clerk');
const legacy=process.env.FOOD_TEST_FIXTURES==='legacy';
const writes=['sale','booking','refund','race','customer','retry'];
if(!['menus','deskcheck','daily','desk',...writes].includes(job))
 throw Error('Unknown browser test');
if(writes.includes(job)&&process.env.FOOD_TEST_WRITES!=='1')
 throw Error('This test writes records. Use FOOD_TEST_WRITES=1 only on the isolated demo site.');
if(job==='deskcheck'&&clerk) throw Error('Desk requires the manager account');
const user=process.env.FOOD_TEST_USER, password=process.env.FOOD_TEST_PASSWORD;
if(!user||!password) throw Error('Set FOOD_TEST_USER and FOOD_TEST_PASSWORD for the requested role');
delete process.env.FOOD_TEST_PASSWORD;
const {chromium}=require('playwright-core');

async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true});
 let signed=false;
 try{
  const p=await browser.newPage({viewport:{width:1280,height:800}});
  p.setDefaultTimeout(7000);
  const loc=s=>p.locator(s), act=(a,k)=>loc('[data-act="'+a+'"]'+(k?'[data-key="'+k+'"]':'')+':visible').first(), click=(...x)=>act(...x).click(), body=()=>loc('body').innerText();
  await p.goto(origin+'/store');
  assert.equal(new URL(p.url()).origin,origin);
  await loc('#login_email').fill(user);
  await loc('#login_password').fill(password);
  const [bootResponse]=await Promise.all([
   p.waitForResponse(r=>r.url()===origin+'/api/method/food_wholesale_cn.api.bootstrap'),
   p.waitForURL(origin+'/store'),
   loc('#login_password').press('Enter')
  ]);
  assert(bootResponse.ok());
  const {message:boot}=await bootResponse.json();
  assert(boot?.demo,'Only the local demo site is supported');
  assert.equal(boot.is_manager,!clerk,'Wrong role for this test');
  signed=true;
  await act('customer').waitFor();
  assert((await body()).includes(boot.company));
  console.log('login OK',clerk?'clerk':'manager');
  for(const width of [1280,390,320]){
   await p.setViewportSize({width,height:780});
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  if(job==='deskcheck')return await require('../apps/food_wholesale_cn/desk-check.cjs')(p, origin, legacy);
  const go=k=>click('go',k);
  const plus=async(name,n)=>{for(let i=0;i<n;i++)await p.getByRole('button',{name:'增加'+name,exact:true}).click()};
  if(job==='sale'||job==='booking'){
   assert(clerk);
   await p.setViewportSize({width:job==='sale'?390:320,height:780});
   await click('customer');
   await loc('[data-act=select]').filter({hasText:'惠民便利店'}).click();
   await act('customer').filter({hasText:'惠民便利店'}).waitFor();
   if(job==='sale'){
   await plus('原味牛奶箱',1);await plus('原味牛奶盒',3);await plus('海苔脆片袋',2);
   }else await plus('海苔脆片袋',1);
   await click('checkout');
   await act('pay').waitFor();
   assert((await loc('#modal').innerText()).includes(job==='sale'?'103.00':'3.50'));
   if(job==='sale')await click('pay');
   else{
   await click('demo-order');await click('submit-demo');
   await act('accept').waitFor();
   assert.equal(await loc('[data-act=accept]').count(),1);
   await click('accept');await click('do-accept');
   await act('pickup').waitFor();
   assert.equal(await loc('[data-act=pickup]').count(),1);
   await click('pickup');
   await loc('#pickupCode').fill(await loc('#modal .demo-note b').innerText());
   await click('do-pickup');
   }
   await act('print').waitFor({timeout:15000});
    console.log('receipt displayed');
   await p.emulateMedia({media:'print'});
   assert((await p.pdf()).length>5000);
   console.log('print OK');
  }
  if(job==='daily'||job==='refund'){
   await go('daily');await loc('#page').getByText('净收款',{exact:false}).first().waitFor();
   console.log('daily report displayed');
   if(job==='refund'){
   assert(!clerk && /^ACC-SINV-\d+-\d+$/.test(process.argv[3]));
   const row=loc('[data-act=receipt]').locator('../..').filter({hasText:process.argv[3]});
   await row.locator('[data-act=refund]').click();await click('refund-final');await click('do-refund');
   await p.getByText('整单退款已登记').waitFor({timeout:15000});
   console.log('refund completed');
   }
  }
  if(job==='race'){
   assert(clerk);
   const result=await p.evaluate(async()=>{
   const uid=()=>crypto.randomUUID(), ids=new Set();
   async function post(method,data={}){
   const res=await fetch('/api/method/food_wholesale_cn.api.'+method,{method:'POST',headers:{'Content-Type':'application/json','X-Frappe-CSRF-Token':window.csrf_token},body:JSON.stringify({payload:JSON.stringify({request_id:uid(),...data})})});
   const obj=await res.json();
   if(!res.ok)throw Error(obj.exc_type||String(res.status));
   return obj.message;
   }
   const boot=await post('bootstrap');
   if(!boot.demo||boot.is_manager)throw Error('trial only');
   const stock=async()=> (await post('catalog')).items.find(i=>i.item_code==='SM-BG').available;
   const before=await stock(),day=new Date(boot.today+'T00:00:00Z');
   if(before<2)throw Error('insufficient stock');
   day.setUTCDate(day.getUTCDate()+1);
   async function book(qty,request_id=uid()){
   const order=await post('demo_submit',{request_id,customer:'惠民便利店',items:[{item_code:'SM-BG',qty,uom:'盒'}],expected_total:qty*10,pickup_slot:'下午',pickup_date:day.toISOString().slice(0,10)});
   ids.add(order.id);return order.id;
   }
   const out={before};
   try{
   const rid=uid();
   await Promise.allSettled(Array.from({length:10},()=>book(before-1,rid))).then(r=>out.retries=r.filter(x=>x.status==='fulfilled').length);
   out.unique=ids.size;
   if(ids.size!==1)throw Error('retry failed');
   await post('accept',{id:[...ids][0]});
   out.last=await stock();
   const bids=[];
   for(let i=0;i<10;i++)bids.push(await book(1));
   const attempts=await Promise.allSettled(bids.map(id=>post('accept',{id})));
   out.wins=attempts.filter(x=>x.status==='fulfilled').length;
   out.errors=attempts.filter(x=>x.status==='rejected').map(x=>x.reason.message);
   out.remain=await stock();
   }finally{
   for(const id of ids)await post('cancel',{id});
   }
   out.after=await stock();return out;
   });
   console.log(result);
   assert(result.retries===10&&result.unique===1&&result.last===1&&result.wins===1&&result.remain===0&&result.before===result.after);
  }
  if(job==='desk'||job==='customer'){
   await go('desk');
   const page=p.waitForEvent('popup');
   await loc('a[href="/desk/customer"]').click();
   const desk=await page;
   await desk.waitForLoadState('domcontentloaded');
   await desk.waitForTimeout(3500);
   if(job==='customer'){
   await desk.getByText('添加客户',{exact:true}).first().click();
   await desk.waitForTimeout(900);
   await desk.locator('.modal:visible input[data-fieldname=customer_name]').fill('星河小店（虚构试用）');
   await desk.getByText('保存',{exact:true}).last().click();
   await desk.waitForTimeout(1600);
   await p.reload();await click('customer');
   await p.getByText('星河小店（虚构试用）',{exact:true}).first().waitFor();
   console.log('customer created and selectable');
  }
   console.log('customer page opened');
  }
  if(job==='menus'){
   for(const width of [1280,390,320]){
   await p.setViewportSize({width,height:800});
   for(const [key,text] of Object.entries({desk:'未配置微信',orders:'未连接微信',receive:'核对入库',stock:'原味牛奶',daily:'净收款',sale:'原味牛奶'})){
   await go(key);
   await loc('#page').getByText(text,{exact:false}).first().waitFor();
   const size=await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]);
   assert.equal(...size,key);
   }
   console.log('menus OK',width);
   }
   await go('daily');
   await loc('#page').getByText('净收款',{exact:false}).first().waitFor();
   const receipts=loc('.record [data-act=receipt]');
   if(legacy||await receipts.count()){
    const target=legacy?loc('.record').filter({hasText:'ACC-SINV-2026-00001'}).locator('[data-act=receipt]'):receipts.first();
    await target.click();
    await act('print').waitFor();
    if(legacy)assert((await loc('#modal .ticket').innerText()).includes('103.00'));
    await p.emulateMedia({media:'print'});
    assert.equal(await loc('.ticket:visible').count(),1);
    assert((await p.pdf()).length>5000);
    console.log('reprint OK');
   }else console.log('SKIP receipt reprint (no sales today)');
  }
  if(job==='retry'){
   assert(clerk);
   await click('customer');await loc('[data-act=select]').filter({hasText:'惠民便利店'}).click();
   await act('customer').filter({hasText:'惠民便利店'}).waitFor();
   await plus('海苔脆片袋',1);await click('checkout');await click('demo-order');
   let first;
   const endpoint='**/api/method/food_wholesale_cn.api.demo_submit';
   await p.route(endpoint,async route=>{
   const res=await route.fetch();first=(await res.json()).message.id;
   await route.abort('failed');
   },{times:1});
   await click('submit-demo');await act('retry').waitFor();
   await p.reload();
   const response=p.waitForResponse(r=>r.url().endsWith('api.demo_submit'));
   await click('retry');
   assert(first?.startsWith('DEMO-'));
   assert.equal((await (await response).json()).message.id,first);
   await loc('article.record').filter({hasText:first}).locator('[data-act=cancel]').click();
   await click('do-cancel');
   await loc('article.record').filter({hasText:first}).waitFor({state:'detached'});
   await click('tab','已取消');
   await loc('article.record').filter({hasText:first}).waitFor();
   console.log('response lost, reloaded, same order recovered and cancelled');
  }
 }catch(err){
  if(!signed)throw Error('Check the local demo site, credentials and selected role');
  throw err;
 }finally{
  await browser.close();
 }
}
main().catch(err=>{console.error(err.message.slice(0,550));process.exitCode=1});
