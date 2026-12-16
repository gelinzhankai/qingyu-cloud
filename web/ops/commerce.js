import { dateTime, esc, icon, money } from '../shared/html.js'
import { blank, button, listing } from './layout.js'

const kinds = { new: '首次开通', renew: '手动续费', change: '换档' }
const states = { pending: '待审核', approved: '待交付', rejected: '已退回', cancelled: '已撤回', delivered: '已交付' }
const policy = {
  new: '以实际开通时间为起点，按自然月重置流量。',
  renew: '在已购周期结束后顺延 1 个月，本期流量不提前重置。',
  change: '在已购周期结束后换档，本期额度和余量保持不变。'
}

function deliveryActions(returning, draft) {
  const copy = button('copy-order', '复制订单号', 'ghost', 'copy')
  if (!returning) return `
    <p class="hint">将订单号交给运维，由运维在受信任的命令行核对独立月付配置并交付。交付后请刷新查看。</p>
    <div class="handoff">${copy}<span role="status"></span>${button('return-order', '退回未交付申请', 'tool')}</div>`
  return `
    <div class="handoff">${copy}<span role="status"></span></div>
    <p class="return-warning">必须先与运维核对这笔申请尚未给客户开通。上游已准备的配置需另行停用，退回申请不会自动停用配置。</p>
    ${draft ? `
      <p class="preserve">退回原因（用户可见）　${esc(draft.note)}</p>
      <p>退回后本次申请结束，用户可重新申请。</p>
      <label class="check"><input type="checkbox" required name="notProvisioned">我已核对这笔申请尚未给客户开通</label>
      <div class="actions">${button('back', '返回修改')}${button('confirm', '确认退回', 'danger')}</div>` : `
      <label>退回原因（用户可见，2–500 字）<textarea name="note" required rows="3" placeholder="说明本次无法交付的原因，请勿填写密码或配置地址"></textarea></label>
      <div class="actions">${button('cancel-return', '取消')}${button('return', '核对退回信息', 'primary')}</div>`}
  `
}

function orderDetail(item, draft, returning) {
  const { plan, id, email, status, kind, updatedAt, note } = item
  const approve = draft?.decision === 'approve'
  const title = returning ? (draft ? '确认退回未交付申请？' : '退回未交付申请')
    : draft ? (approve ? '确认通过这笔申请？' : '确认退回这笔申请？') : '申请详情'
  return `<section class="detail" tabindex="-1">
    <h2>${title}</h2>
    <p>${esc(email)} · ${kinds[kind]} · ${esc(plan.name)} ${plan.gb} GB · 1 个月 · 参考价 ${money(plan.priceFen)}</p>
    <p class="identifier">订单号 <code>${esc(id)}</code><br>最近更新 ${dateTime(updatedAt)}</p>
    ${status === 'approved' ? deliveryActions(returning, draft) : ''}
    ${status !== 'pending' ? (note ? `<p class="preserve">审核说明　${esc(note)}</p>` : '') : `
      <p>${policy[kind]} 审核通过后仍需运维交付，本次不收款。</p>
      ${draft ? `<p class="preserve">审核说明　${esc(draft.note || '无')}</p>
        <div class="actions">${button('back', '返回修改')}${button('confirm', approve ? '确认通过' : '确认退回', approve ? 'primary' : 'danger')}</div>` : `
        <label>审核说明（用户可见，选填）<textarea name="note" rows="3" placeholder="请勿填写密码、订阅地址等私人信息">${esc(note)}</textarea></label>
        <div class="actions">${button('reject', '退回申请')}${button('approve', '通过申请', 'primary')}</div>`}
    `}
  </section>`
}

export function orders({ panel, write, notice, older }, { orders, nextCursor }) {
  if (!orders.length && !nextCursor) {
    panel.innerHTML = blank('暂无申请', '收到开通、续费或换档申请后，会在这里显示。')
    return
  }
  const show = listing(panel, orders, states, '搜索邮箱或订单号', item => item.email + ' ' + item.id,
    { nextCursor, older, row })
  let selected = -1
  let draft
  let returning = false
  function row(item, index) {
    const open = selected === index
    const { id, email, plan, kind, status, createdAt } = item
    return `<article>
      <div class="order-row">
        <div class="person">${esc(email)}<small>${dateTime(createdAt)}</small></div>
        <span>${kinds[kind]}</span>
        <span>${esc(plan.name)} · ${plan.gb} GB</span>
        <strong>${money(plan.priceFen)}</strong>
        <span class="badge ${esc(status)}">${states[status]}</span>
        <button type="button" class="link" data-act="expand" data-index="${index}" aria-expanded="${open}"
          aria-label="${open ? '收起' : '查看'}申请 ${esc(id)}">${open ? '收起' : status === 'pending' ? '审核' : '查看'}${icon('chevron-down', 16)}</button>
      </div>
      ${open ? orderDetail(item, draft, returning) : ''}
    </article>`
  }
  function render(focus = false) {
    show(`<div class="order-row list-head"><span>申请人 / 提交时间</span><span>申请类型</span>
      <span>套餐 / 月额度</span><span>参考月价</span><span>状态</span></div>` + orders.map(row).join(''))
    if (focus) panel.querySelector('.detail')?.focus()
  }
  panel.addEventListener('click', async event => {
    const target = event.target.closest('button')
    if (!target) return
    const { act, index } = target.dataset
    const item = orders[selected]
    notice()
    if (act === 'expand') {
      selected = selected === +index ? -1 : +index
      returning = false
      draft = null
      render(true)
      if (selected === -1) panel.querySelector(`[data-index="${index}"]`).focus()
    } else if (act === 'copy-order' && item.status === 'approved') {
      const feedback = panel.querySelector('.handoff [role=status]')
      try {
        await panel.ownerDocument.defaultView.navigator.clipboard.writeText(item.id)
        feedback.textContent = '已复制订单号。'
      } catch {
        feedback.textContent = '请选中上方订单号，手动复制。'
      }
    } else if ((act === 'return-order' || act === 'cancel-return') && item.status === 'approved') {
      returning = act === 'return-order'
      draft = null
      render(true)
      panel.querySelector(returning ? '[name=note]' : '[data-act=return-order]').focus()
    } else if (act === 'return' && returning && item.status === 'approved') {
      const note = panel.querySelector('[name=note]').value.trim()
      const length = [...note].length
      if (length < 2 || length > 500) return notice('请填写 2 至 500 字的退回原因。', true)
      draft = { decision: 'return', note }
      render(true)
    } else if ((act === 'approve' || act === 'reject') && item.status === 'pending') {
      const note = panel.querySelector('[name=note]').value.trim()
      if ([...note].length > 500) return notice('审核说明最多 500 字。', true)
      draft = { decision: act, note }
      render(true)
    } else if (act === 'back') {
      const note = draft.note
      draft = null
      render()
      const field = panel.querySelector('[name=note]')
      field.value = note
      field.focus()
    } else if (act === 'confirm' && draft) {
      if (draft.decision === 'return' && !panel.querySelector('[name=notProvisioned]')?.checked) {
        return notice('请先核对这笔申请尚未给客户开通，再勾选确认。', true)
      }
      write('/admin/orders/' + encodeURIComponent(item.id) + '/review', draft, ({ order }) => {
        orders[selected] = { ...item, ...order }
        returning = false
        draft = null
        render()
        notice(order.status === 'approved' ? '审核已通过，等待运维交付。' : '已退回申请。')
      })
    }
  })
  render()
}

const availability = active => active ? '在售' : '已下架'
const amount = cents => cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)
const planValues = ({ name, gb, priceFen, active }) => ({ name, gb, priceFen, active })
const normalized = element => element.value.normalize('NFKC').trim()

function parsePlan(form) {
  const fields = form.elements
  const name = fields.namedItem('name').value.trim()
  const quota = normalized(fields.gb)
  const price = normalized(fields.price)
  if (!name || [...name].length > 24 || /\p{Cc}/u.test(name)) throw Error('请输入 1 至 24 字的套餐名称。')
  if (!/^\d+$/.test(quota) || +quota < 1 || +quota > 100000) throw Error('月额度应为 1 至 100000 的整数。')
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(price)) throw Error('参考月价应为非负金额，最多两位小数。')
  const [units, fraction = ''] = price.split('.')
  const priceFen = Number(units + fraction.padEnd(2, '0'))
  if (priceFen > 99999999) throw Error('参考月价不能超过 999999.99 元。')
  return { name, gb: +quota, priceFen, active: fields.active.checked }
}

function planForm(plan) {
  return `<form method="post" class="detail">
    <div class="fields">
      <label>套餐名称<input name="name" required value="${esc(plan.name)}"></label>
      <label>月额度（GB）<input name="gb" required inputmode="numeric" value="${plan.gb}"></label>
      <label>参考月价（元）<input name="price" required inputmode="decimal" value="${amount(plan.priceFen)}"></label>
    </div>
    <label class="check"><input type="checkbox" name="active" ${plan.active ? 'checked' : ''}>上架，允许用户申请</label>
    <div class="actions">${button('cancel', '取消')}<button class="primary" type="submit">预览调整 ${icon('arrow-right', 17)}</button></div>
  </form>`
}

function planDiff(plan, draft, reverting) {
  const fields = [
    ['name', '套餐名称', esc],
    ['gb', '月额度', value => value + ' GB'],
    ['priceFen', '参考月价', money],
    ['active', '销售状态', availability]
  ]
  const changes = fields.filter(([key]) => plan[key] !== draft[key]).map(([key, label, display]) =>
    `<div><dt>${label}</dt><dd>${display(plan[key])} ${icon('arrow-right', 17)} <strong>${display(draft[key])}</strong></dd></div>`)
  return `<section class="detail" tabindex="-1">
    <h2>${reverting ? '回退到上次调整前？' : '核对本次调整'}</h2>
    <dl data-changes>${changes.join('')}</dl>
    <p>${draft.active ? '发布后立即用于新申请。' : '下架后用户将无法新申请此套餐。'}已提交的申请保留原价和额度。</p>
    <div class="actions">
      ${reverting ? button('cancel', '取消') : button('back', '返回修改')}
      ${button('confirm', reverting ? '确认回退' : '确认发布', 'primary')}
    </div>
  </section>`
}

export function plans({ panel, write, notice, previous }, { plans }) {
  let selected = -1
  let draft, preview, reverting
  function render() {
    panel.innerHTML = plans.length ? plans.map((plan, index) => {
      const old = previous.get(plan.id)
      const undo = old?.version === plan.version
      return `<article>
        <div class="plan-row">
          <div><h2>${esc(plan.name)}</h2><small>版本 ${plan.version}</small></div>
          <div><strong>${plan.gb} GB</strong><small>每月额度</small></div>
          <div><strong>${money(plan.priceFen)}</strong><small>参考月价</small></div>
          <span class="badge ${plan.active ? 'good' : ''}">${availability(plan.active)}</span>
          <div class="actions" data-index="${index}">
            ${undo ? button('undo', '回退', 'link', 'undo-2') : ''}
            ${button('edit', '调整', 'ghost', 'pencil')}
          </div>
        </div>
        ${index !== selected ? '' : preview ? planDiff(plan, draft, reverting) : planForm(draft)}
      </article>`
    }).join('') : blank('暂无套餐')
    if (selected !== -1) panel.querySelector(preview ? '.detail' : '[name=name]').focus()
  }
  panel.addEventListener('submit', event => {
    event.preventDefault()
    try {
      draft = parsePlan(event.target)
    } catch (error) {
      return notice(error.message, true)
    }
    if (Object.keys(draft).every(key => draft[key] === plans[selected][key])) return notice('套餐内容没有变化。')
    notice()
    preview = true
    render()
  })
  panel.addEventListener('click', event => {
    const target = event.target.closest('[data-act]')
    if (!target) return
    const { act } = target.dataset
    notice()
    if (act === 'edit' || act === 'undo') {
      selected = +target.closest('[data-index]').dataset.index
      const plan = plans[selected]
      preview = reverting = act === 'undo'
      draft = reverting ? previous.get(plan.id).values : planValues(plan)
    } else if (act === 'cancel') selected = -1
    else if (act === 'back') preview = false
    else if (act === 'confirm' && preview) {
      const current = plans[selected]
      return write('/admin/plans/' + encodeURIComponent(current.id), { ...draft, version: current.version }, ({ plan }) => {
        if (reverting) previous.delete(current.id)
        else previous.set(current.id, { version: plan.version, values: planValues(current) })
        plans[selected] = plan
        selected = -1
        render()
        notice(reverting ? '已回退并发布。' : '已发布。刷新浏览器或退出登录前，可回退此套餐最近一次调整。')
      })
    }
    render()
  })
  render()
}
