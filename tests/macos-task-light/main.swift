import AppKit

// xcrun swiftc desktop/macos/TaskStatusDot.swift tests/macos-task-light/main.swift -o /tmp/gpu-lounge-light-test
@MainActor
func verifyLights(at size: Int) {
    let dot = TaskStatusDot(frame: NSRect(x: 0, y: 0, width: size, height: size))
    let states: [(String?, [UInt8])] = [
        ("searching", [34, 197, 94, 255]), ("allocated", [59, 130, 246, 255]),
        ("copying", [34, 197, 94, 255]), ("copied", [59, 130, 246, 255]),
        ("attention", [250, 204, 21, 255]), (nil, [0, 0, 0, 0])
    ]
    let colors = CGColorSpace(name: CGColorSpace.sRGB)!
    for (state, expected) in states {
        let bitmap = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8,
                               bytesPerRow: size * 4, space: colors,
                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        dot.light = state.flatMap(TaskLight.init(rawValue:))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: bitmap, flipped: false)
        dot.draw(dot.bounds)
        NSGraphicsContext.restoreGraphicsState()
        let pixels = bitmap.data!.assumingMemoryBound(to: UInt8.self)
        let center = ((size / 2) * size + size / 2) * 4
        precondition((0..<4).map { pixels[center + $0] } == expected)
        precondition(pixels[3] == 0)
        precondition(dot.hitTest(.zero) == nil)
    }
}

MainActor.assumeIsolated {
    verifyLights(at: 10)
    verifyLights(at: 41)
    print("PASS menu and Dock dot colors, transparent corners, idle state and click-through")
}
