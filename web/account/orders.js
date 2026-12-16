import { esc, icon, money } from '../shared/html.js'
import { action, badge, blank, field, link, refresh, stamp, tip, title } from './ui.js'
import { current, lastPlan, pendingNotice, remaining, unfinished } from './subscription.js'

const kinds = {new: '开通', renew: '续费', change: '换档'}
const phases = {pending: '待审核', approved: '待交付', rejected: '未通过', cancelled: '已撤回', delivered: '已交付'}
const features = [['monitor-smartphone', '多台设备共享本期流量'], ['calendar-sync', '按开通日重置，余量不结转'], ['circle-pause', '手动续费，到期不自动扣款']]
const questions = [
  ['什么时候重置流量？', '每月按开通日和开通时间重置。比如 1 月 31 日开通并持续续费，2 月在月末重置，3 月恢复到 31 日。剩余流量不结转。'],
  ['提前续费能立即恢复流量吗？', '提前续费会延长有效期。若本周期已用完，请等下一周期恢复额度。未续费时，到期会暂停服务。'],
  ['更换档位会影响已购买的月份吗？', '已购周期保持原额度，新套餐会在已购服务结束后接上。'],
  ['支持哪些应用？', '可在应用解锁页查看分流与网络连通检测。应用的实际可用性还受账号、地区和授权等因素影响。']
]

export function estimate({plans, selected, scale}) {
  const diff = plans.find(p => p.id === selected).gb - scale
  const enough = plans.find(p => p.gb >= scale)
  const hint = !enough ? '预计用量超过当前在售套餐的最高额度。' : enough.id === selected ? '当前档位能覆盖预计用量。'
    : action('choose', `按用量可选 ${enough.gb} GB`, 'est-choice', 'arrow-right', enough.id)
  return `<div><span>每月预计 <b>${scale} GB</b></span><span class="${diff < 0 ? 'short' : ''}">${diff === 0 ? '刚好够用' : diff > 0 ? `余量约 ${diff} GB` : `还差 ${-diff} GB`}</span></div>
    <div class="est-hint">${hint}</div>`
}

export function compare(state) {
  const {subscription: sub, plans, orders, selected, scale} = state
  const plan = plans.find(p => p.id === selected)
  const waiting = unfinished(orders)
  const kind = current(sub) ? (lastPlan(sub) === selected ? '续费' : '换档') : '订阅'
  const choices = plans.map(p => `<button type="button" data-action="choose" data-value="${esc(p.id)}" aria-pressed="${p.id === selected}">
    <i>${p.id === selected ? icon('check') : ''}</i><strong>${esc(p.gb)} <small>GB</small></strong>
    <em>${esc(p.name)}</em><span>${money(p.priceFen)} <small>/ 月</small></span></button>`).join('')
  return `<section class="compare-main"><h2>每月流量</h2>
    <div class="choices" role="group" aria-label="选择月付流量">${choices}</div>
    <div class="est"><h2>按使用量试算</h2><div id="estimate" aria-live="polite">${estimate(state)}</div>
      <input name="usage" type="range" min="1" max="${Math.max(350, Math.ceil(plans.at(-1).gb * 1.2))}" step="1" value="${scale}" aria-valuetext="${scale} GB" aria-label="每月用量，单位 GB"></div>
    </section>
    <aside class="bill compare-bill"><div class="bill-hero">
      <img src="/assets/mist.webp" width="240" height="240" alt="" draggable="false">
      <h2>${esc(plan.name)}月付 · ${esc(plan.gb)} GB</h2>
      <div class="plan-cost"><span>¥</span><strong>${money(plan.priceFen).slice(1)}</strong> / 月</div>
      <p>参考月价</p></div>
      <ul>${features.map(([sym, text]) => `<li>${icon(sym)}<span>${text}</span></li>`).join('')}</ul>
      ${current(sub) ? `<div class="plan-start">${kind}将在 ${stamp(sub.expiresAt)} 后接续，本期流量不变。</div>` : ''}
      ${waiting ? action('order', '查看已有申请', 'primary', 'arrow-right', waiting.id)
        : action('checkout', `${kind} ${plan.gb} GB`, 'primary', 'arrow-right', plan.id)}
    </aside>`
}

export function plansPage(state) {
  const page = title('选择月付套餐', '按每月流量选择套餐，核对后提交申请。本次不收款。')
  if (!state.plans.length) return page + blank('暂无在售套餐', '请稍后再来，或通过工单了解详情。', link('support', '联系支持', 'primary'))
  return page + pendingNotice(unfinished(state.orders)) + `<div class="two pay" id="compare">${compare(state)}</div>
    <section class="answers"><h2>订阅常见问题</h2>${questions.map(([q, a]) =>
      `<details><summary>${q}${icon('plus')}</summary><p>${a}</p></details>`).join('')}</section>`
}

export function checkout({plans, subscription: sub, selected, orders}) {
  const waiting = unfinished(orders)
  if (waiting) return title('已有申请正在处理', '同一时间只能有一笔待审核或待交付的申请。') + pendingNotice(waiting)
  const plan = plans.find(p => p.id === selected)
  if (!plan) return title('请重新选择套餐') + blank('所选套餐已下架', '这份申请尚未提交。请选择在售套餐。', link('plans', '重新选择', 'primary'))
  const active = current(sub)
  const kind = active ? (lastPlan(sub) === selected ? '续费' : '换档') : '开通'
  const note = active ? `已购周期保持不变。新周期开始时，额度重置为 ${plan.gb} GB。未使用流量不结转。`
    : '审核通过并完成配置交付后开始计时。按北京时间的开通日重置流量，遇到短月取月末。'
  return `${title('核对' + kind + '申请', '提交后由工作人员审核并安排交付。')}
    <div class="two pay"><section><div class="panel-title"><h2>${esc(plan.name)}月付 · ${esc(plan.gb)} GB</h2>
      ${link('plans', '重新选择')}</div><dl>
      ${field('申请时长', '1 个月')}${field('预计生效', active ? stamp(sub.expiresAt) + ' 接续' : '完成交付时')}
      ${active ? field('本期余量', remaining(sub) === null ? '待同步' : remaining(sub) + ' GB') : ''}
      ${field('续费方式', '手动续费')}</dl>${tip(note)}</section>
    <aside class="bill"><h2>费用明细</h2><dl>${field('参考月价', money(plan.priceFen) + ' / 月')}${field('本次实付', '¥0')}</dl>
      ${action('apply', '提交申请', 'primary', 'arrow-right')}<p>本次不收款，到期不自动扣款。</p></aside></div>`
}

function orderDetail(order, period) {
  const {status, plan, note, id, kind, createdAt, updatedAt} = order
  const message = {
    pending: '工作人员将核对这笔申请。审核开始前可以撤回。',
    approved: '审核已通过，配置待交付。交付完成后请到我的订阅查看。',
    delivered: '配置已交付，实际可用时间及额度请查看我的订阅。',
    cancelled: '本次撤回不会改变已购周期和本期用量。',
    rejected: '请查看审核说明，如有疑问可提交工单。'
  }
  return `<div class="narrow">${title(`${kinds[kind]}申请 · ${phases[status]}`, message[status])}
    <dl>${field('订单编号', id)}${field('申请时间', stamp(createdAt))}${field('更新时间', stamp(updatedAt))}
      ${field('套餐', plan.name + ' · ' + plan.gb + ' GB / 月')}${field('申请时参考价', money(plan.priceFen) + ' / 月')}
      ${field('实付金额', '¥0')}${period ? field('本期开始', stamp(period.startAt)) + field('本期结束', stamp(period.endAt)) : ''}
      ${note ? field('审核说明', note) : ''}</dl>
    <div class="actions">
      ${status === 'pending' ? action('cancel', '撤回申请', 'ghost') : ''}
      ${status === 'delivered' ? link('subscription', '我的订阅', 'primary') : ''}
      ${status === 'rejected' ? link('support', '联系支持', 'ghost') : ''}
      ${link('orders', '返回订单记录', 'sub-link', 'arrow-left')}${refresh()}</div></div>`
}

export function ordersPage({orders, detail, subscription: sub, nextCursor}) {
  const selected = orders.find(o => o.id === detail)
  if (selected) return orderDetail(selected, sub.periods.find(p => p.orderId === detail))
  const heading = `<div class="welcome">${title('订单记录', '查看开通、续费与换档的处理进度。')}${refresh()}</div>`
  if (!orders.length) return heading + blank('还没有订阅申请', '提交申请后，你可以在这里查看审核和交付进度。', link('plans', '选择月付套餐', 'primary', 'arrow-right'))
  return heading + `<div class="order-list">${orders.map(({id, kind, plan, status, createdAt}) =>
    `<button type="button" class="order-row" data-action="order" data-value="${esc(id)}">
      <span>${icon('receipt')}</span><span><b>${kinds[kind]} · ${esc(plan.name)} ${esc(plan.gb)} GB / 月</b><small>${stamp(createdAt)}</small></span>
      <strong>${money(plan.priceFen)}</strong>${badge(phases[status], status === 'delivered' ? 'good' : ['pending','approved'].includes(status) ? 'wait' : '')}
      ${icon('chevron-right')}</button>`).join('')}</div>
    ${nextCursor ? action('older', '加载更早', 'ghost older', 'chevron-down') : ''}
    <p class="footnote">金额为申请时的参考月价，实际支付为零。</p>`
}
