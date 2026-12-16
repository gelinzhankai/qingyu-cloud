import { api } from '../shared/api.js'
import { bindCatalogue } from './catalogue.js'
import { paperFlight } from './flight.js'
import { mountJourney } from './journey.js'
import { bindNavigation } from './navigation.js'
import { plansPanel } from './plans.js'
import { playback } from './showcase.js'
import { theatre } from './theatre-views.js'

function loadPictures(root) {
  function load(image) {
    image.srcset = image.dataset.srcset
    image.src = image.dataset.src
  }
  const observer = window.IntersectionObserver ? new IntersectionObserver(entries => {
    for (const {isIntersecting,target} of entries) {
      if (!isIntersecting) continue
      load(target)
      observer.unobserve(target)
    }
  }, {rootMargin:'480px 0px'}) : null
  for (const image of root.querySelectorAll('img[data-src]')) {
    if (observer) observer.observe(image)
    else {
      image.loading = 'lazy'
      load(image)
    }
  }
}

async function session(root) {
  const link = root.querySelector('.login')
  try {
    const {user} = await api('/session')
    link.textContent = user ? '用户中心' : '登录'
  } catch {
    link.textContent = '登录'
  }
}

const root = document.querySelector('.story')
root.querySelector('.price .spread').insertAdjacentHTML('beforeend',theatre())
const flight = paperFlight(root.querySelector('.flight'))
const journey = mountJourney(root,flight)
const plans = plansPanel(root,flight)
const catalogue = bindCatalogue(root,journey,plans)
bindNavigation(root,journey)
session(root)
loadPictures(root)
playback(root.querySelector('.reel'))

// The browser may restore a frozen home document after sign-in or checkout.
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  session(root)
  plans.refresh()
  catalogue.refresh()
})
