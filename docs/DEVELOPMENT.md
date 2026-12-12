# 开发与维护

## 安装和运行

在项目根目录运行 `npm ci`，按锁文件安装全部开发依赖。使用 `npm run desktop:dev` 启动 Electron，使用 `npm start` 启动网页服务。Windows x64 使用 Electron，macOS 14+ Apple 芯片版使用 Swift 和 WebKit。建议使用 Node.js 24。

若已安装桌面版正在使用同一运行目录，先从托盘正常退出。开发或测试不要同时打开两份程序操控同一个 AutoDL 会话。

## 验证命令

| 命令 | 范围 |
| --- | --- |
| `npm run check` | 服务、界面、脚本、测试和桌面入口的语法 |
| `npm test` | 单元、接口、提交保护、历史凭据兼容与任务状态 |
| `npm run test:tasks-ui` | 创建任务、冲突处理、队列和日志 |
| `npm run test:queue-ui` | 余额 10 分钟刷新、队列滚动和切页回顶 |
| `npm run test:login-ui` | 会话状态与登录交互 |
| `npm run test:models-ui` | 型号同步和新建/克隆表单 |
| `npm run test:account-ui` | 实例选择、余额与账户操作 |
| `npm run test:images-ui` | 官方镜像选择和克隆切换 |
| `npm run test:submit-ui` | 隔离页面上的提交边界 |

这些检查使用合成数据。UI 测试优先使用已下载的 Playwright Chromium，也支持 Windows Chrome/Edge，或通过 `AI_TEST_BROWSER` 指定浏览器路径。测试截图写入独立测试临时目录，跟随测试清理。

修改业务代码后运行 `check` 与单元测试，再运行相关 UI 回归。涉及任务提交、人工完成或删除时，应覆盖失败回滚、重复请求、运行中互斥和原提交记录保留。

## 运行配置

| 环境变量 | 作用 |
| --- | --- |
| `AUTODL_RUNTIME_DIR` | 设置初始运行目录。切换运行方式前先退出正在使用该目录的应用 |
| `PORT` | 网页模式端口，默认为 8787。桌面应用分配可用的本机端口 |
| `AUTODL_BROWSER_CHANNEL` | 指定 Playwright 浏览器通道，例如 `msedge` 或 `chrome` |
| `AI_TEST_BROWSER` | 为界面测试指定浏览器可执行文件的绝对路径 |
| `PLAYWRIGHT_BROWSERS_PATH` | 指定 Playwright 的浏览器缓存位置 |

## 打包

### macOS arm64

安装 Xcode 命令行工具和 arm64 版 Node.js。运行 `npm run desktop:mac`，在 `desktop/out/mac-arm64/` 获取 DMG 和 ZIP。可通过 `NODE_BINARY` 指定 Node 可执行文件，`NODE_LICENSE` 指向同一发行版的 LICENSE 文件。脚本会将 Node、对应许可和 Playwright 放入应用，并清理临时 App。

要重新封装已有应用，可运行 `bash desktop/macos/package-dmg.sh /Applications/GPU-Lounge.app desktop/out/mac-arm64`。此步骤沿用原签名和版本。当前构建使用临时签名，未做 Apple 公证。

### Windows x64

`npm run desktop:pack` 生成直接运行目录，`npm run desktop:dist` 生成安装包。开发依赖中的 Electron 提供构建运行环境，打包配置位于 `desktop/builder.json`。所有构建输出在 `desktop/out/`，已被 Git 忽略。

可用 `npm run test:desktop` 对打包后的直接运行版做隔离启动检查。测试使用独立用户目录，结束后关闭应用。

发布前在 Windows 上验证安装、启动、托盘退出和升级。源码提交不包含构建产物。发布安装包时使用 GitHub Releases，发布版本应更新 `package.json` 与锁文件中的版本号，并记录变更。

## 发布与更新

Windows 主进程和 macOS 本地服务共用 `desktop/updates.mjs`，界面通过桌面桥接发送固定操作。运行 `node --test tests/updates.test.mjs` 可用合成发布数据检查两个平台的安装包选择、限流回退、校验、取消、缓存恢复和任务互斥。Windows 的 `npm run test:desktop` 也检查打包后的版本通知和状态切换。

正式发布时同步修改 `package.json`、锁文件、README 和更新日志，新增 `docs/releases/vX.Y.Z.md`。在 main 上用提交信息 `Release GPU Lounge vX.Y.Z` 触发发布，或在该分支手动运行 Release 工作流。使用新的三段式版本号。保留现有的 macOS arm64、Windows x64 文件名格式和 `SHA256SUMS.txt`，确保现有客户端可识别更新。

## 版本控制边界

提交源码、锁文件、静态图标、必要文档和测试。不要提交 `node_modules/`、`desktop/out/`、运行目录、浏览器资料、Token、日志、下载缓存、测试临时图片及本机生成的安装文件。

历史 `TEST_REPORT.md`、`eval/` 和历史截图保留原有记录，其界面和测试数量不代表当前版本。用户入口以 README 和使用指南为准。

## 结构与职责

- 桌面进程管理窗口、托盘和本地服务生命周期。
- `src/server.mjs` 负责本地接口、访问校验和浏览器互斥。
- `src/engine.mjs` 调度监测、提交和核验。
- `src/store.mjs` 持久化任务、日志、人工完成和删除记录。
- `src/adapters/` 通过浏览器页面操作 AutoDL。
- `public/` 提供桌面与网页共用界面。

历史数据中的 AI 凭据读取只用于旧状态文件兼容。当前应用已移除 AI 页面、接口与模型请求模块。
