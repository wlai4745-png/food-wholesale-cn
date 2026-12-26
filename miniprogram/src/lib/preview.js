// 仅供开发工具在未接入商户站点时浏览界面。这里不构造订单、会话或提货码。
module.exports = {
  company: '食贸批发体验店',
  customer_name: '游客预览',
  store_address: '示例门店 · 仅供预览',
  items: [
    ['SM-NN', '原味牛奶', '盒', 24, 84, 4, 'ywnn', true],
    ['SM-HT', '海苔脆片', '袋', 20, 60, 3.5, 'htcp', true],
    ['SM-BG', '燕麦饼干', '盒', 12, 108, 10, 'ymbg', false],
    ['SM-MB', '全麦面包', '袋', 16, 64, 4.5, 'qmmb', false],
    ['SM-YM', '原味燕麦片', '袋', 12, 96, null, 'ywymp', false]
  ].map((row, i) => ({
    item_code: row[0], item_name: row[1], stock_uom: row[2], case_size: row[3],
    case_uom: '箱', case_price: row[4], unit_price: row[5], alias: row[6],
    frequent: row[7], in_stock: i !== 3,
    description: '此处展示对应包装的食品标签。当前为预览商品，不能订购。'
  })),
  last_items: [
    { item_code: 'SM-NN', uom: '箱', qty: 1 },
    { item_code: 'SM-NN', uom: '盒', qty: 3 },
    { item_code: 'SM-HT', uom: '袋', qty: 2 }
  ]
}
