import AppKit

// xcrun swiftc desktop/macos/ServiceExit.swift tests/macos-quit/main.swift -o /tmp/gpu-lounge-quit-test
@MainActor
func checkQuit(in mode: RunLoop.Mode) throws {
    let child = Process()
    let commands = Pipe(), events = Pipe()
    child.executableURL = URL(fileURLWithPath: "/bin/sh")
    child.arguments = ["-c", "read -r command && test \"$command\" = quit"]
    child.standardInput = commands
    child.standardOutput = events
    // Hold stdout open so a successful quit has to come from the process exit notification.
    let writer = dup(events.fileHandleForWriting.fileDescriptor)
    precondition(writer >= 0)
    defer { close(writer) }
    var status: Int32?
    observeServiceExit(child) { finished in status = finished.terminationStatus }
    try child.run()
    try commands.fileHandleForWriting.write(contentsOf: Data("quit\n".utf8))
    try commands.fileHandleForWriting.close()

    let timer = Timer(timeInterval: 0.02, repeats: true) { _ in }
    RunLoop.main.add(timer, forMode: mode)
    defer { timer.invalidate() }
    let deadline = Date().addingTimeInterval(3)
    while status == nil && Date() < deadline {
        _ = RunLoop.main.run(mode: mode, before: Date().addingTimeInterval(0.1))
    }
    precondition(status == 0, "Exit notification missing in " + mode.rawValue)
    print("PASS " + mode.rawValue)
}

try MainActor.assumeIsolated {
    try checkQuit(in: .default)
    try checkQuit(in: .modalPanel)
}
