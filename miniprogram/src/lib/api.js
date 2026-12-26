function errorFromFrappe(response) {
  const data = response.data || {}
  let text = ''
  try {
    const notices = typeof data._server_messages === 'string'
      ? JSON.parse(data._server_messages) : data._server_messages
    if (Array.isArray(notices)) {
      const parsed = notices.map(function (notice) {
        if (typeof notice !== 'string') return notice
        try { return JSON.parse(notice) } catch (_) { return { message: notice } }
      })
      text = parsed.map(x => String(x && x.message || '')).filter(Boolean).join('\n')
    }
  } catch (_) { /* 不向客户显示服务端堆栈、HTML 或代理错误。 */ }
  const status = Number(response.statusCode)
  const expired = [401, 403].indexOf(status) >= 0 ||
    /AuthenticationError|PermissionError/.test(data.exc_type || '') ||
    /会话.*(失效|过期|无效)|重新登录/.test(text)
  const err = new Error(text.replace(/<[^>]*>/g, '').slice(0, 240) ||
    (expired ? '登录已过期，请重新登录' : '门店服务暂不可用，请稍后重试'))
  err.expired = expired
  err.uncertain = !status || status >= 500 || status === 200
  return err
}

function createClient(wxApi, config, invalidate) {
  let token = ''
  const origin = config.origin.replace(/\/+$/, '')

  function request(method, payload) {
    return new Promise((resolve, reject) => {
      if (config.preview || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin)) {
        reject(new Error('尚未配置正式订货服务'))
        return
      }
      const isLogin = method === 'login'
      const previous = token
      if (!isLogin && !previous) return reject(new Error('请先登录'))
      const header = { 'content-type': 'application/json' }
      if (!isLogin) header['X-Food-Session'] = previous
      wxApi.request({
        url: origin + '/api/method/food_wholesale_cn.mini.' + method,
        method: 'POST', header, data: { payload: JSON.stringify(payload || {}) },
        success(res) {
          if (!isLogin && token !== previous) return reject(new Error('登录状态已更新'))
          if (res.statusCode === 200 && res.data && res.data.message && !res.data.exc_type) {
            resolve(res.data.message)
            return
          }
          const err = errorFromFrappe(res)
          if (!isLogin && err.expired) {
            token = ''
            invalidate()
          }
          reject(err)
        },
        fail() {
          const err = new Error('网络连接失败，请检查网络后重试')
          err.uncertain = true
          reject(err)
        }
      })
    })
  }

  async function login(invite) {
    if (config.preview) throw new Error('游客预览不登录')
    const code = await new Promise((resolve, reject) => wxApi.login({
      success(res) {
        if (res.code) resolve(res.code)
        else reject(new Error('微信登录暂不可用，请重试'))
      },
      fail() { reject(new Error('微信登录失败，请稍后重试')) }
    }))
    const result = await request('login', { code, invite_code: (invite || '').trim() })
    if (result.needs_invite) return false
    if (typeof result.token !== 'string' || !result.token) throw new Error('登录失败，请联系门店')
    token = result.token
    return true
  }

  return {
    login, ready: () => !!token,
    catalog: () => request('catalog'),
    orders: () => request('orders'),
    submit: data => request('submit', data),
    cancel: (id, requestId) => request('cancel', { id, request_id: requestId })
  }
}

// 仅作业务幂等标识，不用于登录或认证。相同操作的超时重试复用原标识。
function businessId() {
  return 'wx-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12)
}

module.exports = { createClient, businessId, errorFromFrappe }
