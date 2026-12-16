import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import { JSDOM } from 'jsdom'

const entry = new URL('../web/account/index.html', import.meta.url)
const user = { id: 'u1', email: 'reader@example.test', role: 'user' }
const code = 'a'.repeat(32)
const now = Math.floor(Date.now() / 1000)
const light = { id: 'light', name: '轻享', gb: 100, priceFen: 2900, version: 1, active: true }
const plus = { id: 'plus', name: '畅享', gb: 200, priceFen: 4950, version: 3, active: true }
const plans = [light, plus]
const order = { id: 'or123', plan: plus, kind: 'new', status: 'pending', createdAt: now, updatedAt: now, note: '' }
const empty = { status: 'none', current: null, periods: [], expiresAt: 0, usedBytes: null, syncedAt: 0, canAccess: false }
const period = { orderId: 'or001', plan: light, startAt: now - 86400, endAt: now + 2500000 }
const active = { status: 'active', current: period, periods: [period], expiresAt: period.endAt, usedBytes: 2 ** 29, syncedAt: now - 100, canAccess: true }
const info = { notice: '', apps: [], lines: [], version: 1 }
const credentials = { email: user.email, password: 'account-test-pass' }
const error = (status, message, code = 'invalid') => Object.assign(new Error(message), {status, code})

// Keep DOM events, navigation, templates, encoding and QR generation real.
// Only HTTP responses and the OS clipboard live outside the UI in these tests.
async function open(t, query = '', routes = {}) {
  assert.ok(existsSync(entry), '用户中心入口 /account/ 应能加载')
  const dom = new JSDOM(readFileSync(entry, 'utf8'), {url: 'https://example.test/account/' + query, pretendToBeVisual: true})
  const { document, navigator, HTMLDialogElement } = dom.window
  t.after(() => dom.window.close())
  // jsdom does not promote native dialogs into a top layer.
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')) }
  const responses = {
    '/session': { user }, '/subscription': empty, '/orders': { orders: [] },
    '/plans': { plans }, '/info': info, '/tickets': { tickets: [] }, '/sessions': { sessions: [] }, ...routes
  }
  const calls = []
  const request = async (path, body, options) => {
    const endpoint = body === undefined ? path : 'POST ' + path
    calls.push({endpoint, body, expectedUserId: options?.expectedUserId})
    const response = responses[endpoint]
    if (!response) throw error(500, '没有定义此请求 ' + endpoint)
    if (response instanceof Error) throw response
    return typeof response === 'function' ? response(body) : structuredClone(response)
  }
  const { mountAccount } = await import('../web/account/app.js')
  const root = document.querySelector('#account')
  await mountAccount(root, request)
  const find = selector => document.querySelector(selector)
  const all = selector => Array.from(document.querySelectorAll(selector))
  const content = (selector = 'main') => find(selector)?.textContent.replace(/\s+/g, ' ').trim() || ''
  function button(label, scope = 'body') {
    const result = all(scope + ' button').find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === label)
    assert.ok(result, '缺少操作 ' + label + '，页面为 ' + content('body').slice(0, 400))
    return result
  }
  async function click(label, scope) {
    const b = button(label, scope)
    assert.equal(b.disabled, false, label + ' 应当可用')
    b.click()
    await tick()
  }
  async function submit(values, selector = 'form') {
    const form = find(selector)
    assert.ok(form, '应有表单 ' + selector)
    for (const [name, value] of Object.entries(values)) form.elements.namedItem(name).value = value
    form.requestSubmit()
    await tick()
  }
  const posts = endpoint => calls.filter(c => c.endpoint === 'POST ' + endpoint).map(c => c.body)
  return { window: dom.window, navigator, document, find, all, button, content, click, submit, calls, posts, responses }
}

test('访客只读取会话，登录失败可重试，登录后回到原套餐核对页', async t => {
  const ui = await open(t, '?plan=plus', { '/session': {user: null}, 'POST /login': error(401, '账号或密码有误') })
  assert.equal(ui.find('input[name=password]').autocomplete, 'current-password')
  assert.deepEqual(ui.calls.map(c => c.endpoint), ['/session'])
  await ui.submit(credentials)
  assert.match(ui.content(), /账号或密码有误/)
  assert.equal(ui.find('input[name=email]').value, user.email)
  ui.responses['POST /login'] = {user}
  await ui.submit(credentials)
  assert.deepEqual(ui.posts('/login')[1], credentials)
  assert.match(ui.content('h1'), /核对.*申请/)
  assert.match(ui.content(), /畅享.*200 GB.*49\.50/)
  assert.equal(ui.posts('/orders').length, 0)
})

test('注册按 UTF-8 字节校验密码，保存一次性恢复码后继续申请', async t => {
  const ui = await open(t, '?plan=plus', { '/session': {user: null}, 'POST /register': {user, recoveryCode: code} })
  await ui.click('注册账号')
  await ui.submit({...credentials, password: '短密码', confirmPassword: '短密码'})
  assert.equal(ui.posts('/register').length, 0)
  assert.match(ui.content(), /再加 1 个英文字母/)
  await ui.submit({...credentials, password: '四个汉字', confirmPassword: '四个汉字'})
  assert.deepEqual(ui.posts('/register'), [{email: user.email, password: '四个汉字'}])
  assert.match(ui.content(), /恢复码/)
  assert.equal(ui.content('code'), code)
  assert.equal(ui.find('nav'), null)
  await ui.click('我已保存恢复码')
  assert.equal(ui.content('body').includes(code), false)
  assert.equal(ui.window.localStorage.length + ui.window.sessionStorage.length, 0)
  assert.match(ui.content(), /畅享.*200 GB/)
})

test('找回账号后只展示新恢复码，旧会话不进入工作区', async t => {
  const ui = await open(t, '', { '/session': {user: null}, 'POST /recover': {recoveryCode: code} })
  await ui.click('忘记密码')
  const reset = {...credentials, recoveryCode: 'b'.repeat(32)}
  await ui.submit({...reset, confirmPassword: credentials.password})
  assert.deepEqual(ui.posts('/recover'), [reset])
  assert.equal(ui.content('code'), code)
  await ui.click('我已保存恢复码')
  assert.ok(ui.find('input[autocomplete=current-password]'))
  assert.equal(ui.find('nav'), null)
  assert.equal(ui.find('input[name=password]').value, '')
})

async function recoverAccount(t, result = {recoveryCode: code}) {
  const ui = await open(t, '', {'/session': {user: null}, 'POST /recover': result})
  await ui.click('忘记密码')
  await ui.submit({...credentials, recoveryCode: 'b'.repeat(32), confirmPassword: credentials.password})
  return ui
}

function visibility(ui, hidden) {
  Object.defineProperty(ui.document, 'hidden', {value: hidden, configurable: true})
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
}

test('找回后的恢复码离开页面即遮蔽，重返时只有最新核验确认未登录才恢复', async t => {
  const ui = await recoverAccount(t)
  const root = ui.find('#account')
  visibility(ui, true)
  assert.ok(root.inert && root.hasAttribute('data-checking'))
  const first = Promise.withResolvers()
  ui.responses['/session'] = () => first.promise
  visibility(ui, false)
  assert.ok(root.inert)
  visibility(ui, true)
  first.resolve({user: null})
  await tick()
  assert.ok(root.inert && root.hasAttribute('data-checking'))
  const second = Promise.withResolvers()
  ui.responses['/session'] = () => second.promise
  visibility(ui, false)
  assert.ok(root.inert)
  second.resolve({user: null})
  await tick()
  assert.equal(root.inert, false)
  assert.equal(ui.content('code'), code)
  await ui.click('我已保存恢复码')
  assert.ok(ui.find('form[data-form=login]'))
})

for (const [signal, response] of [['focus', {user}], ['pageshow', {}], ['visibilitychange', error(503, '暂时无法连接')]]) {
  test('找回后 ' + signal + ' 检测到已登录或无法核对时销毁恢复码', async t => {
    const ui = await recoverAccount(t)
    ui.responses['/session'] = response
    if (signal === 'visibilitychange') {
      visibility(ui, true)
      visibility(ui, false)
    } else ui.window.dispatchEvent(new ui.window.Event(signal))
    assert.equal(ui.find('#account').inert, true)
    await tick()
    assert.equal(ui.find('code'), null)
    assert.match(ui.content('body'), response.user ? /reader@example.test/ : /核对登录状态/)
    ui.responses['/session'] = {user: null}
    ui.window.dispatchEvent(new ui.window.Event('focus'))
    await tick()
    assert.equal(ui.find('code'), null)
  })
}

for (const hidden of [false, true]) {
  test('身份广播立即销毁' + (hidden ? '后台' : '前台') + '恢复码，迟到的匿名回执不得恢复', async t => {
    const ui = await recoverAccount(t)
    const stale = Promise.withResolvers()
    ui.responses['/session'] = () => stale.promise
    ui.window.dispatchEvent(new ui.window.Event('focus'))
    if (hidden) visibility(ui, true)
    ui.responses['/session'] = {user}
    ui.window.dispatchEvent(new ui.window.Event('qy-session-change'))
    assert.equal(ui.find('code'), null)
    if (hidden) visibility(ui, false)
    stale.resolve({user: null})
    await tick()
    assert.equal(ui.find('code'), null)
    assert.match(ui.content('body'), /reader@example.test/)
  })
}

test('找回请求未返回时收到换号广播，后台晚到的恢复码也不展示', async t => {
  const pending = Promise.withResolvers()
  const ui = await recoverAccount(t, () => pending.promise)
  visibility(ui, true)
  ui.window.dispatchEvent(new ui.window.Event('qy-session-change'))
  pending.resolve({recoveryCode: code})
  await tick()
  assert.equal(ui.find('code'), null)
  visibility(ui, false)
  await tick()
  assert.equal(ui.find('code'), null)
})

test('空订阅不显示假流量、链接或审核操作，侧栏可折叠，手机抽屉可用 Esc 退出', async t => {
  const ui = await open(t)
  assert.equal(ui.all('nav button').length, 9)
  assert.match(ui.content(), /选择月付套餐/)
  assert.doesNotMatch(ui.content(), /0 GB|复制订阅|模拟审核/)
  await ui.click('折叠侧栏')
  assert.equal(ui.button('展开侧栏').getAttribute('aria-expanded'), 'false')
  await ui.click('打开侧栏')
  assert.equal(ui.button('打开侧栏').getAttribute('aria-expanded'), 'true')
  assert.equal(ui.find('.workspace').inert, true)
  ui.document.dispatchEvent(new ui.window.KeyboardEvent('keydown', {key: 'Escape'}))
  assert.equal(ui.find('.workspace').inert, false)
  assert.equal(ui.document.activeElement, ui.button('打开侧栏'))
  await ui.click('我的订阅', 'nav')
  assert.match(ui.content('h1'), /我的订阅/)
  assert.equal(ui.window.location.search, '?view=subscription')
  assert.equal(ui.posts('/access').length, 0)
})

test('私有请求 401 时移除旧身份并回到登录，网络失败可重新加载', async t => {
  const ui = await open(t, '', { '/session': error(503, '稍后再试') })
  assert.match(ui.content(), /稍后再试/)
  ui.responses['/session'] = {user}
  await ui.click('重试')
  assert.match(ui.content('body'), /reader@example\.test/)
  ui.responses['/sessions'] = error(401, '会话已失效')
  await ui.click('账号设置', 'nav')
  assert.ok(ui.find('input[autocomplete=current-password]'))
  assert.doesNotMatch(ui.content('body'), /reader@example\.test/)
  assert.match(ui.content(), /重新登录/)
})

test('套餐确认锁定版本，网络失败复用 UUID，撤回须再次确认', async t => {
  const ui = await open(t, '?view=plans', {'POST /orders': error(503, '暂时不可用')})
  const choice = ui.all('[aria-pressed]').find(b => b.textContent.includes('畅享'))
  assert.ok(choice)
  choice.click()
  await tick()
  await ui.click('订阅 200 GB')
  await ui.click('提交申请')
  assert.match(ui.content(), /暂时不可用/)
  ui.responses['POST /orders'] = {order}
  await ui.click('提交申请')
  const [first, second] = ui.posts('/orders')
  assert.deepEqual(first, second)
  assert.match(first.requestId, /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i)
  assert.deepEqual(first, {planId: 'plus', version: 3, requestId: first.requestId})
  assert.match(ui.content(), /待审核/)
  await ui.click('撤回申请')
  assert.equal(ui.posts('/orders/or123/cancel').length, 0)
  await ui.click('保留')
  assert.equal(ui.find('dialog[open]'), null)
  await ui.click('撤回申请')
  ui.responses['POST /orders/or123/cancel'] = {order: {...order, status: 'cancelled'}}
  await ui.click('确认撤回')
  assert.deepEqual(ui.posts('/orders/or123/cancel'), [{}])
  assert.match(ui.content(), /已撤回/)
  assert.doesNotMatch(ui.content(), /撤回申请/)
})

test('审批通过未交付时不显示可用订阅，已有申请不能再提交', async t => {
  const ui = await open(t, '?plan=plus', { '/orders': {orders: [{...order, status: 'approved'}]} })
  assert.match(ui.content(), /待交付/)
  assert.doesNotMatch(ui.content(), /提交申请|撤回申请|复制订阅/)
  await ui.click('账户概览', 'nav')
  assert.match(ui.content(), /待交付/)
  assert.doesNotMatch(ui.content(), /0 GB|复制订阅|选择月付套餐/)
})


test('确认时套餐有变化必须重新核对，已下架的方案不代换成其他档位', async t => {
  const ui = await open(t, '?plan=plus', {'POST /orders': error(409, '套餐已变更')})
  await ui.click('提交申请')
  assert.match(ui.content(), /套餐已变更/)
  ui.responses['/plans'] = {plans: [light]}
  await ui.click('刷新')
  assert.match(ui.content(), /下架|不在售/)
  assert.doesNotMatch(ui.content(), /提交申请/)
  assert.equal(ui.posts('/orders').length, 1)
})

test('未知用量不会显示成零或发放凭据，过期后给出重新开通入口', async t => {
  const ui = await open(t, '?view=subscription', {
    '/subscription': {...active, status: 'pending_sync', usedBytes: null, syncedAt: 0, canAccess: false}
  })
  assert.match(ui.content(), /用量.*同步|流量.*同步/)
  assert.doesNotMatch(ui.content(), /已用 0 GB|复制订阅|二维码/)
  assert.equal(ui.find('progress'), null)
  ui.responses['/subscription'] = {...empty, status: 'expired', periods: [period], expiresAt: now - 1}
  await ui.click('账户概览', 'nav')
  assert.match(ui.content(), /到期.*重新开通/)
  assert.doesNotMatch(ui.content(), /复制订阅|二维码/)
})

for (const measured of [true, false]) {
  test('永久停用的本期配置明确说明停用原因，' + (measured ? '保留最近读数' : '不虚构读数'), async t => {
    const stopped = {...active, disabled: true, status: 'pending_sync', canAccess: false}
    if (!measured) Object.assign(stopped, {usedBytes: null, syncedAt: 0})
    const ui = await open(t, '?view=subscription', {'/subscription': stopped})
    assert.match(ui.content(), /本期.*已永久停用/)
    assert.doesNotMatch(ui.content(), /稍后刷新|待同步|使用中|复制订阅|二维码/)
    if (measured) assert.match(ui.content(), /已用 0\.5 GB.*最近同步/)
    else assert.doesNotMatch(ui.content(), /已用 0 GB/)
    await ui.click('连接设备', 'nav')
    await ui.click('下一步')
    assert.match(ui.content(), /本期.*已永久停用/)
    assert.doesNotMatch(ui.content(), /同步尚未完成|复制订阅|二维码/)
  })
}

const lastSecond = {...active, syncedAt: now-600, meterExpiresAt: now+1}

test('托管计量刷新保留当前账号已选的订阅格式，不预取凭据', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const access = {url: 'https://profile.invalid/one', clashUrl: 'https://profile.invalid/two'}
  const ui = await open(t, '?view=subscription', {'/subscription': lastSecond, 'POST /access': access})
  let copied
  Object.defineProperty(ui.navigator, 'clipboard', {value: {writeText: async value => { copied = value }}})
  const select = ui.find('select[name=format]')
  assert.equal(select.value, 'url')
  select.value = 'clashUrl'
  select.dispatchEvent(new ui.window.Event('change', {bubbles: true}))
  ui.responses['/subscription'] = {...active, syncedAt: now+1, meterExpiresAt: now+602}
  t.mock.timers.tick(1000)
  await tick()
  assert.equal(ui.calls.filter(c => c.endpoint === '/subscription').length, 2)
  assert.equal(ui.find('select[name=format]').value, 'clashUrl')
  assert.equal(ui.posts('/access').length, 0)
  await ui.click('复制订阅')
  assert.equal(copied, access.clashUrl)
  assert.equal(ui.window.localStorage.length + ui.window.sessionStorage.length, 0)
})

test('托管计量到期自动核对，网络中断时移除导入及旧地址并保留最近读数', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const ui = await open(t, '?view=subscription', {'/subscription': lastSecond,
    'POST /access': {url: 'https://profile.invalid/sample', clashUrl: ''}})
  await ui.click('复制订阅')
  const manual = ui.find('dialog input')
  assert.ok(manual)
  ui.responses['/subscription'] = error(503, '暂时连不上服务')
  t.mock.timers.tick(999)
  assert.match(ui.content(), /使用中/)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(ui.calls.filter(c => c.endpoint === '/subscription').length, 2)
  assert.equal(manual.value, '')
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
  assert.match(ui.content(), /已用 0\.5 GB.*最近同步/)
  assert.match(ui.content(), /计量.*中断|用量.*过期/)
  ui.responses['/subscription'] = {...active, syncedAt: now+1, meterExpiresAt: now+602}
  await ui.click('刷新')
  assert.ok(ui.button('复制订阅'))
})

test('计量失效重查先隐藏导入，迟到的访问回执不能在新状态下写入剪贴板', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const access = Promise.withResolvers(), check = Promise.withResolvers()
  const ui = await open(t, '?view=guide', {'/subscription': lastSecond, 'POST /access': () => access.promise})
  let copied
  Object.defineProperty(ui.navigator, 'clipboard', {value: {writeText: async value => { copied = value }}})
  await ui.click('下一步')
  await ui.click('复制订阅')
  ui.responses['/subscription'] = () => check.promise
  t.mock.timers.tick(1000)
  await tick()
  assert.doesNotMatch(ui.content(), /复制订阅|二维码/)
  access.resolve({url: 'https://profile.invalid/a', clashUrl: 'https://profile.invalid/b'})
  await tick()
  assert.equal(copied, undefined)
  check.resolve({...lastSecond, canAccess: false, disabled: true, status: 'pending_sync'})
  await tick()
  assert.match(ui.content(), /已永久停用/)
})

test('托管计量续期后按新截止再次核对，旧的使用中响应不恢复导入或循环请求', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const ui = await open(t, '', {'/subscription': lastSecond})
  ui.responses['/subscription'] = {...active, syncedAt: now+1, meterExpiresAt: now+602}
  t.mock.timers.tick(1000)
  await tick()
  assert.match(ui.content(), /使用中/)
  t.mock.timers.tick(601000)
  await tick()
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
  assert.match(ui.content(), /计量.*中断|用量.*过期/)
  t.mock.timers.tick(10000)
  await tick()
  assert.equal(ui.calls.filter(c => c.endpoint === '/subscription').length, 3)
})

test('兼容交付没有托管计量截止时间，保留原授权规则', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const ui = await open(t, '?view=subscription', {'/subscription': {...active, syncedAt: now-610}})
  t.mock.timers.tick(700000)
  await tick()
  assert.match(ui.content(), /使用中/)
  assert.ok(ui.button('二维码'))
  assert.equal(ui.calls.filter(c => c.endpoint === '/subscription').length, 1)
})

test('本机时间超过服务端账期，不展示导入也不反复发送查询', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: period.endAt*1000 + 10000})
  const ui = await open(t, '?view=subscription', {'/subscription': active})
  t.mock.timers.tick(1000)
  await tick()
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
  assert.equal(ui.calls.filter(c => c.endpoint === '/subscription').length, 1)
})

test('设备休眠跨过计量截止，定时器执行前返回的授权也不得复制', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: now*1000})
  const access = Promise.withResolvers()
  const ui = await open(t, '?view=subscription', {'/subscription': lastSecond, 'POST /access': () => access.promise})
  let copied = false
  Object.defineProperty(ui.navigator, 'clipboard', {value: {writeText: async () => { copied = true }}})
  await ui.click('复制订阅')
  t.mock.timers.setTime((now+10)*1000)
  access.resolve({url: 'https://profile.invalid/sample', clashUrl: ''})
  await tick()
  assert.equal(copied, false)
  ui.window.dispatchEvent(new ui.window.Event('focus'))
  await tick()
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
})

test('已经换档预约时续费从最后一期接续，额度按 2 的 30 次方计算', async t => {
  const next = {...period, orderId: 'or002', plan: plus, startAt: period.endAt, endAt: period.endAt + 2592000}
  const ui = await open(t, '?view=subscription', { '/subscription': {...active, periods: [period, next], expiresAt: next.endAt} })
  assert.match(ui.content(), /99\.5\s*GB.*已用 0\.5 GB/)
  assert.match(ui.content(), /已预约/)
  await ui.click('手动续费')
  assert.match(ui.content('h1'), /续费/)
  assert.match(ui.content(), /畅享.*200 GB/)
  await ui.click('重新选择')
  const lightPlan = ui.all('[aria-pressed]').find(b => b.textContent.includes('轻享'))
  lightPlan.click()
  await tick()
  await ui.click('换档 100 GB')
  assert.match(ui.content('h1'), /换档/)
  assert.match(ui.content(), /99\.5 GB/)
})

test('仅主动操作读取授权，复制与二维码不向外发送，关闭即移除二维码', async t => {
  const access = { url: 'https://profile.invalid/one', clashUrl: 'https://profile.invalid/two' }
  const ui = await open(t, '?view=subscription', { '/subscription': active, 'POST /access': access })
  let text = ''
  Object.defineProperty(ui.navigator, 'clipboard', {value: {writeText: async value => { text = value }}})
  assert.equal(ui.posts('/access').length, 0)
  await ui.click('复制订阅')
  assert.equal(text, access.url)
  assert.equal(ui.document.body.innerHTML.includes(access.url), false)
  const format = ui.find('select[name=format]')
  format.value = 'clashUrl'
  format.dispatchEvent(new ui.window.Event('change', {bubbles: true}))
  await ui.click('复制订阅')
  assert.equal(text, access.clashUrl)
  await ui.click('二维码')
  for (let i = 0; i < 100 && !ui.find('dialog img'); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.match(ui.find('dialog img').src, /^data:image\/png;base64,/)
  assert.equal(ui.document.body.innerHTML.includes(access.clashUrl), false)
  await ui.click('关闭', 'dialog')
  assert.equal(ui.find('dialog img'), null)
  assert.equal(ui.window.localStorage.length + ui.window.sessionStorage.length, 0)
  assert.deepEqual(ui.posts('/access'), [{}, {}, {}])
})

test('设备指引保留首页所选系统，缺少 Clash 格式时不偷换通用订阅', async t => {
  const ui = await open(t, '?view=guide&device=Android', { '/subscription': active, 'POST /access': {url: 'https://profile.invalid/one', clashUrl: ''} })
  assert.equal(ui.button('Android').getAttribute('aria-pressed'), 'true')
  assert.match(ui.content(), /FlClash/)
  await ui.click('下一步')
  await ui.click('复制订阅')
  assert.match(ui.content(), /暂未提供.*Clash/)
  assert.doesNotMatch(ui.content(), /profile.invalid/)
  await ui.click('下一步')
  assert.match(ui.content(), /检查连接/)
  await ui.click('Windows')
  assert.match(ui.content(), /安装客户端/)
})

test('应用与线路显示证据和失效日期，不解析服务端文案中的 HTML', async t => {
  const ui = await open(t, '?view=apps', { '/info': {
    ...info, notice: '<img src=x>',
    apps: [{id: 'chat', name: 'ChatGPT', status: 'routed', detail: '网页出口', checkedAt: now - 200},
      {id: 'old', name: '旧应用', status: 'reachable', detail: '旧结果', checkedAt: now - 86400 * 8}],
    lines: [{id: 'a', name: '备用接入', status: 'maintenance', detail: '暂停服务', checkedAt: now - 200}]
  } })
  assert.match(ui.content(), /ChatGPT.*分流/)
  assert.match(ui.content(), /网页出口/)
  assert.doesNotMatch(ui.content(), /网络可达/)
  assert.equal(ui.find('img[src=x]'), null)
  await ui.click('线路状态', 'nav')
  assert.match(ui.content(), /备用接入.*维护中/)
  assert.match(ui.content(), /暂停服务/)
  assert.match(ui.content(), /北京时间/)
})

test('创建工单、补充说明和确认关闭，不泄露未填写的诊断信息', async t => {
  const input = { subject: '无法导入', body: '<img src=x> 加载失败' }
  const ticket = {id: 't1', subject: input.subject, status: 'open', createdAt: now, updatedAt: now,
    messages: [{body: input.body, by: 'user', createdAt: now}]}
  const ui = await open(t, '?view=support', { 'POST /tickets': {ticket} })
  assert.match(ui.content(), /还没有工单/)
  await ui.submit(input)
  assert.deepEqual(ui.posts('/tickets'), [input])
  assert.equal(ui.find('img[src=x]'), null)
  assert.match(ui.content(), /<img src=x> 加载失败/)
  const update = {...ticket, messages: [...ticket.messages, {body: '仍未恢复', by: 'user', createdAt: now}]}
  ui.responses['POST /tickets/t1/reply'] = {ticket: update}
  await ui.submit({body: '仍未恢复'})
  assert.deepEqual(ui.posts('/tickets/t1/reply'), [{body: '仍未恢复'}])
  assert.match(ui.content(), /仍未恢复/)
  ui.responses['POST /tickets/t1/close'] = {ticket: {...update, status: 'closed'}}
  await ui.click('关闭工单')
  assert.equal(ui.posts('/tickets/t1/close').length, 0)
  await ui.click('确认关闭')
  assert.deepEqual(ui.posts('/tickets/t1/close'), [{}])
  assert.match(ui.content(), /已关闭/)
  assert.equal(ui.find('textarea'), null)
})

test('设置可单独撤销其他设备，改密校对后仅展示新恢复码', async t => {
  const current = {id: 's1', current: true, createdAt: now, expiresAt: now + 100, device: '本机设备'}
  const remote = {...current, id: 's2', current: false, device: '其他设备 A'}
  const ui = await open(t, '?view=settings', { '/sessions': {sessions: [current, remote]}, 'POST /sessions/s2/revoke': {ok: true} })
  assert.match(ui.content(), /其他设备 A/)
  ui.responses['/sessions'] = {sessions: [current]}
  await ui.click('撤销登录')
  await ui.click('确认撤销')
  assert.deepEqual(ui.posts('/sessions/s2/revoke'), [{}])
  assert.doesNotMatch(ui.content(), /其他设备 A/)
  const values = {oldPassword: credentials.password, password: 'second-test-pass'}
  ui.responses['POST /password'] = {recoveryCode: code}
  await ui.submit({...values, confirmPassword: 'unmatched'})
  assert.equal(ui.posts('/password').length, 0)
  assert.match(ui.content(), /不一致/)
  await ui.submit({...values, confirmPassword: values.password})
  assert.deepEqual(ui.posts('/password'), [values])
  assert.equal(ui.content('code'), code)
  await ui.click('我已保存恢复码')
  assert.equal(ui.content('body').includes(code), false)
  assert.match(ui.content(), /本机设备/)
  ui.responses['POST /logout'] = {ok: true}
  await ui.click('退出登录', 'aside')
  assert.deepEqual(ui.posts('/logout'), [{}])
  assert.ok(ui.find('input[autocomplete=current-password]'))
})


test('后台返回时身份变更立即清空旧工单，不用新会话提交旧草稿', async t => {
  const item = {id: 't1', subject: '上个账号的工单', status: 'open', createdAt: now, updatedAt: now,
    messages: [{body: '已读取的私有对话', by: 'user', createdAt: now}]}
  const ui = await open(t, '?view=support', { '/tickets': {tickets: [item]} })
  ui.find('textarea').value = '上个账号的草稿'
  let hidden = true
  Object.defineProperty(ui.document, 'hidden', {get: () => hidden})
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  hidden = false
  ui.responses['/session'] = {user: {...user, id: 'u2', email: 'other@example.test'}}
  ui.responses['/tickets'] = {tickets: []}
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  await tick()
  assert.doesNotMatch(ui.content('body'), /reader@example.test|上个账号的工单/)
  assert.ok(!ui.find('textarea')?.value)
  assert.equal(ui.posts('/tickets').length, 0)
})

test('工单列表刷新不吞掉未发送的草稿，已达到 60 条消息的工单只能关闭', async t => {
  const ui = await open(t, '?view=support')
  const item = {id: 't1', subject: '曾经的问题', status: 'answered', createdAt: now, updatedAt: now,
    messages: Array.from({length: 60}, () => ({body: '你好', by: 'admin', createdAt: now}))}
  ui.find('input[name=subject]').value = '我的草稿'
  ui.find('textarea').value = '暂未发送'
  ui.responses['/tickets'] = {tickets: [item]}
  await ui.click('刷新')
  assert.equal(ui.find('textarea').value, '暂未发送')
  assert.equal(ui.find('input[name=subject]').value, '我的草稿')
  ui.find('.ticket-row').click()
  await tick()
  assert.match(ui.content(), /上限/)
  assert.ok(ui.button('关闭工单'))
  assert.equal(ui.find('textarea'), null)
})

test('登录被拒后清空密码，保留账号并显示限速提示', async t => {
  const ui = await open(t, '', { '/session': {user: null}, 'POST /login': error(429, '登录尝试过多') })
  await ui.submit(credentials)
  assert.equal(ui.find('input[name=password]').value, '')
  assert.equal(ui.find('input[name=email]').value, credentials.email)
  assert.match(ui.content(), /稍后/)
})

test('应用缺验证范围、时间超前或观测类型不符时不显示有效结论', async t => {
  const ui = await open(t, '?view=apps', { '/info': {...info, apps: [
    {id: 'chatgpt', name: 'ChatGPT', detail: '  ', status: 'routed', checkedAt: now - 2},
    {id: 'x', name: '未检查', detail: '网页', status: 'reachable', checkedAt: now + 40},
    {id: 'z', name: '未知应用', detail: '网页', status: 'ok', checkedAt: now - 4}
  ], lines: null} })
  assert.doesNotMatch(ui.content(), /已验证分流|网络可达|正常/)
  assert.match(ui.content(), /待实测/)
  assert.ok(ui.find('use[href="/assets/glyphs.svg#mark-chatgpt"]'))
  await ui.click('线路状态', 'nav')
  assert.match(ui.content(), /暂无检测记录/)
})

test('服务端拒绝授权后移除导入操作，不留下可重用地址', async t => {
  const ui = await open(t, '?view=subscription', { '/subscription': active, 'POST /access': error(403, '订阅不可用') })
  await ui.click('复制订阅')
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
  assert.match(ui.content(), /订阅不可用/)
  assert.equal(ui.find('dialog[open]'), null)
})

test('授权被拒后重查永久停用状态，不等下一次计量到期', async t => {
  const ui = await open(t, '?view=subscription', {'/subscription': active, 'POST /access': error(403, '订阅不可用')})
  ui.responses['/subscription'] = {...active, status: 'pending_sync', disabled: true, canAccess: false}
  await ui.click('复制订阅')
  assert.match(ui.content(), /已永久停用/)
  assert.doesNotMatch(ui.content(), /使用中|复制订阅|二维码/)
})

test('小于 0.01 GB 的余量不显示为 0，也不模拟已耗尽状态', async t => {
  const ui = await open(t, '?view=subscription', { '/subscription': {...active, usedBytes: 100 * 2 ** 30 - 8} })
  assert.match(ui.content(), /不足 0\.01\s*GB/)
  assert.doesNotMatch(ui.content(), /已用尽/)
  assert.ok(ui.button('复制订阅'))
})

test('切换标签页隐藏过期二维码，返回时不会再次打开', async t => {
  const ui = await open(t, '?view=subscription', {
    '/subscription': active, 'POST /access': {url: 'https://profile.invalid/one', clashUrl: ''}
  })
  await ui.click('二维码')
  for (let i = 0; i < 100 && !ui.find('dialog img'); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(ui.find('dialog img'))
  let hidden = true
  Object.defineProperty(ui.document, 'hidden', {get: () => hidden})
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  assert.equal(ui.find('dialog img'), null)
  hidden = false
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  await tick()
  assert.equal(ui.find('dialog[open]'), null)
})

test('有其他标签页重新登录时，晚到的授权请求不会向剪贴板交付旧账号订阅', async t => {
  let resolve, copied
  const pending = new Promise(done => { resolve = done })
  const ui = await open(t, '?view=subscription', { '/subscription': active, 'POST /access': () => pending })
  Object.defineProperty(ui.navigator, 'clipboard', {value: {writeText: async value => { copied = value }}})
  await ui.click('复制订阅')
  let hidden = true
  Object.defineProperty(ui.document, 'hidden', {get: () => hidden})
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  hidden = false
  ui.responses['/session'] = {user: null}
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'))
  await tick()
  resolve({url: 'https://profile.invalid/one', clashUrl: ''})
  await tick()
  assert.equal(copied, undefined)
  assert.ok(ui.find('input[autocomplete=current-password]'))
})


test('浏览器历史标题不包含工单内容', async t => {
  const item = {id: 't1', subject: '带有私人信息的主题', status: 'open', createdAt: now, updatedAt: now,
    messages: [{body: '仅供当事人查看的正文', by: 'user', createdAt: now}]}
  const ui = await open(t, '?view=support', {'/tickets': {tickets: [item]}})
  ui.find('.ticket-row').click()
  await tick()
  assert.match(ui.content('h1'), /带有私人信息/)
  assert.doesNotMatch(ui.document.title, /带有私人信息|仅供当事人/)
  assert.doesNotMatch(ui.window.location.href, /t1/)
})

test('剪贴板被拒时允许临时手动复制，关闭后清空已分离的输入元素', async t => {
  const ui = await open(t, '?view=subscription', {
    '/subscription': active, 'POST /access': {url: 'https://profile.invalid/one', clashUrl: ''}
  })
  await ui.click('复制订阅')
  const manual = ui.find('dialog input[readonly]')
  assert.equal(manual.value, 'https://profile.invalid/one')
  await ui.click('关闭', 'dialog')
  assert.equal(manual.value, '')
  assert.equal(ui.find('dialog input'), null)
})

test('提交回复时连接中断，刷新核对已送达消息后不保留重复草稿', async t => {
  const message = {body: '旧说明', by: 'user', createdAt: now}
  const item = {id: 't1', subject: '检查进度', status: 'open', createdAt: now, updatedAt: now, messages: [message]}
  const ui = await open(t, '?view=support', {
    '/tickets': {tickets: [item]}, 'POST /tickets/t1/reply': error(0,'连接中断，请先刷新查看提交结果','network')
  })
  ui.find('.ticket-row').click()
  await tick()
  await ui.submit({body: '新说明'})
  assert.equal(ui.button('发送回复').disabled, true)
  ui.responses['/tickets'] = {tickets: [{...item, messages: [message, {...message, body:'新说明'}]}]}
  await ui.click('刷新')
  assert.match(ui.content('.messages'), /新说明/)
  assert.equal(ui.find('textarea').value, '')
  assert.equal(ui.posts('/tickets/t1/reply').length, 1)
})


const repeatMessage = {by: 'user', body: '请再核对一下', createdAt: now}
const repeatTicket = {id: 'repeated', subject: '同一问题', status: 'open', createdAt: now, updatedAt: now, messages: [repeatMessage]}

for (const reply of [false, true]) {
  const kind = reply ? '回复' : '创建'
  const path = reply ? '/tickets/repeated/reply' : '/tickets'
  const input = reply ? {body: repeatMessage.body} : {subject: repeatTicket.subject, body: repeatMessage.body}
  const submitLabel = reply ? '发送回复' : '提交工单'
  async function form(t, response) {
    const ui = await open(t, '?view=support', {'/tickets': {tickets: [repeatTicket]}, ['POST ' + path]: response})
    if (reply) {
      ui.find('.ticket-row').click()
      await tick()
    }
    await ui.submit(input)
    return ui
  }
  test(kind + '工单时锁定已提交的输入，明确失败后保留内容并恢复编辑', async t => {
    const pending = Promise.withResolvers()
    const ui = await form(t, () => pending.promise)
    const fields = ui.all('form input, form textarea')
    assert.ok(fields.length && fields.every(field => field.readOnly))
    pending.reject(error(422, '需要调整内容'))
    await tick()
    assert.ok(fields.every(field => !field.readOnly && field.isConnected))
    assert.equal(ui.find('textarea').value, input.body)
    assert.equal(ui.button(submitLabel).disabled, false)
  })

  for (const delivered of [true, false]) {
    const status = delivered ? 502 : 503
    test(kind + '工单收到 ' + status + ' 先锁定，刷新核对仅认可新增的同文消息', async t => {
      const ui = await form(t, error(status, '上游服务不可用'))
      assert.equal(ui.button(submitLabel).disabled, true)
      assert.equal(ui.find('textarea').value, input.body)
      ui.find('form').requestSubmit()
      await tick()
      assert.equal(ui.posts(path).length, 1)
      const newTicket = {...repeatTicket, id: 'different'}
      const messages = [...repeatTicket.messages, {...repeatMessage, by: 'admin'}]
      if (delivered) messages.push(repeatMessage)
      ui.responses['/tickets'] = {tickets: reply ? [{...repeatTicket, messages}] : delivered ? [newTicket, repeatTicket] : [repeatTicket]}
      await ui.click('刷新核对', 'form')
      assert.equal(ui.button(submitLabel).disabled, false)
      assert.equal(ui.find('textarea').value, delivered ? '' : input.body)
      assert.equal(ui.posts(path).length, 1)
    })
  }

  test(kind + '工单的成功回执若只复用旧工单和同文消息，保留草稿并重新核对', async t => {
    const ui = await form(t, {ticket: repeatTicket})
    assert.equal(ui.find('textarea').value, input.body)
    assert.equal(ui.calls.filter(c => c.endpoint === '/tickets').length, 2)
    assert.equal(ui.posts(path).length, 1)
  })
}

test('回复回执的末条必须来自本次用户，刷新核对则允许随后已有支持回复', async t => {
  const reply = {...repeatMessage, body: '新的补充说明'}
  const mixed = {...repeatTicket, messages: [repeatMessage, reply, {...reply, by: 'admin'}]}
  const ui = await open(t, '?view=support', {
    '/tickets': {tickets: [repeatTicket]}, 'POST /tickets/repeated/reply': {ticket: mixed}
  })
  ui.find('.ticket-row').click()
  await tick()
  await ui.submit({body: reply.body})
  assert.equal(ui.find('textarea').value, reply.body)
  ui.responses['/tickets'] = {tickets: [mixed]}
  await ui.submit({body: reply.body})
  assert.equal(ui.find('textarea').value, '')
  assert.equal(ui.all('.messages li').length, 3)
})

test('刷新后未找到待核对的回复时保留发送锁，不能把原消息误作新回复', async t => {
  const ui = await open(t, '?view=support', {
    '/tickets': {tickets: [repeatTicket]}, 'POST /tickets/repeated/reply': error(0, '中断')
  })
  ui.find('.ticket-row').click()
  await tick()
  await ui.submit({body: repeatMessage.body})
  ui.responses['/tickets'] = {tickets: [], nextCursor: 'more'}
  ui.responses['/tickets?before=more'] = {tickets: [repeatTicket]}
  await ui.click('刷新核对', 'form')
  await ui.click('加载更早')
  assert.equal(ui.button('发送回复').disabled, true)
  await ui.click('刷新核对', 'form')
  assert.equal(ui.button('发送回复').disabled, false)
  assert.equal(ui.find('textarea').value, repeatMessage.body)
})

test('核对工单时返回缺失列表的 200 响应，继续保留草稿且须重新读取', async t => {
  const ui = await open(t, '?view=support', {'POST /tickets': error(0, '中断')})
  await ui.submit({subject: '工单核验', body: '内容保留'})
  ui.responses['/tickets'] = {}
  await ui.click('刷新核对', 'form')
  assert.equal(ui.find('form'), null)
  ui.responses['/tickets'] = {tickets: []}
  await ui.click('重试')
  assert.equal(ui.find('textarea').value, '内容保留')
  assert.equal(ui.button('提交工单').disabled, false)
})

test('订单历史按游标加载更早记录，网络错误允许重试，展开旧单仍能刷新', async t => {
  const first = {...order, status: 'cancelled'}
  const old = {...order, id: 'older', plan: light, status: 'rejected', note: '上一笔已退回'}
  const path = '/orders?before=a%2Fb%2Bc%3D'
  const ui = await open(t, '?view=orders', {
    '/orders': {orders: [first], nextCursor: 'a/b+c='},
    [path]: error(503,'暂时无法读取')
  })
  await ui.click('加载更早')
  assert.match(ui.content(), /暂时无法读取/)
  assert.equal(ui.all('.order-row').length, 1)
  ui.responses[path] = {orders: [first,old], nextCursor: ''}
  await ui.click('加载更早')
  assert.equal(ui.all('.order-row').length, 2)
  assert.doesNotMatch(ui.content(), /加载更早/)
  ui.all('.order-row').at(-1).click()
  await tick()
  assert.match(ui.content(), /上一笔已退回/)
  await ui.click('刷新')
  assert.match(ui.content(), /上一笔已退回/)
})

test('工单翻页保留草稿，旧工单能打开和回复，末页没有加载按钮', async t => {
  const item = {id:'t0', subject:'新问题', status:'open', createdAt:now, updatedAt:now, messages:[{body:'原文',by:'user',createdAt:now}]}
  const older = {...item,id:'t1',subject:'之前的问题'}
  const ui = await open(t, '?view=support', {
    '/tickets': {tickets:[item],nextCursor:'older+t'},
    '/tickets?before=older%2Bt': {tickets:[older],nextCursor:''},
    'POST /tickets/t1/reply': {ticket:{...older,messages:[...older.messages,{body:'继续追问',by:'user',createdAt:now}]}}
  })
  ui.find('textarea').value='尚未发出'
  await ui.click('加载更早')
  assert.equal(ui.find('textarea').value,'尚未发出')
  assert.equal(ui.all('.ticket-row').length,2)
  assert.doesNotMatch(ui.content(),/加载更早/)
  ui.all('.ticket-row').at(-1).click()
  await tick()
  await ui.submit({body:'继续追问'})
  assert.match(ui.content(), /之前的问题.*继续追问/)
  await ui.click('返回工单列表')
  assert.equal(ui.find('textarea').value,'尚未发出')
})

test('成功状态码的损坏响应会先核对工单，已送达内容不重复提交', async t => {
  const item = {id:'t1',subject:'提交确认',status:'open',createdAt:now,updatedAt:now,
    messages:[{body:'是否送达',by:'user',createdAt:now}]}
  const ui = await open(t,'?view=support',{'POST /tickets':error(200,'响应不完整','invalid_response')})
  ui.responses['/tickets'] = {tickets:[item]}
  await ui.submit({subject:item.subject,body:'是否送达'})
  assert.equal(ui.find('textarea').value, '')
  assert.match(ui.content('.ticket-list'), /提交确认/)
  assert.equal(ui.posts('/tickets').length,1)
})

test('下单响应不完整时自动核对订单，不会重新提交', async t => {
  const ui = await open(t,'?plan=plus',{'POST /orders':error(200,'响应不完整','invalid_response')})
  ui.responses['/orders'] = {orders:[order]}
  await ui.click('提交申请')
  assert.match(ui.content(),/待审核/)
  assert.doesNotMatch(ui.content(),/提交申请/)
  assert.equal(ui.posts('/orders').length,1)
})

test('注册时根据实际密码长度给中文反馈，避免把汉字按一个英文字母计算', async t => {
  const ui = await open(t,'',{'/session':{user:null}})
  await ui.click('注册账号')
  const input = ui.find('input[name=password]')
  for (const [value, want] of [['短密码', /再加 1 个英文字母/], ['短密码a', /长度合适/], ['a'.repeat(129), /过长/]]) {
    input.value = value
    input.dispatchEvent(new ui.window.Event('input',{bubbles:true}))
    assert.match(ui.content(), want)
  }
  assert.doesNotMatch(ui.content(), /UTF-8/)
})


test('旧工单刷新掉出第一页时，回复草稿不进入新建表单，加载后仍归原工单', async t => {
  const item = {id: 'original', subject:'旧工单', status:'open', createdAt:now, updatedAt:now,
    messages:[{body:'原始消息',by:'user',createdAt:now}]}
  const newer = {...item,id:'other',subject:'另一条工单'}
  const ui = await open(t, '?view=support', {'/tickets':{tickets:[item]}})
  ui.find('input[name=subject]').value = '新建工单的标题'
  ui.find('textarea').value = '新建工单的草稿'
  ui.find('.ticket-row').click()
  await tick()
  ui.find('textarea').value = '仅属于旧工单的回复'
  ui.responses['/tickets'] = {tickets:[newer],nextCursor:'more'}
  ui.responses['/tickets?before=more'] = {tickets:[item]}
  await ui.click('刷新')
  assert.equal(ui.find('form[data-form=ticket]'), null)
  assert.equal(ui.find('textarea'), null)
  await ui.click('加载更早')
  assert.equal(ui.find('textarea').value, '仅属于旧工单的回复')
  assert.equal(ui.find('input[name=subject]'), null)
  await ui.click('返回工单列表')
  assert.equal(ui.find('input[name=subject]').value,'新建工单的标题')
  assert.equal(ui.find('textarea').value,'新建工单的草稿')
})

for (const signal of ['focus','qy-session-change']) {
  test('同源窗口换号由 ' + signal + ' 通知，身份确认前隐藏内容，之后清除旧草稿', async t => {
    const ui = await open(t,'?view=support')
    ui.find('textarea').value = '不可共享的草稿'
    let resolve
    const pending = new Promise(done => {resolve = done})
    ui.responses['/session'] = () => pending
    ui.window.dispatchEvent(new ui.window.Event(signal))
    assert.equal(ui.find('#account').inert,true)
    resolve({user:{...user,id:'u2',email:'another@example.test'}})
    await tick()
    assert.match(ui.content('body'), /another@example.test/)
    assert.doesNotMatch(ui.content('body'), /reader@example.test/)
    assert.equal(ui.find('textarea').value, '')
    assert.equal(ui.find('#account').inert,false)
    assert.equal(ui.posts('/tickets').length,0)
  })
}

test('写入前要求匹配当前账号，401 account_changed 后跳转新身份并移除过期草稿', async t => {
  const ui = await open(t,'?view=support',{'POST /tickets': error(401,'登录账号已变更','account_changed')})
  ui.responses['/session'] = {user:{...user,id:'second',email:'different@example.test'}}
  await ui.submit({subject:'草稿提交',body:'不能转交新账户'})
  assert.equal(ui.calls.find(c => c.endpoint==='POST /tickets').expectedUserId, 'u1')
  assert.match(ui.content('body'), /different@example.test/)
  assert.doesNotMatch(ui.content('body'), /reader@example.test/)
  assert.equal(ui.find('textarea').value, '')
  assert.equal(ui.posts('/tickets').length,1)
})

test('回复返回错误的工单编号时不展示其他内容，重新读取当前工单并保留未送达草稿', async t => {
  const item = {id:'owned',subject:'本人记录',status:'open',createdAt:now,updatedAt:now,
    messages:[{body:'原始消息',by:'user',createdAt:now}]}
  const ui = await open(t,'?view=support',{
    '/tickets':{tickets:[item]},'POST /tickets/owned/reply':{ticket:{...item,id:'other',subject:'不应展示的记录'}}
  })
  ui.find('.ticket-row').click()
  await tick()
  await ui.submit({body:'需要补充'})
  assert.doesNotMatch(ui.content(), /不应展示的记录/)
  assert.match(ui.content(), /本人记录/)
  assert.equal(ui.find('textarea').value, '需要补充')
  assert.equal(ui.posts('/tickets/owned/reply').length,1)
})


for (const delivered of [false, true]) {
  test('新建工单网络中断后，翻页保留提交锁和刷新提示，核对' + (delivered ? '已收录的工单后去重' : '未收录的工单后可重试'), async t => {
    const item = {id:'first',subject:'已有工单',status:'open',createdAt:now,updatedAt:now,
      messages:[{by:'user',body:'此前的说明',createdAt:now}]}
    const payload = {subject:'最新问题',body:'提交后连接中断'}
    const created = {...item,id:'new',subject:payload.subject,messages:[{by:'user',body:payload.body,createdAt:now}]}
    const ui = await open(t,'?view=support',{
      '/tickets': {tickets:[item],nextCursor:'more'},
      '/tickets?before=more': {tickets:[{...item,id:'old',subject:'更早的问题'}]},
      'POST /tickets':error(0,'连接中断，请先刷新查看提交结果','network')
    })
    await ui.submit(payload)
    assert.equal(ui.button('提交工单').disabled,true)
    await ui.click('加载更早')
    assert.equal(ui.all('.ticket-row').length,2)
    assert.equal(ui.button('提交工单').disabled,true)
    assert.match(ui.content('form [role=alert]'), /刷新.*核对/)
    assert.equal(ui.find('textarea').value,payload.body)
    ui.find('form').requestSubmit()
    await tick()
    assert.equal(ui.posts('/tickets').length,1)
    ui.responses['/tickets'] = {tickets:delivered ? [created,item] : [item]}
    await ui.click('刷新核对','form')
    assert.equal(ui.button('提交工单').disabled,false)
    assert.doesNotMatch(ui.content('form'), /刷新核对/)
    assert.equal(ui.find('textarea').value,delivered ? '' : payload.body)
    assert.equal(ui.find('input[name=subject]').value,delivered ? '' : payload.subject)
    assert.equal(ui.posts('/tickets').length,1)
    if (!delivered) {
      ui.responses['POST /tickets'] = {ticket:created}
      await ui.click('提交工单')
      assert.match(ui.content('.messages'),/提交后连接中断/)
      assert.equal(ui.posts('/tickets').length,2)
    }
  })
}
