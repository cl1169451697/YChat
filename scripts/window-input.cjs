// Only used by the Electron checks. Production code never simulates a gesture.
const { app, BrowserWindow } = require('electron')
const { setTimeout: delay } = require('node:timers/promises')

async function until(label, test, timeout = 10000) {
  const deadline = performance.now() + timeout
  do {
    const value = await test()
    if (value) return value
    await delay(25)
  } while (performance.now() < deadline)
  throw Error('Timed out waiting for ' + label)
}

async function focus(web) {
  const win = BrowserWindow.fromWebContents(web)
  await until('foreground window and focused document', async () => {
    if (!win.isVisible()) win.show()
    if (!win.isFocused()) {
      app.focus({ steal: true })
      win.focus()
    }
    web.focus()
    return win.isFocused() && web.isFocused() && await web.executeJavaScript('document.hasFocus()')
  })
}

async function gesture(web) {
  await focus(web)
  // Avoid typing in a field or activating a button left focused by React.
  await web.executeJavaScript('document.activeElement?.blur()')
  let received = false
  const observe = (_, e) => {
    if (e.type === 'keyUp' && e.key === ' ') received = true
  }
  web.on('before-input-event', observe)
  try {
    web.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
    web.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
    await until('Space release in main', () => received, 1000)
  } finally { web.off('before-input-event', observe) }
}

function controls(web) {
  const js = expression => web.executeJavaScript(expression)
  const see = (expression, timeout) => until(expression, () => js(expression), timeout)
  const click = async (selector, text = '') => {
    await focus(web)
    const point = await see(`(async () => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find(el => !el.disabled && el.textContent.includes(${JSON.stringify(text)}) && el.getClientRects().length)
      if (!el) return
      el.scrollIntoView({block: 'nearest', behavior: 'instant'})
      await new Promise(requestAnimationFrame)
      const rect = el.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      if (el.contains(document.elementFromPoint(x, y))) return {x, y}
    })()`)
    web.sendInputEvent({ ...point, type: 'mouseMove' })
    for (const type of ['mouseDown', 'mouseUp'])
      web.sendInputEvent({ ...point, type, button: 'left', clickCount: 1 })
  }
  const label = name => click('[aria-label="' + name + '"]')
  const button = text => click('button', text)
  const fill = async (selector, text) => {
    await click(selector)
    await see(`document.activeElement.matches(${JSON.stringify(selector)})`)
    // Let the focus/caret restoration after selecting an @ member finish.
    await js(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      document.activeElement.select()
      resolve()
    })))`)
    await web.insertText(text)
    await see(`document.querySelector(${JSON.stringify(selector)})?.value === ${JSON.stringify(text)}`)
  }
  return { js, see, click, label, button, fill }
}
module.exports = { until, focus, gesture, controls }
