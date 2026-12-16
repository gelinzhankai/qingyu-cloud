import { api } from '../shared/api.js'
import { esc, money } from '../shared/html.js'
import { icon } from './glyphs.js'

function validPlan(p) {
  return p?.active === true && ['light','plus','max'].includes(p.id) &&
    Number.isSafeInteger(p.gb) && p.gb > 0 &&
    Number.isSafeInteger(p.priceFen) && p.priceFen >= 0 &&
    typeof p.name === 'string' && p.name.trim()
}

export function plansPanel(root, flight) {
  const panel = root.querySelector('.home-plans')
  let plans = [], selected = 'plus', loading = false
  const account = '<a class="sub-link" href="/account/?view=plans">进入用户中心查看套餐</a>'

  function choose(index) {
    const previous = plans.findIndex(plan => plan.id === selected)
    const plan = plans[index]
    if (!plan) return
    selected = plan.id
    if (previous !== -1 && previous !== index) flight?.pulse(Math.sign(index - previous))
    panel.querySelectorAll('.offers button').forEach((el,i) => {
      el.setAttribute('aria-pressed',String(i === index))
    })
    const slider = panel.querySelector('#capacity')
    if (slider) {
      slider.value = String(index)
      slider.setAttribute('aria-valuetext', plan.gb + ' GB，每月 ' + money(plan.priceFen).slice(1) + ' 元')
      panel.querySelector('.scale').style.setProperty('--selected',100 * index / (plans.length - 1) + '%')
    }
    panel.querySelector('#subscribe-text').textContent = '订阅 ' + plan.gb + ' GB'
    panel.querySelector('.primary').href = '/account/?plan=' + plan.id
  }

  function render() {
    panel.classList.toggle('wide-values',plans.some(p => p.gb>999 || p.priceFen>9999))
    if (!plans.length) {
      panel.innerHTML = '<p>暂无在售套餐</p>' + account
      return
    }
    const end = plans.length - 1
    panel.innerHTML = `<div class="offers" aria-label="套餐月价" role="group">
      ${plans.map((p,i)=>`<button data-plan="${i}" aria-label="${esc(p.name)}，${p.gb} GB，每月 ${money(p.priceFen)}">
        <b>${p.gb} <small>GB</small></b><em>${money(p.priceFen)}<span> / 月</span></em></button>`).join('')}
      </div>
      ${end ? `<div class="slider">
        <div class="scale" aria-hidden="true">${'<i></i>'.repeat(plans.length)}<u></u></div>
        <input id="capacity" type="range" min="0" max="${end}" step="1" aria-label="选择每月流量">
      </div>` : ''}
      <div class="pick">
        <a class="primary"><span id="subscribe-text"></span>${icon('arrow-right')}</a>
        <button class="sub-link" data-open="plans">比较套餐${icon('chevron-right')}</button>
      </div>`
    panel.querySelectorAll('.scale i').forEach((el,i) => { el.style.left = i * 100 / end + '%' })
    choose(Math.max(0,plans.findIndex(p=>p.id===selected)))
  }

  async function refresh() {
    if (loading) return
    loading = true
    panel.setAttribute('aria-busy','true')
    try {
      const result = await api('/plans')
      plans = result.plans.filter(validPlan).sort((a,b) => a.gb - b.gb)
      render()
    } catch {
      plans = []
      panel.innerHTML = '<p>暂时无法读取套餐。<button class="sub-link" data-retry>重试</button></p>' + account
    } finally {
      loading = false
      panel.removeAttribute('aria-busy')
      root.dispatchEvent(new Event('planschange'))
    }
  }

  function compare() {
    const options = plans.map(p => `<a class="compare-plan" href="/account/?plan=${p.id}">
      <strong>${esc(p.name)}</strong><span>${p.gb} GB</span><span>${money(p.priceFen)} / 月</span>${icon('chevron-right')}</a>`).join('')
    return `<p>按月申请，人工审核。当前仅接受申请，不会扣款。</p>
      <div class="compare-plans">${options || account}</div>
      <details open><summary>流量什么时候重置？</summary>
        <p>按北京时间，在每月开通日的同一时刻重置。若开通于 31 日，短月取最后一天，之后有 31 日的月份仍按 31 日重置。余量不结转。</p></details>
      <details><summary>多台设备如何计算流量？</summary>
        <p>同一订阅的已授权设备共用当月流量。用完后暂停使用，到下个有效周期恢复。</p></details>
      <details><summary>如何续费或更换套餐？</summary>
        <p>手动续费或换档都会接在已购周期之后，到期不会自动扣款。选择上方套餐后，在用户中心核对当期价格再提交。</p></details>`
  }

  panel.addEventListener('click', e => {
    const el = e.target.closest('button')
    if (el?.hasAttribute('data-plan')) choose(+el.dataset.plan)
    if (el?.hasAttribute('data-retry')) refresh()
  })
  panel.addEventListener('input', e => { if (e.target.id === 'capacity') choose(+e.target.value) })
  refresh()
  return { refresh, compare }
}
