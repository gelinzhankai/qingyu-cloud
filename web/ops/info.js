import { dateTime, esc, icon } from '../shared/html.js'
import { button } from './layout.js'

const categories = {
  lines: {
    title: '线路状态', ttl: 86400, duration: '24 小时',
    labels: { unknown: '待核验', ok: '正常', maintenance: '维护中', issue: '异常' }
  },
  apps: {
    title: '应用状态', ttl: 604800, duration: '7 天',
    labels: { unknown: '待核验', routed: '已核验分流', reachable: '可访问' }
  }
}

function isExpired({ status, checkedAt }, group) {
  const age = Date.now() / 1000 - checkedAt
  return status !== 'unknown' && (!checkedAt || age < 0 || age >= categories[group].ttl)
}

function serviceRow(item, group, index) {
  const key = group + '-' + index
  const { labels } = categories[group]
  const { name, status, detail, checkedAt } = item
  return `<div class="service">
    <div><strong>${esc(name)}</strong>
      <small>${checkedAt ? dateTime(checkedAt) : '暂无核验记录'}</small>
      ${isExpired(item, group) ? '<small class="expired">已过期，对外显示待核验</small>' : ''}
    </div>
    <select aria-label="${esc(name)}记录状态" name="${key}-status">
      ${Object.entries(labels).map(([value, text]) =>
        `<option value="${value}" ${value === status ? 'selected' : ''}>${text}</option>`).join('')}
    </select>
    <textarea name="${key}-detail" rows="1" aria-label="${esc(name)}说明" placeholder="填写核验范围或维护说明">${esc(detail)}</textarea>
    <label class="check"><input type="checkbox" name="${key}-recheck" ${status === 'unknown' ? 'disabled' : ''}
      aria-label="${esc(name)}已复测">已复测</label>
  </div>`
}

function editor(data) {
  return `<form method="post" class="publication">
    <label>对外公告（最多 500 字）<textarea rows="3" name="notice" placeholder="留空则不显示公告">${esc(data.notice)}</textarea></label>
    <p>仅修改说明会保留原核验时间。更新状态或勾选“已复测”才会重新计时。说明最多 160 字。</p>
    ${Object.entries(categories).map(([group, { title, duration }]) => `
      <section><h2>${title}</h2><p>核验结果有效期为 ${duration}，过期后对外显示待核验。</p>
        ${data[group].map((item, i) => serviceRow(item, group, i)).join('')}
      </section>`).join('')}
    <div class="publish-bar"><small>当前版本 ${data.version}</small>
      <button class="primary" type="submit">预览发布 ${icon('arrow-right', 17)}</button>
    </div>
  </form><div class="preview" tabindex="-1" hidden></div>`
}

function compare(label, before, after) {
  return `<div><dt>${esc(label)}</dt><dd>${esc(before)} ${icon('arrow-right', 16)} <strong>${esc(after)}</strong></dd></div>`
}

// DOM textareas normalize line endings. Leave an untouched record byte-for-byte intact.
function edited(field, original) {
  return field.value === original.replace(/\r\n?/g, '\n') ? original : field.value.trim()
}

function readChanges(form, data) {
  const changes = []
  const fields = form.elements
  const next = { version: data.version, notice: edited(fields.notice, data.notice) }
  if ([...next.notice].length > 500) throw Error('公告不能超过 500 字。')
  if (next.notice !== data.notice) changes.push(compare('公告', data.notice || '无', next.notice || '撤下公告'))
  for (const [group, { labels }] of Object.entries(categories)) {
    next[group] = data[group].map((old, index) => {
      const key = group + '-' + index
      const status = fields[key + '-status'].value
      const detail = edited(fields[key + '-detail'], old.detail)
      const recheck = fields[key + '-recheck'].checked && status !== 'unknown'
      if (status !== 'unknown' && !detail) throw Error(old.name + '需要填写核验范围或维护说明。')
      if ([...detail].length > 160) throw Error(old.name + '的说明不能超过 160 字。')
      if (old.status !== status || old.detail !== detail || recheck) {
        const describe = (state, text) => labels[state] + (text ? ' · ' + text : '')
        const timing = recheck ? '已复测，更新核验时间' : old.status !== status ? '更新核验时间'
          : isExpired(old, group) ? '保留原核验时间，对外仍显示待核验' : '保留原核验时间'
        changes.push(compare(old.name, describe(old.status, old.detail),
          describe(status, detail) + '（' + timing + '）'))
      }
      return { ...old, status, detail, checkedAt: recheck ? -1 : old.checkedAt }
    })
  }
  return { next, changes }
}

export function info({ panel, write, notice }, data) {
  panel.innerHTML = editor(data)
  let draft
  panel.addEventListener('change', event => {
    const field = event.target
    if (!field.matches('select')) return
    const checkbox = field.closest('.service').querySelector('input')
    checkbox.disabled = field.value === 'unknown'
    if (checkbox.disabled) checkbox.checked = false
  })
  panel.addEventListener('submit', event => {
    event.preventDefault()
    const form = event.target
    try {
      const { changes, next } = readChanges(form, data)
      if (!changes.length) return notice('公告和状态没有变化。')
      draft = next
      notice()
      form.hidden = true
      const preview = panel.querySelector('.preview')
      preview.hidden = false
      preview.innerHTML = `<h2>核对 ${changes.length} 项变动</h2>
        <dl data-changes>${changes.join('')}</dl>
        <p>确认后将公开发布。请核对服务状态的核验范围和时间。</p>
        <div class="actions">${button('back', '返回修改')}${button('confirm', '确认发布', 'primary')}</div>`
      preview.focus()
    } catch (error) {
      notice(error.message, true)
    }
  })
  panel.addEventListener('click', event => {
    const act = event.target.closest('[data-act]')?.dataset.act
    if (act === 'back') {
      const preview = panel.querySelector('.preview')
      preview.hidden = true
      preview.replaceChildren()
      panel.querySelector('form').hidden = false
      panel.querySelector('[name=notice]').focus()
      notice()
    } else if (act === 'confirm') {
      write('/admin/info', draft, result => {
        data = result
        panel.innerHTML = editor(data)
        notice('已发布公告与状态。')
      })
    }
  })
}
