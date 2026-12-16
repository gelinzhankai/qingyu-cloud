# 首发接口契约

## 公共约定

所有 API 路径在 `/api` 下。成功直接返回以下 JSON，失败为 `{error:"可显示的简短中文",code:"machine_code"}`，没有外层 data。POST 发送 JSON 对象，带 `X-QY-Request: 1`，严格同源。认证为 HttpOnly 会话。已读取账号的页面在后续私有请求中附 `X-QY-Account` 预期账号，服务端在认证后比对，用于阻止跨窗口误操作。401 指向登录，403 拒绝，409 需刷新，429 请稍后重试。所有时间为 Unix 秒，北京时间展示，ID 为不透明字符串。网页勿持久化凭据。以下均省略 `/api`。

## 身份

- GET `/session` 公开，返回 `{user:null}` 或 `{user:{id,email,role:"user"|"admin"}}`。运营页面读取 `/session?portal=ops` 时额外返回 `adminLogin`，取值为 `password` 或 `totp`。参数只控制提示信息，认证方式由服务端决定。
- POST `/register` 传 `{email,password}`，成功自动登录，返回 `{user,recoveryCode}`，一次性展示。邮箱仅用作账号，不暗示已验证。密码 10 至 128 UTF-8 字节。
- POST `/login` 传 `{email,password}`。仅在运营登录方式为 `totp` 时另传六位字符串 `otp`，保留前导零。成功返回 `{user}`。POST `/logout` 传 `{}`，返回 `{ok:true}`。
- 运营登录方式仅影响登录。运营改密仍须动态码，普通用户找回流程不会重置运营密码。切回双因素后，单密码运营会话无法继续访问。普通用户会话有效期和权限不变。
- POST `/recover` 传 `{email,recoveryCode,password}`，仅普通用户，旧会话失效，返回 `{recoveryCode}`，需重新登录。POST `/password` 传 `{oldPassword,password,otp?}`，返回 `{recoveryCode}`，当前会话保留，其余失效。
- 找回成功后，恢复码在页面隐藏时遮蔽。返回后只有 `/session` 明确返回 `{user:null}` 才继续显示。收到其他窗口的身份变更通知、发现已登录或无法核对身份时清除恢复码。未保存时可登录后通过修改密码生成新码。
- GET `/sessions` 返回 `{sessions:[{id,current,createdAt,expiresAt,device}]}`，POST `/sessions/{id}/revoke` 传 `{}` 返回 `{ok:true}`。会话标识与令牌无关。

## 套餐与交付

- Plan 为 `{id:"light"|"plus"|"max",name,gb,priceFen,version,active}`。GET `/plans` 返回 `{plans:[Plan]}`，公开只含在售，默认 light 轻享 100GB、plus 畅享 200GB、max 尽享 300GB。价格按分整数。
- Order 为 `{id,plan:Plan,kind:"new"|"renew"|"change",status:"pending"|"approved"|"rejected"|"cancelled"|"delivered",createdAt,updatedAt,note}`。GET `/orders` 返回 `{orders:[Order]}`，按时间倒序。POST `/orders` 传 `{planId,version,requestId}`，requestId 为浏览器每次发起生成的 UUID，重试保持，返回 `{order:Order}`。POST `/orders/{id}/cancel` 传 `{}`，仅 pending 可撤回，返回 `{order}`。
- GET `/subscription` 返回 `{status:"none"|"active"|"exhausted"|"expired"|"pending_sync",current:Period|null,periods:[Period],expiresAt:0,usedBytes:null,syncedAt:0,canAccess:false}`。Period 为 `{orderId,plan:Plan,startAt,endAt}`。过期不显示密钥，未知用量保留 null。POST `/access` 传 `{}`，返回 `{url,clashUrl}`，有权限才响应，clashUrl 可空，复制与二维码均在本地完成。
- `/subscription` 保持上述状态值。当前托管期永久停用时另有 `disabled:true`，优先于等待同步或额度提示，`canAccess` 为 false。有读数的未停用托管期提供 `meterExpiresAt`，表示计量失效的首个 Unix 秒，即 `min(current.endAt, syncedAt + 601)`。读数超过十分钟后仍保留最近的 `usedBytes`、`syncedAt` 和已过期的截止时间。页面到点关闭导入和已打开的凭据，再查询新状态。查不到新读数则保持不可导入。兼容交付省略该字段，不按十分钟失效。
- GET `/admin/plans` 含已下架，POST `/admin/plans/{id}` 传 `{name,gb,priceFen,active,version}`，返回 `{plan}`。GET `/admin/orders` 返回 `{orders:[Order & {email,userId}]}`。POST `/admin/orders/{id}/review` 传 `{decision:"approve"|"reject"|"return",note}`，返回 `{order}`。`approve` 和 `reject` 限待审核，`return` 仅可把未交付的 `approved` 变为 `rejected`，需提供 2–500 字用户可见原因。交付由受限命令核验，前台不接受任意地址。

## 支持与公告

- GET `/info` 公开，返回 `{notice:"",lines:[{id,name,status:"ok"|"maintenance"|"issue"|"unknown",detail,checkedAt}],apps:[{id,name,status:"routed"|"reachable"|"unknown",detail,checkedAt}],version}`。状态无证据或过期则 unknown。GET `/admin/info` 供运营编辑，POST `/admin/info` 同结构提交和返回，带版本并发校验，修改状态或明确复测（提交 checkedAt 为 -1）才重新计时。仅修改说明不刷新时间。线路 24 小时、应用 7 天后无新证据转为未知。应用按 name 与官网匹配。
- Ticket 为 `{id,subject,status:"open"|"answered"|"closed",createdAt,updatedAt,messages:[{body,by:"user"|"admin",createdAt}]}`。GET `/tickets` 返回 `{tickets:[Ticket]}`，POST `/tickets` 传 `{subject,body}` 返回 `{ticket}`。POST `/tickets/{id}/reply` 传 `{body}`，POST `/tickets/{id}/close` 传 `{}`，均返回 `{ticket}`。主题 2–60 字，正文 2–2000 字。运营使用相同路径加 `/admin` 前缀，含 email，无创建操作。
- GET `/admin/audit` 返回 `{events:[{at,actor,action,target}]}`，新到旧，无密钥或私人内容。

用户创建工单或回复时，提交期间输入只读。遇到断线、超时或 5xx，保留草稿并暂停发送，刷新核对后才能重试。新建需匹配新增工单的标题和首条用户消息，回复需在提交前消息数之后找到匹配的用户消息。直接回执还要求末条为此次用户输入。成功状态的回执不完整时自动读取最新记录，网页不会自动重发。

订单和工单列表均按每页至多 100 条分页。返回 nextCursor 为空时表示末页，有值时在相应列表添加 ?before= 后接 URL 编码后的游标，游标仅适用于原账号和接口。

## 前端目录

官网入口 `web/home/index.html` 映射至 `/`，home 内其他文件映射至 `/home/`，共用资源 `web/assets/` 映射至 `/assets/`（品牌小图 /assets/cobalt.png，纸燕 /assets/mist.webp）。`/account/` 为账户入口，`/account/?plan=plus` 登录后到对应套餐确认，`?view=apps|guide|status|support|orders|subscription|plans|settings`。`/ops/` 独立运营登录。账户自己维护 `web/account/`，运营自己维护 `web/ops/`，二者均用主控提供的原生 ES 模块 `/shared/api.js` 导出 `api(path, body?, options?)`，路径带 / 不含 /api，body 不为 undefined 自动 POST，失败 throw Error 含 .status .code。`/shared/html.js` 导出 `esc(value)`、`dateTime(seconds)`、`money(priceFen)`、`qr(url)`（异步返回 dataURL 字符串）、`icon(name,size=20)`（原型 SVG 字符串）。不使用内联 JS 或外链依赖。HTML、JS、CSS 产物由主控构建。新增 npm 包由主控统一安装。

## 服务实现契约

`internal/cloud` 单包，主控实现 `type App struct {db *sql.DB; now func() time.Time; key [32]byte; origin string; secure bool; ...}`、`type Actor struct {ID,Email,Role,SessionID string}` (JSON id,email,role，SessionID 不输出)。所有时间取 `a.now().Unix()`。主控自动嵌入并依次运行 `schema/*.sql`，SQLite 外键开启、WAL、单连接、串行事务，请勿在未关闭 rows 或事务时再查 a.db。
共享基础函数见下。
- `func decode(w http.ResponseWriter,r *http.Request,out any) bool`，未知字段、格式错误时已响应。`func send(w http.ResponseWriter,status int,v any)`，`func fail(w http.ResponseWriter,status int,code,message string)`，`func internalError(w http.ResponseWriter)`。`func newID() string` 返回 16 随机字节的小写十六进制文本。
- `type privateHandler func(http.ResponseWriter,*http.Request,Actor)`，`a.member(h privateHandler) http.HandlerFunc` 接受已登录，`a.admin(h privateHandler) http.HandlerFunc` 仅限管理员。`func audit(tx *sql.Tx,at int64,actor,action,target string) error`，主控建审计表。`func seal(key [32]byte,plaintext,aad string)(string,error)` 和 `unseal` 同签名，AES-GCM。
- `func newTestApp(t *testing.T) *App` 及 `func (a *App) Handler() http.Handler`。`a.origin` 测试为 http://localhost，secure=false。`func (a *App) allowed(bucket string,n int,period time.Duration) bool`、`func clientIP(r *http.Request) string`。真实 IP 只信任回环反代的 X-Real-IP。`App` 预留 `hashSlots chan struct{}` 容量 2。
- 各模块实现 `func (a *App) authRoutes(mux *http.ServeMux)`、`billingRoutes`、`supportRoutes`，Go 1.22 `mux.HandleFunc("POST /api/orders/{id}/cancel",a.member(...))`。认证模块提供 `func (a *App) authenticate(r *http.Request)(Actor,bool)`、`func (a *App) BootstrapAdmin(email,password,totpSecret string) error`，建 `users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,role TEXT NOT NULL,...)`。
- 订阅模块提供 CLI 方法 `func (a *App) Deliver(orderID,profileID,url,clashURL string,gb int,expiresAt int64) error`、`func (a *App) SyncUsage(profileID string,startAt,usedBytes,observedAt int64) error`，profileID 为新配置白名单代号，URL 必须加密，绝不输出。交付由受信任运维进程核对后调用。时钟为实际核验时间，允许到期误差不超过 5 分钟，账期仍严格计算。

## 首发托管交付与计量

维护端把 JSON 写到命令的标准输入流，禁止把敏感值当作命令行参数。管理命令不对网络提供调用入口。正式交付使用下面的受限流程。

命令名、参数个数、必填项、顶层重复字段和显式 null 在打开库前检查。有效命令打开现有数据库时会应用待执行的迁移，查询和备份同样适用。切换版本前先用相匹配的旧版程序完成备份，再用候选程序执行 `check`。

1. `preview` 接收 `{orderId}`，读取已通过的申请，核对 `startAt`、`endAt`、`gb` 和 `reuseProfile`。生效时刻以提交时的服务端事务为准。
2. `deliver-managed` 接收 `{orderId,profileId,gb,expiresAt,rawBase64,clashBase64}`。两种内容来自受信任适配器的已核验响应，各自用标准 Base64 编码后提交，解码上限各 20 KiB。每个账期都使用新的独立配置。兼容命令 `deliver` 不用于此流程。
3. `period` 接收 `{profileId}` 返回当期 `{startAt,endAt}`。`usage` 接收 `{profileId,startAt,observedAt,usedBytes}`，字节按上行与下行相加，每 GB 按 2 的 30 次方字节计。时钟、账期和累计读数必须吻合。
4. `QY_METER_FILE` 由独立进程原子发布，最大 2 MiB，内容形如 `{"samples":[{"profileId":"代号","startAt":1,"observedAt":2,"usedBytes":3,"disabled":false}]}`。网站启动及每 15 秒读取。Linux 的上级目录和普通文件归 root 所有，组和其他用户不可写。仅导入当前托管账期五分钟以内的有效读数。重复代号不采信，旧读数不回写，未提供此变量时关闭后台导入。
5. `disable-managed` 仅提供 `{profileId}` 时强制永久停用该期。附带完整 `startAt,observedAt,usedBytes` 时，同步过校验的最终用量并在同一事务中停用。首次停用读数低于已存累计量时整笔拒绝，如需立即停发，另行只提交 `{profileId}`。人工撤销上游权限需要另行执行。
6. 只有本人 `POST /api/access` 可以取回导入地址。客户端单独 `GET /feed/{token}`，仅限有效的当期配置和最近十分钟内未耗尽的用量。两个格式各有一个高熵凭据，续费有效期连续时保持地址，过期重开时轮换。禁止附带查询参数，失败统一返回 404，成功返回不可缓存的附件和 `Subscription-Userinfo`。上游只提供合计用量时记入 download 字段，upload 为零。公开页面不得记录地址。

停用后，带完整终值的 `disable-managed` 或计量文件中 `disabled:true` 的可信样本可以补记。只接受同一配置、同一起始时间的当前未结束托管期，观测时间不能在未来，最早为当前时间前 300 秒。已有读数时，观测时间和累计字节都须严格增加。完全相同的样本幂等，其他普通用量、同秒异值、降值、过时或跨期样本不写入。补记仅更新用量，保留原停用时间和单条停用审计，访问持续关闭。
