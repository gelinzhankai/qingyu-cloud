# 轻羽云

[官网](https://panel2.owelsvich.top/) · [用户中心](https://panel2.owelsvich.top/account/) · [运营后台](https://panel2.owelsvich.top/ops/)

轻羽云是按月申请的网络订阅服务。官网、用户中心和运营后台共享同一个站点。首发提供真实账号、参考价申请、人工审核、独立交付、当期用量、工单和公告。未接入支付，审核通过到交付完成之间不会展示可用订阅。

## 从这里开始

| 要做什么 | 先看这里 |
| --- | --- |
| 改价格、月额度、上下架、公告和状态 | 运营后台，见[运营与发布](docs/operations.md) |
| 确认重置日、重复申请、失效条件 | [产品规则](docs/product.md) |
| 接新页面或适配层 | [接口契约](docs/contract.md) |
| 查验性能、权限、发布和未覆盖范围 | [验收记录](docs/verification.md) |
| 修改首页滚动和手势 | `web/home/gestures.js`、`scroll.js`、`journey.js` 及 `tests/home.mjs` |
| 修改演示、纸燕、粒子 | `web/home/cinema.js`、`showcase.js`、`flight.js`、`airfield.js` |
| 修改账户、审核或运营功能 | `web/account/`、`web/ops/`、`web/shared/` 各自的模块和同名测试 |
| 修改账期与持久化 | `internal/cloud/billing*.go`、`internal/cloud/schema/`。新建递增迁移，保留既有脚本 |

## 本机运行

正式站[运营入口](https://panel2.owelsvich.top/ops/)使用运营邮箱和密码。运营登录策略见[运营手册](docs/operations.md#运营登录方式)。在本机直接运行程序时，未设置 `QY_ADMIN_LOGIN` 的实例保留双因素登录。

需要 Go 1.27.5 和 Node.js 22.15 以上版本。发布验收使用 Node 24。安装阶段需要访问 npm 和 Go 模块源。服务运行时不依赖 Node 或远程脚本。

在仓库根目录的 PowerShell 执行以下命令。新建本机数据前先确认未设置指向正式环境的 `QY_*` 变量。

```powershell
npm.cmd ci
npm.cmd run build
go build -trimpath -o bin/qingyu.exe ./cmd/qingyu
# 仅首次初始化。已有 run/store.db 时跳过本行。
.\bin\qingyu.exe init
.\bin\qingyu.exe serve
```

浏览器打开 [127.0.0.1:7480](http://127.0.0.1:7480/)。默认数据库与随机密钥保存在 `run/`。首次启动没有默认管理员。不要把正式数据、备份或登录卡拷进开发目录。Linux 下把可执行文件名改为 `bin/qingyu`。

默认回环 HTTP 环境生成的托管订阅地址也是 HTTP。网页只允许复制 HTTPS 订阅地址或为其生成二维码，默认环境会拒绝这两项操作。验收导入功能时，请使用隔离的 HTTPS 入口，并将 `QY_ORIGIN` 设为相同的 HTTPS 来源。

**升级前请先用当前运行的旧版程序备份。** 新版本执行 `check`、`backup`、`preview`、`period` 或启动服务时，都可能在打开旧库时自动迁移。确认旧版快照可恢复后，再用候选程序执行 `check`，详见[备份和恢复](docs/operations.md#备份和恢复)。

## 回归

```powershell
npm.cmd run check
go mod verify
go test -race ./...
node scripts/check-integration.mjs
```

最后一条使用上面构建的二进制和同版本 `dist/public`，独立创建临时 SQLite 库，演练注册、核单、凭据隔离、交付、工单、禁用和备份恢复。修改 Go 服务后先重新生成二进制。竞态测试需要支持 CGO 的工具链。可选的五分钟本机负载检查见[验收记录](docs/verification.md)。

## 发布边界

- `scripts/bundle.mjs` 用 esbuild 打包原生模块并生成 Brotli、gzip 和版本化文件。`web/assets/` 内含自有素材和图标的许可说明。保留署名和许可证。
- `cmd/qingyu` 提供单进程 HTTP 服务和本地管理命令。`deploy/qingyu.service` 是 Linux 服务单元。正式环境只部署白名单中的静态资源、程序和单元文件。
- 上游控制面、主机访问配置和真实用户资料不随仓库分发。维护工作区的 `manage.py` 管理备份、域名入口、发布回退、凭据卡和独立配置校验。只从可信主机操作。
