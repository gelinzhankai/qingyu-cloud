# 首发接口契约

## 公共约定

所有 API 路径在 `/api` 下。成功直接返回以下 JSON，失败为 `{error:"可显示的简短中文",code:"machine_code"}`，没有外层 data。POST 发送 JSON 对象，带 `X-QY-Request: 1`，严格同源。认证为 HttpOnly 会话，401 指向登录，403 拒绝，409 需刷新，429 请稍后重试。所有时间为 Unix 秒，北京时间展示，ID 为不透明字符串。网页勿持久化凭据。以下均省略 `/api`。

## 身份

- GET `/session` 公开，返回 `{user:null}` 或 `{user:{id,email,role:"user"|"admin"}}`。
- POST `/register` 传 `{email,password}`，成功自动登录，返回 `{user,recoveryCode}`，一次性展示。邮箱仅用作账号，不暗示已验证。密码 10 至 128 UTF-8 字节。
- POST `/login` 传 `{email,password,otp?}`，运营账号需 TOTP，返回 `{user}`。POST `/logout` 传 `{}`，返回 `{ok:true}`。
- POST `/recover` 传 `{email,recoveryCode,password}`，仅普通用户，旧会话失效，返回 `{recoveryCode}`，需重新登录。POST `/password` 传 `{oldPassword,password,otp?}`，返回 `{recoveryCode}`，当前会话保留，其余失效。
- GET `/sessions` 返回 `{sessions:[{id,current,createdAt,expiresAt,device}]}`，POST `/sessions/{id}/revoke` 传 `{}` 返回 `{ok:true}`。会话标识与令牌无关。

## 套餐与交付

- Plan 为 `{id:"light"|"plus"|"max",name,gb,priceFen,version,active}`。GET `/plans` 返回 `{plans:[Plan]}`，公开只含在售，默认 light 轻享 100GB、plus 畅享 200GB、max 尽享 300GB。价格按分整数。
- Order 为 `{id,plan:Plan,kind:"new"|"renew"|"change",status:"pending"|"approved"|"rejected"|"cancelled"|"delivered",createdAt,updatedAt,note}`。GET `/orders` 返回 `{orders:[Order]}`，按时间倒序。POST `/orders` 传 `{planId,version,requestId}`，requestId 为浏览器每次发起生成的 UUID，重试保持，返回 `{order:Order}`。POST `/orders/{id}/cancel` 传 `{}`，仅 pending 可撤回，返回 `{order}`。
- GET `/subscription` 返回 `{status:"none"|"active"|"exhausted"|"expired"|"pending_sync",current:Period|null,periods:[Period],expiresAt:0,usedBytes:null,syncedAt:0,canAccess:false}`。Period 为 `{orderId,plan:Plan,startAt,endAt}`。过期不显示密钥，未知用量保留 null。POST `/access` 传 `{}`，返回 `{url,clashUrl}`，有权限才响应，clashUrl 可空，复制与二维码均在本地完成。
- GET `/admin/plans` 含已下架，POST `/admin/plans/{id}` 传 `{name,gb,priceFen,active,version}`，返回 `{plan}`。GET `/admin/orders` 返回 `{orders:[Order & {email,userId}]}`。POST `/admin/orders/{id}/review` 传 `{decision:"approve"|"reject",note}`，返回 `{order}`，仅改变审核状态。交付由受限命令核验，前台不接受任意地址。

## 支持与公告

- GET `/info` 公开，返回 `{notice:"",lines:[{id,name,status:"ok"|"maintenance"|"issue"|"unknown",detail,checkedAt}],apps:[{id,name,status:"routed"|"reachable"|"unknown",detail,checkedAt}],version}`。状态无证据或过期则 unknown。GET `/admin/info` 供运营编辑，POST `/admin/info` 同结构提交和返回，带版本并发校验，修改状态或明确复测（提交 checkedAt 为 -1）才重新计时。仅修改说明不刷新时间。线路 24 小时、应用 7 天后无新证据转为未知。应用按 name 与官网匹配。
- Ticket 为 `{id,subject,status:"open"|"answered"|"closed",createdAt,updatedAt,messages:[{body,by:"user"|"admin",createdAt}]}`。GET `/tickets` 返回 `{tickets:[Ticket]}`，POST `/tickets` 传 `{subject,body}` 返回 `{ticket}`。POST `/tickets/{id}/reply` 传 `{body}`，POST `/tickets/{id}/close` 传 `{}`，均返回 `{ticket}`。主题 2–60 字，正文 2–2000 字。运营使用相同路径加 `/admin` 前缀，含 email，无创建操作。
- GET `/admin/audit` 返回 `{events:[{at,actor,action,target}]}`，新到旧，无密钥或私人内容。

订单和工单列表均按每页至多 100 条分页。返回 nextCursor 为空时表示末页，有值时在相应列表添加 ?before= 后接 URL 编码后的游标，游标仅适用于原账号和接口。

## 前端目录

官网入口 `web/home/index.html` 映射至 `/`，home 内其他文件映射至 `/home/`，共用资源 `web/assets/` 映射至 `/assets/`（品牌小图 /assets/cobalt.png，纸燕 /assets/mist.webp）。`/account/` 为账户入口，`/account/?plan=plus` 登录后到对应套餐确认，`?view=apps|guide|status|support|orders|subscription|plans|settings`。`/ops/` 独立运营登录。账户自己维护 `web/account/`，运营自己维护 `web/ops/`，二者均用主控提供的原生 ES 模块 `/shared/api.js` 导出 `api(path, body?, options?)`，路径带 / 不含 /api，body 不为 undefined 自动 POST，失败 throw Error 含 .status .code。`/shared/html.js` 导出 `esc(value)`、`dateTime(seconds)`、`money(priceFen)`、`qr(url)`（异步返回 dataURL 字符串）、`icon(name,size=20)`（原型 SVG 字符串）。不使用内联 JS 或外链依赖。HTML、JS、CSS 产物由主控构建。新增 npm 包由主控统一安装。

## 服务实现契约

`internal/cloud` 单包，主控实现 `type App struct {db *sql.DB; now func() time.Time; key [32]byte; origin string; secure bool; ...}`、`type Actor struct {ID,Email,Role,SessionID string}` (JSON id,email,role，SessionID 不输出)。所有时间取 `a.now().Unix()`。主控自动嵌入并依次运行 `schema/*.sql`，SQLite 外键开启、WAL、单连接、串行事务，请勿在未关闭 rows 或事务时再查 a.db。
主控提供：
- `func decode(w http.ResponseWriter,r *http.Request,out any) bool`，未知字段、格式错误时已响应。`func send(w http.ResponseWriter,status int,v any)`，`func fail(w http.ResponseWriter,status int,code,message string)`，`func internalError(w http.ResponseWriter)`。`func newID() string` 返回 16 随机字节的小写十六进制文本。
- `type privateHandler func(http.ResponseWriter,*http.Request,Actor)`，`a.member(h privateHandler) http.HandlerFunc` 接受已登录，`a.admin(h privateHandler) http.HandlerFunc` 仅限管理员。`func audit(tx *sql.Tx,at int64,actor,action,target string) error`，主控建审计表。`func seal(key [32]byte,plaintext,aad string)(string,error)` 和 `unseal` 同签名，AES-GCM。
- `func newTestApp(t *testing.T) *App` 及 `func (a *App) Handler() http.Handler`。`a.origin` 测试为 http://localhost，secure=false。`func (a *App) allowed(bucket string,n int,period time.Duration) bool`、`func clientIP(r *http.Request) string`。真实 IP 只信任回环反代的 X-Real-IP。`App` 预留 `hashSlots chan struct{}` 容量 2。
- 各模块实现 `func (a *App) authRoutes(mux *http.ServeMux)`、`billingRoutes`、`supportRoutes`，Go 1.22 `mux.HandleFunc("POST /api/orders/{id}/cancel",a.member(...))`。认证模块提供 `func (a *App) authenticate(r *http.Request)(Actor,bool)`、`func (a *App) BootstrapAdmin(email,password,totpSecret string) error`，建 `users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,role TEXT NOT NULL,...)`。
- 订阅模块提供 CLI 方法 `func (a *App) Deliver(orderID,profileID,url,clashURL string,gb int,expiresAt int64) error`、`func (a *App) SyncUsage(profileID string,startAt,usedBytes,observedAt int64) error`，profileID 为新配置白名单代号，URL 必须加密，绝不输出。交付由受信任运维进程核对后调用。时钟为实际核验时间，允许到期误差不超过 5 分钟，账期仍严格计算。
