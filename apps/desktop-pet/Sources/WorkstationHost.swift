import Foundation

/// Resolve the owning package from its layout. A renamed or isolated build
/// must never redirect file drops or focus to another installed copy.
enum WorkstationHost {
    static let identifier = "com.ctyun.yunbao.workstation"
    static let companionIdentifier = "com.ctyun.yunbao.companion"

    static func container(of helper: URL) -> URL? {
        var folder = helper.standardizedFileURL.deletingLastPathComponent()
        if folder.lastPathComponent == "embedded-pet" {
            folder.deleteLastPathComponent()
            guard folder.lastPathComponent == "Resources" else { return nil }
        } else if folder.lastPathComponent != "Helpers" {
            return nil
        }
        folder.deleteLastPathComponent()
        guard folder.lastPathComponent == "Contents" else { return nil }
        folder.deleteLastPathComponent()
        return folder.pathExtension == "app" ? folder : nil
    }

    static var application: URL? {
        if let app = container(of: Bundle.main.bundleURL) {
            return Bundle(url: app)?.bundleIdentifier == identifier ? app : nil
        }
        // An embedded helper copied outside its host has no valid destination.
        guard Bundle.main.bundleIdentifier != companionIdentifier else { return nil }
        let home = FileManager.default.homeDirectoryForCurrentUser
        return [URL(fileURLWithPath: "/Applications/云宝工作台.app"),
                home.appendingPathComponent("Applications/云宝工作台.app")]
            .first { Bundle(url: $0)?.bundleIdentifier == identifier }
    }
}
