import shapes from './shapes.js'

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c])
export const money = fen => Number.isSafeInteger(fen) ? '¥' + (fen / 100).toFixed(fen % 100 ? 2 : 0) : '—'
const china = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', hourCycle:'h23', year:'numeric', month:'2-digit',
  day:'2-digit', hour:'2-digit', minute:'2-digit'
})
export const dateTime = seconds => seconds > 0 && Number.isFinite(seconds)
  ? china.format(seconds * 1000).replaceAll('/', '-') : '—'

export function icon(name, size=20) {
  if (!Object.hasOwn(shapes, name)) return ''
  const px = Number.isFinite(size) ? Math.max(1, Math.min(128, size)) : 20
  return shapes[name].trim().replace('<svg ', '<svg aria-hidden="true" focusable="false" ')
    .replace('width="24" height="24"', `width="${px}" height="${px}"`)
}

export async function qr(url) {
  const { default: QRCode } = await import('qrcode')
  return QRCode.toDataURL(url, { margin: 4, width: 384, errorCorrectionLevel: 'M', type: 'image/png' })
}
