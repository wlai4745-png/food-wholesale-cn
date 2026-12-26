const app = getApp()
Page({
  data: {
    preview: app.preview, ready: false, loading: false, error: '', filter: '全部',
    filters: ['全部', '待接单', '待提货', '已提货', '已取消'], rows: []
  },
  onShow() { this.refresh() },
  onPullDownRefresh() { this.refresh() },

  async refresh() {
    if (this.data.loading) return
    if (!app.catalog || app.preview) {
      this.setData({ ready: false, rows: [] })
      wx.stopPullDownRefresh()
      return
    }
    this.setData({ ready: true, loading: true, error: '' })
    try {
      const result = await app.listOrders()
      this.list = result.map(order => ({
        id: order.id, date: order.date, slot: order.slot, total: order.total, status: order.status,
        description: order.items.map(row => row.name + ' ×' + row.qty + row.uom).join('、')
      }))
      this.draw()
    } catch (err) {
      this.setData({ rows: [], error: err.message })
    } finally {
      this.setData({ loading: false })
      wx.stopPullDownRefresh()
    }
  },

  draw() {
    const active = this.data.filter
    this.setData({ rows: (this.list || []).filter(row => active === '全部' || row.status === active) })
  },
  filter(event) {
    this.setData({ filter: event.currentTarget.dataset.filter })
    this.draw()
  },
  open(event) { app.detail(event.currentTarget.dataset.id) },
  shop() { app.shop() }
})
