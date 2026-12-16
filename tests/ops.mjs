import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { api } from '../web/shared/api.js'

const admin = { id: 'admin-1', email: 'operator@example.org', role: 'admin' }
const member = { id: 'user-1', email: 'member@example.org', role: 'user' }
const plan = { id: 'plus', name: '畅享', gb: 200, priceFen: 4900, version: 3, active: true }
const order = {
  id: 'order-1', userId: member.id, email: member.email, kind: 'change', status: 'pending',
  createdAt: 1735660800, updatedAt: 1735660800, plan, note: ''
}
const failure = (status, message) => Object.assign(new Error(message), { status })

// Exercise the real DOM and injected API boundary. The only substitute is the remote server.
async function open(t, routes = {}) {
  const entry = new URL('../web/ops/index.html', import.meta.url)
  const dom = new JSDOM(existsSync(entry) ? readFileSync(entry, 'utf8') : '', { url: 'https://example.org/ops/' })
  const doc = dom.window.document
  t.after(() => dom.window.close())
  const root = doc.querySelector('#ops')
  assert.ok(root && doc.querySelector('script[type=module][src]'), '运营端应加载独立模块')
  const { mountOps } = await import('../web/ops/ops.js')
  const calls = []
  const server = { '/session?portal=ops': { user: admin }, '/admin/orders': { orders: [] }, ...routes }
  await mountOps(root, async (path, body) => {
    calls.push([path, structuredClone(body)])
    const answer = server[path]
    if (!answer) throw new Error('未预期请求 ' + path)
    if (answer instanceof Error) throw answer
    return structuredClone(typeof answer === 'function' ? await answer(body) : answer)
  })
  const find = selector => {
    const node = root.querySelector(selector)
    assert.ok(node, '未找到 ' + selector + '，页面为 ' + root.textContent.trim().slice(0, 350))
    return node
  }
  const click = async selector => { find(selector).click(); await settle() }
  const input = (name, value) => {
    const field = find('[name="' + name + '"]')
    field.value = value
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  }
  return {
    root, calls, server, find, click, input, doc,
    action: name => click('[data-act="' + name + '"]'),
    visit: view => click('[data-view="' + view + '"]'),
    text: () => root.textContent.replace(/\s+/g, ' ').trim(),
    writes: () => calls.filter(([, body]) => body !== undefined)
  }
}

test('运营 · 普通账号不能读取后台数据，可退出后重新登录', async t => {
  const ui = await open(t, { '/session?portal=ops': { user: member }, '/logout': { ok: true } })
  assert.match(ui.text(), /无运营权限/)
  assert.equal(ui.root.querySelector('nav'), null)
  assert.deepEqual(ui.calls, [['/session?portal=ops', undefined]])
  await ui.action('logout')
  assert.equal(ui.find('[name=password]').type, 'password')
  assert.deepEqual(ui.writes(), [['/logout', {}]])
})

test('运营 · 仅密码模式只提交邮箱和密码，失败可重试，退出仍无需动态码', async t => {
  const ui = await open(t, {
    '/session?portal=ops': {user: null, adminLogin: 'password'},
    '/login': failure(401, '邮箱或密码不正确'),
    '/logout': {ok: true}
  })
  assert.doesNotMatch(ui.text(), /验证器|动态码|验证码|扫码/)
  assert.equal(ui.root.querySelector('input[name=otp]'), null)
  assert.equal(ui.find('[name=email]').autocomplete, 'username')
  assert.equal(ui.find('[name=password]').autocomplete, 'current-password')
  ui.input('email', admin.email)
  ui.input('password', 'sample-pass!')
  await ui.click('[type=submit]')
  assert.equal(ui.find('[name=password]').value, '')
  assert.equal(ui.find('[name=email]').value, admin.email)
  assert.match(ui.text(), /邮箱或密码不正确/)
  ui.server['/login'] = {user: admin}
  ui.input('password', 'different-pass!')
  await ui.click('[type=submit]')
  assert.deepEqual(ui.writes().at(-1), ['/login', {email: admin.email, password: 'different-pass!'}])
  assert.equal(ui.find('h1').textContent, '申请审核')
  await ui.action('logout')
  assert.equal(ui.root.querySelectorAll('#login input').length, 2)
  assert.equal(ui.root.querySelector('[name=otp]'), null)
  assert.equal(ui.doc.defaultView.localStorage.length + ui.doc.defaultView.sessionStorage.length, 0)
})

test('运营 · 会话过期后遵照最新登录方式，缺失或未知策略仍要求动态码', async t => {
  const ui = await open(t, {'/session?portal=ops': {user: admin, adminLogin: 'totp'}})
  ui.server['/session?portal=ops'] = {user: null, adminLogin: 'password'}
  ui.doc.defaultView.dispatchEvent(new ui.doc.defaultView.Event('qy-session-change'))
  await settle()
  assert.equal(ui.root.querySelectorAll('#login input').length, 2)
  ui.server['/session?portal=ops'] = {user: null, adminLogin: 'invalid'}
  ui.doc.defaultView.dispatchEvent(new ui.doc.defaultView.Event('qy-session-change'))
  await settle()
  assert.equal(ui.find('[name=otp]').required, true)
})

test('运营 · 密码和动态码一起提交，登录失败不保留密码或验证码', async t => {
  const ui = await open(t, { '/session?portal=ops': { user: null }, '/login': failure(401, '登录信息有误') })
  assert.equal(ui.find('[name=otp]').autocomplete, 'one-time-code')
  ui.input('email', admin.email)
  ui.input('password', 'sample-pass!')
  ui.input('otp', '12345')
  await ui.click('[type=submit]')
  assert.equal(ui.writes().length, 0)
  ui.input('otp', '012345')
  await ui.click('[type=submit]')
  assert.match(ui.text(), /登录信息有误/)
  assert.equal(ui.find('[name=password]').value, '')
  assert.equal(ui.find('[name=otp]').value, '')
  assert.equal(ui.find('[name=email]').value, admin.email)
  ui.server['/login'] = { user: admin }
  ui.input('password', 'different-pass!')
  ui.input('otp', '012346')
  await ui.click('[type=submit]')
  assert.deepEqual(ui.writes().at(-1), ['/login', { email: admin.email, password: 'different-pass!', otp: '012346' }])
  assert.equal(ui.find('h1').textContent, '申请审核')
  assert.match(ui.text(), /暂无申请/)
  assert.equal(ui.doc.defaultView.localStorage.length + ui.doc.defaultView.sessionStorage.length, 0)
})

test('运营 · 无法检查会话时提供重试，不显示推测的空列表', async t => {
  const ui = await open(t, { '/session?portal=ops': failure(503, '暂时不可用') })
  assert.match(ui.text(), /暂时不可用/)
  assert.doesNotMatch(ui.text(), /暂无申请/)
  ui.server['/session?portal=ops'] = { user: admin }
  await ui.action('retry')
  assert.match(ui.text(), /暂无申请/)
})

test('运营 · 手机抽屉可用 Esc 关闭并恢复焦点，桌面侧栏可收起', async t => {
  const ui = await open(t)
  await ui.action('menu')
  assert.equal(ui.find('[data-act=menu]').getAttribute('aria-expanded'), 'true')
  assert.ok(ui.find('aside').contains(ui.doc.activeElement))
  ui.doc.dispatchEvent(new ui.doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(ui.doc.activeElement, ui.find('[data-act=menu]'))
  assert.equal(ui.find('[data-act=menu]').getAttribute('aria-expanded'), 'false')
  await ui.action('compact')
  assert.equal(ui.find('[data-act=compact]').getAttribute('aria-expanded'), 'false')
})

test('运营 · 审核前展示申请快照，需二次确认，审核通过只进入待交付', async t => {
  const ui = await open(t, {
    '/admin/orders': { orders: [order] },
    '/admin/orders/order-1/review': { order: { ...order, status: 'approved', note: '审核完成' } }
  })
  await ui.action('expand')
  assert.match(ui.text(), /换档/)
  assert.match(ui.text(), /200 GB/)
  assert.match(ui.text(), /¥49/)
  ui.input('note', ' 审核完成 ')
  await ui.action('approve')
  assert.match(ui.text(), /确认通过/)
  assert.equal(ui.writes().length, 0)
  await ui.action('back')
  assert.equal(ui.find('[name=note]').value.trim(), '审核完成')
  await ui.action('approve')
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/orders/order-1/review', { decision: 'approve', note: '审核完成' }]])
  assert.match(ui.text(), /待交付/)
  assert.match(ui.text(), /运维/)
  assert.equal(ui.root.querySelector('[data-act=approve], [name=url], [name=clashUrl]'), null)
})

test('运营 · 单档调价和下架显示旧值与新值，确认前不写入，回退使用新版本', async t => {
  const ui = await open(t, {
    '/admin/plans': { plans: [plan] },
    '/admin/plans/plus': body => ({ plan: { ...plan, ...body, version: body.version + 1 } })
  })
  await ui.visit('plans')
  await ui.action('edit')
  ui.input('price', '51.035')
  await ui.click('[type=submit]')
  assert.match(ui.text(), /两位小数/)
  ui.input('price', '５１．０３')
  ui.input('gb', '250')
  await ui.click('[name=active]')
  await ui.click('[type=submit]')
  const changes = ui.find('[data-changes]').textContent
  assert.match(changes, /¥49.*¥51\.03/s)
  assert.match(changes, /200 GB.*250 GB/s)
  assert.match(changes, /在售.*下架/s)
  assert.equal(ui.writes().length, 0)
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/plans/plus', { name: '畅享', gb: 250, priceFen: 5103, active: false, version: 3 }]])
  await ui.action('undo')
  assert.match(ui.find('[data-changes]').textContent, /¥51\.03.*¥49/s)
  assert.equal(ui.writes().length, 1)
  await ui.action('confirm')
  assert.deepEqual(ui.writes().at(-1), ['/admin/plans/plus', { name: '畅享', gb: 200, priceFen: 4900, active: true, version: 4 }])
})

test('运营 · 套餐冲突清除旧预览，重新加载服务端价格', async t => {
  const ui = await open(t, {
    '/admin/plans': { plans: [plan] },
    '/admin/plans/plus': failure(409, '套餐已被其他人更新')
  })
  await ui.visit('plans')
  await ui.action('edit')
  ui.input('price', '53.20')
  await ui.click('[type=submit]')
  await ui.action('confirm')
  assert.equal(ui.root.querySelector('[data-act=confirm]'), null)
  assert.match(ui.text(), /套餐已被其他人更新/)
  ui.server['/admin/plans'] = { plans: [{ ...plan, priceFen: 5888, version: 5 }] }
  await ui.click('#panel [data-act=retry]')
  assert.match(ui.text(), /¥58\.88/)
  assert.equal(ui.root.querySelector('[data-act=undo]'), null)
  assert.equal(ui.writes().length, 1)
})

test('运营 · 退回提交中阻止双击，会话过期后移除私密数据', async t => {
  const flight = Promise.withResolvers()
  const ui = await open(t, {
    '/admin/orders': { orders: [order] },
    '/admin/orders/order-1/review': () => flight.promise
  })
  await ui.action('expand')
  ui.input('note', '请核对订阅档位')
  await ui.action('reject')
  await ui.action('confirm')
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/orders/order-1/review', { decision: 'reject', note: '请核对订阅档位' }]])
  flight.reject(failure(401, '凭据失效'))
  await settle()
  assert.doesNotMatch(ui.text(), /member@example.org|请核对订阅档位/)
  assert.match(ui.text(), /重新登录/)
  assert.ok(ui.find('[name=otp]'))
})

test('运营 · 服务端拒绝访问后不保留运营界面', async t => {
  const ui = await open(t, { '/admin/orders': failure(403, '权限不足') })
  assert.match(ui.text(), /无运营权限/)
  assert.equal(ui.root.querySelector('aside'), null)
})

test('运营 · 套餐请求晚于退出返回，不能恢复运营界面', async t => {
  const flight = Promise.withResolvers()
  const ui = await open(t, { '/admin/plans': () => flight.promise, '/logout': { ok: true } })
  await ui.visit('plans')
  await ui.action('logout')
  flight.resolve({ plans: [plan] })
  await settle()
  assert.equal(ui.root.querySelector('aside'), null)
  assert.doesNotMatch(ui.text(), /畅享/)
  assert.ok(ui.find('[name=otp]'))
})

test('运营 · 无法确认审核结果时先重新读取，不重复发送旧申请', async t => {
  const ui = await open(t, {
    '/admin/orders': { orders: [order] },
    '/admin/orders/order-1/review': failure(0, '连接中断，请先刷新查看提交结果')
  })
  await ui.action('expand')
  await ui.action('approve')
  await ui.action('confirm')
  assert.match(ui.text(), /连接中断/)
  assert.equal(ui.root.querySelector('[data-act=confirm]'), null)
  ui.server['/admin/orders'] = { orders: [{ ...order, status: 'approved' }] }
  await ui.click('#panel [data-act=retry]')
  assert.match(ui.text(), /待交付/)
  assert.equal(ui.writes().length, 1)
})

const ticket = {
  id: 'ticket-1', email: member.email, subject: '如何连接？', status: 'open',
  createdAt: 1735660800, updatedAt: 1735660800,
  messages: [{ body: '<img src=x> 连接失败', by: 'user', createdAt: 1735660800 }]
}

test('运营 · 工单按文本显示，回复失败保留草稿，确认关闭后只读', async t => {
  const answered = {
    ...ticket, status: 'answered', updatedAt: 1735660801,
    messages: [...ticket.messages, { body: '请描述错误提示', by: 'admin', createdAt: 1735660801 }]
  }
  const ui = await open(t, {
    '/admin/tickets': { tickets: [ticket] },
    '/admin/tickets/ticket-1/reply': failure(429, '请稍后再试'),
    '/admin/tickets/ticket-1/close': { ticket: { ...answered, status: 'closed' } }
  })
  await ui.visit('tickets')
  await ui.action('expand')
  assert.match(ui.text(), /<img src=x> 连接失败/)
  assert.equal(ui.root.querySelector('img[src=x]'), null)
  ui.input('body', '好')
  await ui.click('[type=submit]')
  assert.equal(ui.writes().length, 0)
  ui.input('body', '请描述错误提示')
  await ui.click('[type=submit]')
  assert.match(ui.text(), /请稍后再试/)
  assert.equal(ui.find('[name=body]').value, '请描述错误提示')
  ui.server['/admin/tickets/ticket-1/reply'] = { ticket: answered }
  await ui.click('[type=submit]')
  assert.deepEqual(ui.writes().at(-1), ['/admin/tickets/ticket-1/reply', { body: '请描述错误提示' }])
  assert.match(ui.find('article').textContent, /已回复/)
  assert.match(ui.text(), /请描述错误提示/)
  await ui.action('close')
  assert.equal(ui.writes().length, 2)
  await ui.action('confirm')
  assert.deepEqual(ui.writes().at(-1), ['/admin/tickets/ticket-1/close', {}])
  assert.match(ui.find('article').textContent, /已关闭/)
  assert.equal(ui.root.querySelector('[name=body], [data-act=close]'), null)
})

const info = {
  version: 9, notice: '',
  lines: [
    { id: 'direct', name: '直连线路', status: 'unknown', detail: '', checkedAt: 0 },
    { id: 'alternate', name: '备用线路', status: 'ok', detail: '网页测试通过', checkedAt: 1735660800 }
  ],
  apps: [
    { id: 'chatgpt', name: 'ChatGPT', status: 'routed', detail: '仅核验分流', checkedAt: 1735660800 },
    { id: 'claude', name: 'Claude', status: 'unknown', detail: '', checkedAt: 0 }
  ]
}

test('运营 · 状态需说明核验范围，公告与状态确认后按版本发布，保留未更改记录的时间', async t => {
  const ui = await open(t, { '/admin/info': () => info })
  await ui.visit('info')
  assert.match(ui.text(), /已过期/)
  ui.input('notice', '维护 <a href="/hidden">通知</a>')
  ui.input('lines-0-status', 'maintenance')
  await ui.click('[type=submit]')
  assert.match(ui.text(), /直连线路.*说明/)
  assert.equal(ui.writes().length, 0)
  ui.input('lines-0-detail', '今晚 22 时维护')
  await ui.click('[name=apps-0-recheck]')
  await ui.click('[type=submit]')
  assert.match(ui.find('[data-changes]').textContent, /今晚 22 时维护/)
  assert.match(ui.find('[data-changes]').textContent, /ChatGPT.*复测/s)
  assert.equal(ui.root.querySelector('a[href="/hidden"]'), null)
  assert.equal(ui.writes().length, 0)
  await ui.action('back')
  assert.equal(ui.find('[name=lines-0-detail]').value, '今晚 22 时维护')
  assert.equal(ui.find('[name=apps-0-recheck]').checked, true)
  await ui.click('[type=submit]')
  ui.server['/admin/info'] = body => ({ ...body, version: 10,
    apps: [{ ...body.apps[0], checkedAt: Math.floor(Date.now() / 1000) }, info.apps[1]] })
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/info', {
    version: 9, notice: '维护 <a href="/hidden">通知</a>',
    lines: [{ ...info.lines[0], status: 'maintenance', detail: '今晚 22 时维护' }, info.lines[1]],
    apps: [{ ...info.apps[0], checkedAt: -1 }, info.apps[1]]
  }]])
  assert.match(ui.text(), /已发布/)
  assert.equal(ui.find('[name=apps-0-recheck]').checked, false)
})

test('运营 · 审计动作可读，未知动作转义并保留，时间按北京显示', async t => {
  const ui = await open(t, { '/admin/audit': { events: [
    { at: 1735660800, actor: admin.id, action: 'plan.update', target: 'plus' },
    { at: 1735660800, actor: 'cli', action: '<img src=x>', target: '<input name="injected">' }
  ] } })
  await ui.visit('audit')
  assert.match(ui.text(), /调整套餐/)
  assert.match(ui.text(), /2025-01-01 00:00/)
  assert.match(ui.text(), /<img src=x>/)
  assert.equal(ui.root.querySelector('img[src=x], [name=injected]'), null)
  assert.equal(ui.writes().length, 0)
})

test('运营 · 队列可按申请状态筛选并按订单号搜索，重置后恢复记录', async t => {
  const ui = await open(t, { '/admin/orders': { orders: [order, { ...order, id: 'abc2', status: 'delivered' }] } })
  const visible = () => ui.root.querySelectorAll('article:not([hidden])')
  assert.equal(visible().length, 2)
  ui.input('filter', 'pending')
  assert.equal(visible().length, 1)
  assert.match(visible()[0].textContent, /待审核/)
  ui.input('search', 'ABC2')
  assert.equal(visible().length, 0)
  assert.match(ui.text(), /没有匹配/)
  await ui.action('clear')
  assert.equal(visible().length, 2)
  ui.input('search', 'abc2')
  assert.match(visible()[0].textContent, /已交付/)
})

test('运营 · 从其他标签页返回时重新检查身份，账号已切换则清除私密内容', async t => {
  const ui = await open(t, { '/admin/orders': { orders: [order] } })
  await ui.action('expand')
  assert.match(ui.text(), /member@example.org/)
  ui.server['/session?portal=ops'] = { user: member }
  Object.defineProperty(ui.doc, 'visibilityState', { value: 'visible' })
  ui.doc.dispatchEvent(new ui.doc.defaultView.Event('visibilitychange'))
  await settle()
  assert.match(ui.text(), /无运营权限/)
  assert.doesNotMatch(ui.text(), /member@example.org/)
  assert.equal(ui.root.querySelector('[name=note]'), null)
})

test('运营 · 已达服务端消息上限的工单只允许关闭，不再出现回复操作', async t => {
  const ui = await open(t, { '/admin/tickets': { tickets: [{
    ...ticket, messages: Array.from({ length: 60 }, (_, i) => ({ by: i % 2 ? 'admin' : 'user', createdAt: 1735660800 + i, body: '消息 ' + i }))
  }] } })
  await ui.visit('tickets')
  await ui.action('expand')
  assert.equal(ui.root.querySelector('[name=body]'), null)
  assert.match(ui.text(), /回复上限/)
  await ui.action('close')
  await ui.action('back')
  assert.ok(ui.find('[data-act=close]'))
  assert.equal(ui.writes().length, 0)
})

test('运营 · 人工交付仅复制待交付订单号，不包含用户资料，也不修改订单', async t => {
  const ui = await open(t, { '/admin/orders': { orders: [{ ...order, status: 'approved' }] } })
  let copied
  const clipboard = { writeText: async value => { copied = value } }
  Object.defineProperty(ui.doc.defaultView.navigator, 'clipboard', { value: clipboard })
  await ui.action('expand')
  await ui.action('copy-order')
  assert.equal(copied, 'order-1')
  assert.match(ui.text(), /已复制订单号/)
  clipboard.writeText = async () => { throw Error('unavailable') }
  await ui.action('copy-order')
  assert.match(ui.text(), /手动复制/)
  assert.equal(ui.writes().length, 0)
})

test('运营 · 工单草稿仅在当前会话按工单保留，刷新列表不丢失，提交已被服务端记录则清除', async t => {
  const ui = await open(t, { '/admin/tickets': { tickets: [ticket, { ...ticket, id: 'ticket-2' }] } })
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '请提供客户端的版本号')
  await ui.click('[data-index="1"]')
  assert.equal(ui.find('[name=body]').value, '')
  await ui.click('header [data-act=retry]')
  await ui.action('expand')
  assert.equal(ui.find('[name=body]').value, '请提供客户端的版本号')
  ui.server['/admin/tickets'] = { tickets: [{ ...ticket, status: 'answered', updatedAt: 1735660810,
    messages: [...ticket.messages, { by: 'admin', body: '请提供客户端的版本号', createdAt: 1735660810 }] }] }
  await ui.click('header [data-act=retry]')
  await ui.action('expand')
  assert.equal(ui.find('[name=body]').value, '')
  assert.equal(ui.writes().length, 0)
  assert.equal(ui.doc.defaultView.localStorage.length + ui.doc.defaultView.sessionStorage.length, 0)
})

test('运营 · 提交中切回页面仍立即核验身份，旧会话的提交回包不能恢复私密数据', async t => {
  const pending = Promise.withResolvers()
  const ui = await open(t, {
    '/admin/tickets': { tickets: [ticket] },
    '/admin/tickets/ticket-1/reply': () => pending.promise
  })
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '旧会话的答复')
  await ui.click('[type=submit]')
  ui.server['/session?portal=ops'] = { user: member }
  Object.defineProperty(ui.doc, 'visibilityState', { value: 'visible' })
  ui.doc.dispatchEvent(new ui.doc.defaultView.Event('visibilitychange'))
  await settle()
  assert.match(ui.text(), /无运营权限/)
  pending.resolve({ ticket: { ...ticket, status: 'answered' } })
  await settle()
  assert.equal(ui.root.querySelector('aside'), null)
  assert.doesNotMatch(ui.text(), /operator@example.org|连接失败|旧会话的答复/)
})

test('运营 · 切回时提交未完成，提交结束后再次排除身份已切换', async t => {
  const pending = Promise.withResolvers()
  const ui = await open(t, {
    '/admin/orders': { orders: [order] },
    '/admin/orders/order-1/review': () => pending.promise
  })
  await ui.action('expand')
  await ui.action('approve')
  await ui.action('confirm')
  Object.defineProperty(ui.doc, 'visibilityState', { value: 'visible' })
  ui.doc.dispatchEvent(new ui.doc.defaultView.Event('visibilitychange'))
  await settle()
  ui.server['/session?portal=ops'] = { user: null }
  pending.resolve({ order: { ...order, status: 'approved' } })
  await settle()
  assert.ok(ui.find('[name=otp]'))
  assert.doesNotMatch(ui.text(), /member@example.org|order-1/)
})

test('运营 · 200 的响应正文中断后必须重查工单，已送达的回复不能重提', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"ticket":', { status: 200 }))
  const ui = await open(t, {
    '/admin/tickets': { tickets: [ticket] },
    '/admin/tickets/ticket-1/reply': body => api('/admin/tickets/ticket-1/reply', body)
  })
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '已核验此问题')
  await ui.click('[type=submit]')
  assert.equal(ui.root.querySelector('[name=body]'), null)
  assert.match(ui.text(), /核对提交结果/)
  ui.server['/admin/tickets'] = { tickets: [{ ...ticket, status: 'answered',
    messages: [...ticket.messages, { by: 'admin', body: '已核验此问题', createdAt: 1735660810 }] }] }
  await ui.click('#panel [data-act=retry]')
  await ui.action('expand')
  assert.equal(ui.find('[name=body]').value, '')
  assert.equal(ui.writes().length, 1)
})

test('运营 · 登录 2xx 正文异常时先核对会话，不要求再次使用动态码', async t => {
  const ui = await open(t, {
    '/session?portal=ops': { user: null },
    '/login': Object.assign(failure(204, '响应不完整'), { code: 'invalid_response' })
  })
  ui.input('email', admin.email)
  ui.input('password', 'sample-pass!')
  ui.input('otp', '012345')
  await ui.click('[type=submit]')
  assert.equal(ui.root.querySelector('[name=password]'), null)
  ui.server['/session?portal=ops'] = { user: admin }
  await ui.action('retry')
  assert.equal(ui.find('h1').textContent, '申请审核')
  assert.equal(ui.writes().length, 1)
})

test('运营 · 单独修正过期说明不会被当作复测，预览明确保留原核验时间', async t => {
  const ui = await open(t, { '/admin/info': body => body ? { ...body, version: 10 } : info })
  await ui.visit('info')
  ui.input('apps-0-detail', '补充旧记录中的核验范围')
  await ui.click('[type=submit]')
  assert.match(ui.find('[data-changes]').textContent, /保留原核验时间/)
  assert.match(ui.find('[data-changes]').textContent, /待核验/)
  await ui.action('confirm')
  assert.equal(ui.writes()[0][1].apps[0].checkedAt, 1735660800)
  assert.match(ui.find('[name=apps-0-detail]').closest('.service').textContent, /已过期/)
})

test('运营 · 订单按已加载条数显示，追加早期记录时保留筛选和备注，支持审核旧订单', async t => {
  const older = { ...order, id: 'second', email: 'second@example.org', createdAt: 1720000000 }
  const ui = await open(t, {
    '/admin/orders': { orders: [order], nextCursor: 'a+b/c=1' },
    '/admin/orders?before=a%2Bb%2Fc%3D1': { orders: [older], nextCursor: '' },
    '/admin/orders/second/review': { order: { ...older, status: 'rejected' } }
  })
  assert.match(ui.text(), /已加载 1 条/)
  assert.match(ui.text(), /筛选.*已加载/)
  await ui.action('expand')
  ui.input('note', '留在第一笔的说明')
  ui.input('search', 'second')
  await ui.action('more')
  assert.equal(ui.find('[name=note]').value, '留在第一笔的说明')
  assert.equal(ui.find('[name=search]').value, 'second')
  assert.match(ui.text(), /已加载 2 条/)
  assert.equal(ui.root.querySelectorAll('article:not([hidden])').length, 1)
  assert.equal(ui.root.querySelector('[data-act=more]'), null)
  await ui.click('article:not([hidden]) [data-act=expand]')
  await ui.action('reject')
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/orders/second/review', { decision: 'reject', note: '' }]])
})

test('运营 · 工单翻页保留草稿，旧工单回执缺少新增回复时需读回核对', async t => {
  const older = { ...ticket, id: 'ticket-2', subject: '上周的问题' }
  const flight = Promise.withResolvers()
  const ui = await open(t, {
    '/admin/tickets': { tickets: [ticket], nextCursor: 'a b' },
    '/admin/tickets?before=a%20b': () => flight.promise,
    '/admin/tickets?before=next': { tickets: [{ ...ticket, id: 'ticket-3' }] },
    '/admin/tickets/ticket-2/reply': { ticket: { ...older, status: 'answered' } }
  })
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '当前回复草稿')
  await ui.action('more')
  await ui.action('more')
  assert.equal(ui.calls.filter(([url]) => url.endsWith('a%20b')).length, 1)
  flight.resolve({ tickets: [ticket, older], nextCursor: 'next' })
  await settle()
  assert.equal(ui.find('[name=body]').value, '当前回复草稿')
  assert.equal(ui.root.querySelectorAll('article').length, 2)
  await ui.action('more')
  assert.equal(ui.root.querySelectorAll('article').length, 3)
  assert.equal(ui.root.querySelector('[data-act=more]'), null)
  await ui.click('[data-index="1"]')
  assert.equal(ui.find('[name=body]').value, '')
  ui.input('body', '早期答复')
  await ui.click('[type=submit]')
  assert.deepEqual(ui.writes(), [['/admin/tickets/ticket-2/reply', { body: '早期答复' }]])
  assert.match(ui.text(), /核对提交结果/)
  assert.doesNotMatch(ui.text(), /已发送回复/)
  assert.equal(ui.root.querySelector('[name=body]'), null)
  ui.server['/admin/tickets'] = { tickets: [older] }
  await ui.click('#panel [data-act=retry]')
  await ui.action('expand')
  assert.equal(ui.find('[name=body]').value, '早期答复')
  ui.server['/admin/tickets/ticket-2/reply'] = { ticket: { ...older, status: 'answered', updatedAt: 1735660805,
    messages: [...older.messages, { by: 'admin', body: '早期答复', createdAt: 1735660805 }] } }
  await ui.click('[type=submit]')
  assert.match(ui.text(), /已发送回复/)
  assert.equal(ui.find('.thread li:last-child p').textContent, '早期答复')
  assert.equal(ui.find('[name=body]').value, '')
})

const priorReply = { by: 'admin', body: '请核对版本', createdAt: 1735660810 }
for (const [reason, appended] of [
  ['仅返回之前的相同回复', []],
  ['新增同文消息来自用户', [{ by: 'user', body: '请核对版本', createdAt: 1735660811 }]],
  ['运营回复正文不同', [{ by: 'admin', body: '核对客户端名称', createdAt: 1735660811 }]],
  ['匹配消息并非末条', [{ ...priorReply, createdAt: 1735660811 }, { by: 'admin', body: '其他回复', createdAt: 1735660812 }]]
]) {
  test('运营 · ' + reason + '不能证明本次工单回复已发送', async t => {
    const before = { ...ticket, status: 'answered', updatedAt: 1735660810, messages: [...ticket.messages, priorReply] }
    const ui = await open(t, {
      '/admin/tickets': { tickets: [before] },
      '/admin/tickets/ticket-1/reply': { ticket: { ...before, messages: [...before.messages, ...appended] } }
    })
    await ui.visit('tickets')
    await ui.action('expand')
    ui.input('body', '请核对版本')
    await ui.click('[type=submit]')
    assert.doesNotMatch(ui.text(), /已发送回复/)
    assert.match(ui.text(), /核对提交结果/)
    await ui.click('#panel [data-act=retry]')
    await ui.action('expand')
    assert.equal(ui.find('[name=body]').value, '请核对版本')
    assert.equal(ui.writes().length, 1)
  })
}

test('运营 · 翻页失败保留原有列表和可重试入口，身份过期时立即清除列表', async t => {
  const ui = await open(t, {
    '/admin/orders': { orders: [order], nextCursor: 'more' },
    '/admin/orders?before=more': failure(503, '稍后再试')
  })
  await ui.action('more')
  assert.match(ui.text(), /稍后再试/)
  assert.match(ui.text(), /member@example.org/)
  ui.server['/admin/orders?before=more'] = failure(401, '会话失效')
  await ui.action('more')
  assert.equal(ui.root.querySelector('aside'), null)
  assert.doesNotMatch(ui.text(), /member@example.org/)
})

test('运营 · 游标失效提示刷新，早期订单的延迟回包不覆盖新页面', async t => {
  const pending = Promise.withResolvers()
  const ui = await open(t, {
    '/admin/orders': { orders: [order], nextCursor: 'older' },
    '/admin/orders?before=older': failure(400, '无效分页位置'),
    '/admin/plans': { plans: [plan] }
  })
  await ui.action('more')
  assert.match(ui.find('#panel').textContent, /刷新/)
  await ui.click('header [data-act=retry]')
  ui.server['/admin/orders?before=older'] = () => pending.promise
  await ui.action('more')
  await ui.visit('plans')
  pending.resolve({ orders: [{ ...order, id: 'late' }] })
  await settle()
  assert.equal(ui.find('h1').textContent, '套餐设置')
  assert.doesNotMatch(ui.text(), /member@example.org/)
})

test('运营 · 写入收到结构错误或指向别的工单的回执，拒绝套用并要求核对', async t => {
  const ui = await open(t, {
    '/admin/tickets': { tickets: [ticket] },
    '/admin/tickets/ticket-1/reply': { ticket: { ...ticket, id: 'other', subject: '另一张工单', status: 'answered' } },
    '/logout': {}
  })
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '核验消息')
  await ui.click('[type=submit]')
  assert.match(ui.text(), /核对提交结果/)
  assert.doesNotMatch(ui.text(), /另一张工单/)
  await ui.action('logout')
  assert.equal(ui.root.querySelector('aside'), null)
  assert.equal(ui.root.querySelector('[name=otp]'), null)
  assert.match(ui.text(), /核对提交结果/)
})

test('运营 · 收到同源身份变化信号即时重查，忽略更早返回的旧身份', async t => {
  const ui = await open(t, { '/admin/orders': { orders: [order] } })
  const win = ui.doc.defaultView
  const pending = Promise.withResolvers()
  ui.server['/session?portal=ops'] = () => pending.promise
  win.dispatchEvent(new win.Event('qy-session-change'))
  assert.equal(ui.root.inert, true)
  ui.server['/session?portal=ops'] = { user: member }
  win.dispatchEvent(new win.Event('qy-session-change'))
  await settle()
  assert.match(ui.text(), /无运营权限/)
  pending.resolve({ user: admin })
  await settle()
  assert.doesNotMatch(ui.text(), /member@example.org|operator@example.org/)
  assert.equal(ui.root.querySelector('aside'), null)
  assert.equal(ui.root.inert, false)
  ui.server['/session?portal=ops'] = { user: null }
  win.dispatchEvent(new win.Event('qy-session-change'))
  await settle()
  assert.ok(ui.find('[name=otp]'))
})

test('运营 · 另一个窗口退出后立即清除私密工单与草稿，再登录时不带回旧内容', async t => {
  const ui = await open(t, { '/admin/tickets': { tickets: [ticket] } })
  const win = ui.doc.defaultView
  await ui.visit('tickets')
  await ui.action('expand')
  ui.input('body', '不应跨会话带回')
  ui.server['/session?portal=ops'] = { user: null }
  win.dispatchEvent(new win.Event('qy-session-change'))
  await settle()
  assert.equal(ui.root.querySelector('[name=body]'), null)
  assert.doesNotMatch(ui.text(), /member@example.org/)
  ui.server['/session?portal=ops'] = { user: admin }
  win.dispatchEvent(new win.Event('qy-session-change'))
  await settle()
  await ui.visit('tickets')
  await ui.action('expand')
  assert.equal(ui.find('[name=body]').value, '')
})

const awaitingDelivery = { ...order, status: 'approved', note: '原审核说明' }

test('运营 · 待交付可复制订单号并退回，单独填写可见原因，核验后才确认', async t => {
  const reason = '本月暂时无法开通 <b>换档</b>'
  const ui = await open(t, {
    '/admin/orders': { orders: [awaitingDelivery] },
    '/admin/orders/order-1/review': { order: { ...order, status: 'rejected', note: reason } }
  })
  await ui.action('expand')
  assert.ok(ui.find('[data-act=copy-order]'))
  assert.match(ui.find('[data-act=return-order]').textContent, /退回未交付申请/)
  await ui.action('return-order')
  assert.equal(ui.find('[name=note]').value, '')
  assert.match(ui.find('.detail').textContent, /用户可见/)
  assert.match(ui.find('.detail').textContent, /尚未.*开通/)
  assert.match(ui.find('.detail').textContent, /上游.*配置.*另行停用/)
  ui.input('note', '  ' + reason + '  ')
  await ui.action('return')
  assert.match(ui.find('.detail h2').textContent, /确认退回未交付申请/)
  assert.ok(ui.find('.detail').textContent.includes(reason))
  assert.equal(ui.root.querySelector('.detail b'), null)
  await ui.action('confirm')
  assert.equal(ui.writes().length, 0)
  await ui.click('[name=notProvisioned]')
  await ui.action('back')
  assert.equal(ui.find('[name=note]').value, reason)
  await ui.action('return')
  assert.equal(ui.find('[name=notProvisioned]').checked, false)
  await ui.click('[name=notProvisioned]')
  assert.equal(ui.writes().length, 0)
  await ui.action('confirm')
  assert.deepEqual(ui.writes(), [['/admin/orders/order-1/review', { decision: 'return', note: reason }]])
  assert.match(ui.find('article .badge').textContent, /已退回/)
  assert.ok(ui.find('.detail').textContent.includes(reason))
  assert.equal(ui.root.querySelector('[data-act=return-order], [data-act=copy-order], [data-act=confirm]'), null)
})

test('运营 · 退回未交付申请按去空白后的字符数限制 2 至 500 字，可取消且不误发', async t => {
  const ui = await open(t, { '/admin/orders': { orders: [awaitingDelivery] } })
  await ui.action('expand')
  await ui.action('return-order')
  for (const reason of ['  ', '  退 ', '💡', '因'.repeat(501)]) {
    ui.input('note', reason)
    await ui.action('return')
    assert.match(ui.find('#message').textContent, /2.*500/)
    assert.equal(ui.root.querySelector('[data-act=confirm]'), null)
  }
  for (const reason of ['缺货', '限'.repeat(499) + '💡']) {
    ui.input('note', reason)
    await ui.action('return')
    assert.ok(ui.find('[data-act=confirm]'))
    await ui.action('back')
  }
  await ui.action('cancel-return')
  assert.equal(ui.root.querySelector('[name=note]'), null)
  assert.match(ui.find('article .badge').textContent, /待交付/)
  assert.equal(ui.writes().length, 0)
})

test('运营 · 退回未交付申请碰到 409 强制读回，已交付后不能再退回', async t => {
  const ui = await open(t, {
    '/admin/orders': { orders: [awaitingDelivery] },
    '/admin/orders/order-1/review': failure(409, '申请状态已更新')
  })
  await ui.action('expand')
  await ui.action('return-order')
  ui.input('note', '额度暂时不足')
  await ui.action('return')
  await ui.click('[name=notProvisioned]')
  await ui.action('confirm')
  assert.equal(ui.root.querySelector('[data-act=confirm], [data-act=return-order]'), null)
  assert.match(ui.text(), /申请状态已更新/)
  ui.server['/admin/orders'] = { orders: [{ ...order, status: 'delivered' }] }
  await ui.click('#panel [data-act=retry]')
  await ui.action('expand')
  assert.match(ui.find('article .badge').textContent, /已交付/)
  assert.equal(ui.root.querySelector('[data-act=return-order], [data-act=approve], [data-act=reject]'), null)
  assert.equal(ui.writes().length, 1)
})

test('运营 · 退回待交付仅限已批准申请，待审核和其他终态不开放', async t => {
  const statuses = ['pending', 'rejected', 'cancelled', 'delivered', 'approved']
  const ui = await open(t, { '/admin/orders': { orders: statuses.map((status, i) => ({ ...order, id: 'o' + i, status })) } })
  for (let i = 0; i < statuses.length; i++) {
    await ui.click('[data-index="' + i + '"]')
    assert.equal(!!ui.root.querySelector('[data-act=return-order]'), statuses[i] === 'approved')
    assert.equal(!!ui.root.querySelector('[data-act=reject]'), statuses[i] === 'pending')
  }
  assert.equal(ui.writes().length, 0)
})

test('运营 · 审计区分退回未交付申请与停发托管配置', async t => {
  const ui = await open(t, { '/admin/audit': { events: [
    { at: 1735660800, actor: admin.id, action: 'order.return', target: 'order-1' },
    { at: 1735660800, actor: 'system', action: 'subscription.disable', target: 'account-1' }
  ] } })
  await ui.visit('audit')
  assert.match(ui.text(), /退回未交付申请/)
  assert.match(ui.text(), /停发托管配置/)
})
