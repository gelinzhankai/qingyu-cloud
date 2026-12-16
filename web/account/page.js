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

export async function readPage(request, state, signal) {
  const [, ...keys] = pages[state.view]
  const data = await Promise.all(keys.map(async key => {
    const response = await request('/' + key, undefined, {signal})
    return [key, ['subscription','info'].includes(key) ? response : response[key] ?? []]
  }))
  const page = Object.fromEntries(data)
  if (page.plans) {
    page.plans = page.plans.filter(p => p.active).sort((a, b) => a.gb - b.gb)
    if (state.view === 'plans' && !page.plans.some(p => p.id === state.selected)) {
      page.selected = (page.plans.find(p => p.id === 'plus') || page.plans[0])?.id
    }
  }
  return page
}

export const content = state => pages[state.view][0](state)
