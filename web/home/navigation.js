import { icon } from './glyphs.js'
import { travelTo } from './scroll.js'

export function toggleTop(button) {
  const menu = document.querySelector('#public-links')
  const open = menu.classList.toggle('open')
  button.setAttribute('aria-expanded', String(open))
  button.setAttribute('aria-label', open ? '收起主导航' : '展开主导航')
  button.innerHTML = icon(open ? 'x' : 'menu')
  if (open) menu.querySelector('button').focus({preventScroll:true})
  else if (menu.contains(document.activeElement)) button.focus({preventScroll:true})
}

export function bindNavigation(root, journey) {
  const menu = root.querySelector('#public-links')
  const button = root.querySelector('.hamb')

  function closeMenu() {
    if (menu.classList.contains('open')) toggleTop(button)
  }
  function chapter(name) {
    const target = name === 'top' ? root : root.querySelector('#explore-' + name)
    const y = window.scrollY
    const top = name === 'top' ? 0 : Math.max(0, target.getBoundingClientRect().top + y)
    const pinned = !journey.reduced &&
      (name === 'speed' || name === 'apps' || (name === 'top' && y <= 2 * journey.span() + 2))
    const heading = target.querySelector(name === 'top' ? 'h1' : 'h2')
    heading.tabIndex = -1
    const focus = () => journey.focusHeading(heading)
    if (pinned) {
      journey.jump(({top:0,speed:1,apps:2})[name])
      focus()
    } else {
      const limit = document.documentElement.scrollHeight - window.innerHeight
      const destination = limit > 0 ? Math.min(top,limit) : top
      // A request for pricing should skip the intervening chapters. Remove
      // the entrance transition before scrolling, even on the very first paint.
      const direct = name === 'price'
      if (direct) target.querySelectorAll('.reveal').forEach(el => el.classList.add('revealed','direct'))
      travelTo(destination, !direct && !journey.reduced && Math.abs(destination-y)>140,focus)
    }
  }

  button.addEventListener('click', () => toggleTop(button))
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeMenu()
  })
  document.addEventListener('click', e => {
    const link = e.target.closest('[data-chapter],[data-open]')
    if (link && root.contains(link)) {
      if (link.tagName === 'A' && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return
      e.preventDefault()
      closeMenu()
      journey.fold()
      if (link.dataset.chapter) chapter(link.dataset.chapter)
    } else if (!e.composedPath().includes(button.closest('.mast'))) closeMenu()
  })
}
