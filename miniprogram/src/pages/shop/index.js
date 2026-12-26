const cart = require('../../lib/cart')
const { showProducts } = require('../../lib/model')
const app = getApp()

Page({
  ...cart,
  data: {
    preview: app.preview, loading: false, ready: false, invite: false, error: '',
    keyword: '', frequent: false, rows: [], count: 0, total: '0.00', detail: null
  },

  onLoad(options) {
    this.limit = 30
    if (options.expired) this.setData({ error: '登录状态已失效，请点击下方按钮重试。' })
  },
  onShow() {
    if (app.catalog && !app.refreshNeeded) this.draw()
    else if (!this.data.invite && !this.data.error) this.load()
  },
  onPullDownRefresh() { this.load() },
  onReachBottom() {
    if (this.data.more && app.catalog) { this.limit += 30; this.draw() }
  },

  async load(code) {
    if (this.data.loading) return
    this.setData({ loading: true, error: '', detail: null })
    try {
      const ready = await app.loadCatalog(typeof code === 'string' ? code : '')
      this.setData({ ready, invite: app.invite })
      if (ready) this.draw()
    } catch (err) {
      this.setData({ error: err.message, invite: app.invite })
    } finally {
      this.setData({ loading: false })
      wx.stopPullDownRefresh()
    }
  },

  bindCustomer(event) {
    const value = String(event.detail.value.invite || '').trim()
    if (!value) return app.toast('请输入店员提供的绑定码')
    this.load(value)
  },

  draw() {
    const summary = this.checkCart()
    const shop = app.catalog
    const list = showProducts(shop.products, app.cart, this.data.keyword, this.data.frequent)
    this.setData({
      ready: true, company: shop.company, customer: shop.customer, address: shop.address,
      hasLast: !!shop.last.length, rows: list.slice(0, this.limit), more: list.length > this.limit,
      count: summary.count, total: summary.total
    })
  },

  search(event) {
    this.limit = 30
    this.setData({ keyword: event.detail.value })
    this.draw()
  },
  reset() {
    this.limit = 30
    this.setData({ keyword: '', frequent: false })
    this.draw()
  },
  frequent() {
    this.limit = 30
    this.setData({ frequent: true })
    this.draw()
  },
  useLast() {
    app.replaceCart(app.catalog.last, () => { this.reset(); this.review() })
  },
  review() {
    if (!this.data.count) return app.toast('请先选择商品')
    wx.navigateTo({ url: '/pages/checkout/index' })
  },

  showProduct(event) {
    const item = app.catalog.products[event.currentTarget.dataset.index]
    this.setData({ detail: {
      name: item.name, code: item.code, image: item.image, label: item.label, spec: item.spec
    } })
  },
  close() { this.setData({ detail: null }) },
  keepOpen() {},
  zoom() {
    const url = this.data.detail.image
    if (url) wx.previewImage({ urls: [url] })
  },
  license() {
    const link = app.catalog.license
    if (!link) {
      wx.showModal({
        title: '资质公示',
        content: app.preview ? '游客预览。正式门店在此展示经营资质。' : '门店尚未上传资质，请联系店员核实。',
        showCancel: false
      })
      return
    }
    wx.showActionSheet({
      itemList: ['查看资质图片', '复制资质链接'],
      success(res) {
        if (res.tapIndex === 1) return wx.setClipboardData({ data: link })
        wx.previewImage({ urls: [link], fail: () => app.toast('图片无法打开，请复制资质链接查看') })
      }
    })
  }
})
