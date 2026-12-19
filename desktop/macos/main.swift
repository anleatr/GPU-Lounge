import AppKit
import WebKit
import UserNotifications

private let title = "GPU 候机室"

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                     WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private var statusItem: NSStatusItem!
    private let menuDot = TaskStatusDot(frame: .zero)
    private var child: Process?
    private var input: FileHandle?
    private var origin: URL?
    private var runtimeDir: URL?
    private var quitting = false
    private var eventsDrained = false
    private var reportedError = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        configureMenus()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "gpuLounge")
        let bridge = """
        const desktopCall = name => window.webkit.messageHandlers.gpuLounge.postMessage(name);
        window.desktopStorage = { changeDirectory: () => desktopCall('storage') };
        window.desktopTasks = { opened: () => desktopCall('tasks-opened') };
        window.desktopUpdates = {
            send: action => desktopCall('update:' + action),
            onState: listener => window.addEventListener('gpu-update', event => listener(event.detail))
        };
        window.macDesktop = {
            requestNotifications: () => desktopCall('notifications'),
            setAppearance: scheme => desktopCall('appearance:' + scheme)
        };
        """
        config.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = title
        window.delegate = self
        window.contentView = web
        window.minSize = NSSize(width: 800, height: 600)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("GPULoungeMainWindow")
        UNUserNotificationCenter.current().delegate = self
        showWindow()
        launchService()
    }

    private func configureMenus() {
        let main = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "检查更新…", action: #selector(checkUpdates), keyEquivalent: "").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏" + title, action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出" + title, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q").target = NSApp
        main.addItem(withTitle: appMenu.title, action: nil, keyEquivalent: "").submenu = appMenu
        let edit = NSMenu(title: "编辑")
        for (label, action, key) in [("撤销","undo:","z"), ("剪切","cut:","x"), ("复制","copy:","c"),
                                     ("粘贴","paste:","v"), ("全选","selectAll:","a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        main.addItem(withTitle: edit.title, action: nil, keyEquivalent: "").submenu = edit
        let windows = NSMenu(title: "窗口")
        windows.addItem(withTitle: "显示监测台", action: #selector(showWindow), keyEquivalent: "0").target = self
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        main.addItem(withTitle: windows.title, action: nil, keyEquivalent: "").submenu = windows
        NSApp.mainMenu = main
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            button.image = NSImage(systemSymbolName: "cpu", accessibilityDescription: title)
            button.toolTip = title
            menuDot.translatesAutoresizingMaskIntoConstraints = false
            button.addSubview(menuDot)
            NSLayoutConstraint.activate([
                menuDot.widthAnchor.constraint(equalToConstant: 10),
                menuDot.heightAnchor.constraint(equalTo: menuDot.widthAnchor),
                menuDot.trailingAnchor.constraint(equalTo: button.trailingAnchor, constant: -1),
                menuDot.bottomAnchor.constraint(equalTo: button.bottomAnchor, constant: -2)
            ])
        }
        let tray = NSMenu()
        tray.addItem(withTitle: "打开监测台", action: #selector(showWindow), keyEquivalent: "").target = self
        tray.addItem(withTitle: "检查更新…", action: #selector(checkUpdates), keyEquivalent: "").target = self
        tray.addItem(.separator())
        tray.addItem(withTitle: "退出" + title, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "").target = NSApp
        statusItem.menu = tray
    }

    private func deliverUpdate(_ state: [String: Any]) {
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('gpu-update', { detail: state }))",
            arguments: ["state": state], in: nil, in: .page, completionHandler: nil)
    }

    @objc private func checkUpdates() {
        showWindow()
        deliverUpdate(["open": true])
    }

    @objc private func showWindow() {
        window?.deminiaturize(nil)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        acknowledgeCompletions()
    }

    private func acknowledgeCompletions() {
        guard !quitting, NSApp.isActive, let window, window.isKeyWindow, window.isVisible,
              !window.isMiniaturized, !web.isLoading, isLocal(web.url) else { return }
        send(["type": "completions-read"])
    }

    func windowDidBecomeKey(_ notification: Notification) { acknowledgeCompletions() }
    func applicationDidBecomeActive(_ notification: Notification) { acknowledgeCompletions() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { acknowledgeCompletions() }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showWindow()
        return true
    }

    private func launchService() {
        guard let resources = Bundle.main.resourceURL, let executable = Bundle.main.executableURL else { return }
        let data = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("GPU-Lounge", isDirectory: true)
        let proc = Process(), commands = Pipe(), events = Pipe()
        proc.executableURL = resources.deletingLastPathComponent().appendingPathComponent("Helpers/node")
        proc.currentDirectoryURL = resources
        proc.arguments = [resources.appendingPathComponent("app/desktop/macos/service.mjs").path, data.path, executable.path]
        proc.standardInput = commands
        proc.standardOutput = events
        observeServiceExit(proc) { [weak self] finished in self?.finishService(finished) }
        do { try proc.run() } catch {
            showError("无法启动本地服务。\n" + error.localizedDescription)
            NSApp.terminate(nil)
            return
        }
        child = proc
        input = commands.fileHandleForWriting
        reportedError = false
        eventsDrained = false
        Task {
            do {
                for try await line in events.fileHandleForReading.bytes.lines {
                    guard child === proc else { return }
                    guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
                    handle(message)
                }
            } catch { if !quitting { showError(error.localizedDescription) } }
            guard child === proc else { return }
            eventsDrained = true
            finishService(proc)
        }
    }

    private func finishService(_ proc: Process) {
        guard child === proc, !proc.isRunning, quitting || eventsDrained else { return }
        child = nil
        input = nil
        origin = nil
        runtimeDir = nil
        updateTaskLight(nil)
        if quitting { NSApp.reply(toApplicationShouldTerminate: true) }
        else if proc.terminationStatus == 75 { launchService() }
        else {
            if proc.terminationStatus != 0 && !reportedError { showError("本地服务意外退出，请重新打开应用。") }
            NSApp.terminate(nil)
        }
    }

    private func handle(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "ready":
            guard let port = message["port"] as? Int, (1...65535).contains(port),
                  let url = URL(string: "http://127.0.0.1:\(port)/"),
                  let path = message["runtimeDir"] as? String else { return }
            origin = url
            runtimeDir = URL(fileURLWithPath: path)
            web.load(URLRequest(url: url))
        case "status":
            updateTaskLight((message["state"] as? String).flatMap(TaskLight.init(rawValue:)))
        case "update":
            if let state = message["state"] as? [String: Any] { deliverUpdate(state) }
        case "notification":
            guard let id = message["id"] as? String, let name = message["title"] as? String,
                  let text = message["message"] as? String else { return }
            let note = UNMutableNotificationContent()
            note.title = name
            note.body = text
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: note, trigger: nil)) { _ in }
        case "error":
            reportedError = true
            showError(message["message"] as? String ?? "本地服务出错。")
        default: break
        }
    }

    private func updateTaskLight(_ light: TaskLight?) {
        menuDot.light = light
        menuDot.isHidden = light == nil
        let description = light.map { title + " · " + $0.label } ?? title
        statusItem.button?.toolTip = description
        statusItem.button?.setAccessibilityLabel(description)

        let tile = NSApp.dockTile
        if let light {
            let size = tile.size
            let icon = NSImageView(frame: NSRect(origin: .zero, size: size))
            icon.autoresizingMask = [.width, .height]
            icon.image = NSApp.applicationIconImage
            icon.imageScaling = .scaleProportionallyUpOrDown
            let diameter = min(size.width, size.height) * 0.32
            let dot = TaskStatusDot(frame: NSRect(x: size.width * 0.94 - diameter, y: size.height * 0.06,
                                                  width: diameter, height: diameter))
            dot.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin, .width, .height]
            dot.light = light
            icon.addSubview(dot)
            tile.contentView = icon
        } else {
            tile.contentView = nil
        }
        tile.badgeLabel = light?.label
        tile.display()
    }

    private func send(_ command: [String: String]) {
        guard let input else { return }
        do {
            var data = try JSONEncoder().encode(command)
            data.append(10)
            try input.write(contentsOf: data)
        } catch { if !quitting { showError("无法联系本地服务。") } }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let child, child.isRunning else { return .terminateNow }
        if !quitting {
            quitting = true
            send(["type":"stop"])
            try? input?.close()
            input = nil
        }
        return .terminateLater
    }

    private func showError(_ text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.runModal()
    }

    private func chooseDirectory() {
        guard let runtimeDir else { return }
        let panel = NSOpenPanel()
        panel.title = "选择新的数据存储目录"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.directoryURL = runtimeDir
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        let alert = NSAlert()
        alert.messageText = "迁移数据并重启监测台？"
        alert.informativeText = "当前目录：\(runtimeDir.path)\n目标目录：\(destination.path)\n\n迁移期间会暂停监测，原目录会保留。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "迁移并重启")
        if alert.runModal() == .alertSecondButtonReturn { send(["type":"migrate", "directory":destination.path]) }
    }

    private func isLocal(_ url: URL?) -> Bool {
        guard let url, let origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(isLocal(action.request.url) && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, isLocal(message.frameInfo.request.url), !quitting else {
            replyHandler(nil, "监测台尚未连接"); return
        }
        if let name = message.body as? String, name.hasPrefix("update:") {
            send(["type": "update", "action": String(name.dropFirst(7))])
            replyHandler(true, nil)
            return
        }
        switch message.body as? String {
        case "appearance:light", "appearance:dark":
            let dark = message.body as? String == "appearance:dark"
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            replyHandler(true, nil)
        case "tasks-opened":
            acknowledgeCompletions()
            replyHandler(true, nil)
        case "storage":
            chooseDirectory()
            replyHandler(true, nil)
        case "notifications":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
                DispatchQueue.main.async { replyHandler(granted ? "granted" : "denied", nil) }
            }
        default: replyHandler(nil, "未知操作")
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard isLocal(frame.request.url) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "确认")
        completionHandler(alert.runModal() == .alertSecondButtonReturn)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list])
    }
}

if CommandLine.arguments.count == 2, ["--seal", "--unseal"].contains(CommandLine.arguments[1]) {
    do { try transformCredential(seal: CommandLine.arguments[1] == "--seal"); exit(0) } catch { exit(1) }
}

signal(SIGPIPE, SIG_IGN)
MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = Desktop()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
