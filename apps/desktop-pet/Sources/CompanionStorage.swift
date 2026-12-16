import Foundation

/// 桌宠存储根。**内嵌工作台时只用工作台自己的目录**（`~/Library/Application Support/yunbao-workstation/companion`），
/// 绝不碰独立版云宝的 `~/.ctyunpet`；仅当桌宠独立运行（非内嵌）时才回退 `~/.ctyunpet`。
/// 判定同 AppDelegate.isEmbeddedInWorkstation（resource 打包路径或旧 Helpers 路径）。
enum CompanionStorage {
    /// 存储根目录（URL）。目录会被自动创建。
    static var root: URL {
        let env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser
        let dir: URL
        if !AppDelegate.isEmbeddedInWorkstation {
            dir = home.appendingPathComponent(".ctyunpet")
        } else if let custom = [env["YUNBAO_STORAGE_DIR"], env["CLUTCH_STORAGE_DIR"]]
            .compactMap({ $0 }).first(where: { !$0.isEmpty }) {
            dir = URL(fileURLWithPath: (custom as NSString).expandingTildeInPath, isDirectory: true)
                .appendingPathComponent("companion")
        } else {
            dir = home.appendingPathComponent("Library/Application Support/yunbao-workstation/companion")
        }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }
    /// 存储根路径（String，供用 NSHomeDirectory() 字符串拼接的旧代码）。
    static var rootPath: String { root.path }
}
