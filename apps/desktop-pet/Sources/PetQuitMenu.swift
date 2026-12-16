import AppKit

extension NSMenu {
    @MainActor
    func addPetQuitItem(title: String) {
        let item = NSMenuItem(title: title, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        item.target = NSApp
        addItem(item)
    }
}
