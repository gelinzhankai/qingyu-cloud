// Window-local expectation guards forms rendered before a different tab signed in.
let expected = ''
let identitySequence = 0
let channel
if (typeof window !== 'undefined' && window.BroadcastChannel) {
  try {
    channel = new window.BroadcastChannel('qy-session-v1')
    channel.onmessage = () => window.dispatchEvent(new window.Event('qy-session-change'))
  } catch { /* The server also verifies the expected account on each private call. */ }
}

/** Only accept same-origin API paths. Never retry mutations automatically. */
export async function api(path, body, options = {}) {
  if (!/^\/[a-zA-Z0-9_/-]+(?:\?[^#]*)?$/.test(path) || path.startsWith('//')) {
    throw new Error('接口路径无效')
  }
  const endpoint = path.split('?')[0]
  const changesIdentity = ['/register','/login','/logout','/recover','/password'].includes(endpoint)
  const sequence = changesIdentity || endpoint === '/session' ? ++identitySequence : 0
  const post = body !== undefined
  const headers = { Accept: 'application/json' }
  const owner = options.expectedUserId || expected
  if (owner && !['/session','/register','/login','/recover','/plans','/info'].includes(endpoint)) {
    headers['X-QY-Account'] = owner
  }
  if (post) {
    headers['X-QY-Request'] = '1'
    headers['Content-Type'] = 'application/json'
  }
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = setTimeout(abort, 18000)
  if (options.signal?.aborted) abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const response = await fetch('/api' + path, {
      method: post ? 'POST' : 'GET',
      headers,
      body: post ? JSON.stringify(body) : undefined,
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      signal: controller.signal
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || !data || typeof data !== 'object') {
      const message = typeof data?.error === 'string' ? data.error : '服务暂不可用，请稍后重试'
      throw Object.assign(new Error(message), {status: response.status, code: data?.code || 'invalid_response'})
    }
    if (sequence && sequence === identitySequence) {
      if (endpoint === '/logout') expected = ''
      else if (Object.hasOwn(data,'user')) expected = data.user?.id || ''
    }
    if (changesIdentity) channel?.postMessage('changed')
    return data
  } catch (error) {
    if (error.status || options.signal?.aborted) throw error
    const message = post ? '连接中断，请先刷新查看提交结果' : '暂时连不上服务，请检查网络后重试'
    throw Object.assign(new Error(message), {status: 0, code:'network'})
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', abort)
  }
}
