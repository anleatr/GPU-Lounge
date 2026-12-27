# 两台现有实例之间拷贝数据

跨实例拷贝通过[本机 API](LOCAL_API.md) 发起，可在「任务队列」查看进度。先查询列表，用实际产出文件的实例 ID 作为源，用同地区已有存储机的 ID 作为目标。任务独立于克隆，不读取模板配置。文件由 AutoDL 在云端传送。拷贝流程不会开关机、释放实例、删除源文件或拷贝系统盘。

**源实例必须已关机，目标实例可运行或已关机。提交前请确认目标位置没有同名文件。** AutoDL 的通用提示说明同名文件会被覆盖，预检无法读取目标文件清单。若平台显示具体冲突、额外确认或未知提醒，程序会停止。

每次预检和提交分别刷新实例列表，在同一个已登录浏览器的独立标签页核对账户、实例、数据盘选项、源路径、目标父目录与页面可见的额度。浏览器正忙时稍后再试。即使预检通过，也要自行核对源文件稳定性、目标容量和重名风险。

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

若已知本次源文件或目录的总量，可以在请求中加入 `"totalSizeBytes": 23700000000`，即 23.70 GB。数值须为正整数且不超过 JavaScript 安全整数上限。未知时省略该字段。它只影响本地估算，修改总量不会产生新请求，同一请求号重试仍返回原回执。GPU-Lounge 不会为了统计大小自动开机或登录 SSH。

先执行只读操作。预检会打开并填写表单，不点击“确定”或“开始”。

```sh
node scripts/transfer.mjs preflight request.json
node scripts/transfer.mjs find archive-test-001
```

预检返回 `canSubmit: true`，核对两端实例、外部检查项以及目录内容后，才可运行下一条命令。**submit 会向 AutoDL 发起真实拷贝，可能消耗当日额度。** 同一个归档操作始终复用同一份请求，不按重试次数生成新请求号。

当前控制台先显示“确定”，再弹出包含“开始”的核对页。提交时程序会比对原表单、核对页的源和目标完整 ID、数据盘类型、源路径及目标父目录，只接受已核验的标准提示和唯一的“开始”按钮。即使点击了“开始”，仍需依据平台回执判断是否受理。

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

AutoDL 根据源相对路径自动显示只读的“目标实例数据路径”。填入 `outputs/test-001` 后，应显示 `/root/autodl-tmp/outputs`。填入顶层的 `test-001` 时，应显示 `/root/autodl-tmp/`。预检要求该值与源路径对应的父目录精确一致。字段重复、可编辑或指向其他目录时，程序会停止。

| 方法和路径 | 入参和结果 |
| --- | --- |
| `POST /api/transfers/preflight` | 示例请求。返回 `canSubmit`、`reason`、源和目标摘要、`sourceFullPath`、`targetRoot`、`remaining` 和 `externalChecks`。页面未展示额度时为 `null`，不能解读为无限。 |
| `POST /api/transfers` | 同一请求体。重新核对后再提交，返回含 `transferId` 的持久化记录。 |
| `GET /api/transfers` | 当前账户的 `transfers` 列表。加 `?requestId=...` 精确查询，断线时可凭已知请求号查本机回执。 |
| `GET /api/transfers/{transferId}` | 读取本机快照，不访问平台。 |
| `POST /api/transfers/{transferId}/refresh` | 发送 `{}`。追踪中从原提交页读取进度。其他任务只查询可唯一关联的平台记录。 |
| `POST /api/transfers/{transferId}/size` | 已提交或拷贝中可用。发送 `{"mode":"auto"}` 自动读取、`{"mode":"manual","totalSizeBytes":23700000000}` 手动指定，或 `{"mode":"unknown"}` 关闭总量估算。 |
| `POST /api/transfers/{transferId}/delete` | 发送 `{"confirmed":true}` 移除本地队列项。返回 `deletedAt`。 |
| `POST /api/transfers/{transferId}/restore` | 传入上次移除返回的 `deletedAt` 数值，恢复队列项。 |
| `POST /api/transfers/{transferId}/read` | 发送 `{}`，将这条拷贝的完成提醒标为已读。 |
| `POST /api/transfers/{transferId}/resolve-not-submitted` | 仅在人工核实平台未受理后登记未提交。请求体为原请求加 `confirmedNotSubmitted: true`。不执行拷贝。 |
| `POST /api/transfers/{transferId}/verify` | 由受信任的归档程序回填清单核验结果。不会主动连接 SSH。 |

同请求号和相同参数返回原任务，参数不同返回 HTTP 409 `TRANSFER_CONFLICT`。点击前已写入本机回执，遇到断线或崩溃不会自动再点。仍有待确认的相同源、目标和路径时，换请求号也会阻止再次提交。输入无效返回 400，令牌无效返回 403。遇到 `BUSY` 等待当前页面操作完成，遇到 `LOGIN_CHECK_REQUIRED`、`LOGIN_REQUIRED` 或 `HUMAN_REQUIRED` 请在专用浏览器完成登录核验。`TRANSFER_BLOCKED` 表示平台条件或页面证据不足，按返回的具体原因核对。

## 核实旧任务未受理

`needs_verification` 表示结果不明，不能据此自动重试。先在控制台核对原任务与目标文件，单看剩余次数不能判定失败。只有人工确认未受理、回执无平台任务号、进度窗口记录、百分比和实际落点，且当前账户及原参数完全匹配时，才可使用以下命令。请将命令中的示例 ID 替换为原 `transferId`。在原请求 JSON 的副本中增加布尔字段 `confirmedNotSubmitted`，设为 `true`，保存为 `resolution.json`。

```sh
node scripts/transfer.mjs resolve-not-submitted 00000000-0000-0000-0000-000000000000 resolution.json
```

此命令将原任务登记为 `failed`，在 `resolution` 保留此前状态与原因，不发起拷贝。通过原请求号仍能查询这条记录。要另行发起新任务，请核对目标无冲突，使用新的固定请求号预检并提交。

## 进度与外部校验

「任务队列」按创建时间显示最近 5 条拷贝、监控和克隆任务，可展开更早的记录。仅显示当前账户通过本机服务发起的拷贝。在「详情」里可以查看路径并修改总量。点击「删除」确认后有 10 秒可以撤销。仅移除本地队列项，不会取消云端拷贝、删除文件或停止后台跟踪。原回执、请求号和重复提交保护继续保留，API 仍可查询回执。

GPU-Lounge 在独立标签页提交拷贝。识别到进度窗口后，服务每 2 秒读取一次原窗口，在进度变化时更新本机回执。无需平台任务号。完成后桌面图标显示蓝点，切回主窗口或主动点击「任务队列」即可标为已读。查询接口不会清除提醒。

若需在终端持续查看进度，用返回的 `transferId` 替换下方示例值。

```sh
node scripts/transfer.mjs watch 00000000-0000-0000-0000-000000000000
```

`watch` 只读取本机回执，按 Ctrl+C 停止查看不会取消拷贝。其他程序可以轮询 `GET /api/transfers/{transferId}`。当前 AutoDL 进度窗口的回执示例如下。

```json
{
  "status": "copying",
  "progressSource": "dialog",
  "tracking": true,
  "copiedSize": "13.77GB",
  "speed": "101.09MB/s",
  "progress": null
}
```

`copiedSize` 和 `speed` 保留平台原始单位，`copiedBytes` 和 `speedBytesPerSecond` 换算成字节及字节每秒。GB 按 10⁹ 字节换算，GiB 按 2³⁰ 字节换算。自动模式只采用核对过的表单或进度窗口内的明确总量，如“已拷贝量 / 总量”。磁盘容量、已用空间及会回退的进度条宽度均不参与计算。

`totalSizeMode` 表示总量来源模式。`totalSizeBytes` 是实际用于估算的总量，`autoTotalSizeBytes` 保留平台提供的值。实时跟踪时，已知总量和已拷贝量即可计算 `estimatedProgress`，有有效速度时再按平滑速度估算 `etaSeconds`。缺少依据的字段为 `null`，估算最高显示 99.9%。`progress` 单独保留平台明确报告的百分比，即使达到 100% 也要等平台明确报告完成。

当 `tracking` 为 `true` 时，保持 GPU-Lounge 和专用浏览器打开。显示“拷贝完成”后，状态变为 `completed`，服务停止追踪并清空速度。最后一次读数可能小于实际总量。若窗口丢失、会话中断或本机服务重启，未确认结果会转为 `needs_verification`，保留最后读到的进度，不能据此自动重发。已关闭的历史窗口无法补读。

`submitted` 表示平台已受理，`copying` 表示平台显示正在拷贝，`completed` 表示本次提交的进度窗口明确报告完成，或与平台任务号、源、目标、路径和数据盘一致的唯一记录显示完成。`failed` 表示明确失败，`needs_verification` 表示结果不明，`verified` 仅表示外部程序已登记核验。`submittedAt` 为本机准备点击时的 Unix 毫秒时间戳。`targetRoot` 保留已核验的数据盘根目录 `/root/autodl-tmp/`。`actualDestination` 在有明确的实际目录证据前为 `null`，不能由表单中的父目录推算。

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

2026-12-27 使用两台同地区、已关机的实例做真实预检。原版在填入嵌套源路径后报告“目标数据盘落点不明确”。修复后，顶层目录、`outputs/<实验目录>` 和 `outputs/archive/<实验目录>` 均返回 `canSubmit: true`。只填写了表单，未点击“确定”或“开始”。这次验证不涉及源文件存在性、最终落点或云端传输。二次确认和进度页的路径检查由离线页面测试覆盖。

2026-12-19 在登录后的 AutoDL 控制台进行了一次真实拷贝。新版 API 与命令行用模拟页面重放同一流程，未重复发起云端任务。

| 范围 | 结果 |
| --- | --- |
| 本机路由和命令行 | 使用进程内 HTTP 请求及模拟账户，通过授权、预检、提交、查询、外部回填、账户切换和写盘失败测试。未实际监听端口。 |
| 防重和互斥 | 同号并发仅一次模拟提交。模拟提交后断线及进程重启仍可查回执。跨区、同实例、状态不明、路径不合法、会话失效、额度耗尽和冲突均被阻止。 |
| 模拟页面 | 在 jsdom 中运行 [模拟控制台验收脚本](../scripts/instance-actions-smoke.mjs) 的两组交互。默认系统盘时只切换至数据盘，未点击系统盘或克隆操作。篡改源、目标、路径及标签后未提交。测试了普通选择框、下拉框、回执、进度、缺失证据，以及无卡开机菜单和确认弹窗的实例校验。Chrome 在本地沙箱启动失败。 |
| 复测 | 安装依赖后运行 `npm test`，有 Chromium 的环境另运行 `npm run test:instance-actions`。界面脚本使用隔离的离线浏览器上下文与合成页面。 |
| 真实验收 | 同地区、源机关机、目标机无卡运行。点击“开始”后窗口显示“极速拷贝中”，已拷贝量从 9.97 GB 增至 13.77 GB，速度从 95.78 MB/s 变为 101.09 MB/s，条宽从 99% 降至 94%。最后窗口明确显示“拷贝完成”。 |
| 数据校验 | 测试目录落在目标数据盘根目录下。两端文件的相对路径及内容 SHA-256、目录和符号链接清单均一致。校验后只删除了本次测试副本。 |
