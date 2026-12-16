import { esc, icon } from '../shared/html.js'

export const pages = {
  orders: ['申请审核', 'receipt', '核对用户提交时的套餐与参考月价。审核通过后，由运维单独核验交付。'],
  plans: ['套餐设置', 'sliders-horizontal', '调整后仅影响新申请。已提交的申请和已购周期保留原套餐。'],
  tickets: ['用户工单', 'messages-square', '查看用户的问题和往来消息。确认问题解决后再关闭工单。'],
  info: ['公告与状态', 'radio', '公告和服务状态对外公开。只填写已核验的结果，勿包含任何私人信息。'],
  audit: ['操作记录', 'history', '按时间从新到旧展示，时间均为北京时间。']
}

const brand = `<a href="/" class="brand" aria-label="轻羽云首页">
  <img src="/assets/cobalt.png" alt="" width="40" height="40"><strong>轻羽云</strong></a>`
const message = '<p id="message" tabindex="-1" role="status" aria-live="polite"></p>'

export function button(action, label, style = 'ghost', glyph = '') {
  return `<button type="button" class="${style}" data-act="${action}">${glyph ? icon(glyph, 17) : ''}${label}</button>`
}

export function blank(title, help = '', retry = false) {
  return `<div class="blank">
    <img src="/assets/mist.webp" alt="" width="178" height="126">
    <h2>${esc(title)}</h2>${help ? `<p>${esc(help)}</p>` : ''}
    ${retry ? button('retry', '重新加载', 'primary', 'refresh-cw') : ''}
  </div>`
}

// Keep the controls and any open editor mounted when the operator filters a list.
export function listing(panel, items, statuses, placeholder, searchable, paging) {
  panel.innerHTML = `<div class="filters">
    <label class="search">${icon('search', 18)}<input name="search" type="search" aria-label="${placeholder}" placeholder="${placeholder}"></label>
    ${statuses ? '<select name="filter" aria-label="按状态筛选"></select>' : ''}
    <output aria-live="polite"></output>
  </div>${paging ? '<p class="scope">搜索和筛选仅作用于已加载的记录。</p>' : ''}
  <div class="records"></div>
  <div class="none" hidden>没有匹配的记录 ${button('clear', '清除筛选', 'link')}</div>
  ${paging?.nextCursor ? `<div class="more">${button('more', '加载更早的记录', 'ghost', 'arrow-down')}<p role="status"></p></div>` : ''}`
  const search = panel.querySelector('[name=search]')
  const filter = panel.querySelector('[name=filter]')
  const content = panel.querySelector('.records')
  const none = panel.querySelector('.none')
  const output = panel.querySelector('output')
  function apply() {
    const query = search.value.trim().toLowerCase()
    let count = 0
    content.querySelectorAll('article').forEach((article, index) => {
      const item = items[index]
      article.hidden = (filter?.value && filter.value !== item.status) ||
        !searchable(item).toLowerCase().includes(query)
      if (!article.hidden) count++
    })
    output.textContent = `已加载 ${items.length} 条` + (filter?.value || query ? ` · 匹配 ${count} 条` : '')
    none.hidden = count > 0
    content.hidden = !count
  }
  search.addEventListener('input', apply)
  filter?.addEventListener('change', apply)
  none.querySelector('button').addEventListener('click', () => {
    search.value = ''
    if (filter) filter.value = ''
    apply()
    search.focus()
  })
  function refresh() {
    if (filter) {
      const value = filter.value
      filter.innerHTML = '<option value="">全部状态</option>' +
        Object.entries(statuses).map(([key, label]) => {
          const n = items.filter(item => item.status === key).length
          return `<option value="${key}">${label} (${n})</option>`
        }).join('')
      filter.value = value
    }
    apply()
  }
  const more = panel.querySelector('[data-act=more]')
  if (more) {
    let cursor = paging.nextCursor
    const feedback = more.nextElementSibling
    more.addEventListener('click', async () => {
      more.disabled = true
      feedback.textContent = '正在加载…'
      try {
        const page = await paging.older(cursor)
        if (!page || !panel.isConnected) return
        const seen = new Set(items.map(item => item.id))
        const added = []
        for (const item of page.items) {
          if (seen.has(item.id)) continue
          seen.add(item.id)
          added.push(item)
        }
        const start = items.length
        const markup = added.map((item, index) => paging.row(item, start + index)).join('')
        content.insertAdjacentHTML('beforeend', markup)
        items.push(...added)
        refresh()
        cursor = page.nextCursor
        if (!cursor) more.parentElement.remove()
        // Focus the first visible new row, so keyboard users do not jump past a page.
        const first = [...content.querySelectorAll('article')].slice(start).find(row => !row.hidden)
        if (first) first.querySelector('[data-act=expand]').focus({ preventScroll: true })
        else if (!cursor) search.focus()
      } catch (error) {
        feedback.textContent = error.status === 400 ? '分页位置已失效，请刷新列表。' : error.message || '加载失败，请重试。'
      } finally {
        more.disabled = false
        if (feedback.textContent === '正在加载…') feedback.textContent = ''
      }
    })
  }
  return markup => {
    content.innerHTML = markup
    refresh()
  }
}

export function gate(content) {
  return `<main class="entry"><div class="door">${brand}${message}${content}</div></main>`
}

export function login(passwordOnly = false) {
  const intro = passwordOnly ? '使用运营邮箱和密码登录。' : '使用管理员账号和验证器登录。'
  const verification = passwordOnly ? '' : `<label>动态验证码<input name="otp" type="text" inputmode="numeric" autocomplete="one-time-code"
        maxlength="6" pattern="[0-9]{6}" placeholder="验证器中的 6 位数字" required></label>`
  return gate(`<h1>运营登录</h1><p>${intro}</p>
    <form id="login" method="post">
      <label>运营邮箱<input name="email" type="email" autocomplete="username" autocapitalize="none" autocorrect="off" required spellcheck="false"></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" required></label>
      ${verification}
      <button type="submit" class="primary">登录运营中心 ${icon('arrow-right', 18)}</button>
    </form><a class="link" href="/account/">前往用户中心 ${icon('chevron-right', 16)}</a>`)
}

export function forbidden() {
  return gate(`<h1>当前账号无运营权限</h1><p>请退出当前账号，再使用管理员账号登录。</p>
    ${button('logout', '退出并切换账号', 'primary', 'log-out')}
    <a class="link" href="/account/">返回用户中心</a>`)
}

export function desk(user, view, compact) {
  const [title, , help] = pages[view]
  return `<div class="desk${compact ? ' compact' : ''}">
    <aside id="sidebar" aria-label="运营菜单">
      <div class="rail-title">${brand}
        <button type="button" class="tool mobile" aria-label="关闭菜单" data-act="close-menu">${icon('x')}</button>
        <button type="button" class="tool desktop" aria-label="${compact ? '展开' : '收起'}侧栏"
          aria-expanded="${!compact}" data-act="compact">${icon(compact ? 'panel-left-open' : 'panel-left-close')}</button>
      </div>
      <nav aria-label="运营中心">
        ${Object.entries(pages).map(([key, [label, glyph]]) =>
          `<button type="button" data-view="${key}" title="${label}" aria-label="${label}" ${view === key ? 'aria-current="page"' : ''}>
            ${icon(glyph)}<span>${label}</span></button>`).join('')}
      </nav>
      <div class="profile">${icon('shield-check', 24)}<span>管理员<small>${esc(user.email)}</small></span>
        <button type="button" title="退出登录" class="tool" aria-label="退出登录" data-act="logout">${icon('log-out')}</button>
      </div>
    </aside>
    <button type="button" tabindex="-1" data-act="close-menu" class="veil" aria-label="收起菜单"></button>
    <div class="workspace">
      <header>
        <div class="trail"><button type="button" aria-controls="sidebar" aria-expanded="false"
          aria-label="打开运营菜单" class="tool mobile" data-act="menu">${icon('menu')}</button>
          <span>运营中心</span>${icon('chevron-right', 15)}<strong>${title}</strong>
        </div>
        ${button('retry', '刷新', 'tool', 'refresh-cw')}
      </header>
      <main><div class="heading"><h1 tabindex="-1">${title}</h1><p>${help}</p></div>
        ${message}<section id="panel" aria-label="${title}"><p class="loading" role="status">正在读取…</p></section>
      </main>
    </div>
  </div>`
}

export function setDrawer(root, open) {
  const container = root.querySelector('.desk')
  if (!container) return
  const trigger = root.querySelector('[data-act=menu]')
  container.classList.toggle('drawer', open)
  root.querySelector('.workspace').inert = open
  trigger.setAttribute('aria-expanded', String(open))
  if (open) root.querySelector('nav [aria-current]').focus()
  else trigger.focus()
}

export function drawerKey(root, event) {
  const rail = root.querySelector('.drawer aside')
  if (!rail) return
  if (event.key === 'Escape') setDrawer(root, false)
  if (event.key !== 'Tab') return
  const stops = [...rail.querySelectorAll('a, button:not(.desktop):enabled')]
  const ends = event.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]]
  if (root.ownerDocument.activeElement === ends[0]) {
    event.preventDefault()
    ends[1].focus()
  }
}
