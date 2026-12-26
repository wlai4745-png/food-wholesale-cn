const { amountFor, setQuantity, summarize } = require('./model')

// 同一组操作用于选货和确认页，避免两处维护相互矛盾的数量。
module.exports = {
  editQuantity(event) {
    if (this.data.sending || this.data.loading) return
    const app = getApp()
    const { index, uom, delta } = event.currentTarget.dataset
    const product = app.catalog.products[index]
    if (!product || !product.stocked || !product.units.some(u => u.uom === uom)) return
    const old = amountFor(app.cart, product.code, uom)
    const value = delta ? old + Number(delta) : event.detail.value
    try {
      app.cart = setQuantity(app.cart, product.code, uom, value)
    } catch (err) {
      app.toast(err.message)
    }
    this.draw()
  },

  clearCart() {
    if (this.data.sending || this.data.loading) return
    wx.showModal({
      title: '清空购物车？', content: '已选的商品和数量将全部移除。', confirmText: '清空',
      success: res => {
        if (!res.confirm) return
        getApp().cart = []
        this.draw()
      }
    })
  },

  checkCart() {
    const app = getApp()
    const summary = summarize(app.catalog.products, app.cart)
    if (summary.dropped.length) {
      app.cart = summary.items
      wx.showModal({
        title: '购物车有变化',
        content: '以下商品已缺货或当前单位不可用，已移出购物车。\n' + summary.dropped.join('、'),
        showCancel: false
      })
    }
    return summary
  }
}
