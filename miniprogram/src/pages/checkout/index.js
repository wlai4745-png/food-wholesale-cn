const cart = require('../../lib/cart')
const { pickupDays } = require('../../lib/model')
const app = getApp()

Page({
  ...cart,
  data: {
    preview: app.preview, loading: true, sending: false, error: '', rows: [], date: '', slot: '',
    days: [], slots: [], total: '0.00', count: 0
  },

  onLoad() {
    if (!app.catalog) return app.shop()
    this.refresh()
  },

  onShow() {
    if (app.catalog) this.updateDates()
  },

  async refresh() {
    this.setData({ loading: true, error: '' })
    try {
      if (!await app.loadCatalog()) return app.shop()
      this.draw()
    } catch (err) {
      this.setData({ error: err.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  draw() {
    const summary = this.checkCart()
    this.setData({
      customer: app.catalog.customer, company: app.catalog.company, address: app.catalog.address,
      rows: summary.rows, count: summary.count, total: summary.total
    })
  },

  updateDates() {
    const days = pickupDays(Date.now())
    const selected = days.find(d => d.date === this.data.date) || days[0]
    const expired = this.data.date !== selected.date || selected.slots.indexOf(this.data.slot) < 0
    this.setData({
      days, date: selected.date, label: selected.label, dayIndex: days.indexOf(selected),
      slots: selected.slots, slot: expired ? '' : this.data.slot
    })
    return !expired
  },

  chooseDate(event) {
    const dayIndex = Number(event.detail.value)
    const day = this.data.days[dayIndex]
    this.setData({ dayIndex, date: day.date, label: day.label, slots: day.slots, slot: '' })
  },
  chooseSlot(event) {
    if (!this.data.sending) this.setData({ slot: event.currentTarget.dataset.slot })
  },
  shop() { app.shop() },

  submit() {
    if (app.preview || this.data.sending || !this.data.count || this.data.loading || this.data.error) return
    if (!this.updateDates()) return app.toast('请重新选择自提时段')
    this.setData({ sending: true })
    wx.showModal({
      title: '确认提交订货？',
      content: this.data.date + ' ' + this.data.slot + '到店自提，线下结算 ¥' + this.data.total +
        '。请等待门店接单后再到店。',
      confirmText: '确认订货',
      success: res => {
        if (res.confirm) this.send()
        else this.setData({ sending: false })
      },
      fail: () => this.setData({ sending: false })
    })
  },

  async send() {
    try {
      if (!this.updateDates()) return app.toast('时段已过，请重新选择')
      const id = await app.placeOrder({ date: this.data.date, slot: this.data.slot })
      wx.redirectTo({
        url: '/pages/detail/index?id=' + encodeURIComponent(id), fail: () => app.orders()
      })
    } catch (err) {
      if (err.expired) return
      if (err.uncertain) {
        wx.showModal({
          title: '提交结果待核实',
          content: '请先查看我的订单。如未找到，可用原商品与原时段重试，避免重复订货。',
          confirmText: '查看订单', cancelText: '留在此页',
          success: res => { if (res.confirm) app.orders() }
        })
      } else {
        wx.showModal({ title: '未能提交', content: err.message, showCancel: false })
        await this.refresh()
      }
    } finally {
      this.setData({ sending: false })
    }
  }
})
