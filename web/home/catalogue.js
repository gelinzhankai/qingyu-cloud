import { api } from '../shared/api.js'
import { esc, dateTime } from '../shared/html.js'
import { icon, mark } from './glyphs.js'

const names = {
  chatgpt:'ChatGPT', claude:'Claude', gemini:'Gemini', aistudio:'AI Studio', notebooklm:'NotebookLM',
  codex:'Codex', antigravity:'Antigravity', cursor:'Cursor', github:'GitHub',
  google:'Google', youtube:'YouTube', netflix:'Netflix', spotify:'Spotify',
  telegram:'Telegram', discord:'Discord', instagram:'Instagram', tiktok:'TikTok'
}
const chapters = [
  ['从一句提问，','到一个想法。',['chatgpt','claude','gemini','aistudio','notebooklm']],
  ['从一行代码，','到一次发布。',['codex','antigravity','cursor','github']],
  ['从一首歌，','到整部电影。',['youtube','netflix','spotify']],
  ['从一句你好，','到一场相聚。',['telegram','discord','instagram','tiktok']]
]
const devices = [
  ['Windows','Clash Verge Rev','FlClash'],
  ['macOS','Clash Verge Rev','FlClash'],
  ['iOS','Shadowrocket','Stash'],
  ['Android','FlClash','v2rayNG']
]
const day = 86400
const appStates = {routed:'已验证分流', reachable:'网络可达'}
const lineStates = {ok:'正常', maintenance:'维护中', issue:'异常'}

// Recheck expiry in long-lived tabs, even after a previously valid response.
function evidence(row, isLine = false) {
  const labels = isLine ? lineStates : appStates
  const time = row?.checkedAt
  const age = Date.now()/1000 - time
  const duration = (isLine ? 1 : 7) * day
  const known = Number.isSafeInteger(time) && time > 0 && age >= 0 && age < duration &&
    Object.hasOwn(labels,row.status) && typeof row.detail === 'string' && row.detail.trim()
  return known
    ? {label:labels[row.status], text:row.detail, time, expires:time + duration}
    : {label:isLine ? '未知' : '待实测', text:'暂无有效的检查记录。'}
}

function record(name, key, result) {
  const date = result.time ? `<small>北京时间 ${dateTime(result.time)}</small>` : ''
  return `<article class="observation">
    <h3>${key ? mark(key) : ''}${esc(name)}<span>${result.label}</span></h3>
    <p>${esc(result.text)}</p>${date}</article>`
}

function bindOptions(root, select) {
  const buttons = [...root.querySelectorAll('.segments button')]
  buttons.forEach((button,index) => {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return
      buttons.forEach((el,i) => el.setAttribute('aria-pressed',String(i === index)))
      select(index)
    })
  })
  select(0)
}

function deviceGuide([os,first,second]) {
  const platform = os === 'iOS' || os === 'Android' ? '手机' : '电脑'
  return `<p>在${platform}上完成以下三步。同一订阅下的设备共用每月流量。</p>
    <ol class="guide-steps">
      <li><h3>安装客户端</h3><p>选用 ${first} 或 ${second}。从应用的官方渠道获取适用于 ${os} 的版本。</p></li>
      <li><h3>导入订阅</h3><p>交付完成后，登录用户中心，在「我的订阅」复制适用于该客户端的地址。打开客户端的订阅管理，选择从链接导入并更新。请勿把地址或二维码发给他人。</p></li>
      <li><h3>连接并检查</h3><p>选中已导入的配置，打开连接，按系统提示确认。访问你要使用的服务，核对实际连接结果。</p></li>
    </ol>
    <div class="guide-actions">
      <a class="sub-link" href="/account/?view=subscription">我的订阅</a>
      <a class="primary" href="/account/?view=guide&amp;device=${os}">连接 ${os} ${icon('arrow-right')}</a>
    </div>`
}

export function bindCatalogue(root, journey, plans) {
  const dialog = document.querySelector('#details')
  const title = dialog.querySelector('h2')
  const content = dialog.querySelector('.details-body')
  const spot = root.querySelector('#app-spot')
  const guide = root.querySelector('#client-guide')
  let apps = [], lines = [], notice = '', os = 0, chapter = 0, expiry = 0
  let loading = false, failed = false, current = '', opener = null

  const observed = key => evidence(apps.find(row => row?.name === names[key]))
  const retry = () => failed ? '<p>暂时无法获取检查记录。<button class="sub-link" data-refresh>重试</button></p>' : ''
  const appIntro = '<p>这些记录仅反映所列入口的网络检查。账号登录、模型调用、地区内容及付费权益需另行确认。</p>'

  function updateTiles() {
    for (const tile of spot.querySelectorAll('.app-tile')) {
      const key = tile.dataset.open
      const result = observed(key)
      tile.querySelector('small').textContent = result.label
      tile.setAttribute('aria-label', '查看 ' + names[key] + ' 解锁情况，' + result.label)
    }
  }

  function selectChapter(index) {
    const [start,end,keys] = chapters[index]
    if (chapter !== index) {
      root.querySelector('#app-line').innerHTML = `<span>${start}</span><span>${end}</span>`
      journey.spark(index)
    }
    chapter = index
    spot.innerHTML = keys.map(key => `<button class="app-tile" data-open="${key}">
      <span class="app-emblem">${mark(key)}</span><strong>${names[key]}</strong><small></small>
    </button>`).join('')
    spot.querySelectorAll('button').forEach((el,i) => el.style.setProperty('--i',i))
    updateTiles()
  }

  function selectDevice(index) {
    os = index
    const [name,first,second] = devices[index]
    guide.innerHTML = `<p>${first} <span>或</span> ${second}</p>
      <button class="r-link" data-open="guide">查看 ${name} 接入指南${icon('arrow-up-right')}</button>`
    root.querySelector('.hardware').classList.toggle('handheld',index>=2)
  }

  function drawDialog(key) {
    let heading, body
    if (key === 'guide') {
      heading = devices[os][0] + ' 接入指南'
      body = deviceGuide(devices[os])
    } else if (key === 'plans') {
      heading = '套餐与常见问题'
      body = plans.compare()
    } else if (key === 'status') {
      heading = '线路状态'
      const records = lines.map(row => record(row.name,null,evidence(row,true))).join('')
      body = (notice ? `<p class="notice">${esc(notice)}</p>` : '') +
        '<p>直连与备用接入可能共用主机。状态仅反映最近一次检查，实际体验随接入网络变化。</p>' +
        retry() + (records || '<p>暂无线路检查记录，当前状态未知。</p>')
    } else {
      const keys = key === 'apps' ? Object.keys(names) : [key]
      heading = key === 'apps' ? '应用解锁情况' : names[key]
      body = appIntro + retry() + keys.map(k => record(names[k],k,observed(k))).join('')
    }
    title.textContent = heading
    content.innerHTML = body
  }

  function updateInfo() {
    updateTiles()
    if (dialog.open && current !== 'guide' && current !== 'plans') drawDialog(current)
    clearTimeout(expiry)
    const expiryTimes = [...apps.map(row => evidence(row)), ...lines.map(row => evidence(row,true))]
      .map(result => result.expires).filter(Boolean)
    if (expiryTimes.length) expiry = setTimeout(updateInfo,Math.max(1,Math.min(...expiryTimes)*1000-Date.now()+1))
  }

  async function refresh() {
    if (loading) return
    loading = true
    try {
      const info = await api('/info')
      apps = Array.isArray(info.apps) ? info.apps : []
      lines = Array.isArray(info.lines) ? info.lines.filter(row => typeof row?.name === 'string') : []
      notice = typeof info.notice === 'string' ? info.notice.trim() : ''
      failed = false
    } catch {
      apps = []; lines = []; notice = ''; failed = true
    } finally {
      loading = false
      updateInfo()
    }
  }

  bindOptions(root.querySelector('#explore-apps'),selectChapter)
  bindOptions(root.querySelector('#explore-devices'),selectDevice)
  root.addEventListener('planschange', () => {
    if (current === 'plans' && dialog.open) drawDialog(current)
  })
  root.addEventListener('click', e => {
    const trigger = e.target.closest('[data-open]')
    if (!trigger) return
    opener = trigger
    current = trigger.dataset.open
    drawDialog(current)
    dialog.showModal()
    dialog.scrollTop = 0
  })
  dialog.addEventListener('close', () => {
    if (dialog.open || !opener) return
    const mast = opener.closest('.mast')
    if (mast && mast.querySelector('.head').inert) mast.querySelector('.nav-peek').focus({preventScroll:true})
    else if (mast && getComputedStyle(mast.querySelector('.hamb')).display !== 'none') {
      mast.querySelector('.hamb').focus({preventScroll:true})
    }
    opener = null
  })
  dialog.addEventListener('click', e => {
    if (e.target.closest('[data-refresh]')) refresh()
    if (e.target.closest('.x-btn')) dialog.close()
    if (e.target === dialog) {
      const b = dialog.getBoundingClientRect()
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) dialog.close()
    }
  })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateInfo() })
  refresh()
  return {refresh}
}
