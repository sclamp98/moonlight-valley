// the original components use a global jQuery ($)
import $ from 'jquery'
window.$ = window.jQuery = $

// inside Moonlight Valley this page runs in a full-screen overlay: Esc asks the game to close it
window.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && window.parent !== window) {
    try { window.parent.postMessage({ type: 'mv-exit' }, window.location.origin) } catch (err) { /* not embedded */ }
  }
})
