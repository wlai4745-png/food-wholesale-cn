// node --test miniprogram/tests/client.test.js
// 本测试只创建内存中的微信 API 替身，不发送网络请求，不写入门店。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { normalizeCatalog, showProducts, setQuantity, summarize, reorder, pickupDays, orderView } = require('../src/lib/model')
const { createClient, errorFromFrappe } = require('../src/lib/api')
const preview = require('../src/lib/preview')
const src = path.resolve(__dirname, '../src')
const { products } = normalizeCatalog(preview, '')

test('箱、零分价，合并同单位，删零，提交行不带客户端单价', () => {
  let cart = setQuantity([], 'SM-NN', '箱', 1)
  cart = setQuantity(cart, 'SM-NN', '盒', 5)
  cart = setQuantity(cart, 'SM-NN', '盒', '3')
  const sum = summarize(products, cart)
  assert.equal(sum.total, '96.00')
  assert.equal(sum.count, 1)
  assert.equal(sum.items.length, 2)
  assert.deepEqual(sum.items[1], { item_code: 'SM-NN', uom: '盒', qty: 3 })
  assert.equal(setQuantity(cart, 'SM-NN', '盒', 0).length, 1)
  for (const n of [-1, 1.1, 'NaN', 10000]) assert.throws(() => setQuantity([], 'SM-NN', '盒', n))
  assert.equal(showProducts(products, cart, 'YWNN', true)[0].units[1].qty, 3)
  assert.equal(showProducts(products, cart, '燕麦', true).length, 0)
})

test('缺价、下架与无货商品不带入新单，原单价格不能覆盖现价', () => {
  const sum = reorder(products, [
    { item_code: 'SM-NN', uom: '盒', qty: 2, rate: 0 },
    { item_code: 'SM-NN', uom: '盒', qty: 1, rate: 0 },
    { item_code: 'SM-YM', uom: '袋', qty: 2 },
    { item_code: 'SM-MB', uom: '箱', qty: 2 },
    { item_code: 'REMOVED', uom: '盒', qty: 3 }
  ])
  assert.equal(sum.total, '12.00')
  assert.equal(sum.dropped.length, 3)
  assert.equal(sum.items.length, 1)
  assert.equal(sum.items[0].qty, 3)
})

test('十进制单价先舍入到分，商品描述按纯文本展示，资源仅允许 HTTPS 或公开文件', () => {
  const item = {
    ...preview.items[0], description: '<p>配料：牛奶</p>冷藏', image: '/files/a.jpg', unit_price: 1.005
  }
  const data = normalizeCatalog({ items: [item], license_url: 'http://bad.invalid' }, 'https://store.invalid')
  assert.equal(data.products[0].label, '配料：牛奶\n冷藏')
  assert.equal(data.products[0].image, 'https://store.invalid/files/a.jpg')
  assert.equal(data.license, '')
  assert.equal(summarize(data.products, [{ item_code: 'SM-NN', qty: 3, uom: '盒' }]).total, '3.03')
})

test('北京时间的七日自提窗口跨年，并在 12、18、21 点关闭当日时段', () => {
  const days = time => pickupDays(Date.parse('2026-12-31T' + time + ':00+08:00'))
  assert.deepEqual(days('11:59')[0].slots, ['上午', '下午', '晚上'])
  assert.deepEqual(days('12:00')[0].slots, ['下午', '晚上'])
  assert.deepEqual(days('18:00')[0].slots, ['晚上'])
  assert.equal(days('21:00')[0].date, '2027-01-01')
  assert.equal(days('21:00').length, 6)
  assert.equal(days('21:00')[5].date, '2027-01-06')
})

test('只有待提货订单显示提货码，保留前导零', () => {
  for (const status of ['待接单', '待提货', '已提货', '已取消']) {
    assert.equal(orderView({ status, total: 1, items: [], pickup_code: '000382' }).code,
      status === '待提货' ? '000382' : '')
  }
})

test('首次绑定需二次获取 wx.login 码，客户接口只带会话头，失效时立即清空', async () => {
  let logins = 0
  let cleared = false
  const seen = []
  const client = createClient({
    login(args) { args.success({ code: 'wx' + ++logins }) },
    request(req) {
      seen.push(req)
      const result = [
        { needs_invite: true }, { token: 'session-in-memory' }, { items: [] },
        { orders: [] }, { id: 'A', status: '已取消' }
      ][seen.length - 1]
      if (!result) return req.success({ statusCode: 403, data: {} })
      req.success({ statusCode: 200, data: { message: result } })
    }
  }, { origin: 'https://store.invalid/', preview: false }, () => { cleared = true })
  assert.equal(await client.login(), false)
  await assert.rejects(client.catalog(), /登录/)
  assert.equal(await client.login(' 123456 '), true)
  await client.catalog()
  await client.orders()
  await client.cancel('A', 'same-id')
  assert.equal(seen[0].header['X-Food-Session'], undefined)
  assert.deepEqual(JSON.parse(seen[1].data.payload), { code: 'wx2', invite_code: '123456' })
  assert.equal(seen[2].url, 'https://store.invalid/api/method/food_wholesale_cn.mini.catalog')
  assert.equal(seen[2].header['X-Food-Session'], 'session-in-memory')
  assert.deepEqual(JSON.parse(seen[4].data.payload), { id: 'A', request_id: 'same-id' })
  assert.ok(seen.every(req => req.method === 'POST'))
  await assert.rejects(client.orders(), /过期/)
  assert.ok(cleared && !client.ready())
})

test('服务端 _server_messages 解码为可读错误，网络故障与校验失败分开处理', () => {
  const err = errorFromFrappe({
    statusCode: 417, data: { _server_messages: JSON.stringify([JSON.stringify({ message: '<b>库存不足</b>' })]) }
  })
  assert.equal(err.message, '库存不足')
  assert.equal(err.uncertain, false)
  assert.equal(errorFromFrappe({ statusCode: 502 }).uncertain, true)
})

test('预览与缺少 HTTPS 域名时均不向服务器提交', async () => {
  const wx = { request() { assert.fail('不得联网') } }
  const previewClient = createClient(wx, { origin: 'https://store.invalid', preview: true }, () => {})
  await assert.rejects(previewClient.submit({}), /尚未配置/)
  const client = createClient(wx, { origin: 'http://store.invalid', preview: false }, () => {})
  await assert.rejects(client.submit({}), /尚未配置/)
})

function appInstance() {
  let app
  global.App = options => { app = options }
  delete require.cache[require.resolve('../src/app')]
  require('../src/app')
  global.getApp = () => app
  return app
}

function pageInstance(name) {
  let page
  global.Page = options => { page = options }
  const file = path.join(src, name + '.js')
  delete require.cache[require.resolve(file)]
  require(file)
  page.setData = update => { Object.assign(page.data, update) }
  return page
}

test('实际 app.placeOrder 超时原参数复用请求号，成功才清空购物车', async () => {
  const app = appInstance()
  app.catalog = normalizeCatalog(preview, '')
  app.cart = preview.last_items
  const sent = []
  app.client = {
    submit: async body => {
      sent.push(body)
      if (sent.length === 1) throw new Error('Timeout')
      return { id: 'BOOK-001' }
    }
  }
  app.preview = false
  const selection = { date: '2027-01-01', slot: '下午' }
  await assert.rejects(app.placeOrder(selection), /Timeout/)
  assert.equal(app.cart.length, 3)
  assert.equal(await app.placeOrder(selection), 'BOOK-001')
  assert.equal(sent[0].request_id, sent[1].request_id)
  assert.equal(sent[0].expected_total, 103)
  assert.deepEqual(Object.keys(sent[0]).sort(), ['expected_total', 'items', 'pickup_date', 'pickup_slot', 'request_id'])
  assert.equal(app.cart.length, 0)
})

test('游客走真实页面从选货到确认，提交被阻断，不产生订单或登录', async () => {
  const app = appInstance()
  app.preview = true
  global.wx = {
    getAccountInfoSync() { return { miniProgram: { envVersion: 'develop' } } },
    request() { assert.fail('不应发送请求') },
    login() { assert.fail('不应登录') },
    stopPullDownRefresh() {}
  }
  app.onLaunch()
  const shop = pageInstance('pages/shop/index')
  shop.onLoad({})
  await shop.load()
  shop.editQuantity({ currentTarget: { dataset: { index: 0, uom: '箱', delta: '1' } } })
  shop.editQuantity({ currentTarget: { dataset: { index: 0, uom: '盒' } }, detail: { value: '3' } })
  assert.equal(shop.data.total, '96.00')
  const checkout = pageInstance('pages/checkout/index')
  await checkout.refresh()
  checkout.updateDates()
  checkout.chooseSlot({ currentTarget: { dataset: { slot: checkout.data.slots[0] } } })
  checkout.submit()
  assert.equal(checkout.data.sending, false)
  assert.deepEqual(await app.listOrders(), [])
  await assert.rejects(app.placeOrder({}), /不能提交/)
  global.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } })
  await assert.rejects(app.loadCatalog(), /尚未开放/)
})

test('联机模式重试：微信登录失败、无效邀请码、重绑成功、会话到期清空状态', async () => {
  const app = appInstance()
  app.preview = false
  const calls = []
  let count = 0
  let relaunched = false
  global.wx = {
    login(opts) {
      if (++count === 1) return opts.fail()
      opts.success({ code: 'wx-' + count })
    },
    stopPullDownRefresh() {},
    reLaunch() { relaunched = true },
    request(opts) {
      const data = JSON.parse(opts.data.payload)
      const ok = message => opts.success({ statusCode: 200, data: { message } })
      if (opts.url.endsWith('.login')) {
        calls.push(data)
        if (!data.invite_code) return ok({ needs_invite: true })
        if (data.invite_code === 'bad') return opts.success({
          statusCode: 417, data: { _server_messages: JSON.stringify([{ message: '绑定码无效' }]) }
        })
        return ok({ token: 'memory-only' })
      }
      if (opts.url.endsWith('.catalog')) return ok(preview)
      return opts.success({ statusCode: 401, data: {} })
    }
  }
  const config = require('../src/config')
  const original = { ...config }
  try {
    config.preview = false
    config.origin = 'https://store.invalid'
    app.onLaunch()
    const shop = pageInstance('pages/shop/index')
    shop.onLoad({})
    await shop.load()
    assert.match(shop.data.error, /微信登录失败/)
    assert.equal(shop.data.loading, false)
    await shop.load()
    assert.ok(shop.data.invite)
    await shop.load('bad')
    assert.equal(shop.data.error, '绑定码无效')
    assert.ok(shop.data.invite && !shop.data.loading)
    await shop.load('correct')
    assert.ok(shop.data.ready && !shop.data.invite)
    assert.deepEqual(calls.map(x => x.code), ['wx-2', 'wx-3', 'wx-4'])
    app.cart = preview.last_items
    await assert.rejects(app.listOrders(), /登录已过期/)
    assert.ok(relaunched && !app.client.ready())
    assert.deepEqual(app.cart, [])
    assert.equal(app.catalog, null)
    const retry = pageInstance('pages/shop/index')
    retry.onLoad({ expired: '1' })
    retry.onShow()
    assert.equal(count, 4, '会话失效时等待显式重试，避免连续重定向')
    await retry.load()
    assert.equal(count, 5)
    assert.ok(retry.data.invite)
  } finally {
    Object.assign(config, original)
  }
})

test('客户只能通过待接单详情发起取消，已接单时禁用该动作', async () => {
  const app = appInstance()
  app.preview = false
  app.catalog = normalizeCatalog(preview, '')
  const page = pageInstance('pages/detail/index')
  page.onLoad({ id: 'BOOK-1' })
  const row = { id: 'BOOK-1', status: '待提货', total: 103, items: [] }
  let count = 0
  app.client = {
    async cancel(id, reqId) {
      count++
      assert.equal(id, row.id)
      assert.match(reqId, /^[a-z0-9-]+$/)
      return { ...row, status: '已取消' }
    }
  }
  page.setData({ order: orderView(row) })
  await page.sendCancel()
  assert.equal(count, 0)
  page.setData({ order: orderView({ ...row, status: '待接单' }) })
  await page.sendCancel()
  assert.equal(page.data.order.status, '已取消')
  await page.sendCancel()
  assert.equal(count, 1)
})

test('原生工程：检查配置、页面资源、JS 语法、模板嵌套和事件绑定', () => {
  const app = appInstance()
  app.preview = true
  const read = filename => fs.readFileSync(path.join(src, filename), 'utf8')
  const json = filename => JSON.parse(read(filename))
  const config = json('app.json')
  assert.equal(json('../project.config.json').miniprogramRoot, 'src/')
  assert.equal(json(config.sitemapLocation).rules[0].action, 'disallow')
  for (const tab of config.tabBar.list) assert.ok(config.pages.includes(tab.pagePath))
  for (const pagePath of config.pages) {
    const page = pageInstance(pagePath)
    assert.ok(json(pagePath + '.json').navigationBarTitleText)
    assert.ok(read(pagePath + '.wxss').length > 0)
    new vm.Script(read(pagePath + '.js'))
    let markup = read(pagePath + '.wxml')
    markup = markup.replace(/<import src="([^"]+)"\s*\/>/g, (_, file) => read(path.join(path.dirname(pagePath), file)))
    for (const match of markup.matchAll(/\b(?:bind|catch)[a-z]+="([^"]+)"/g)) {
      assert.equal(typeof page[match[1]], 'function', pagePath + ' ' + match[1])
    }
    const stack = []
    const stripped = markup.replace(/\{\{[\s\S]*?\}\}/g, 'expr')
    for (const tag of stripped.matchAll(/<(\/?)([\w-]+)[^>]*?(\/?)>/g)) {
      if (tag[1]) assert.equal(stack.pop(), tag[2], pagePath)
      else if (!tag[3]) stack.push(tag[2])
    }
    assert.deepEqual(stack, [])
  }
})
