// node scripts/check-integration.mjs [path/to/prebuilt-qingyu]
// Requires dist/public from the matching build. All state belongs to this run.
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const project = resolve(import.meta.dirname, '..')
const binary = process.argv[2] ? resolve(process.argv[2]) : join(project, 'bin', 'qingyu-new.exe')
const site = join(project, 'dist', 'public')
const loopback = '127.0.0.1'
const deliveryHost = 'delivery.invalid'
const stop = new AbortController()
const now = () => Math.floor(Date.now() / 1000)
const token = () => randomBytes(24).toString('hex')
const account = () => ({ email: randomUUID() + '@example.invalid', password: token() })
let stage = '检查预构建程序与静态文件'
let checks = 0

// Never print raw exceptions, HTTP/CLI data, generated IDs, or filesystem paths.
class CheckFailure extends Error {}
function check(ok, message) {
  if (!ok) throw new CheckFailure(message)
  checks++
}

// A 160-bit random seed encodes as exactly 32 Base32 characters without padding.
function authenticator() {
  const seed = randomBytes(20)
  const bits = [...seed].map(b => b.toString(2).padStart(8, '0')).join('')
  const totpSecret = bits.replace(/.{5}/g, part => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(part, 2)])
  function code() {
    // RFC 6238, SHA-1, 30-second steps and 6 decimal digits.
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(Math.floor(now() / 30)))
    const mac = createHmac('sha1', seed).update(counter).digest()
    const value = mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff
    return String(value % 1_000_000).padStart(6, '0')
  }
  return { totpSecret, code }
}

function options(dir, address) {
  // Do not inherit service credentials, database paths or proxy settings.
  const env = {
    QY_DATA: dir, QY_KEY_FILE: join(dir, 'store.key'), QY_STATIC: site,
    QY_DELIVERY_HOST: deliveryHost, QY_ADDR: address, QY_ORIGIN: 'http://' + address,
    TMPDIR: dir, TMP: dir, TEMP: dir
  }
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  return { cwd: dir, windowsHide: true, env }
}

function cli(dir, command, input, { destination, reject = false } = {}) {
  stop.signal.throwIfAborted()
  const args = destination ? [command, destination] : [command]
  const result = spawnSync(binary, args, {
    ...options(dir, loopback), encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL',
    input: input === undefined ? '' : JSON.stringify(input), stdio: ['pipe', 'pipe', 'ignore']
  })
  check(!result.error && result.status === (reject ? 1 : 0), '命令结果异常 ' + command)
  if (reject) {
    check(!result.stdout.trim(), '被拒绝的命令返回了数据')
    return
  }
  const data = JSON.parse(result.stdout)
  if (!['preview', 'period'].includes(command)) check(data.ok === true, '命令未确认成功 ' + command)
  return data
}

async function withService(dir, run) {
  // The Go CLI requires an explicit nonzero port. Wait for its post-bind banner
  // before making even the first request, so a bind failure cannot hit a peer.
  const reservation = createServer()
  reservation.listen(0, loopback)
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise(resolve => reservation.close(resolve))
  const address = loopback + ':' + port
  const child = spawn(binary, ['serve'], {
    ...options(dir, address), stdio: ['ignore', 'pipe', 'ignore']
  })
  const closed = once(child, 'close')
  try {
    const ready = await Promise.race([
      once(child.stdout, 'data').then(() => true),
      closed.then(() => false),
      delay(15_000, false, { ref: false, signal: stop.signal })
    ])
    check(ready, '隔离服务未能启动')
    const send = async (path, headers = {}, body) => {
      stop.signal.throwIfAborted()
      check(child.exitCode === null && child.signalCode === null, '隔离服务已退出')
      const req = request({
        hostname: loopback, port, path, agent: false,
        headers: body === undefined ? headers : { Origin: 'http://' + address, ...headers },
        method: body === undefined ? 'GET' : 'POST',
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(12_000)])
      })
      const incoming = once(req, 'response')
      req.end(body === undefined ? undefined : JSON.stringify(body))
      const [response] = await incoming
      let text = ''
      response.setEncoding('utf8')
      for await (const part of response) text += part
      return { headers: response.headers, status: response.statusCode, text }
    }
    await run(send)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000)
    try { await closed } finally { clearTimeout(force) }
  }
}

// Each client has its own cookie and account expectation, like a separate browser.
function client(send, privateValues) {
  let cookie, userId
  return async function api(path, body, expected = 200, extra = {}) {
    const headers = { Accept: 'application/json' }
    if (cookie) Object.assign(headers, { Cookie: cookie, 'X-QY-Account': userId })
    if (body !== undefined) Object.assign(headers, {
      'X-QY-Request': '1', 'Content-Type': 'application/json'
    })
    const res = await send('/api' + path, { ...headers, ...extra }, body)
    check(res.status === expected, '预期 HTTP ' + expected + '，收到 ' + res.status)
    check(res.headers['cache-control'] === 'no-store' &&
      res.headers['content-type']?.startsWith('application/json'), 'API 缓存或内容类型不符')
    const data = JSON.parse(res.text)
    if (expected !== 200) check(data.code && data.error, '缺少错误说明')
    if (path === '/access' && expected === 200) {
      check(Object.keys(data).sort().join(',') === 'clashUrl,url', '配置接口包含额外字段')
    } else {
      check(!privateValues.some(value => res.text.includes(value)), '接口泄露私密字段')
    }
    if (expected === 200 && (path === '/register' || path === '/login')) {
      const set = res.headers['set-cookie']?.[0] ?? ''
      check(set.includes('HttpOnly') && set.includes('SameSite=Strict') &&
        set.includes('Path=/api/') && !set.includes('Domain='), '会话 Cookie 范围不符')
      cookie = set.split(';')[0]
      userId = data.user.id
      privateValues.push(cookie.split('=')[1])
      if (path === '/register') {
        check(data.user.role === 'user' && data.recoveryCode?.length > 0, '注册未返回一次性恢复码')
        privateValues.push(data.recoveryCode)
      }
    }
    return data
  }
}

async function checkPublication(source, guest, admin) {
  stage = '公告版本与观测时效'
  const old = await admin('/admin/info')
  const line = old.lines[0]
  check(line.status === 'unknown' && line.checkedAt === 0, '无证据的线路状态异常')
  const checkedAt = now() - 300
  cli(source, 'observations', { checks: [
    { id: line.id, status: 'ok', detail: '隔离观测', checkedAt },
    { id: old.apps[0].id, status: 'routed', detail: '隔离观测', checkedAt: now() - 86400 }
  ] })
  await admin('/admin/info', old, 409)
  const draft = await admin('/admin/info')
  draft.notice = '仅供隔离验收'
  draft.lines[0].detail = '仅修改说明'
  await admin('/admin/info', draft)
  const info = await guest('/info')
  check(info.notice === draft.notice && info.lines[0].status === 'ok' &&
    info.lines[0].checkedAt === checkedAt && info.lines[0].detail === draft.lines[0].detail &&
    info.apps[0].status === 'routed', '公开公告或核验时间不一致')
}

async function checkTickets(user, other, admin, email) {
  stage = '工单表单、归属、回复与关闭'
  const form = { subject: '连接设备', body: '如何选择客户端？' }
  await user('/tickets', { ...form, subject: '短' }, 400)
  const { ticket } = await user('/tickets', form)
  check(ticket.status === 'open' && ticket.messages[0].body === form.body, '工单创建不完整')
  const path = '/tickets/' + ticket.id
  check((await other('/tickets')).tickets.length === 0, '非本人可见工单')
  await other(path + '/reply', { body: '测试回复' }, 404)
  await other(path + '/close', {}, 404)
  const reply = { body: '请先查看设备指南。' }
  const answer = (await admin('/admin' + path + '/reply', reply)).ticket
  check(answer.email === email && answer.status === 'answered' && answer.messages.length === 2 &&
    answer.messages[1].by === 'admin' && answer.messages[1].body === reply.body, '运营回复未保存')
  check((await user(path + '/close', {})).ticket.status === 'closed', '未关闭工单')
  await admin('/admin' + path + '/reply', reply, 409)
  return ticket.id
}

async function approveOrder(user, other, admin, owner) {
  stage = '套餐申请、重试、调价与订单隔离'
  const { plans } = await user('/plans')
  const plan = plans.find(p => p.id === 'light')
  check(plans.length === 3 && plan?.gb === 100 && plan.priceFen === 2900, '初始套餐异常')
  const form = { planId: plan.id, version: plan.version, requestId: randomUUID() }
  await user('/orders', form, 403, { Origin: 'https://unrelated.invalid' })
  await user('/orders', form, 403, { 'X-QY-Request': '' })
  await other('/orders', form, 401, { 'X-QY-Account': owner.id })
  await user('/orders', { ...form, priceFen: 1 }, 400)
  const { order } = await user('/orders', form)
  check(order.status === 'pending' && order.kind === 'new' &&
    order.plan.priceFen === plan.priceFen, '申请初始状态或参考价异常')
  await user('/access', {}, 403)
  await user('/orders', { ...form, requestId: randomUUID() }, 409)
  await other('/orders/' + order.id + '/cancel', {}, 404)
  check((await other('/orders')).orders.length === 0, '非本人可见订单')
  const { id, ...fields } = plan
  const { plan: updated } = await admin('/admin/plans/' + id, { ...fields, priceFen: plan.priceFen + 100 })
  check(updated.version === plan.version + 1 && updated.priceFen !== plan.priceFen, '新参考价未生效')
  await other('/orders', form, 409)
  const retry = (await user('/orders', form)).order
  check(retry.id === order.id && retry.plan.priceFen === plan.priceFen &&
    retry.plan.version === plan.version, '重复提交未保留原订单及价格')
  const { orders } = await admin('/admin/orders')
  check(orders.length === 1 && orders[0].userId === owner.id &&
    orders[0].email === owner.email && orders[0].id === order.id, '核单列表与申请不一致')
  stage = '审核权限与交付前隔离'
  const review = '/admin/orders/' + order.id + '/review'
  const decision = { decision: 'approve', note: '隔离验收' }
  await user(review, decision, 403)
  check((await admin(review, decision)).order.status === 'approved', '核单状态异常')
  await admin(review, decision, 409)
  const pending = await user('/subscription')
  check(pending.status === 'pending_sync' && pending.current === null &&
    pending.usedBytes === null && !pending.canAccess, '审核后提前发放配置')
  await user('/access', {}, 403)
  return order
}

async function verifyActive(user, order, links, usedBytes) {
  const sub = await user('/subscription')
  check(sub.status === 'active' && sub.canAccess && sub.usedBytes === usedBytes &&
    sub.current.orderId === order.id && sub.current.plan.priceFen === order.plan.priceFen, '订阅权益或用量不一致')
  const access = await user('/access', {})
  check(access.url === links.url && access.clashUrl === links.clashUrl, '本人配置回读不一致')
}

async function activate(source, user, order, profileId, links, usedBytes) {
  stage = '受限交付、账期与首次同步'
  const orderId = order.id
  const preview = cli(source, 'preview', { orderId })
  check(!preview.reuseProfile && preview.orderId === orderId && preview.gb === order.plan.gb &&
    preview.endAt > preview.startAt, '首期预览错误')
  const delivery = { orderId, profileId, ...links, gb: preview.gb, expiresAt: preview.endAt }
  cli(source, 'deliver', { ...delivery, gb: preview.gb + 1 }, { reject: true })
  cli(source, 'deliver', delivery)
  const { startAt, endAt } = cli(source, 'period', { profileId })
  const pending = await user('/subscription')
  check(pending.status === 'pending_sync' && pending.current.startAt === startAt &&
    pending.expiresAt === endAt && pending.usedBytes === null && !pending.canAccess,
    '未同步用量时的账期或权限异常')
  await user('/access', {}, 403)
  const observedAt = now()
  cli(source, 'usage', { profileId, startAt, observedAt, usedBytes })
  await verifyActive(user, order, links, usedBytes)
  return { startAt, observedAt }
}

async function exercise(source, restored) {
  stage = '独立初始化与创建运营账号'
  const ops = account(), customer = account(), peer = account()
  const otp = authenticator()
  const profileId = 'qy-' + randomBytes(12).toString('hex')
  const links = {
    url: 'https://' + deliveryHost + '/sub/' + token(),
    clashUrl: 'https://' + deliveryHost + '/clash/' + token()
  }
  const secrets = [ops.password, customer.password, peer.password, otp.totpSecret, ...Object.values(links)]
  cli(source, 'init')
  cli(source, 'check')
  cli(source, 'admin', { ...ops, totpSecret: otp.totpSecret })
  const usedBytes = 123456
  let order, ticketId
  await withService(source, async send => {
    stage = '静态入口和匿名访问'
    for (const page of ['/', '/account/', '/ops/']) {
      const res = await send(page)
      check(res.status === 200 && res.headers['content-security-policy']?.includes("script-src 'self'") &&
        (page === '/' || res.headers['cache-control'] === 'no-store'), '入口或内容策略异常')
    }
    const [guest, admin, user, other] = Array.from({ length: 4 }, () => client(send, secrets))
    check((await guest('/health')).ok && (await guest('/session')).user === null, '匿名状态异常')
    await guest('/orders', undefined, 401)
    stage = '运营动态口令、注册与角色隔离'
    await admin('/login', ops, 401)
    check((await admin('/login', { ...ops, otp: otp.code() })).user.role === 'admin', '运营登录失败')
    const { user: owner } = await user('/register', customer)
    await other('/register', peer)
    check((await user('/session')).user.id === owner.id, '注册后会话不一致')
    await user('/admin/audit', undefined, 403)
    await checkPublication(source, guest, admin)
    ticketId = await checkTickets(user, other, admin, customer.email)
    order = await approveOrder(user, other, admin, owner)
    const { startAt, observedAt } = await activate(source, user, order, profileId, links, usedBytes)
    await other('/access', {}, 403)
    await admin('/access', {}, 403)
    check((await other('/subscription')).status === 'none', '另一账户错误获得权益')

    stage = '审计与在线备份'
    const { events } = await admin('/admin/audit')
    const actions = new Set(events.map(event => event.action))
    check(['order.approve', 'order.deliver', 'usage.sync', 'subscription.access', 'ticket.reply',
      'ticket.close', 'info.update'].every(action => actions.has(action)), '缺少关键审计记录')
    check(!JSON.stringify(events).includes('@example.invalid') &&
      !JSON.stringify(events).includes(profileId), '审计包含邮箱或私密配置')
    const destination = join(restored, 'store.db')
    cli(source, 'backup', undefined, { destination })
    cli(source, 'backup', undefined, { destination, reject: true })
    const snapshot = await readFile(destination)
    check(!secrets.some(value => snapshot.includes(value)), '备份存在明文敏感值')
    await copyFile(join(source, 'store.key'), join(restored, 'store.key'))

    stage = '配额耗尽与停止访问'
    // Cumulative readings must have strictly increasing Unix seconds.
    await delay(Math.max(0, (observedAt + 1) * 1000 - Date.now() + 20), undefined, { signal: stop.signal })
    const quota = order.plan.gb * 2 ** 30
    cli(source, 'usage', { profileId, startAt, usedBytes: quota, observedAt: now() })
    const exhausted = await user('/subscription')
    check(exhausted.status === 'exhausted' && exhausted.usedBytes === quota &&
      !exhausted.canAccess, '流量用尽后权益仍可用')
    await user('/access', {}, 403)
    await user('/logout', {})
    await user('/tickets', undefined, 401)
  })

  stage = '异目录恢复与历史数据回读'
  cli(restored, 'check')
  await withService(restored, async send => {
    const user = client(send, secrets)
    await user('/login', customer)
    await verifyActive(user, order, links, usedBytes)
    const { tickets } = await user('/tickets')
    const { orders } = await user('/orders')
    check(tickets.length === 1 && tickets[0].id === ticketId && tickets[0].status === 'closed' &&
      tickets[0].messages.length === 2, '恢复后工单不一致')
    check(orders.length === 1 && orders[0].id === order.id &&
      orders[0].status === 'delivered', '恢复后订单不一致')
  })
}

async function main() {
  check(process.argv.length <= 3, '用法为 node scripts/check-integration.mjs [程序路径]')
  await access(binary)
  await access(join(site, 'index.html'))
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'qingyu-integration-'))
  try {
    const source = join(root, 'source'), restored = join(root, 'restored')
    await mkdir(source, { mode: 0o700 })
    await mkdir(restored, { mode: 0o700 })
    await exercise(source, restored)
  } finally {
    const before = stage
    stage = '清理本次临时目录'
    check(dirname(root) === parent && /^qingyu-integration-[a-zA-Z0-9]{6}$/.test(basename(root)) &&
      !(await lstat(root)).isSymbolicLink() && await realpath(root) === root, '拒绝清理未经确认的路径')
    await rm(root, { recursive: true, maxRetries: 5, retryDelay: 150 })
    stage = before
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort())
try {
  await main()
  console.log('隔离集成验收通过，完成 ' + checks + ' 项断言，已清理临时数据。')
} catch (error) {
  const reason = error instanceof CheckFailure ? error.message : '请检查程序、静态文件和本机运行环境'
  console.error('隔离集成验收失败（' + stage + '）' + reason)
  process.exitCode = 1
}
