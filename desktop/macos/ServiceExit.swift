import AppKit

func observeServiceExit(_ process: Process, perform onExit: @escaping @MainActor (Process) -> Void) {
    process.terminationHandler = { finished in
        // AppKit switches to a modal run loop after the delegate returns .terminateLater.
        RunLoop.main.perform(inModes: [.default, .modalPanel, .eventTracking]) {
            MainActor.assumeIsolated { onExit(finished) }
        }
    }
}
