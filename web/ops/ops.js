import { api } from '../shared/api.js'
import { icon } from '../shared/html.js'
import { blank, desk, drawerKey, forbidden, gate, login, pages, setDrawer } from './layout.js'
import { orders, plans } from './commerce.js'
import { tickets, audit } from './support.js'
import { info } from './info.js'

const renderers = { orders, plans, tickets, info, audit }

// Do not apply an incomplete or unrelated mutation result to the operator's current row.
function confirmsWrite(path, body, result) {
  if (!result || typeof result !== 'object') return false
  if (path === '/logout') return result.ok === true
  if (path === '/login') return !!result.user?.id && !!result.user.email && ['user', 'admin'].includes(result.user.role)
  if (path === '/admin/info') {
    return Number.isSafeInteger(result.version) && result.version > body.version && typeof result.notice === 'string' &&
      ['lines', 'apps'].every(group => Array.isArray(result[group]) && result[group].length === body[group].length &&
        result[group].every((row, i) => row?.id === body[group][i].id && Number.isSafeInteger(row.checkedAt)))
  }
  const [, , group, id, action] = path.split('/')
  const matches = row => !!row?.id && encodeURIComponent(row.id) === id
  if (group === 'plans') {
    const { plan } = result
    return matches(plan) && Number.isSafeInteger(plan.version) && plan.version > body.version &&
      ['name', 'gb', 'priceFen', 'active'].every(key => plan[key] === body[key])
  }
  if (group === 'orders') return matches(result.order) &&
    result.order.status === (body.decision === 'approve' ? 'approved' : 'rejected')
  if (group === 'tickets') {
    const { ticket } = result
    if (!matches(ticket) || !Array.isArray(ticket.messages)) return false
    if (action === 'close') return ticket.status === 'closed'
    const last = ticket.messages.at(-1)
    return action === 'reply' && ticket.status === 'answered' && last?.by === 'admin' && last.body === body.body
  }
  return false
}

export async function mountOps(root, request = api) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const find = selector => root.querySelector(selector)
  const previous = new Map()
  const replies = new Map()
  let user = null
  let passwordOnly = false
  let view = 'orders'
  let compact = false
  let busy = false
  let revision = 0
  let check = 0

  function notice(text = '', error = false) {
    const message = find('#message')
    if (!message) return
    message.classList.toggle('error', error)
    message.textContent = text
    if (text) message.focus()
  }

  function reset() {
    revision++
    check++
    root.inert = false
    root.removeAttribute('aria-busy')
    previous.clear()
    replies.clear()
    user = null
    compact = false
    busy = false
    delete root.dataset.busy
    root.replaceChildren()
    doc.title = '运营中心 · 轻羽云'
  }

  function denied() {
    reset()
    root.innerHTML = forbidden()
  }

  function signedOut(message = '') {
    reset()
    root.innerHTML = login(passwordOnly)
    notice(message, !!message)
  }

  function failed(error, path, reading) {
    const details = error.message || '网络异常，请重试。'
    const uncertain = !reading && (!error.status || error.status >= 500 ||
      (error.status >= 200 && error.status < 300))
    notice()
    if (error.status === 401 && path !== '/login') {
      signedOut(path === '/logout' ? '' : '会话已失效，请重新登录。')
    } else if (error.status === 403 && path.startsWith('/admin/')) {
      denied()
    } else if (error.status === 409 || reading || uncertain) {
      if (uncertain && !path.startsWith('/admin/')) reset()
      const message = uncertain ? '请重新加载并核对提交结果'
        : error.status === 409 ? '内容已变更，请重新加载后核对' : '读取失败'
      const panel = find('#panel')
      if (panel) {
        // Discard the previous editor and its handlers together with the stale data.
        const replacement = panel.cloneNode(false)
        replacement.innerHTML = blank(message, details, true)
        panel.replaceWith(replacement)
      } else root.innerHTML = gate(blank(message, details, true))
      find('.blank button').focus()
    } else {
      notice(details, true)
    }
  }

  // Serialize writes. Reads may be superseded by navigation, logout or a restored tab.
  async function write(path, body, done) {
    if (busy || root.inert) return
    const current = ++revision
    const checkAtStart = check
    busy = true
    root.dataset.busy = 'true'
    const controls = root.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled')
    for (const control of controls) control.disabled = true
    notice('正在提交…')
    try {
      const result = await request(path, body)
      if (revision !== current) return
      if (!confirmsWrite(path, body, result)) throw new Error('未收到与本次操作匹配的结果。')
      notice()
      await done(result)
    } catch (error) {
      if (revision === current) failed(error, path, false)
    } finally {
      if (revision === current) {
        busy = false
        delete root.dataset.busy
        for (const control of controls) control.disabled = false
        // An overlapping identity check may have returned before the session changed.
        if (user && check !== checkAtStart) await verifyIdentity()
      }
    }
  }

  async function older(cursor) {
    if (busy || root.inert || user?.role !== 'admin') return
    const current = revision
    const path = '/admin/' + view + '?before=' + encodeURIComponent(cursor)
    try {
      const page = await request(path)
      if (current !== revision) return
      if (!Array.isArray(page[view]) || (page.nextCursor && typeof page.nextCursor !== 'string')) {
        throw new Error('未能读取这批记录，请重试。')
      }
      return { items: page[view], nextCursor: page.nextCursor }
    } catch (error) {
      if (current !== revision) return
      if (error.status === 401 || error.status === 403) failed(error, path, true)
      else throw error
    }
  }

  async function visit(next) {
    if (user?.role !== 'admin' || !Object.hasOwn(pages, next)) return
    view = next
    const current = ++revision
    const path = '/admin/' + view
    root.innerHTML = desk(user, view, compact)
    doc.title = pages[view][0] + ' · 轻羽云运营中心'
    find('h1').focus()
    try {
      const result = await request(path)
      if (revision !== current) return
      renderers[view]({ panel: find('#panel'), write, notice, previous, replies, older }, result)
    } catch (error) {
      if (revision === current) failed(error, path, true)
    }
  }

  async function enter({ user: account }) {
    if (!account) return signedOut()
    if (account.role !== 'admin') return denied()
    reset()
    user = account
    return visit('orders')
  }

  async function session() {
    reset()
    const current = revision
    root.innerHTML = gate('<p role="status">正在核验身份…</p>')
    try {
      const result = await request('/session?portal=ops')
      if (revision !== current) return
      passwordOnly = result.adminLogin === 'password'
      await enter(result)
    } catch (error) {
      if (revision === current) failed(error, '/session', true)
    }
  }

  root.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.target
    if (busy || form.id !== 'login') return
    const { email, password, otp } = form.elements
    const body = { email: email.value.trim(), password: password.value }
    password.value = ''
    if (otp) {
      body.otp = otp.value
      otp.value = ''
    }
    write('/login', body, enter)
  })

  root.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button || busy || root.inert || !root.contains(button)) return
    const { act, view: next } = button.dataset
    if (next) return visit(next)
    if (act === 'logout') {
      if (find('.drawer')) setDrawer(root, false)
      return write('/logout', {}, () => signedOut())
    }
    if (act === 'retry') return user ? visit(view) : session()
    if (act === 'menu' || act === 'close-menu') setDrawer(root, act === 'menu')
    if (act === 'compact') {
      compact = !compact
      find('.desk').classList.toggle('compact', compact)
      button.setAttribute('aria-expanded', String(!compact))
      button.setAttribute('aria-label', (compact ? '展开' : '收起') + '侧栏')
      button.innerHTML = icon(compact ? 'panel-left-open' : 'panel-left-close')
    }
  })
  doc.addEventListener('keydown', event => drawerKey(root, event))
  async function verifyIdentity() {
    const current = ++check
    root.inert = true
    root.setAttribute('aria-busy', 'true')
    try {
      const { user: account, adminLogin } = await request('/session?portal=ops')
      if (current !== check) return
      passwordOnly = adminLogin === 'password'
      if (!account) signedOut('会话已失效，请重新登录。')
      else if (account.role !== 'admin' || account.id !== user.id) await enter({ user: account })
    } catch (error) {
      if (current !== check) return
      reset()
      failed(error, '/session', true)
    } finally {
      if (current === check) {
        root.inert = false
        root.removeAttribute('aria-busy')
      }
    }
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible' && user) verifyIdentity()
  })
  win.addEventListener('qy-session-change', () => {
    // The cross-window signal carries no identity. Only trust a fresh server response.
    if (user) verifyIdentity()
    else session()
  })
  win.matchMedia?.('(max-width: 820px)').addEventListener('change', () => {
    if (find('.drawer')) setDrawer(root, false)
  })
  win.addEventListener('pagehide', reset)
  win.addEventListener('pageshow', event => { if (event.persisted) session() })
  await session()
}

const root = globalThis.document?.getElementById('ops')
if (root) mountOps(root)
