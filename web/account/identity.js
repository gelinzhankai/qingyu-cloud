import { esc, icon } from '../shared/html.js'
import { action, alert, badge, door, field, refresh, stamp, submit, title } from './ui.js'

function passwordInput(name, label, fresh = false) {
  return `<label>${label}<input name="${name}" type="password" autocomplete="${fresh ? 'new' : 'current'}-password" ${fresh && name === 'password' ? 'aria-describedby="password-hint password-length"' : ''} required></label>`
}
function newPassword(label) {
  return `${passwordInput('password', label, true)}
    <div class="password-help"><small id="password-hint">用英文字母、数字或半角符号时，请输入 10 至 128 个字符。也可以用汉字，一个常用汉字通常占 3 个字母的位置。</small>
      <output id="password-length" aria-live="polite"></output></div>
    ${passwordInput('confirmPassword', '再次输入密码', true)}`
}

function lengthIssue(password) {
  const bytes = new TextEncoder().encode(password).length
  if (bytes < 10) return `再加 ${10 - bytes} 个英文字母就够长了。`
  if (bytes > 128) return '密码过长，请缩短后重试。'
  return ''
}
export function lengthHint(password) {
  return password ? lengthIssue(password) || '密码长度合适。' : ''
}

export function auth(mode, route, message = '', email = '') {
  const login = mode === 'login'
  const register = mode === 'register'
  const heading = login ? '登录轻羽云' : register ? '注册账号' : '找回账号'
  const intro = login ? (route.plan ? '已保留所选套餐，登录后请核对月度额度与参考价。' : '查看订阅、管理每月流量并连接设备。')
    : register ? '邮箱用作登录账号。注册后，请妥善保存一次性恢复码。' : '使用注册或上次改密时保存的恢复码。重置密码会退出所有设备。'
  return door(`<h1>${heading}</h1><p>${intro}</p>
    <form class="fields" data-form="${mode}" method="post">
      <label>邮箱<input name="email" value="${esc(email)}" type="email" autocomplete="username" autocorrect="off" autocapitalize="none" required></label>
      ${mode === 'recover' ? '<label>恢复码<input type="password" name="recoveryCode" autocomplete="off" spellcheck="false" required></label>' : ''}
      ${login ? passwordInput('password', '密码') : newPassword(register ? '设置密码' : '新密码')}
      ${alert()}${submit(login ? '登录' : register ? '创建账号' : '重置密码')}
    </form>
    <div class="auth-links">
      ${login ? action('auth', '注册账号', 'link', '', 'register') : action('auth', '返回登录', 'link', 'arrow-left', 'login')}
      ${mode !== 'recover' ? action('auth', '忘记密码', 'sub-link', '', 'recover') : ''}
    </div>${message ? `<p class="auth-note" role="status">${esc(message)}</p>` : ''}`)
}

export function validateIdentity(form, fields) {
  const mode = form.dataset.form
  const values = {password: fields.password}
  if (mode !== 'password') values.email = fields.email.trim()
  if (mode === 'login') return values
  if (mode === 'password') values.oldPassword = fields.oldPassword
  if (mode === 'recover') values.recoveryCode = fields.recoveryCode.trim()
  const issue = lengthIssue(fields.password)
  if (issue) throw new Error(issue)
  if (fields.password !== fields.confirmPassword) throw new Error('两次输入的密码不一致，请重新确认。')
  return values
}

export function recovery(mode, code) {
  const result = {register: '注册成功', password: '密码已更新，其他设备已退出登录', recover: '重置成功，请使用新密码重新登录'}
  return door(`<h1>保存恢复码</h1><p>${result[mode]}。</p>
    <div class="recovery">
      <code dir="ltr">${esc(code)}</code>${action('copy-code', '复制恢复码', 'sub-link', 'copy')}
    </div>
    <p class="mini">这串恢复码只显示一次，忘记密码时需要用到。${mode === 'register' ? '' : '之前的恢复码已失效。'}请保存在安全的地方，切勿发给他人。</p>
    ${alert()}${action('saved', '我已保存恢复码', 'primary', 'check')}`)
}

export function operator() {
  return door(`<h1>当前为运营账号</h1><p>请前往运营端，或退出后登录个人账号。</p>
    ${alert()}<div class="actions"><a class="primary" href="/ops/">前往运营端${icon('arrow-up-right')}</a>${action('logout', '退出登录', 'ghost')}</div>`)
}

export function settings({user, sessions}) {
  const devices = sessions.map(s => `<li><div>${icon('monitor-smartphone')}<div><b>${esc(s.device || '未知设备')}</b>
    <small>登录于 ${stamp(s.createdAt)}<br>到期于 ${stamp(s.expiresAt)}</small></div></div>
    ${s.current ? badge('当前设备', 'good') : action('revoke', '撤销登录', 'sub-link', '', s.id)}</li>`).join('')
  return `<div class="narrow">${title('账号设置', '管理登录设备与密码。所有时间均为北京时间。')}
    <dl>${field('登录邮箱', user.email)}${field('显示时间', '北京时间 · UTC+8')}</dl>
    <section class="settings-panel"><div class="panel-title"><h2>登录设备</h2>${refresh()}</div>
    ${devices ? `<ul class="sessions">${devices}</ul>` : '<p class="footnote">暂无设备记录。</p>'}
    ${action('logout', '退出登录', 'ghost', 'log-out')}</section>
    <section class="settings-panel"><h2>修改密码</h2>
    <p>修改后会退出其他设备，并生成新的恢复码。当前设备保持登录。</p>
    <form class="fields" data-form="password" method="post">
      <input hidden autocomplete="username" name="email" value="${esc(user.email)}">
      ${passwordInput('oldPassword', '当前密码')}${newPassword('新密码')}${alert()}${submit('修改密码')}
    </form></section></div>`
}
