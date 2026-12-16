import Foundation

/// 天翼云（ctyun）AK/SK 凭据管理。
///
/// **用途**：设置面板填 AK/SK → 保存时 ① 写 UserDefaults ② 写凭据文件 `~/.ctyun/config`
/// ③ 供子进程环境注入 `CTYUN_AK` / `CTYUN_SK`，让 app spawn 的 CLI（cli-kyzs / ctyun-cli /
/// cli-ext）拿到鉴权信息。
///
/// **并发**：`accessKey` / `secretKey` / `envVars()` 都是 `nonisolated`，直读 UserDefaults
/// （线程安全）——各 client 在**后台线程** spawn 子进程时（`CLIProcessEnvironment.make`）要读，
/// 不能碰 @MainActor。写法参考 `LocaleManager.currentLanguage()` / `CtyunScenario.current`。
///
/// **安全**：AK/SK 是敏感信息——UI 脱敏显示、只本地存（UserDefaults + `~/.ctyun/config`），
/// 绝不 log 出明文。
///
/// ⚠️ **目录别混淆**：`~/.ctyun/config` 是**天翼云 CLI 的凭据文件**（本类写它）；
/// app 自己的数据目录是 `~/.ctyunpet/` / `~/.hermespet/`（StorageManager 管），两者无关。
enum CtyunCredentials {
    /// UserDefaults 存储键（nonisolated 直读直写）。
    nonisolated static let akKey = "ctyunAK"
    nonisolated static let skKey = "ctyunSK"

    // MARK: - 直读 / 直写（nonisolated，供后台 spawn 用）

    /// 当前 Access Key（没设过 → 空串）。
    nonisolated static var accessKey: String {
        get { UserDefaults.standard.string(forKey: akKey) ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: akKey) }
    }

    /// 当前 Secret Key（没设过 → 空串）。
    nonisolated static var secretKey: String {
        get { UserDefaults.standard.string(forKey: skKey) ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: skKey) }
    }

    /// AK/SK 都非空才算"已配置"。
    nonisolated static var isConfigured: Bool {
        !accessKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !secretKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: - 保存 + 持久化到 ~/.ctyun/config

    /// 存 UserDefaults + INI 合并写凭据文件 `~/.ctyun/config`（更新 `[default]` 的 access_key/secret_key，
    /// 保留 region/endpoint 等其它字段）+ 经 `envVars()` 注入子进程 `CTYUN_AK`/`CTYUN_SK`（CLI 优先读环境变量）。
    /// - 空白会被 trim；空 ak/sk 不覆盖文件已有行（保守，避免误清）。
    static func saveAndPersist(ak: String, sk: String) {
        let trimmedAK = ak.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedSK = sk.trimmingCharacters(in: .whitespacesAndNewlines)

        accessKey = trimmedAK
        secretKey = trimmedSK

        writeConfigFile(ak: trimmedAK, sk: trimmedSK)
    }

    /// `~/.ctyun/config` 的绝对路径。
    nonisolated static var configFileURL: URL {
        let home = FileManager.default.homeDirectoryForCurrentUser
        return home.appendingPathComponent(".ctyun", isDirectory: true)
            .appendingPathComponent("config", isDirectory: false)
    }

    /// 写 `~/.ctyun/config`（目录不存在则建），**INI 格式合并**：
    /// 只更新/插入 `[default]` section 下的 `access_key` / `secret_key`，**保留用户已有的
    /// region / endpoint / 其它字段不动**（避免覆盖现有可用配置）。权限设 0600。
    /// 真实 CLI 读取规则（cli-kyzs/core/config.py）：先环境变量 `CTYUN_AK`/`CTYUN_SK`，
    /// 再读本文件 `[default]` 的 `access_key`/`secret_key`——故环境注入是主路径，本文件保证非 app 场景也能用。
    private static func writeConfigFile(ak: String, sk: String) {
        let fm = FileManager.default
        let dir = configFileURL.deletingLastPathComponent()
        do {
            if !fm.fileExists(atPath: dir.path) {
                try fm.createDirectory(at: dir, withIntermediateDirectories: true,
                                       attributes: [.posixPermissions: 0o700])
            }
            let existing = (try? String(contentsOf: configFileURL, encoding: .utf8)) ?? ""
            let merged = mergedINI(existing: existing, ak: ak, sk: sk)
            try merged.write(to: configFileURL, atomically: true, encoding: .utf8)
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: configFileURL.path)
        } catch {
            NSLog("[CtyunCredentials] 写 ~/.ctyun/config 失败: \(error.localizedDescription)")
        }
    }

    /// INI 合并：在 `[default]` section 内更新/插入 `access_key` / `secret_key`，保留其它所有行/字段。
    /// 无 `[default]` 则在文件头补一个。空 ak/sk 不写对应键（不删已有行，保守）。
    static func mergedINI(existing: String, ak: String, sk: String) -> String {
        var lines = existing.isEmpty ? [String]() : existing.components(separatedBy: "\n")
        func sectionName(_ l: String) -> String? {
            let t = l.trimmingCharacters(in: .whitespaces)
            guard t.hasPrefix("["), t.hasSuffix("]") else { return nil }
            return String(t.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces).lowercased()
        }
        func keyOf(_ l: String) -> String? {
            let t = l.trimmingCharacters(in: .whitespaces)
            guard !t.isEmpty, !t.hasPrefix("#"), !t.hasPrefix(";"),
                  let eq = t.firstIndex(of: "=") else { return nil }
            return String(t[..<eq]).trimmingCharacters(in: .whitespaces).lowercased()
        }
        // 定位 [default] section 范围
        var defStart = -1, defEnd = lines.count
        for (i, l) in lines.enumerated() {
            if let name = sectionName(l) {
                if name == "default" { defStart = i }
                else if defStart >= 0 && i > defStart { defEnd = i; break }
            }
        }
        if defStart < 0 {
            var block = ["[default]"]
            if !ak.isEmpty { block.append("access_key = \(ak)") }
            if !sk.isEmpty { block.append("secret_key = \(sk)") }
            block.append("")
            return (block + lines).joined(separator: "\n")
        }
        var akDone = false, skDone = false
        var i = defStart + 1
        while i < defEnd {
            if let k = keyOf(lines[i]) {
                if k == "access_key", !ak.isEmpty { lines[i] = "access_key = \(ak)"; akDone = true }
                else if k == "secret_key", !sk.isEmpty { lines[i] = "secret_key = \(sk)"; skDone = true }
            }
            i += 1
        }
        var inserts = [String]()
        if !akDone, !ak.isEmpty { inserts.append("access_key = \(ak)") }
        if !skDone, !sk.isEmpty { inserts.append("secret_key = \(sk)") }
        lines.insert(contentsOf: inserts, at: defEnd)
        var out = lines.joined(separator: "\n")
        if !out.hasSuffix("\n") { out += "\n" }
        return out
    }

    // MARK: - 子进程环境注入

    /// 供子进程环境注入的环境变量。AK/SK 都非空才返回对应键（避免注入空值覆盖外部已有环境）。
    /// 在 `CLIProcessEnvironment.make` 里被 merge 进 spawn 环境字典。
    nonisolated static func envVars() -> [String: String] {
        var vars: [String: String] = [:]
        let ak = accessKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let sk = secretKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !ak.isEmpty { vars["CTYUN_AK"] = ak }
        if !sk.isEmpty { vars["CTYUN_SK"] = sk }
        return vars
    }

    // MARK: - 脱敏显示

    /// 脱敏后的 AK，用于 UI 回显（如 `ctak_••••3f9a`，头尾各留几位）。
    /// 未配置 → 空串。
    nonisolated static func maskedAK() -> String {
        mask(accessKey)
    }

    /// 脱敏后的 SK，用于 UI 回显。未配置 → 空串。
    nonisolated static func maskedSK() -> String {
        mask(secretKey)
    }

    /// 通用脱敏：保留头尾各 4 位，中间用 `••••` 替代。
    /// 串太短（≤ 8 位）则全部用 `•` 遮住，避免暴露大半。
    private static func mask(_ raw: String) -> String {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        guard s.count > 8 else {
            return String(repeating: "•", count: s.count)
        }
        let head = s.prefix(4)
        let tail = s.suffix(4)
        return "\(head)••••\(tail)"
    }
}
