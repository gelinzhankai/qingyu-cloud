import { groups } from './ui.js'
import { settings } from './identity.js'
import { subscription } from './subscription.js'
import { plansPage, checkout, ordersPage } from './orders.js'
import { deviceIndex, guide, network, support } from './support.js'

const pages = {
  overview: [subscription, 'subscription', 'orders', 'info'],
  subscription: [subscription, 'subscription', 'orders'],
  plans: [plansPage, 'subscription', 'orders', 'plans'],
  checkout: [checkout, 'subscription', 'orders', 'plans'],
  orders: [ordersPage, 'orders', 'subscription'],
  guide: [guide, 'subscription'],
  apps: [network, 'info'],
  status: [network, 'info'],
  support: [support, 'tickets'],
  settings: [settings, 'sessions']
}

export function route(location) {
  const args = new URLSearchParams(location.search)
  const plan = args.get('plan')
  if (plan && ['light', 'plus', 'max'].includes(plan)) return {view: 'checkout', plan}
  const view = args.get('view')
  if (!groups.flat().some(([key]) => key === view)) return {view: 'overview'}
  return {view, device: deviceIndex(args.get('device'))}
}

export function address(view, plan) {
  if (view === 'overview') return '/account/'
  return '/account/?' + new URLSearchParams(view === 'checkout' ? {plan} : {view})
}

async function historyPage(request, key, signal, earlier = {}) {
  const before = earlier.nextCursor
  const path = '/' + key + (before ? '?before=' + encodeURIComponent(before) : '')
  const response = await request(path, undefined, {signal})
  if (key === 'tickets' && (!Array.isArray(response?.tickets) ||
    response.tickets.some(ticket => !ticket?.id || !Array.isArray(ticket.messages)))) {
    throw new Error('工单记录不完整，请重试。')
  }
  const cursor = typeof response.nextCursor === 'string' ? response.nextCursor : ''
  const rows = [...(earlier[key] || []), ...(response[key] || [])]
  const unique = new Map()
  for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row)
  return {
    [key]: Array.from(unique.values()),
    nextCursor: cursor !== before ? cursor : '',
    loadedPages: (earlier.loadedPages || 0) + 1
  }
}

export function older(request, state, signal) {
  return historyPage(request, state.view === 'support' ? 'tickets' : 'orders', signal, state)
}

export async function readPage(request, state, signal) {
  const [, ...keys] = pages[state.view]
  const data = await Promise.all(keys.map(async key => {
    if (key === 'orders' || key === 'tickets') {
      let records = await historyPage(request, key, signal)
      // A refresh of a detail may need the already visited pages. A reply can
      // also have moved that ticket to the front since it was opened.
      while (state.detail && !signal.aborted && records.nextCursor && records.loadedPages < state.loadedPages &&
        !records[key].some(record => record.id === state.detail)) {
        records = await historyPage(request, key, signal, records)
      }
      return records
    }
    const response = await request('/' + key, undefined, {signal})
    return {[key]: ['subscription','info'].includes(key) ? response : response[key] ?? []}
  }))
  const page = Object.assign({}, ...data)
  if (page.plans) {
    page.plans = page.plans.filter(p => p.active).sort((a, b) => a.gb - b.gb)
    if (state.view === 'plans' && !page.plans.some(p => p.id === state.selected)) {
      page.selected = (page.plans.find(p => p.id === 'plus') || page.plans[0])?.id
    }
  }
  return page
}

export const content = state => pages[state.view][0](state)
