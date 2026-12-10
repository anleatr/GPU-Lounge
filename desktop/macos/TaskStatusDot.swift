import AppKit

enum TaskLight: String {
    case searching, allocated, attention

    var label: String {
        switch self {
        case .searching: return "搜索中"
        case .allocated: return "已占到 GPU"
        case .attention: return "待确认"
        }
    }

    private var rgb: (CGFloat, CGFloat, CGFloat) {
        switch self {
        case .searching: return (34, 197, 94)
        case .allocated: return (59, 130, 246)
        case .attention: return (250, 204, 21)
        }
    }

    func draw(in bounds: CGRect, using context: CGContext) {
        let (red, green, blue) = rgb
        let rim = bounds.width * 0.11
        context.saveGState()
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fillEllipse(in: bounds)
        context.setFillColor(CGColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1))
        context.fillEllipse(in: bounds.insetBy(dx: rim, dy: rim))
        context.restoreGState()
    }
}

final class TaskStatusDot: NSView {
    var light: TaskLight? {
        didSet { needsDisplay = true }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        light?.draw(in: bounds, using: context)
    }

    // Let clicks on the colored part of the menu bar icon open the same menu.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
