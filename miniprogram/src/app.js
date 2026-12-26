const config = require('./config')
const { createClient, businessId } = require('./lib/api')
const { normalizeCatalog, summarize, orderView, reorder } = require('./lib/model')

App({
  preview: !!config.preview,
  catalog: null,
  refreshNeeded: false,
  cart: [],
  pending: null,
  invite: false,

  onLaunch() {
    this.client = createClient(wx, config, () => {
      this.catalog = null
      this.refreshNeeded = false
      this.cart = []
      this.pending = null
      this.invite = false
      wx.reLaunch({ url: '/pages/shop/index?expired=1' })
    })
  },

  async loadCatalog(invite) {
    if (this.preview) {
      const account = wx.getAccountInfoSync().miniProgram
      if (account.envVersion === 'release') throw new Error('门店尚未开放订货，请联系店员')
      this.catalog = normalizeCatalog(require('./lib/preview'), '')
      return true
    }
    if (!this.client.ready() && !await this.client.login(invite)) {
      this.invite = true
      return false
    }
    this.invite = false
    this.catalog = normalizeCatalog(await this.client.catalog(), config.origin.replace(/\/+$/, ''))
    this.refreshNeeded = false
    return true
  },

  async listOrders() {
    if (this.preview) return []
    const result = await this.client.orders()
    if (!Array.isArray(result.orders)) throw new Error('无法读取订单，请稍后重试')
    return result.orders.map(orderView)
  },

  async placeOrder(selection) {
    if (this.preview) throw new Error('游客预览不能提交订单')
    const summary = summarize(this.catalog.products, this.cart)
    if (!summary.items.length || summary.dropped.length) throw new Error('购物车已变化，请重新确认')
    const body = {
      items: summary.items, expected_total: Number(summary.total),
      pickup_date: selection.date, pickup_slot: selection.slot
    }
    const signature = JSON.stringify(body)
    if (!this.pending || this.pending.signature !== signature) {
      this.pending = { signature, id: businessId() }
    }
    body.request_id = this.pending.id
    const result = await this.client.submit(body)
    if (!result || !result.id) {
      const err = new Error('未收到订单编号')
      err.uncertain = true
      throw err
    }
    this.pending = null
    this.cart = []
    this.refreshNeeded = true
    return result.id
  },

  replaceCart(source, onDone) {
    const apply = () => {
      let summary
      try { summary = reorder(this.catalog.products, source) }
      catch (err) { this.toast(err.message); return }
      const notify = () => {
        if (!summary.count) return
        this.cart = summary.items
        onDone()
      }
      if (summary.dropped.length) {
        wx.showModal({
          title: '部分商品暂不可订',
          content: summary.dropped.join('、') + ' 已缺货或当前单位不可用。请核对其余商品和最新价格。',
          showCancel: false, success: notify
        })
      } else notify()
    }
    if (!this.cart.length) return apply()
    wx.showModal({
      title: '替换当前购物车？', content: '使用原单数量，并按当前客户价重新计算。',
      confirmText: '替换', success(res) { if (res.confirm) apply() }
    })
  },

  toast(title) { wx.showToast({ title, icon: 'none', duration: 2200 }) },
  shop() { wx.switchTab({ url: '/pages/shop/index' }) },
  orders() { wx.switchTab({ url: '/pages/orders/index' }) },
  detail(id) { wx.navigateTo({ url: '/pages/detail/index?id=' + encodeURIComponent(id) }) }
})
