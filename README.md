<div align="center">
  <img src="public/icon.png" width="88" height="88" alt="GPU Lounge">
  <h1>GPU Lounge · GPU 候机室</h1>
  <p>在本机监测 AutoDL 空闲 GPU，预约新建或克隆实例，按天回看算力开销。</p>
  <p>
    <a href="https://github.com/anleatr/GPU-Lounge/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/anleatr/GPU-Lounge?color=117865&amp;label=release"></a>
    <a href="https://github.com/anleatr/GPU-Lounge/actions/workflows/checks.yml"><img alt="构建检查" src="https://github.com/anleatr/GPU-Lounge/actions/workflows/checks.yml/badge.svg?branch=main"></a>
    <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-117865"></a>
  </p>
  <p>
    <a href="https://github.com/anleatr/GPU-Lounge/releases/latest"><b>下载桌面版</b></a> ·
    <a href="docs/USER_GUIDE.md">使用指南</a> ·
    <a href="CHANGELOG.md">更新日志</a> ·
    <a href="https://github.com/anleatr/GPU-Lounge/issues">反馈问题</a>
  </p>
</div>

## 下载与安装

桌面版内置运行环境，无需安装 Node.js，也不要求本机有独立显卡。准备好自己的 [AutoDL](https://www.autodl.com/) 账号和下表中的浏览器即可。

| 系统 | v1.1.1 安装包 | 安装方式 |
| --- | --- | --- |
| macOS 14+ · Apple 芯片 | [下载 DMG · arm64](https://github.com/anleatr/GPU-Lounge/releases/download/v1.1.1/GPU-Lounge-1.1.1-macOS-arm64.dmg) | 将 GPU-Lounge 拖入「应用程序」，推出磁盘映像后启动。需安装 Chrome 或 Edge。 |
| Windows 10 / 11 · x64 | [下载 EXE · x64](https://github.com/anleatr/GPU-Lounge/releases/download/v1.1.1/GPU-Lounge-1.1.1-Windows-x64-Setup.exe) | 运行安装程序，按向导选择目录，从「GPU候机室」快捷方式启动。需安装 Edge。 |

此版本的 macOS 应用采用临时签名，未经 Apple 公证。Windows 安装包未使用发布者证书签名。系统可能显示安全提示，请从 [GitHub Releases](https://github.com/anleatr/GPU-Lounge/releases) 下载并核对 SHA-256。

### 版本更新

**使用 1.0.0 的用户可以直接手动安装最新版。** 从 1.0.1 起，桌面版默认在启动约 15 秒后检查 GitHub 正式版，运行期间每 12 小时检查一次。出现右下角提醒时，点击「查看更新」即可下载适合本机的安装包。在「设置 → 检查更新」可手动检查、关闭自动检查或查看版本说明。

下载和安装分别需要确认。安装前请暂停监测与预约任务，等待当前操作和提交核对结束。点击「退出并打开安装包」后，按系统提示完成替换或安装。详见[使用指南](docs/USER_GUIDE.md#软件更新)。

## 第一次监测

1. 在「用户配置」中打开登录窗口，手动登录 AutoDL。macOS 桌面版进入实例列表后，在专用窗口按 ⌘Q 退出浏览器，应用会自动核验。Windows 版回到应用点击「检查登录」。
2. 进入「资源监测」，选择新建实例或迁移克隆。同步 GPU 型号后，指定地区、型号、卡数和镜像。克隆时选择同地区已关机的源实例。
3. 初次使用建议把「发现空卡后」改为 **只通知，停在提交之前**。选择「立即监测」后点击「创建任务」，或选择「定时监测」，确认日期和时间后点击「创建定时任务」。
4. 在「任务队列」查看扫描结果和日志。关闭主窗口后仍会在后台监测，请保持电脑联网且唤醒。彻底退出可使用菜单栏或系统托盘。

> [!WARNING]
> **自动创建并开机会产生真实费用。** 启用前请核对报价、预算和费用授权。遇到提交结果不明确的情况，请先在 AutoDL 控制台核对实例，避免重复租用。删除本地任务或退出应用不会关闭云端实例。

## 日常使用

| 页面 | 常用操作 |
| --- | --- |
| 用户配置 | 查看余额与代金券，复制运行中实例的 SSH 登录指令。登录后每 10 分钟自动刷新实例状态，也可手动同步。 |
| Cost | 从「用户配置」同步按日账单。切换年份查看总花费和消费天数，悬停日期查看当天金额。 |
| 资源监测 | 按地区和型号筛选空卡，设置预算与检查间隔。可用快捷时段、双列滚轮或键盘预约监测。迁移克隆可选择复制数据盘。 |
| 任务队列 | 默认显示最近 5 个任务，可展开历史记录。跨实例拷贝显示已拷贝量和速度，已知总量时估算进度与剩余时间。删除本地拷贝记录后可在 10 秒内撤销。 |
| 设置 | 选择六种外观主题，配置桌面提醒、AutoDL 微信、HTTPS Webhook 或迁移本地数据。 |

<details>
<summary><b>余额和 Cost 的数据从哪里来？</b></summary>

余额使用自己的 AutoDL 开发者 Token，配置后通常每 10 分钟更新一次。Cost 每天北京时间 00:05 通过已登录的专用浏览器同步 AutoDL「按日」账单的全部分页。错过时会在本地服务运行且会话可用后补同步，也可以随时点击「同步账单」。统计采用「消费」行的交易金额，不计充值和退款。可回溯时间取决于平台返回的记录。浅灰色表示当天无消费，留白表示没有账单覆盖。

</details>

<details>
<summary><b>macOS 状态灯表示什么？</b></summary>

自动执行任务开始后，Dock 和菜单栏图标会显示状态。绿色表示正在搜索 GPU 或追踪数据拷贝，蓝色表示已获得 GPU 或拷贝完成，黄色表示 GPU 任务需要人工核对。任务自动完成后蓝点会一直保留，直到你将主窗口切回前台或点击「任务队列」。此时状态灯恢复显示其他任务的状态，没有待处理任务时熄灭。仅通知和等待预约开始的任务不亮灯。

</details>

<details>
<summary><b>数据存在哪里？如何迁移？</b></summary>

桌面版通过「设置 → 数据存储」选择空目录，复制资料并重启，原目录会保留。macOS 默认目录为 `~/Library/Application Support/GPU-Lounge/runtime`，Windows 使用应用用户数据目录下的 `runtime`，网页模式默认使用项目下的 `.runtime`。

任务、账单和专用浏览器会话保存在本机。选择记住凭据后，macOS 使用登录钥匙串，Windows 使用当前用户的系统加密服务。重新构建的 Mac 应用可能再次请求钥匙串授权。换电脑后请重新登录并配置凭据，勿公开运行目录、Token、Cookie 和 Webhook 地址。

</details>

## 从源码运行

使用 Node.js 22.12 或更新版本，建议 Node.js 24。安装依赖后可直接运行本地网页服务。

```sh
git clone https://github.com/anleatr/GPU-Lounge.git
cd GPU-Lounge
npm ci
npm start
```

打开终端显示的地址，默认是 [127.0.0.1:8787](http://127.0.0.1:8787)。按 Ctrl+C 或运行 `npm run stop` 停止。不要让网页服务和桌面应用同时使用同一运行目录。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:dev` | 启动 Electron 开发窗口 |
| `npm run desktop:mac` | 在 Apple 芯片 Mac 上构建原生桌面版，输出 DMG 和 ZIP |
| `npm run desktop:dist` | 在 Windows x64 上生成 NSIS 安装程序 |
| `npm run check`、`npm test` | 运行语法检查、单元和接口测试 |

构建结果位于 `desktop/out/`。macOS 构建需要 Xcode 命令行工具和 arm64 版 Node.js。更多环境变量、打包细节与界面测试见[开发指南](docs/DEVELOPMENT.md)。

## 本机 API

自动化程序可以通过[本机 API](docs/LOCAL_API.md) 查询实例、创建监控或克隆任务、拷贝两个既有实例间的数据盘文件，以及按完整实例 ID 无卡开机。后两项仅通过接口发起。使用 GPU-Lounge 提交的[跨实例拷贝](docs/TRANSFERS.md)可在「任务队列」查看进度。

## 参与项目

欢迎提交 [Issue](https://github.com/anleatr/GPU-Lounge/issues) 或 Pull Request。反馈问题时请附上系统、应用版本、复现步骤和脱敏后的错误信息。修改任务提交逻辑时，请使用合成数据覆盖失败和重复请求场景。

GPU Lounge 是独立的社区项目，与 AutoDL 官方无隶属关系。项目基于 [Stop-Manually-Refreshing-AutoDL-GPU](https://github.com/cc2025cheng/Stop-Manually-Refreshing-AutoDL-GPU) 演进，采用 [MIT 许可证](LICENSE)。详见[第三方组件说明](docs/THIRD_PARTY.md)。
