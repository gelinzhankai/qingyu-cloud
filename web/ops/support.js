import { dateTime, esc, icon } from '../shared/html.js'
import { blank, button, listing } from './layout.js'

const statuses = { open: '待回复', answered: '已回复', closed: '已关闭' }

function conversation(ticket) {
  const full = ticket.messages.length >= 60
  return `<section class="detail" tabindex="-1">
    <p class="identifier">工单号 ${esc(ticket.id)} · 创建于 ${dateTime(ticket.createdAt)}</p>
    <ol class="thread">${ticket.messages.map(message => `
      <li><small>${message.by === 'admin' ? '运营' : '用户'} · ${dateTime(message.createdAt)}</small>
        <p class="preserve">${esc(message.body)}</p></li>`).join('')}
    </ol>
    ${ticket.status === 'closed' ? '' : `
      <form method="post">
        ${full ? '<p>此工单已达到回复上限。后续问题需由用户新建工单。</p>'
          : '<label>回复用户<textarea name="body" required rows="3" placeholder="输入 2 至 2000 字的回复，请勿索取账号密码等敏感信息"></textarea></label>'}
        <div class="actions">${button('close', '关闭工单')}${full ? '' : '<button type="submit" class="primary">发送回复</button>'}</div>
      </form>
      <div class="closing" hidden>
        <h2>确认关闭这张工单？</h2>
        <p>关闭后双方都不能再回复。未发送的内容将被舍弃。</p>
        <div class="actions">${button('back', '继续处理')}${button('confirm', '确认关闭', 'danger')}</div>
      </div>`}
  </section>`
}

export function tickets({ panel, write, notice, replies, older }, { tickets, nextCursor }) {
  if (!tickets.length && !nextCursor) {
    panel.innerHTML = blank('暂无工单', '用户提交的问题会在这里显示。')
    return
  }
  const show = listing(panel, tickets, statuses, '搜索主题、邮箱或工单号', t => [t.subject, t.email, t.id].join(' '),
    { nextCursor, older, row })
  let selected = -1
  // A lost reply response can still have committed. Do not offer it for resubmission.
  function reconcile(ticket) {
    const draft = replies.get(ticket.id)
    if (!draft) return
    const sent = ticket.messages.slice(draft.offset).some(m => m.by === 'admin' && m.body === draft.text.trim())
    if (sent || ticket.status === 'closed' || ticket.messages.length >= 60) replies.delete(ticket.id)
  }
  function row(ticket, index) {
    reconcile(ticket)
    const open = selected === index
    return `<article>
      <div class="ticket-row">
        <div><strong>${esc(ticket.subject)}</strong><small>${esc(ticket.email)}</small></div>
        <small>${dateTime(ticket.updatedAt)}</small>
        <span class="badge ${esc(ticket.status)}">${statuses[ticket.status]}</span>
        <button type="button" class="link" data-act="expand" aria-expanded="${open}"
          aria-label="查看工单 ${esc(ticket.subject)}" data-index="${index}">${open ? '收起' : '查看'}${icon('chevron-down', 16)}</button>
      </div>
      ${open ? conversation(ticket) : ''}
    </article>`
  }
  function render() {
    show(tickets.map(row).join(''))
    const field = panel.querySelector('[name=body]')
    if (field) field.value = replies.get(tickets[selected].id)?.text ?? ''
  }
  function send(action, body) {
    const item = tickets[selected]
    write('/admin/tickets/' + encodeURIComponent(item.id) + '/' + action, body, ({ ticket }) => {
      // An earlier reply may have the same text. The returned thread must have grown.
      if (action === 'reply' && ticket.messages.length <= item.messages.length) {
        throw new Error('返回的工单中没有新增回复。')
      }
      replies.delete(item.id)
      tickets[selected] = { ...item, ...ticket }
      render()
      notice(ticket.status === 'closed' ? '已关闭工单。' : '已发送回复。')
    })
  }
  panel.addEventListener('input', event => {
    if (event.target.name !== 'body') return
    const ticket = tickets[selected]
    const text = event.target.value
    if (text) replies.set(ticket.id, { text, offset: ticket.messages.length })
    else replies.delete(ticket.id)
  })
  panel.addEventListener('submit', event => {
    event.preventDefault()
    const body = event.target.elements.body.value.trim()
    const length = [...body].length
    if (length < 2 || length > 2000) return notice('请输入 2 至 2000 字的回复。', true)
    send('reply', { body })
  })
  panel.addEventListener('click', event => {
    const target = event.target.closest('[data-act]')
    if (!target) return
    const { act, index } = target.dataset
    notice()
    if (act === 'expand') {
      selected = selected === +index ? -1 : +index
      render()
      panel.querySelector(selected === -1 ? `[data-index="${index}"]` : '.detail').focus()
    } else if (act === 'close' || act === 'back') {
      panel.querySelector('form').hidden = act === 'close'
      panel.querySelector('.closing').hidden = act === 'back'
      panel.querySelector(act === 'close' ? '[data-act=back]' : 'textarea, [data-act=close]').focus()
    } else if (act === 'confirm') send('close', {})
  })
  render()
}

const actions = {
  'info.update': '发布公告与状态', 'info.check': '同步核验结果', 'plan.update': '调整套餐', 'admin.create': '创建管理员',
  'ticket.create': '提交工单', 'ticket.reply': '回复工单', 'ticket.close': '关闭工单',
  'order.create': '提交申请', 'order.cancel': '撤回申请', 'order.approve': '通过申请',
  'order.reject': '退回申请', 'order.return': '退回未交付申请', 'order.deliver': '交付订单', 'usage.sync': '同步用量',
  'subscription.disable': '停发托管配置',
  'subscription.access': '读取订阅', 'session.login': '登录', 'session.logout': '退出登录',
  'session.revoke': '撤销会话', 'account.register': '注册账号', 'account.recover': '找回账号',
  'account.password': '修改密码'
}

export function audit({ panel }, { events }) {
  if (!events.length) {
    panel.innerHTML = blank('暂无操作记录')
    return
  }
  const name = action => Object.hasOwn(actions, action) ? actions[action] : action
  const show = listing(panel, events, null, '搜索操作、操作人或对象', event =>
    [event.actor, event.target, event.action, name(event.action)].join(' '))
  show(events.map(({ at, action, actor, target }) => `<article class="event">
    <div><strong>${esc(name(action))}</strong><small>${dateTime(at)}</small></div>
    <div><small>操作人</small>${esc(actor)}</div>
    <div><small>对象</small>${esc(target)}</div>
  </article>`).join(''))
}
