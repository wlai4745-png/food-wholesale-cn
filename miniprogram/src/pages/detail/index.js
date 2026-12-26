const { businessId } = require('../../lib/api')
const { orderView } = require('../../lib/model')
const app = getApp()
Page({
  data: { order: null, loading: false, saving: false, error: '' },

  onLoad(options) {
    if (!app.catalog || app.preview || !options.id) return app.shop()
    try { this.id = decodeURIComponent(options.id) } catch (_) { return app.orders() }
    this.setData({ company: app.catalog.company, customer: app.catalog.customer, address: app.catalog.address })
  },
  onShow() { if (this.id) this.refresh() },
  onPullDownRefresh() { this.refresh() },

  async refresh() {
    if (this.data.loading || this.data.saving) return
    this.setData({ loading: true, error: '', order: null })
    try {
      const orders = await app.listOrders()
      const order = orders.find(row => row.id === this.id)
      if (!order) throw new Error('未找到本订单，请返回我的订单查看')
      this.setData({ order })
    } catch (err) {
      this.setData({ error: err.message })
    } finally {
      this.setData({ loading: false })
      wx.stopPullDownRefresh()
    }
  },

  cancel() {
    if (this.data.saving || !this.data.order || this.data.order.status !== '待接单') return
    wx.showModal({
      title: '取消这笔订货？',
      content: '取消后如需取货，请重新订购。',
      confirmText: '取消订货', cancelText: '保留',
      success: res => { if (res.confirm) this.sendCancel() }
    })
  },

  async sendCancel() {
    if (this.data.saving || !this.data.order || this.data.order.status !== '待接单') return
    this.setData({ saving: true })
    if (!this.cancelId) this.cancelId = businessId()
    try {
      const result = await app.client.cancel(this.id, this.cancelId)
      if (result.id !== this.id) throw new Error('请刷新确认订单状态')
      this.setData({ order: orderView(result) })
      app.refreshNeeded = true
    } catch (err) {
      if (err.expired) return
      app.toast(err.uncertain ? '请刷新确认取消结果' : err.message)
      this.setData({ saving: false })
      await this.refresh()
    } finally {
      this.setData({ saving: false })
    }
  },

  async again() {
    if (this.data.saving || !this.data.order) return
    this.setData({ saving: true })
    try {
      if (!await app.loadCatalog()) return app.shop()
      app.replaceCart(this.data.order.items, () => app.shop())
    } catch (err) {
      app.toast(err.message)
    } finally {
      this.setData({ saving: false })
    }
  },
  orders() { app.orders() }
})
