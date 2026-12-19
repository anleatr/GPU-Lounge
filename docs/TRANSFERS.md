# 两台现有实例之间拷贝数据

跨实例拷贝只通过[本机 API](LOCAL_API.md) 提供。先查询列表，用实际产出文件的实例 ID 作为源，用同地区已有存储机的 ID 作为目标。任务独立于克隆，不读取模板配置。文件由 AutoDL 在云端传送，拷贝流程不会开关机、释放实例、删除文件、拷贝系统盘或确认覆盖。

每次预检和提交分别刷新实例列表，在同一个已登录浏览器的独立标签页核对账户、实例、数据盘选项、源路径、目标根目录与页面可见的额度。浏览器正忙时稍后再试。即使预检通过，也要自行核对源文件稳定性、目标容量和重名风险。

## 调用示例

先启动含此功能的 GPU-Lounge 并检查登录。使用 Node.js 22.12 或更高版本，在仓库根目录执行 [transfer.mjs](../scripts/transfer.mjs)。脚本仅依赖 Node.js 内置模块，可单独复制。把下面的示例保存为 `request.json`，替换两台实例的完整 ID、相对路径和唯一请求号。示例为合成值。

```json
{
  "sourceInstanceId": "test0001-aaaaaaaa",
  "targetInstanceId": "test0002-bbbbbbbb",
  "sourcePath": "outputs/test-001",
  "disk": "data",
  "requestId": "archive-test-001"
}
```

先执行只读操作。预检会打开并填写表单，不点击平台提交。

```sh
node scripts/transfer.mjs preflight request.json
node scripts/transfer.mjs find archive-test-001
```

预检返回 `canSubmit: true`，核对两端实例、外部检查项以及目录内容后，才可运行下一条命令。**submit 会向 AutoDL 发起真实拷贝，可能消耗当日额度。** 同一个归档操作始终复用同一份请求，不按重试次数生成新请求号。

```sh
node scripts/transfer.mjs submit request.json
```

查询时用回执中的 `transferId` 替换示例值。如果提交超时或应用重启，先用 `find` 查原请求号。找不到记录时先核对控制台，避免重复提交。

```sh
node scripts/transfer.mjs list
node scripts/transfer.mjs find archive-test-001
node scripts/transfer.mjs get 00000000-0000-0000-0000-000000000000
node scripts/transfer.mjs refresh 00000000-0000-0000-0000-000000000000
```

脚本将结果 JSON 写到标准输出。退出码 1 表示请求异常，2 表示预检阻断或平台失败。退出码 0 也可能只是收到提交回执，归档程序必须读取 `status`。

## 本机连接与接口

- 当前运行目录的 `local-api.json` 只含进程号 `pid` 和回环地址 `origin`。服务重启后重新读取。macOS 默认位于 `~/Library/Application Support/GPU-Lounge/runtime`，Windows 安装版默认位于 `%APPDATA%\AutoDL GPU 候机室\runtime`。迁移后可从应用数据目录的 `runtime-location.json` 读取 `directory`。
- 命令行可用 `AUTODL_RUNTIME_DIR` 指定运行目录，例如源码模式下执行 `AUTODL_RUNTIME_DIR="$PWD/.runtime" node scripts/transfer.mjs list`。也可以设置 `GPU_LOUNGE_URL=http://127.0.0.1:端口` 明确指定服务。脚本拒绝其他主机和重定向。
- 自行集成时，对上述回环地址执行 `GET /`，读取 `<meta name="local-token">` 的 `content`，随每次 API 请求放入 `X-Local-Token` 请求头。POST 发送 `application/json`。服务重启后令牌失效。令牌仅在内存中使用，不记录首页、请求头或登录资料。服务沿用本机访问校验，不支持代理转发及跨站调用。只允许受信任的本机程序访问。
- 路径相对 `/root/autodl-tmp/`，单次一个文件或目录，末尾斜线会规范化。拒绝空路径、绝对路径、点目录、通配符、控制字符、覆盖选项及自定义目标子目录。请求号限 1 至 180 个字符，以字母或数字开头，后续可含 `. _ : -`。

| 方法和路径 | 入参和结果 |
| --- | --- |
| `POST /api/transfers/preflight` | 示例请求。返回 `canSubmit`、`reason`、源和目标摘要、`sourceFullPath`、`targetRoot`、`remaining` 和 `externalChecks`。页面未展示额度时为 `null`，不能解读为无限。 |
| `POST /api/transfers` | 同一请求体。重新核对后再提交，返回含 `transferId` 的持久化记录。 |
| `GET /api/transfers` | 当前账户的 `transfers` 列表。加 `?requestId=...` 精确查询，断线时可凭已知请求号查本机回执。 |
| `GET /api/transfers/{transferId}` | 读取本机快照，不访问平台。 |
| `POST /api/transfers/{transferId}/refresh` | 发送 `{}`。只查询可唯一关联的平台记录，找不到时保留原阶段并返回 `queryMessage`。 |
| `POST /api/transfers/{transferId}/verify` | 由受信任的归档程序回填清单核验结果。不会主动连接 SSH。 |

同请求号和相同参数返回原任务，参数不同返回 HTTP 409 `TRANSFER_CONFLICT`。点击前已写入本机回执，遇到断线或崩溃不会自动再点。仍有待确认的相同源、目标和路径时，换请求号也会阻止再次提交。输入无效返回 400，令牌无效返回 403。遇到 `BUSY` 等待当前页面操作完成，遇到 `LOGIN_CHECK_REQUIRED`、`LOGIN_REQUIRED` 或 `HUMAN_REQUIRED` 请在专用浏览器完成登录核验。`TRANSFER_BLOCKED` 表示平台条件或页面证据不足，按返回的具体原因核对。

## 进度与外部校验

`submitted` 表示平台已受理，`copying` 表示平台显示正在拷贝，`completed` 表示与平台任务号、源、目标、路径和数据盘一致的唯一记录显示完成。`failed` 表示明确失败，`needs_verification` 表示结果不明，`verified` 仅表示外部程序已登记核验。只有页面明确给出百分比时才有 `progress`。`submittedAt` 为本机准备点击时的 Unix 毫秒时间戳。`targetRoot` 仅是平台显示的根目录，`actualDestination` 在有明确的实际目录证据前为 `null`，不能拼接源路径推算。

目标实例可关机接收。等目标机可访问后，由归档程序比对文件清单、相对路径、各文件 SHA-256 及软链接，不假定两台实例都能同时无卡开机。以下示例只说明请求格式。用真实核验后的落点和清单文件的 SHA-256 小写十六进制摘要替换示例值，保存为 `verified.json`。

```json
{
  "requestId": "archive-test-001",
  "targetInstanceId": "test0002-bbbbbbbb",
  "sourcePath": "outputs/test-001",
  "actualDestination": "/root/autodl-tmp/test-001",
  "manifestSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "verified": true
}
```

```sh
node scripts/transfer.mjs verify 00000000-0000-0000-0000-000000000000 verified.json
```

上述接口只登记外部核验声明，不检查文件本身。重复回填相同结果幂等。落点或已登记摘要不一致时会拒绝。即便已核验，分类、归档索引持久化、再次比对源文件和清理决策仍由外部程序负责。

## 验收记录

2026-12-19 在本地 v1.0.2 开发版完成模拟验收。依据[官方迁移说明](https://www.autodl.com/docs/migrate_instance/)和[无卡模式说明](https://www.autodl.com/docs/save_money/)设计流程。模拟页面使用合成结构，尚未对照登录后的真实控制台。

| 范围 | 结果 |
| --- | --- |
| 本机路由和命令行 | 使用进程内 HTTP 请求及模拟账户，通过授权、预检、提交、查询、外部回填、账户切换和写盘失败测试。未实际监听端口。 |
| 防重和互斥 | 同号并发仅一次模拟提交。模拟提交后断线及进程重启仍可查回执。跨区、同实例、状态不明、路径不合法、会话失效、额度耗尽和冲突均被阻止。 |
| 模拟页面 | 在 jsdom 中运行 [模拟控制台验收脚本](../scripts/instance-actions-smoke.mjs) 的两组交互。默认系统盘时只切换至数据盘，未点击系统盘或克隆操作。篡改源、目标、路径及标签后未提交。测试了普通选择框、下拉框、回执、进度、缺失证据，以及无卡开机菜单和确认弹窗的实例校验。Chrome 在本地沙箱启动失败。 |
| 复测 | 安装依赖后运行 `npm test`，有 Chromium 的环境另运行 `npm run test:instance-actions`。界面脚本使用隔离的离线浏览器上下文与合成页面。 |
| 真实验收 | 本次未执行。后续仅使用指定的小测试目录和无同名文件的目标。需确认源状态限制、嵌套落点、软链接、重名规则、进度来源与完成证据，核对源文件未变化及目标既有文件未被覆盖。 |
