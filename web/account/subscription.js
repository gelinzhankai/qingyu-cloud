import { esc, icon, money } from '../shared/html.js'
import { action, badge, blank, field, link, refresh, stamp, title } from './ui.js'

export function unfinished(orders) {
  return orders.find(o => o.status === 'pending' || o.status === 'approved')
}
export function current(sub) {
  return sub.status !== 'expired' && sub.status !== 'none' && sub.current
}
export function lastPlan(sub) {
  return current(sub) && sub.periods.reduce((latest, p) => p.endAt > latest.endAt ? p : latest, sub.current).plan.id
}

export function meterExpired(sub) {
  return sub.meterExpiresAt !== undefined &&
    (!Number.isSafeInteger(sub.meterExpiresAt) || sub.meterExpiresAt * 1000 <= Date.now())
}

export function canImport(sub) {
  return sub.status === 'active' && sub.canAccess && !sub.disabled && !meterExpired(sub) &&
    sub.current?.endAt * 1000 > Date.now()
}

export function importNotice(sub) {
  if (sub.disabled) return '本期配置已永久停用。如需了解原因，请联系支持。'
  if (sub.status === 'exhausted') return '本期流量已用尽。提前续费不会重置本期流量。'
  if (sub.status === 'none') return '请先开通月付套餐。'
  if (sub.status === 'expired') return '订阅已到期，请重新开通。'
  if (meterExpired(sub)) return '计量同步暂时中断。页面保留最近一次读数，请稍后刷新。'
  return '交付或用量核验尚未完成，请稍后刷新。'
}

function gb(bytes) {
  if (bytes <= 0) return '0'
  const amount = bytes / 2 ** 30
  return amount < 0.01 ? '不足 0.01' : String(Number(amount.toFixed(2)))
}
export function remaining(sub) {
  return sub.usedBytes == null ? null : gb(Math.max(0, sub.current.plan.gb * 2 ** 30 - sub.usedBytes))
}

export function pendingNotice(order) {
  if (!order) return ''
  const status = order.status === 'approved' ? '已通过审核，待交付' : '申请已提交，待审核'
  return `<button type="button" class="notice" data-action="order" data-value="${esc(order.id)}">
    ${icon('clock')}<span>${esc(order.plan.name)} · ${esc(order.plan.gb)} GB / 月，${status}</span>${icon('arrow-right')}</button>`
}

export function accessPanel(format = 'url', fixed = false) {
  const caption = format === 'clashUrl' ? 'Clash' : '通用'
  return `<section class="access" aria-label="订阅地址"><div class="panel-title"><h2>导入订阅</h2>
    ${fixed ? badge(caption + ' 格式') : `<select name="format" aria-label="订阅格式">
      <option value="url">通用订阅</option><option value="clashUrl"${format === 'clashUrl' ? ' selected' : ''}>Clash 订阅</option>
    </select>`}</div>
    <p>订阅地址和二维码仅供本人使用。请勿分享或发送给客服。</p>
    <div class="actions">${action('copy', '复制订阅', 'primary', 'copy', fixed ? format : '')}
    ${action('qr', '二维码', 'ghost', '', fixed ? format : '')}</div>
  </section>`
}

function quota(sub) {
  const {plan, endAt} = sub.current
  const left = remaining(sub)
  const exhausted = sub.status === 'exhausted'
  const status = sub.disabled ? '已停用' : exhausted ? '已用尽' : meterExpired(sub) ? '计量中断'
    : canImport(sub) && left !== null ? '使用中' : '待同步'
  const historical = sub.disabled || meterExpired(sub)
  return `<section class="usage-panel"><div class="quota-head"><span>${historical ? '最近记录的剩余流量' : '本周期剩余流量'}</span>${badge(status, status === '使用中' ? 'good' : 'wait')}</div>
    ${left !== null ? `<div class="big-num">${left}<span>GB</span></div>
      <progress class="allowance" aria-label="本期剩余流量" max="${esc(plan.gb)}" value="${Math.max(0, plan.gb - sub.usedBytes / 2 ** 30)}"></progress>
      <div class="meter-note"><span>已用 ${gb(sub.usedBytes)} GB</span><span>共 ${esc(plan.gb)} GB</span></div>`
      : sub.disabled ? '<div class="syncing"><b>暂无用量记录</b></div>'
        : `<div class="syncing">${icon('refresh-cw')}<b>用量待同步</b><span>核对本期用量后会显示剩余额度。</span></div>`}
    <div class="quota-foot"><div>${icon('calendar-clock')}<span>${endAt < sub.expiresAt ? '下次重置' : '本期结束'}<strong>${stamp(endAt)}</strong></span></div>${refresh()}</div>
    <p class="last-sync">${sub.syncedAt ? '最近同步时间 ' + stamp(sub.syncedAt) : '暂未取得同步记录'}${exhausted ? ' · 本期服务暂停' : ''}</p>
    ${canImport(sub) ? link('guide', '连接设备', 'primary mobile-connect', 'monitor-smartphone') : ''}
  </section>`
}

function summary(sub, waiting, details) {
  const plan = sub.current.plan
  return `<section class="summary-panel"><div class="panel-title"><h2>${details ? '当前套餐' : '我的订阅'}</h2>
    ${details ? link('orders', '订单记录', 'sub-link', 'chevron-right') : link('subscription', '详情', 'sub-link', 'chevron-right')}</div>
    <div class="plan-name">${esc(plan.name)}月付 <span>${esc(plan.gb)} GB / 月</span></div>
    <dl class="sub-data">${field('服务到期', stamp(sub.expiresAt))}${field('续费方式', '手动续费')}
      ${details ? field('本期参考价', money(plan.priceFen) + ' / 月') : ''}</dl>
    <div class="actions">${waiting ? action('order', '查看申请', 'ghost', 'receipt', waiting.id)
      : action('checkout', details ? '手动续费' : '续费一个月', 'primary', '', lastPlan(sub)) + link('plans', '更换套餐', 'ghost')}</div>
  </section>`
}

function timeline(sub) {
  if (!sub.periods.length) return ''
  return `<section class="timeline"><h2>已购周期</h2><ul>${sub.periods.map(p => {
    const active = sub.current?.orderId === p.orderId
    const phase = active ? '本期' : p.startAt > (sub.current?.startAt ?? Infinity) ? '已预约' : '已结束'
    return `<li><div><strong>${stamp(p.startAt)}</strong><small>至 ${stamp(p.endAt)}</small></div>
      <span>${esc(p.plan.name)} · ${esc(p.plan.gb)} GB / 月</span>${badge(phase, active ? 'good' : '')}</li>`
  }).join('')}</ul>
    <p>每月按开通日同一时间重置流量。遇到短月取月末，之后恢复原开通日。余量不结转，以上均为北京时间。</p></section>`
}

function shortcuts() {
  const items = [['guide', 'monitor-smartphone', '连接设备', '选择设备和客户端'], ['apps', 'globe', '应用解锁', '查看最近的检测结果'], ['support', 'message-circle', '提交工单', '咨询订阅或连接问题']]
  return `<section class="shortcuts"><h2>快捷操作</h2>${items.map(([view, glyph, text, desc]) =>
    `<button type="button" data-action="navigate" data-value="${view}"><span class="quick-icon">${icon(glyph)}</span>
      <span>${text}<small>${desc}</small></span>${icon('chevron-right')}</button>`).join('')}</section>`
}

function empty(sub, waiting) {
  if (waiting) {
    const approved = waiting.status === 'approved'
    return blank(approved ? '已通过审核，待交付' : '开通申请正在审核',
      approved ? '配置交付并同步用量后，即可导入订阅。' : '审核和交付进度会显示在订单记录中。',
      action('order', '查看申请', 'primary', 'arrow-right', waiting.id))
  }
  const expired = sub.status === 'expired'
  return blank(expired ? '订阅已到期' : '开始你的第一份订阅',
    expired ? '当前服务已暂停。重新开通后，按新的开通日重置每月流量。' : '按每月用量选择套餐。新周期恢复全额，未使用流量不结转。',
    link('plans', expired ? '重新开通' : '选择月付套餐', 'primary', 'arrow-right'))
}

export function subscription({subscription: sub, orders, view, info, format}) {
  const waiting = unfinished(orders)
  const details = view === 'subscription'
  const active = current(sub)
  const subtitle = active ? `本期 ${stamp(active.startAt)} 至 ${stamp(active.endAt)} · 北京时间` : ''
  const welcome = `<div class="welcome">${title(details ? '我的订阅' : '账户概览', subtitle)}
    ${active && canImport(sub) ? link('guide', '连接设备', 'primary', 'monitor-smartphone') : refresh()}</div>`
  const notice = info?.notice ? `<section class="notice">${icon('bell')}<span>${esc(info.notice)}</span></section>` : ''
  if (!active) return welcome + notice + empty(sub, waiting) + (details ? timeline(sub) : '')
  const access = canImport(sub)
    ? accessPanel(format)
    : `<section class="access"><h2>${sub.disabled ? '本期订阅已停用' : '暂时无法导入订阅'}</h2><p>${importNotice(sub)}</p>
        ${link('support', '联系支持', 'sub-link', 'arrow-right')}</section>`
  return welcome + notice + pendingNotice(waiting) + `<div class="two dash-top">${quota(sub)}${summary(sub, waiting, details)}</div>
    ${details ? access + timeline(sub) : `<div class="two dash-bottom">${access}${shortcuts()}</div>`}`
}
