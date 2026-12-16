import { esc, icon, dateTime } from '../shared/html.js'

export const groups = [
  [['overview', '账户概览', 'layout-dashboard'], ['subscription', '我的订阅', 'package-check'],
    ['plans', '订阅套餐', 'shopping-bag'], ['orders', '订单记录', 'receipt']],
  [['guide', '连接设备', 'monitor-smartphone'], ['apps', '应用解锁', 'globe'],
    ['status', '线路状态', 'activity'], ['support', '帮助与工单', 'message-circle']],
  [['settings', '账号设置', 'settings']]
]
const brand = `<a href="/" class="brand" aria-label="轻羽云首页"><img src="/assets/cobalt.png" alt="" width="46" height="46" draggable="false"><strong>轻羽云</strong></a>`
const home = `<a href="/" class="sub-link">返回首页${icon('arrow-up-right')}</a>`

export function action(key, title, style = 'primary', symbol = '', value = '') {
  return `<button type="button" class="${style}" data-action="${key}" data-value="${esc(value)}">${esc(title)}${symbol ? icon(symbol) : ''}</button>`
}
export const link = (view, title, style = 'link', symbol = '') => action('navigate', title, style, symbol, view)
export const submit = title => `<button type="submit" class="primary">${title}${icon('arrow-right')}</button>`
export const badge = (label, style = '') => `<span class="badge ${style}">${esc(label)}</span>`
export const field = (label, value) => `<div class="pair"><dt>${label}</dt><dd>${esc(value)}</dd></div>`
export const stamp = sec => sec ? dateTime(sec) : '待确认'
export const tip = message => `<p class="hint">${icon('info')}<span>${esc(message)}</span></p>`
export const title = (text, subtitle = '') => `<div class="page-title"><h1>${esc(text)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>`
export const alert = () => '<div class="feedback" role="alert" tabindex="-1"></div>'
export const refresh = () => action('refresh', '刷新', 'sub-link', 'refresh-cw')
export const blank = (headline, description, cta = '') => `<section class="blank"><img src="/assets/mist.webp" width="225" height="225" alt="" draggable="false">
  <h2>${esc(headline)}</h2><p>${esc(description)}</p>${cta}</section>`

export function sidebarToggle(compact) {
  return `<button type="button" class="collapse-side" data-action="collapse" aria-controls="sidebar" aria-expanded="${!compact}" aria-label="${compact ? '展开侧栏' : '折叠侧栏'}">${icon(compact ? 'panel-left-open' : 'panel-left-close')}</button>`
}

export function shell({user, compact, view}, body) {
  const selected = view === 'checkout' ? 'plans' : view
  const name = groups.flat().find(item => item[0] === selected)[1]
  const headings = ['订阅服务', '连接与支持', '']
  const nav = groups.map((items, i) => `<section>${headings[i] ? `<h2>${headings[i]}</h2>` : ''}
    ${items.map(([key, text, glyph]) => `<button type="button" data-action="navigate" data-value="${key}" title="${text}" aria-label="${text}" ${key === selected ? 'aria-current="page"' : ''}>
    ${icon(glyph)}<span>${text}</span></button>`).join('')}</section>`).join('')
  return `<div class="desk${compact ? ' collapsed' : ''}">
    <button type="button" class="veil" data-action="dismiss" tabindex="-1" aria-label="收起侧栏"></button>
    <aside id="sidebar" class="rail-nav" aria-label="用户中心">
      <div class="side-brand">${brand}<button type="button" data-action="dismiss" class="exit-menu" aria-label="关闭菜单">${icon('x')}</button></div>
      <nav aria-label="用户中心导航">${nav}</nav>
      <div class="user-block">
        <button type="button" class="profile" data-action="navigate" data-value="settings" aria-label="个人账户">${icon('circle-user-round')}
          <span title="${esc(user.email)}">${esc(user.email)}<small>个人工作区</small></span></button>
        <button type="button" class="logout" title="退出登录" aria-label="退出登录" data-action="logout">${icon('log-out')}</button>
      </div>
    </aside>
    <div class="workspace">
      <header class="worktop"><div class="bar-left">
        ${sidebarToggle(compact)}
        <button type="button" class="drawer-trigger" data-action="drawer" aria-label="打开侧栏" aria-controls="sidebar" aria-expanded="false">${icon('menu')}</button>
        <span class="crumb-prefix">用户中心 ${icon('chevron-right')}</span><span>${name}</span>
      </div><div class="bar-right"><small>北京时间 · UTC+8</small>${home}</div></header>
      <main class="content" tabindex="-1"><div class="subview">${alert()}${body}</div></main>
    </div>
  </div>`
}

export function door(body) {
  return `<header class="entry-header">${brand}${home}</header>
    <main class="door" tabindex="-1"><img src="/assets/cobalt.png" width="66" height="66" alt="" draggable="false">${body}</main>`
}

export const spinner = () => `<p class="waiting" role="status">${icon('refresh-cw')}正在加载…</p>`
export const unavailable = message => `<section class="waiting"><h1>暂时无法加载</h1><p role="alert">${esc(message)}</p>${action('retry', '重试', 'primary', 'refresh-cw')}</section>`
