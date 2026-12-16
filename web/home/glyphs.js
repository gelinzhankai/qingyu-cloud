// Only internal keys are used. All artwork and licenses ship with the page.
export function icon(key) {
  return `<svg class="lucide lucide-${key}" aria-hidden="true" viewBox="0 0 24 24">
    <use href="/assets/glyphs.svg#${key}"></use></svg>`
}

export function mark(key) {
  return `<span class="mark m-${key}" aria-hidden="true">
    <svg><use href="/assets/glyphs.svg#mark-${key}"></use></svg></span>`
}
