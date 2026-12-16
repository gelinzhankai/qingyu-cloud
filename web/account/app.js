import { action, alert, door, shell, sidebarToggle, spinner, unavailable } from './ui.js'
import { auth, lengthHint, operator, recovery, validateIdentity } from './identity.js'
import { address, content, older, readPage, route } from './page.js'
import { unfinished } from './subscription.js'
import { compare, estimate } from './orders.js'
import { guide, observationExpires, validateTicket } from './support.js'
import { authorize, closeDialog, confirm } from './dialog.js'

function freshState() {
  return {
    user: null, compact: false, view: 'overview', device: 0, client: 1, step: 0,
    selected: '', chosen: 0, scale: 130, detail: '', requestId: '', saving: '',
    drafts: new Map(), uncertain: new Map(), nextCursor: '', loadedPages: 0
  }
}

function requestID(crypto) {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function interrupted(error) {
  return error.code === 'invalid_response' && error.status >= 200 && error.status < 300
}

function receipt(condition) {
  if (!condition) throw Object.assign(new Error('回执不完整，请重新核对。'), {status: 200, code: 'invalid_response'})
}

export function mountAccount(root, transport) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const find = selector => root.querySelector(selector)
  let state = freshState()
  let read, identityCheck, accessRequest, writing = false, timer, toastTimer
  const dialog = () => find('dialog')

  function request(path, body, options = {}) {
    if (!state.user || path === '/session') return transport(path, body, options)
    return transport(path, body, {...options, expectedUserId: state.user.id})
  }

  function notify(message) {
    const tip = find('.toast')
    if (!tip) return
    tip.textContent = message
    win.clearTimeout(toastTimer)
    toastTimer = win.setTimeout(() => { tip.textContent = '' }, 3200)
  }

  function paint(html, focus = 'main') {
    closeDialog(dialog())
    win.clearTimeout(timer)
    doc.body.classList.remove('drawer-open')
    root.innerHTML = html + '<dialog aria-labelledby="prompt"></dialog><div class="toast" role="status"></div>'
    const heading = find('nav [aria-current=page]')?.textContent || find('h1')?.textContent || '用户中心'
    doc.title = heading + ' · 轻羽云'
    const target = find(focus) || find('main')
    target?.focus({preventScroll: true})
    if (focus === 'main') doc.documentElement.scrollTop = 0
  }

  function render(focus) {
    paint(shell(state, content(state)), focus)
    const form = find('form[data-form=ticket], form[data-form=reply]')
    if (form) {
      const key = form.dataset.form === 'reply' ? state.detail : ''
      for (const [name, value] of Object.entries(state.drafts.get(key) || {})) {
        const input = form.elements.namedItem(name)
        if (input) input.value = value
      }
      showUnconfirmedTicket(form)
    }
    // Prevent an idle document from indefinitely showing an old observation or
    // an expired period. HTTP authorization is always checked again on access.
    if (['status', 'apps'].includes(state.view)) {
      const next = observationExpires(state)
      if (next) timer = win.setTimeout(() => render('[aria-pressed=true]'), Math.max(1, next - Date.now()))
    } else if (['overview', 'subscription', 'guide', 'checkout', 'plans'].includes(state.view)) {
      const until = (state.subscription?.current?.endAt || 0) * 1000 - Date.now()
      if (until > 0) timer = win.setTimeout(() => load(), Math.min(2147483647, until + 1000))
    }
  }

  function login(message = '') {
    read?.abort()
    accessRequest?.abort()
    state = freshState()
    paint(auth('login', route(win.location), message))
  }

  function rememberDraft() {
    const form = find('form[data-form=ticket], form[data-form=reply]')
    if (!form) return
    const key = form.dataset.form === 'reply' ? state.detail : ''
    state.drafts.set(key, Object.fromEntries(new win.FormData(form)))
  }

  // Loading earlier pages does not verify whether the latest write arrived.
  // Rebuild the warning and the disabled state together, including on redraw.
  function showUnconfirmedTicket(form) {
    if (!form || !state.uncertain.has(state.detail)) return
    form.querySelector('[type=submit]').disabled = true
    const warning = form.querySelector('.feedback')
    warning.textContent = '连接中断，请刷新最新工单并核对提交结果，避免重复发送。'
    warning.insertAdjacentHTML('beforeend', action('refresh', '刷新核对', 'link', 'refresh-cw'))
  }

  // Ticket writes have no request id. If the response is lost, the user must
  // check the newest thread before sending again. Only clear matching drafts.
  function reconcileTickets(tickets) {
    for (const [id, sent] of state.uncertain) {
      const draft = state.drafts.get(id)
      const previous = state.tickets.find(t => t.id === id)
      const delivered = id
        ? tickets.find(t => t.id === id)?.messages.slice(previous?.messages.length || 0)
          .some(m => m.by === 'user' && m.body === sent.body)
        : tickets.some(t => !state.tickets.some(old => old.id === t.id) &&
          t.subject === sent.subject && t.messages[0]?.body === sent.body)
      if (delivered && draft?.body.trim() === sent.body && draft?.subject?.trim() === sent.subject) {
        state.drafts.delete(id)
      }
    }
    state.uncertain.clear()
  }

  // The cookie can belong to another account when a background tab returns.
  // Keep private content hidden until its owner has been verified again.
  async function verifyOwner() {
    identityCheck?.abort()
    accessRequest?.abort()
    if (dialog()?.dataset.private) closeDialog(dialog())
    const check = identityCheck = new AbortController()
    const previous = state.user
    root.inert = true
    root.setAttribute('data-checking', '')
    try {
      const {user} = await request('/session', undefined, {signal: check.signal})
      if (check.signal.aborted || previous !== state.user) return
      if (!user && !previous) return
      if (!user) return login('会话已过期，请重新登录。')
      if (user.id !== previous?.id || user.role !== previous?.role) {
        state = freshState()
        state.user = user
        return await load()
      }
    } catch {
      if (check.signal.aborted || previous !== state.user) return
      read?.abort()
      state = freshState()
      paint(door(unavailable('暂时无法核对登录状态，请重新连接。')))
    } finally {
      if (identityCheck === check) {
        root.inert = false
        root.removeAttribute('data-checking')
      }
    }
  }

  async function load(identify = false) {
    read?.abort()
    const {signal} = read = new AbortController()
    const current = route(win.location)
    try {
      if (identify) {
        state = freshState()
        paint(door(spinner()))
        const {user} = await request('/session', undefined, {signal})
        if (signal.aborted) return
        state.user = user
        state.device = current.device || 0
      }
      if (!state.user) return login()
      if (state.user.role !== 'user') return paint(operator())
      state.view = current.view
      if (current.plan) state.selected = current.plan
      state.requestId = ''
      state.chosen = 0
      paint(shell(state, spinner()))
      const page = await readPage(request, state, signal)
      if (signal.aborted) return
      if (page.tickets) reconcileTickets(page.tickets)
      Object.assign(state, page)
      render()
    } catch (error) {
      if (signal.aborted) return
      if (!identify && error.status === 401 && error.code === 'account_changed') return load(true)
      if (error.status === 401) return login('会话已过期，请重新登录。')
      const layout = state.user ? html => shell(state, html) : door
      paint(layout(unavailable(error.message)))
    }
  }
  function go(view, plan) {
    rememberDraft()
    state.detail = ''
    win.history.pushState(null, '', address(view, plan))
    return load()
  }

  async function loadOlder(button) {
    if (!state.nextCursor) return
    const owner = state
    const {signal} = read
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    try {
      const more = await older(request, state, signal)
      if (!button.isConnected || signal.aborted || state !== owner || writing) return
      rememberDraft()
      Object.assign(state, more)
      render('[data-action=older]')
    } catch (error) {
      if (!signal.aborted) report(error, button)
    } finally {
      button.disabled = false
      button.removeAttribute('aria-busy')
    }
  }

  function openRecord(view, record, fromList = false) {
    if (fromList) {
      rememberDraft()
      win.history.pushState(null, '', address(view))
    } else if (state.view !== view) win.history.replaceState(null, '', address(view))
    const list = view === 'orders' ? 'orders' : 'tickets'
    if (!fromList) state[list] = [record, ...(state[list] || []).filter(m => m.id !== record.id)]
    state.view = view
    state.detail = record.id
    render()
  }

  function drawer(open) {
    const desk = find('.desk')
    if (!desk) return
    doc.body.classList.toggle('drawer-open', open)
    desk.classList.toggle('drawer', open)
    find('.workspace').inert = open
    find('.drawer-trigger').setAttribute('aria-expanded', String(open))
    find(open ? '.exit-menu' : '.drawer-trigger').focus({preventScroll: true})
  }
  function report(error, source) {
    if (!source.isConnected) return
    if (error.status === 401 && error.code === 'account_changed') return load(true)
    if (error.status === 401 && state.user && error.code !== 'credentials') {
      login('会话已过期，请重新登录。')
      return
    }
    if (error.status !== undefined) {
      source.querySelectorAll('input[type=password]').forEach(input => { input.value = '' })
      const hint = source.querySelector('#password-length')
      if (hint) hint.textContent = ''
    }
    if (error.status === 403 && ['copy','qr'].includes(source.dataset.action)) {
      state.subscription.canAccess = false
      source.closest('.access')?.remove()
    }
    const area = find('dialog[open] .feedback') || source?.closest('form')?.querySelector('.feedback') || find('.feedback')
    if (!area) return
    const conflict = error.status === 409 && state.user
    area.textContent = error.message || '未能完成操作，请稍后再试。'
    if (error.status === 429 && !area.textContent.includes('稍后')) area.append(' 请稍后再试。')
    if (conflict || (state.user && error.status === 403)) {
      area.insertAdjacentHTML('beforeend', action('refresh', '刷新', 'link', 'refresh-cw'))
    }
    area.focus()
  }

  async function checkInterruptedWrite(source) {
    const mode = source.dataset.form
    const key = source.dataset.action
    if (key === 'apply') {
      state.detail = ''
      win.history.replaceState(null, '', address('orders'))
    }
    if (mode === 'reply' || mode === 'ticket') rememberDraft()
    const identity = ['register', 'recover', 'login', 'password'].includes(mode) || key === 'logout'
    await load(identity)
    const area = find('.feedback')
    if (area) {
      area.textContent = ['register','recover','password'].includes(mode)
        ? '没有收到完整回复。若未保存新恢复码，请先尝试用新密码登录，再到账号设置修改密码，生成新的恢复码。'
        : '没有收到完整回复，已重新读取记录。请核对最新状态后再操作。'
      area.focus()
    }
  }

  async function write(source, operation) {
    if (writing || root.inert) return
    if (source.matches('form') && state.view === 'support' && state.uncertain.has(state.detail)) return
    writing = true
    const button = source.matches('button') ? source : source.querySelector('button[type=submit]')
    root.querySelectorAll('.feedback').forEach(el => el.replaceChildren())
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    try {
      await operation()
    } catch (error) {
      if (source.isConnected && interrupted(error)) await checkInterruptedWrite(source)
      else await report(error, source)
    } finally {
      if (button.isConnected) {
        const stale = state.view === 'checkout' && button.dataset.action === 'apply' && find('.feedback [data-action=refresh]')
        button.disabled = !!stale
        button.removeAttribute('aria-busy')
        showUnconfirmedTicket(find('form[data-form=ticket], form[data-form=reply]'))
      }
      writing = false
    }
  }

  async function sendForm(form) {
    const mode = form.dataset.form
    const values = Object.fromEntries(new win.FormData(form))
    if (mode === 'ticket' || mode === 'reply') {
      const path = mode === 'ticket' ? '/tickets' : '/tickets/' + encodeURIComponent(state.detail) + '/reply'
      const payload = validateTicket(values)
      let result
      try {
        result = await request(path, payload)
        const ticket = result.ticket
        receipt(ticket?.id && Array.isArray(ticket.messages) &&
          (mode === 'ticket' ? ticket.subject === payload.subject : ticket.id === state.detail) &&
          ticket.messages.at(-1)?.by === 'user' && ticket.messages.at(-1)?.body === payload.body)
      } catch (error) {
        if (form.isConnected && (error.status === 0 || interrupted(error))) state.uncertain.set(state.detail, payload)
        throw error
      }
      if (!form.isConnected) return
      state.drafts.delete(state.detail)
      openRecord('support', result.ticket)
      return
    }
    const result = await request('/' + mode, validateIdentity(form, values))
    if (!form.isConnected) return
    if (mode === 'login' || mode === 'register') receipt(result.user?.id && result.user.email)
    if (mode !== 'login') receipt(typeof result.recoveryCode === 'string' && result.recoveryCode.length > 0)
    form.reset()
    if (result.user) state.user = result.user
    if (mode === 'login') {
      state.device = route(win.location).device || 0
      return load()
    }
    state.saving = mode
    paint(recovery(mode, result.recoveryCode))
  }

  async function mutate(key, value) {
    const owner = state
    if (key === 'logout') {
      if (find('.drawer')) drawer(false)
      receipt((await request('/logout', {})).ok === true)
      if (state !== owner) return
      win.history.replaceState(null, '', '/account/')
      return login('已退出登录。')
    }
    if (key === 'copy-code') {
      try {
        await win.navigator.clipboard.writeText(find('code').textContent)
        notify('已复制恢复码，请妥善保存。')
      } catch {
        const range = doc.createRange()
        range.selectNodeContents(find('code'))
        win.getSelection().removeAllRanges()
        win.getSelection().addRange(range)
        throw new Error('已选中恢复码，请手动复制。')
      }
      return
    }
    if (key === 'apply') {
      const plan = state.plans.find(p => p.id === state.selected)
      if (unfinished(state.orders) || !plan) return load()
      state.requestId ||= requestID(win.crypto)
      const {order} = await request('/orders', {planId: plan.id, version: plan.version, requestId: state.requestId})
      if (state !== owner) return
      receipt(order?.id && order.plan?.id === plan.id && order.plan.version === plan.version)
      openRecord('orders', order)
      return
    }
    if (key === 'copy' || key === 'qr') {
      if (!state.subscription.canAccess || state.subscription.status !== 'active') return load()
      const format = value || find('select[name=format]').value
      accessRequest = new AbortController()
      const {signal} = accessRequest
      const select = find('select[name=format], select[name=client]')
      if (select) select.disabled = true
      try {
        await authorize({request, method: key, format, dialog: dialog(), notify, signal})
      } catch (error) {
        if (!signal.aborted) throw error
      } finally {
        if (select) select.disabled = false
      }
      return
    }
    const id = encodeURIComponent(value)
    if (key === 'confirm-cancel') {
      const {order} = await request('/orders/' + id + '/cancel', {})
      receipt(order?.id === value && order.status === 'cancelled')
      if (state === owner) openRecord('orders', order)
    } else if (key === 'confirm-revoke') {
      receipt((await request('/sessions/' + id + '/revoke', {})).ok === true)
      if (state === owner) await load()
    } else if (key === 'confirm-close-ticket') {
      const {ticket} = await request('/tickets/' + id + '/close', {})
      receipt(ticket?.id === value && ticket.status === 'closed' && Array.isArray(ticket.messages))
      if (state === owner) {
        state.drafts.delete(state.detail)
        openRecord('support', ticket)
      }
    }
  }

  function guideStep(focus) {
    find('.subview').innerHTML = alert() + guide(state)
    const target = find(focus)
    target.focus({preventScroll: true})
    target.scrollIntoView?.({block: 'nearest'})
  }

  function click(button) {
    const {action: key, value} = button.dataset
    switch (key) {
      case 'auth':
        return paint(auth(value, route(win.location), '', find('input[name=email]').value))
      case 'saved': {
        const mode = state.saving
        state.saving = ''
        if (mode === 'recover') return login('密码已重置，请重新登录。')
        if (mode === 'register') state.device = route(win.location).device || 0
        return load()
      }
      case 'retry': return load(!state.user)
      case 'older': return loadOlder(button)
      case 'refresh':
        rememberDraft()
        return load()
      case 'navigate': return go(value)
      case 'drawer': return drawer(true)
      case 'dismiss': return drawer(false)
      case 'collapse':
        state.compact = !state.compact
        find('.desk').classList.toggle('collapsed', state.compact)
        button.outerHTML = sidebarToggle(state.compact)
        return find('.collapse-side').focus()
      case 'choose':
        state.selected = value
        find('#compare').innerHTML = compare(state)
        return find('.choices [aria-pressed=true]').focus({preventScroll: true})
      case 'checkout': return go('checkout', value)
      case 'order':
      case 'ticket': {
        const view = key === 'order' ? 'orders' : 'support'
        const record = state[view === 'orders' ? 'orders' : 'tickets'].find(m => m.id === value)
        return openRecord(view, record, true)
      }
      case 'revoke':
      case 'cancel':
      case 'close-ticket': return confirm(dialog(), key, value || state.detail)
      case 'dismiss-dialog': return closeDialog(dialog())
      case 'device':
        state.device = Number(value)
        state.client = 1
        state.step = 0
        return guideStep('.tiles [aria-pressed=true]')
      case 'step':
        state.step = Number(value)
        return guideStep('[aria-current=step]')
      case 'inspect':
        state.chosen = Number(value)
        return render('[aria-pressed=true]')
      default: return write(button, () => mutate(key, value))
    }
  }
  root.addEventListener('submit', event => {
    event.preventDefault()
    write(event.target, () => sendForm(event.target))
  })
  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]')
    if (!button || button.disabled || writing || root.inert) return
    click(button)
  })
  root.addEventListener('input', ({target}) => {
    if (target.name === 'password' && find('#password-length')) {
      find('#password-length').textContent = lengthHint(target.value)
    }
    if (target.name !== 'usage') return
    state.scale = Number(target.value)
    target.setAttribute('aria-valuetext', state.scale + ' GB')
    find('#estimate').innerHTML = estimate(state)
  })
  root.addEventListener('change', ({target}) => {
    if (target.name === 'client') {
      state.client = Number(target.value)
      state.step = 0
      guideStep('[name=client]')
    }
  })
  root.addEventListener('cancel', event => {
    event.preventDefault()
    if (!writing) closeDialog(dialog())
  }, true)
  win.addEventListener('focus', () => {
    if (!doc.hidden && state.user) verifyOwner()
  })
  win.addEventListener('qy-session-change', () => {
    if (!doc.hidden) verifyOwner()
    else if (state.user) {
      accessRequest?.abort()
      closeDialog(dialog())
    }
  })
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) {
      accessRequest?.abort()
      if (dialog()?.dataset.private) closeDialog(dialog())
      if (state.user) {
        root.inert = true
        root.setAttribute('data-checking', '')
      }
    } else if (state.user) verifyOwner()
    else {
      root.inert = false
      root.removeAttribute('data-checking')
    }
  })
  doc.addEventListener('keydown', event => {
    if (!find('.drawer') || dialog()?.open) return
    if (event.key === 'Escape') drawer(false)
    if (event.key !== 'Tab') return
    const items = root.querySelectorAll('.rail-nav a, .rail-nav button:not([disabled])')
    const first = items[0], last = items[items.length - 1]
    if (doc.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const target = event.shiftKey ? last : first
      target.focus()
    }
  })
  win.matchMedia?.('(min-width: 901px)').addEventListener('change', event => {
    if (event.matches && find('.drawer')) drawer(false)
  })
  win.addEventListener('popstate', () => {
    if (!state.saving && !writing) {
      rememberDraft()
      state.detail = ''
      load()
    }
  })
  win.addEventListener('pagehide', () => {
    read?.abort()
    identityCheck?.abort()
    accessRequest?.abort()
    win.clearTimeout(timer)
    state = freshState()
    root.inert = false
    root.removeAttribute('data-checking')
    closeDialog(dialog())
    root.replaceChildren()
  })
  win.addEventListener('pageshow', event => {
    if (event.persisted) load(true)
  })
  return load(true)
}
