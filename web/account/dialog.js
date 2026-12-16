import { esc, icon, qr } from '../shared/html.js'
import { action, alert } from './ui.js'

const confirmations = {
  cancel: ['撤回这笔申请？', '撤回不影响当前订阅和本期用量，之后可以重新选择。', '确认撤回'],
  revoke: ['撤销这台设备的登录？', '这台设备将无法继续使用当前登录会话，需要重新登录。', '确认撤销'],
  'close-ticket': ['关闭这条工单？', '关闭后无法继续回复。此前的消息会保留在工单列表中。', '确认关闭']
}

export function closeDialog(dialog) {
  if (!dialog) return
  if (dialog.open) dialog.close()
  const manual = dialog.querySelector('input')
  if (manual) manual.value = ''
  dialog.querySelector('img')?.removeAttribute('src')
  dialog.replaceChildren()
  delete dialog.dataset.private
}

function show(dialog, body) {
  closeDialog(dialog)
  dialog.innerHTML = `<button type="button" data-action="dismiss-dialog" class="x-btn" aria-label="关闭">${icon('x')}</button>
    ${body}${alert()}`
  dialog.showModal()
}
export function confirm(dialog, key, id) {
  const [heading, message, label] = confirmations[key]
  show(dialog, `<h2 id="prompt">${heading}</h2><p>${message}</p><div class="actions">
    ${action('dismiss-dialog', '保留', 'ghost')}${action('confirm-' + key, label, 'primary', '', id)}</div>`)
}

// Access URLs only live in this operation's closure. A copy fallback or QR code
// belongs to one dialog and is discarded when it closes or leaves the page.
export async function authorize({request, method, format, dialog, notify, signal, stillAllowed}) {
  const access = await request('/access', {}, {signal})
  const url = access[format]
  if (format === 'clashUrl' && !url) throw new Error('暂未提供 Clash 格式。请更换支持通用订阅的客户端，或联系支持。')
  let valid = false
  try {
    const parsed = new URL(url)
    valid = parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    // A URL parser error may include the whole private link.
  }
  if (!valid) throw new Error('订阅地址不可用，请联系支持。')
  const doc = dialog.ownerDocument
  const current = () => !signal.aborted && dialog.isConnected && !doc.hidden && stillAllowed()
  // A background tab must never receive a late clipboard write or reopen a secret.
  if (!current()) return
  if (method === 'copy') {
    try {
      await doc.defaultView.navigator.clipboard.writeText(url)
      if (current()) notify('已复制订阅地址，请仅粘贴到自己的客户端。')
      return
    } catch {
      if (!current()) return
      show(dialog, `<h2 id="prompt">手动复制订阅</h2>
        <p>浏览器未允许写入剪贴板。请复制下方地址，随后关闭此窗口。</p>
        <input aria-label="订阅地址" autocomplete="off" spellcheck="false" readonly>`)
      const input = dialog.querySelector('input')
      input.value = url
      input.select()
    }
  } else {
    let image
    try {
      image = await qr(url)
    } catch {
      throw new Error('无法生成二维码，请使用复制订阅。')
    }
    if (!current()) return
    show(dialog, `<h2 id="prompt">${esc(format === 'clashUrl' ? 'Clash' : '通用')}订阅二维码</h2>
      <p>二维码在本机生成，仅供本人扫码导入，请勿截图或分享。</p>
      <img width="288" height="288" alt="授权订阅二维码">`)
    dialog.querySelector('img').src = image
  }
  dialog.dataset.private = 'true'
  const displayed = dialog.querySelector('img, input')
  doc.defaultView.setTimeout(() => {
    if (displayed.isConnected) closeDialog(dialog)
  }, 60000)
}
