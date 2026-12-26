// 购物车只存货号、单位和整数数量。所有金额按最新目录重新计算，发单前由服务端再次核价。
function money(value) {
  return Number(value).toFixed(2)
}

function toCents(value) {
  if (!Number.isFinite(Number(value)) || Number(value) <= 0) return 0
  // 后端先将每个销售单位的售价按十进制四舍五入到分，再乘以数量。
  const pieces = String(value).trim().split('.')
  const fraction = (pieces[1] || '') + '000'
  if (!/^\d+$/.test(pieces[0]) || !/^\d+$/.test(fraction)) return 0
  return Number(pieces[0]) * 100 + Number(fraction.slice(0, 2)) + (Number(fraction[2]) >= 5 ? 1 : 0)
}

function plainText(html) {
  return String(html || '').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/ig, ' ').replace(/&amp;/ig, '&')
    .replace(/&lt;/ig, '<').replace(/&gt;/ig, '>').replace(/&quot;/ig, '"')
    .replace(/\n{3,}/g, '\n\n').trim()
}

function imageUrl(value, origin) {
  if (typeof value !== 'string') return ''
  if (/^https:\/\/[^\s]+$/i.test(value)) return value
  if (origin && /^\/files\//.test(value)) return origin + value
  return ''
}

function normalizeCatalog(data, origin) {
  if (!data || !Array.isArray(data.items)) throw new Error('商品清单格式不正确，请联系门店')
  return {
    company: data.company || '批发订货',
    customer: data.customer_name || '',
    address: data.store_address || '',
    license: imageUrl(data.license_url, origin),
    last: data.last_items || [],
    products: data.items.map(function (item, index) {
      const size = Number(item.case_size)
      const pack = item.case_uom || '箱'
      const single = item.stock_uom
      const units = []
      const caseCents = toCents(item.case_price)
      const unitCents = toCents(item.unit_price)
      if (Number.isInteger(size) && size > 0 && pack !== single && caseCents) {
        units.push({ uom: pack, cents: caseCents, price: money(caseCents / 100) })
      }
      if (unitCents) {
        units.push({ uom: single, cents: unitCents, price: money(unitCents / 100) })
      }
      return {
        index, code: item.item_code, name: item.item_name,
        spec: size > 1 && pack !== single ? size + single + '/' + pack : '按' + single + '订购',
        label: plainText(item.description), image: imageUrl(item.image, origin),
        frequent: !!item.frequent, stocked: !!item.in_stock,
        searchable: [item.item_code, item.item_name, item.alias].join(' ').toLowerCase(),
        units
      }
    })
  }
}

function sameLine(row, code, uom) {
  return row.item_code === code && row.uom === uom
}

function amountFor(cart, code, uom) {
  const line = cart.find(row => sameLine(row, code, uom))
  return line ? line.qty : 0
}

function showProducts(products, cart, query, frequent) {
  const keyword = query.trim().toLowerCase()
  return products.filter(product => (!frequent || product.frequent) &&
    product.searchable.indexOf(keyword) >= 0).map(product => ({
    index: product.index, name: product.name, code: product.code, image: product.image,
    spec: product.spec, frequent: product.frequent, stocked: product.stocked,
    units: product.units.map(unit => ({
      uom: unit.uom, price: unit.price, qty: amountFor(cart, product.code, unit.uom)
    }))
  }))
}

function setQuantity(cart, code, uom, quantity) {
  const qty = Number(quantity)
  if (!Number.isInteger(qty) || qty < 0 || qty > 9999) throw new Error('数量请输入 0 到 9999 的整数')
  const result = cart.slice()
  const position = cart.findIndex(row => sameLine(row, code, uom))
  if (!qty && position >= 0) result.splice(position, 1)
  if (qty && position >= 0) result[position] = { item_code: code, uom, qty }
  if (qty && position < 0) result.push({ item_code: code, uom, qty })
  return result
}

function summarize(products, cart) {
  let cents = 0
  const rows = []
  const dropped = []
  const items = []
  const codes = []
  for (const entry of cart) {
    const product = products.find(p => p.code === entry.item_code)
    const unit = product && product.units.find(u => u.uom === entry.uom)
    const qty = Number(entry.qty)
    if (!product || !product.stocked || !unit || !Number.isInteger(qty) || qty <= 0 || qty > 9999) {
      dropped.push((product ? product.name : entry.item_code) + '（' + entry.uom + '）')
      continue
    }
    const subtotal = unit.cents * qty
    cents += subtotal
    const line = { item_code: product.code, uom: unit.uom, qty }
    items.push(line)
    rows.push({
      key: product.index + ':' + unit.uom, index: product.index, name: product.name,
      price: unit.price, amount: money(subtotal / 100), uom: unit.uom, qty
    })
    if (codes.indexOf(product.code) === -1) codes.push(product.code)
  }
  return { items, rows, dropped, total: money(cents / 100), count: codes.length }
}

function reorder(products, source) {
  let cart = []
  for (const row of source) {
    const n = Number(row.qty) + amountFor(cart, row.item_code, row.uom)
    if (!Number.isInteger(n) || n < 1) throw new Error('原单数量异常，请重新选货')
    cart = setQuantity(cart, row.item_code, row.uom, n)
  }
  return summarize(products, cart)
}

// 固定北京时间，不受手机所在地时区影响。后端校验最终可选时段。
function pickupDays(timestamp) {
  const now = new Date(timestamp + 8 * 3600000)
  const result = []
  const slots = ['上午', '下午', '晚上']
  for (let i = 0; i < 7; i++) {
    const day = new Date(now.getTime() + i * 86400000)
    const date = day.toISOString().slice(0, 10)
    const available = slots.filter((slot, j) => i > 0 || now.getUTCHours() < [12, 18, 21][j])
    if (available.length) result.push({
      date, label: (i === 0 ? '今天 ' : i === 1 ? '明天 ' : '') + date.slice(5).replace('-', '月') + '日',
      slots: available
    })
  }
  return result
}

function orderView(order) {
  return {
    id: order.id, status: order.status, date: order.pickup_date, slot: order.pickup_slot,
    total: money(order.total), time: String(order.created_at || '').slice(0, 16),
    code: order.status === '待提货' ? String(order.pickup_code || '') : '',
    items: order.items.map((row, i) => ({
      index: i, name: row.item_name, item_code: row.item_code, uom: row.uom, qty: row.qty,
      rate: money(row.rate), amount: money(row.amount)
    }))
  }
}

module.exports = {
  normalizeCatalog, amountFor, showProducts, setQuantity, summarize, reorder, pickupDays, orderView
}
