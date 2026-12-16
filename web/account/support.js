import { esc, icon } from '../shared/html.js'
import { action, alert, badge, blank, link, refresh, stamp, submit, tip, title } from './ui.js'
import { accessPanel } from './subscription.js'

export const platforms = [
  ['Windows', 'Clash Verge Rev', 'FlClash'],
  ['macOS', 'Clash Verge Rev', 'FlClash'],
  ['iOS', 'Shadowrocket', 'Stash'],
  ['Android', 'FlClash', 'v2rayNG']
]

export function deviceIndex(device) {
  const index = platforms.findIndex(([name], i) => String(i) === device || name.toLowerCase() === device?.toLowerCase())
  return index < 0 ? 0 : index
}

function importStep(sub, client) {
  if (!sub.canAccess || sub.status !== 'active') {
    const message = sub.status === 'none' ? '请先开通月付套餐。' : sub.status === 'pending_sync' ? '交付或用量同步尚未完成。' : '当前订阅不可用，请查看订阅状态。'
    return `<div class="guide-note">${icon('package-check')}<div>${message}${link('subscription', '我的订阅', 'link', 'arrow-right')}</div></div>`
  }
  return accessPanel(['v2rayNG', 'Shadowrocket'].includes(client) ? 'url' : 'clashUrl', true)
}

export function guide({device, client, step, subscription: sub}) {
  const platform = platforms[device]
  const app = platform[client]
  const panes = [
    ['安装客户端', `从应用商店或项目官方发布页获取 ${app}，选择 ${platform[0]} 对应的版本。安装完成后打开客户端，找到订阅管理。`],
    ['导入订阅', `在 ${app} 的订阅管理中添加远程订阅，粘贴地址并保存，随后更新订阅。若客户端支持扫码，也可用另一台设备展示二维码。`],
    ['检查连接', `在 ${app} 中选择一条线路并开启连接。确认客户端显示已连接后，尝试打开常用网页。若未能访问，请检查订阅有效期和线路状态。`]
  ]
  const tiles = platforms.map(([name], i) => `<button type="button" data-action="device" data-value="${i}" aria-pressed="${i === device}">
      ${icon(i < 2 ? 'laptop' : 'smartphone')}${name}</button>`).join('')
  const steps = ['安装', '导入', '连接'].map((name, i) => `<li><button type="button" data-action="step" data-value="${i}" ${i === step ? 'aria-current="step"' : ''}>
    <b>${i + 1}</b>${name}</button></li>`).join('')
  return `<div class="welcome">${title('连接你的设备', '选择设备和客户端，按步骤完成安装、导入和连接。')}${link('support', '遇到问题', 'sub-link', 'arrow-up-right')}</div>
    <div class="guide-grid">
      <section class="guide-device"><h2>设备系统</h2><div class="tiles" role="group" aria-label="设备系统">${tiles}</div>
        <label class="client">客户端<select name="client">
          ${platform.slice(1).map((name, i) => `<option value="${i + 1}" ${client === i + 1 ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
        ${tip('所有设备共享本期流量。页面不会安装软件或改变设备的连接状态。')}</section>
      <section class="sheet"><ol class="track">${steps}</ol><h2>${panes[step][0]}</h2><p>${panes[step][1]}</p>
        ${step === 1 ? importStep(sub, app) : `<div class="guide-note">${icon(step === 2 ? 'wifi' : device < 2 ? 'laptop' : 'smartphone')}
          <div><strong>${app}</strong><small>${platform[0]} · ${step === 2 ? '连接结果请在客户端确认' : '请从官方渠道获取'}</small></div></div>`}
        <div class="actions">${step < 2 ? action('step', '下一步', 'primary', 'arrow-right', step + 1) : link('status', '查看线路状态', 'primary', 'activity')}
          ${step ? action('step', '上一步', 'sub-link', '', step - 1) : ''}</div>
      </section>
    </div>`
}

const statusNames = {ok: '正常', maintenance: '维护中', issue: '异常', routed: '已验证分流', reachable: '网络可达'}
const statusStyle = {ok: 'good', maintenance: 'wait', issue: 'bad', routed: 'good', reachable: 'blue'}
const marks = new Map(['ChatGPT', 'Claude', 'Gemini', 'AI Studio', 'NotebookLM', 'Codex', 'Antigravity', 'Cursor',
  'GitHub', 'Google', 'YouTube', 'Netflix', 'Spotify', 'Discord', 'Telegram', 'TikTok', 'Instagram']
  .map(name => [name, name.toLowerCase().replaceAll(' ', '')]))
function emblem(item, apps) {
  if (!apps) return icon('activity')
  const key = marks.get(item.name)
  return key ? `<svg class="mark m-${key}" aria-hidden="true"><use href="/assets/glyphs.svg#mark-${key}"></use></svg>` : icon('globe')
}
function lifespan(apps) { return 86400 * (apps ? 7 : 1) }
function observation(item, apps) {
  const age = Date.now() / 1000 - item.checkedAt
  const recent = Number.isSafeInteger(item.checkedAt) && item.checkedAt > 0 && age >= 0 && age < lifespan(apps)
  const valid = apps ? ['routed','reachable'] : ['ok','maintenance','issue']
  if (!recent || !valid.includes(item.status) || !item.detail?.trim()) return 'unknown'
  return item.status
}

export function observationExpires({info, view}) {
  const apps = view === 'apps'
  const entries = apps ? info.apps : info.lines
  const expires = (entries || []).filter(item => observation(item, apps) !== 'unknown')
    .map(item => (item.checkedAt + lifespan(apps)) * 1000)
  return expires.length ? Math.min(...expires) : 0
}

export function network({info, view, chosen}) {
  const apps = view === 'apps'
  const entries = apps ? info.apps : info.lines
  const heading = title(apps ? '应用解锁' : '线路状态', apps ? '网络检测仅反映所测入口，账号、地区或内容授权可能影响实际使用。' : '直连与备用接入可能共享主机。点击线路查看最近的检查结果。')
  const notice = info.notice ? `<div class="notice">${icon('bell')}<span>${esc(info.notice)}</span></div>` : ''
  const head = `<div class="welcome">${heading}${refresh()}</div>${notice}`
  if (!entries?.length) return head + blank('暂无检测记录', '有新的检测结果时，会在这里显示时间和范围。', link('support', '联系支持', 'ghost'))
  const resultBadge = status => badge(statusNames[status] || (apps ? '待实测' : '未知'), statusStyle[status])
  const selected = entries[chosen] || entries[0]
  const result = observation(selected, apps)
  const buttons = entries.map((item, i) => {
    const status = observation(item, apps)
    return `<button type="button" data-action="inspect" data-value="${i}" aria-pressed="${item === selected}" aria-controls="observation">
      ${emblem(item, apps)}<span>${esc(item.name)}</span>${resultBadge(status)}</button>`
  }).join('')
  const note = result === 'unknown' ? '暂无有效的检查结果，请稍后刷新。' : selected.detail || '未提供更多检测说明。'
  return `${head}<div class="guide-grid observations">
    <section class="status-list" aria-label="${apps ? '应用' : '线路'}列表">${buttons}</section>
    <section class="sheet" id="observation" aria-live="polite">
      ${resultBadge(result)}<h2>${esc(selected.name)}</h2>
      <p>${esc(note)}</p>
      <p class="check-time">北京时间 · ${result === 'unknown' ? '暂无有效检测时间' : stamp(selected.checkedAt)}</p>
      <div class="actions">${link('support', '提交工单', 'primary', 'message-circle')}${link('guide', '连接设备', 'sub-link', 'arrow-right')}</div>
    </section></div>`
}

const ticketState = {open: '待回复', answered: '已回复', closed: '已关闭'}
function ticketView(ticket) {
  const closed = ticket.status === 'closed'
  const full = ticket.messages.length >= 60
  const messages = ticket.messages.map(m => `<li class="${m.by === 'admin' ? 'agent' : 'mine'}">
    <strong>${m.by === 'admin' ? '轻羽云支持' : '我'}</strong><small>${stamp(m.createdAt)}</small>
    <p>${esc(m.body)}</p></li>`).join('')
  return `<div class="narrow">${title(ticket.subject, `${ticketState[ticket.status]} · 工单 ${ticket.id}`)}
    <div class="panel-title">${link('support', '返回工单列表', 'sub-link', 'arrow-left')}${refresh()}</div>
    <ol class="messages">${messages}</ol>
    ${closed ? '<p class="footnote">这条工单已关闭。如有其他问题，请返回列表新建工单。</p>'
      : full ? `<p class="footnote">已达到回复上限，如需继续请新建工单。</p><div class="actions">${link('support', '新建工单', 'primary')}${action('close-ticket', '关闭工单', 'ghost')}</div>`
      : `<form class="fields" data-form="reply" method="post">
      <label>补充说明<textarea name="body" rows="4" required placeholder="请勿填写密码、恢复码或订阅地址"></textarea></label>
      ${alert()}<div class="actions">${submit('发送回复')}${action('close-ticket', '关闭工单', 'ghost')}</div></form>`}
  </div>`
}

export function support({tickets, detail, nextCursor}) {
  const selected = tickets.find(item => item.id === detail)
  if (selected) return ticketView(selected)
  if (detail) {
    return `<div class="narrow">${title('暂未找到这条工单', nextCursor
      ? '记录顺序可能有变化。可以继续加载更早的工单，未发送的回复会留在原工单里。'
      : '已读取的工单中没有这条记录。请刷新列表，或返回工单列表查看。')}
      <div class="actions">${nextCursor ? action('older', '加载更早', 'primary', 'chevron-down') : refresh()}
        ${link('support', '返回工单列表', 'sub-link', 'arrow-left')}</div></div>`
  }
  const rows = tickets.map(item => `<button type="button" class="ticket-row" data-action="ticket" data-value="${esc(item.id)}">
    <span>${esc(item.subject)}<small>${stamp(item.updatedAt)}</small></span>${badge(ticketState[item.status], item.status === 'answered' ? 'good' : '')}${icon('chevron-right')}</button>`).join('')
  return `<div class="welcome">${title('帮助与工单', '把遇到的问题告诉我们，稍后可在这里查看回复。')}${link('status', '先看线路状态', 'sub-link', 'activity')}</div>
    <div class="guide-grid">
      <section class="guide-device"><h2>提交工单</h2>
        <form class="fields" data-form="ticket" method="post">
          <label>问题标题<input name="subject" required placeholder="例如，更新订阅失败"></label>
          <label>问题描述<textarea name="body" rows="6" required placeholder="可以说明设备、客户端、发生时间和现象"></textarea></label>
          <small>只提交你填写的内容。请勿填写密码、恢复码、订阅地址或其他敏感信息。</small>
          ${alert()}${submit('提交工单')}
        </form></section>
      <section class="ticket-list"><div class="panel-title"><h2>我的工单</h2>${refresh()}</div>
        ${rows || `<div class="zero">${icon('inbox')}<p>还没有工单</p></div>`}
        ${nextCursor ? action('older', '加载更早', 'ghost older', 'chevron-down') : ''}
        ${link('guide', '查看设备接入指南', 'link', 'arrow-right')}</section>
    </div>`
}

export function validateTicket({subject, body}) {
  const payload = { body: body.trim() }
  if (subject !== undefined) {
    payload.subject = subject.trim()
    const count = [...payload.subject].length
    if (count < 2 || count > 60) throw new Error('标题应为 2 至 60 个字。')
  }
  const length = [...payload.body].length
  if (length < 2 || length > 2000) throw new Error('内容应为 2 至 2000 个字。')
  return payload
}
