# GPU Lounge 本机 API

监控和克隆可以从界面或 API 发起。已有实例之间的数据盘拷贝、指定实例无卡开机只通过 API 发起。实例名称、SSH 端口和 GPU 型号都可能重复，请始终用完整实例 ID 选择已有实例。

| 想做的事 | 本机接口 | 如何指定目标 |
| --- | --- | --- |
| 同步实例 | `POST /api/autodl/instances` | 发送 `{}`。在 `instances` 中读取 `id`、`name`、`region`、`status` 和 `cloneable` |
| 监控、克隆新实例 | `POST /api/tasks` | `sourceId` 指定源，`regions`、`gpuModel`、`gpuCount` 指定新实例配置 |
| 查克隆任务 | `GET /api/tasks/{id}` | 使用上一步返回的 `task.id` |
| 两台已有实例之间拷贝 | `POST /api/transfers/preflight` 和 `POST /api/transfers` | `sourceInstanceId`、`targetInstanceId` 和 `sourcePath` |
| 无卡开机预检 | `POST /api/autodl/start-without-gpu/preflight` | `instanceId` 和 `requestId` |
| 仅无卡开机 | `POST /api/autodl/start-without-gpu` | 同上，并设置 `paidConsent` 为布尔值 `true` |
| 查无卡开机回执 | `GET /api/autodl/start-without-gpu?requestId=...` | 使用原请求号，需在原账户下查询 |

## 连接

启动包含这些接口的 GPU Lounge，在专用浏览器中核验登录。离线 HTML 预览不提供本机服务。用 Node.js 22.12 以上版本，在仓库根目录运行[示例客户端](../scripts/transfer.mjs)。这个脚本只依赖 Node.js 内置模块。第一次可以先执行只读查询。

```sh
node scripts/transfer.mjs instances
```

桌面版自动发现回环端口。源码模式可先设置 `export AUTODL_RUNTIME_DIR="$PWD/.runtime"`，或直接设置 `GPU_LOUNGE_URL` 为启动日志里的 `http://127.0.0.1:端口`。其他语言的调用方先从运行目录的 `local-api.json` 读取 `origin`，然后 `GET /` 获取 HTML 中 `meta[name="local-token"]` 的 `content`。每个 API 请求都附上 `X-Local-Token`，POST 另带 `Content-Type: application/json`。不要记录令牌、登录信息或首页内容。服务重启后重新发现地址、获取令牌。

## 从模板克隆到新的 GPU 配置

把以下内容保存为 `clone.json`，将 `sourceId` 换成已关机、可克隆的实例 ID，`regions` 填该实例所在的一个地区。下例仅监控符合条件的 GPU，不会下单。

```json
{
  "mode": "clone",
  "action": "observe",
  "sourceId": "image001-33333333",
  "regions": ["北京B区"],
  "gpuModel": "RTX 4090",
  "gpuCount": 1,
  "pricePolicy": "official",
  "copyDataDisk": false
}
```

```sh
node scripts/transfer.mjs clone clone.json
node scripts/transfer.mjs task 00000000-0000-0000-0000-000000000000
```

第二条命令的占位值换成 `task.id`。真正自动克隆会按平台报价计费，需把 `action` 改为 `execute` 且显式添加 `"paidConsent": true`。`copyDataDisk` 决定是否同时复制源数据盘。新实例 ID 由平台分配，创建确认后读取 `task.operation.receipt.instanceId`。任务完成只表示新实例已创建，不能据此判定数据盘已经复制完毕。创建任务超时时先查 `GET /api/state` 的 `tasks`，不要直接重建。

## 从实验机拷贝到已有存储机

两个 ID 都已知时，使用[数据盘拷贝接口](TRANSFERS.md)。支持在同地区的两台实例间拷贝一个文件或目录。AutoDL 要求源实例已关机。可以让关机的存储机接收，等需要校验文件时再单独请求无卡开机。拷贝不会自动触发开机。

```json
{
  "sourceInstanceId": "gpu00001-11111111",
  "targetInstanceId": "store001-22222222",
  "sourcePath": "outputs/run-001",
  "disk": "data",
  "requestId": "archive-run-001"
}
```

将内容保存为 `copy.json` 后运行 `node scripts/transfer.mjs preflight copy.json`。检查预检结果、源文件清单和目标容量。请先确认目标没有同名文件，AutoDL 会覆盖同名文件。预检不会点击“确定”或“开始”。仅在确定要消耗平台拷贝次数时使用 `node scripts/transfer.mjs submit copy.json`。提交后用 `node scripts/transfer.mjs watch <transferId>` 查看进度变化，断线后用 `node scripts/transfer.mjs find archive-run-001` 核对原任务。

如果在源机关机前已统计这次要拷贝的文件或目录大小，可在预检和提交时传入可选的 `totalSizeBytes`（正整数字节数）。省略后，GPU-Lounge 会尝试读取拷贝表单和进度窗口里的总量，读取不到仍可正常拷贝。提交后可以在「任务队列 → 详情」调整总量。

自动化程序可轮询 `GET /api/transfers/{transferId}`。`tracking: true` 时，服务每 2 秒读取一次原进度窗口。`copiedSize` 和 `speed` 保留平台单位。`progress` 仅表示平台明确报告的百分比。`estimatedProgress` 和 `etaSeconds` 表示本机估算的百分比和剩余秒数，缺少依据时为 `null`。用 `status` 判断完成状态，详见[进度与外部校验](TRANSFERS.md#进度与外部校验)。

## 指定一个实例无卡开机

将以下内容保存为 `boot.json`。仅运行预检时无需授权计费。

```json
{
  "instanceId": "store001-22222222",
  "requestId": "boot-run-001"
}
```

```sh
node scripts/transfer.mjs cardless-check boot.json
```

预检只核对当前账户、目标实例状态和可用的无卡菜单。已在无卡模式运行时无需重复开机。已在普通 GPU 模式运行、检测到其他无卡实例或无法明确识别目标时会停止。不会先关闭其他实例，也不会退回普通 GPU 开机。

**无卡开机也会产生费用。** 只有明确授权这次启动时，才在 `boot.json` 中加入 `"paidConsent": true` 并执行第一条命令。后两条分别查询上次回执和当前实例状态。

```sh
node scripts/transfer.mjs cardless-start boot.json
node scripts/transfer.mjs cardless-receipt boot-run-001
node scripts/transfer.mjs instances
```

| 回执 `status` | 含义 |
| --- | --- |
| `already_running` | 提交前已无卡运行，未点击开机 |
| `submitted` | 观察到受理提示或启动中，尚未证明可连接 |
| `running_without_gpu` | 已观察到无卡运行状态 |
| `failed` | 最后核对未通过，未点击无卡开机 |
| `needs_verification` | 断线、回执不明或额外确认。请核对实例列表和控制台 |

每次独立开机使用唯一的 `requestId`。相同实例和请求号重复提交会返回本机回执，同一请求号指向其他实例返回 HTTP 409。回执描述提交当时的结果，不会随实例后续关机而改变。检测到 `BUSY` 表示浏览器正在执行其他操作。遇到网络异常先查询原请求号，再同步实例，不自动补发。

无卡开机预检只检查菜单，不能保证后续确认弹窗可用。提交时，如果弹窗显示实例 ID，必须与请求的完整 ID 一致。如果弹窗省略 ID，程序会重新核对原账户、实例行、关机状态和菜单绑定，并严格匹配已核验的无卡配置和费用（0.5 核 CPU、2 GB 内存、无 GPU、每小时 ¥0.10、最低消费 ¥0.01）。只要弹窗不符或出现额外确认，程序就会停止。收到 `needs_verification` 后请先核对原回执和平台状态，不要自动换请求号重发。

已在真实控制台核对无卡弹窗，并完成一次网页端数据盘拷贝。新版进度接口使用模拟页面验证。平台说明见 [AutoDL 无卡模式说明](https://www.autodl.com/docs/save_money/) 和 [迁移说明](https://www.autodl.com/docs/migrate_instance/)。
