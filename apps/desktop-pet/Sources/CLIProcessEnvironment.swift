import Foundation

/// GUI App 直接从 Dock/Finder 启动时拿到的 PATH 很短，通常没有 Homebrew、
/// ~/.local/bin、nvm/asdf/mise 等目录。Claude/Codex CLI 如果是 npm 脚本，
/// shebang 会走 `/usr/bin/env node`，此时就会报 `env: node: No such file or directory`。
///
/// 统一在 spawn CLI 前补齐 PATH：优先复用 CLIAvailability 从 login shell 探测到的 PATH，
/// 再追加可执行文件所在目录和常见开发工具目录。
enum CLIProcessEnvironment {
    // MARK: - 登录 shell 关键环境变量缓存（仅内存，绝不落盘 / 不打日志）
    //
    // GUI 启动的 app 的 ProcessInfo.environment **不继承** ~/.zshrc，所以用户在终端
    // `export ANTHROPIC_AUTH_TOKEN=... / ANTHROPIC_BASE_URL=...`（很多人用第三方中转登录 Claude Code）
    // 的凭据在 app 里全丢 → spawn `claude -p` 报「Please run /login」。CLIAvailability 探测 claude 路径时
    // 顺手用登录 shell 把这几个 ANTHROPIC_* 抓回来缓存在此，make() spawn 时注入，让 app 里的 Claude Code
    // 复用你终端的登录态、无需在 app 内再登录。安全：①只存内存、不写任何文件；②任何地方不 print/NSLog 这些值。
    private static let loginEnvLock = NSLock()
    nonisolated(unsafe) private static var capturedLoginEnv: [String: String] = [:]

    /// CLIAvailability 探测后回填捕获到的登录 shell 关键 env（只收非空值）。
    static func cacheLoginShellEnv(_ kv: [String: String]) {
        loginEnvLock.lock(); defer { loginEnvLock.unlock() }
        for (k, v) in kv where !v.isEmpty { capturedLoginEnv[k] = v }
    }

    private static func loginShellEnv() -> [String: String] {
        loginEnvLock.lock(); defer { loginEnvLock.unlock() }
        return capturedLoginEnv
    }

    /// 捕获用户登录态的 ANTHROPIC_*（GUI 不继承 .zshrc）。缺鉴权凭据(AUTH_TOKEN/API_KEY)就抓一次，
    /// 最多 3 次防失败空转。决定性修复 401——保证 BASE_URL/TOKEN/MODEL 都被捕获注入。
    private nonisolated(unsafe) static var probeAttempts = 0
    private static func ensureLoginEnvCaptured() {
        loginEnvLock.lock()
        let hasAuth = capturedLoginEnv["ANTHROPIC_AUTH_TOKEN"] != nil
            || capturedLoginEnv["ANTHROPIC_API_KEY"] != nil
        let need = !hasAuth && probeAttempts < 3
        if need { probeAttempts += 1 }
        loginEnvLock.unlock()
        guard need else { return }
        // ① ⭐ 先读 rc 文件**字面量 export**（确定性、~0ms、不 spawn shell、绝不挂死）——覆盖绝大多数用户。
        //    放第一位：app 端交互式 zsh(`-lic`)探测在 GUI/Hardened-Runtime 上下文**实测会挂死超时(5s)**
        //    （手动跑同命令仅 0.36s，差异未完全归因，但 rc 解析直接绕开这个脆弱点）。
        cacheLoginShellEnv(parseRcFilesForAnthropicEnv())
        // ② 若 rc 没拿到 auth（凭据是计算型 $(…) 或在被 source 的别的文件里），再 spawn 登录 shell 兜底。
        loginEnvLock.lock()
        let stillNoAuth = capturedLoginEnv["ANTHROPIC_AUTH_TOKEN"] == nil
            && capturedLoginEnv["ANTHROPIC_API_KEY"] == nil
        loginEnvLock.unlock()
        if stillNoAuth {
            cacheLoginShellEnv(probeAnthropicEnv())
        }
    }

    /// 兜底：直接读 rc 文件里**纯字面量** `export ANTHROPIC_X='value'`（不 spawn shell，确定性、零挂死）。
    /// 值含 `$`/反引号的计算型跳过（避免存错）。token 只进内存缓存、绝不打日志。
    private static func parseRcFilesForAnthropicEnv() -> [String: String] {
        var result: [String: String] = [:]
        let home = NSHomeDirectory()
        // ⭐ 按当前 $SHELL 的真实 source 顺序读（后读覆盖先读，匹配 shell 行为）。
        // ⚠️ 关键修复：只读**当前 shell**的 rc 文件。实测用户是 zsh，但 ~/.bashrc 里残留了一个**旧/别的**
        //    ANTHROPIC_AUTH_TOKEN（尾4=EGpM ≠ .zshrc 的 YV8a）；旧版把所有 rc 混读+后者覆盖 → .bashrc 盖掉
        //    .zshrc 的正确 token → claude 注入错 token → 中转「401 Invalid token」。只读 zsh 的文件即避开。
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let files: [String]
        if shell.hasSuffix("zsh") {
            files = [".zshenv", ".zprofile", ".zshrc"]        // zsh 登录+交互顺序：.zshrc 最后读=优先
        } else if shell.hasSuffix("bash") {
            files = [".profile", ".bash_profile", ".bashrc"]  // bash：.bashrc 最后=优先
        } else {
            files = [".profile", ".zshrc"]                    // 兜底
        }
        for f in files {
            let path = (home as NSString).appendingPathComponent(f)
            guard let content = try? String(contentsOfFile: path, encoding: .utf8) else { continue }
            for raw in content.components(separatedBy: .newlines) {
                let line = raw.trimmingCharacters(in: .whitespaces)
                guard line.hasPrefix("export ANTHROPIC_") else { continue }
                let assign = line.dropFirst("export ".count)
                guard let eq = assign.firstIndex(of: "=") else { continue }
                let key = assign[..<eq].trimmingCharacters(in: .whitespaces)
                var val = String(assign[assign.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
                if val.contains("$") || val.contains("`") { continue }   // 计算型跳过
                if val.count >= 2,
                   (val.hasPrefix("'") && val.hasSuffix("'")) || (val.hasPrefix("\"") && val.hasSuffix("\"")) {
                    val = String(val.dropFirst().dropLast())
                }
                if !key.isEmpty && !val.isEmpty { result[key] = val }
            }
        }
        return result
    }

    /// 用登录 shell 抓**全部 ANTHROPIC_* 变量**（按行 KEY=VALUE 返回，绝不打日志）。
    /// 必须抓全部：用户第三方中转常设 ANTHROPIC_MODEL/ANTHROPIC_DEFAULT_*_MODEL 指定网关真有的模型
    /// （如 glm-5.1）；漏了 MODEL，claude 默认请求 claude-opus-4-8，中转无此模型 → 503 挂起。
    private static func probeAnthropicEnv() -> [String: String] {
        let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap {
            FileManager.default.isExecutableFile(atPath: $0) ? $0 : nil
        } ?? "/bin/zsh"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: shell)
        p.arguments = ["-lic", "env | grep '^ANTHROPIC_'"]
        let pipe = Pipe(); p.standardOutput = pipe; p.standardError = Pipe()
        // ⭐ 决定性修复：必须喂 /dev/null 当 stdin。GUI app 的 Process 不设 stdin → 继承 app 的
        //    stdin，交互式 zsh(`-i`) 没 TTY 又拿不到 EOF → 挂起等输入 / 不真正 source .zshrc，
        //    只看到 app 继承的那个 ANTHROPIC_BASE_URL，漏掉 AUTH_TOKEN/MODEL。实测 `< /dev/null` 后
        //    稳定拿全 6 个变量、0.4s 返回。
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return [:] }
        let deadline = Date().addingTimeInterval(5.0)
        while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        if p.isRunning { p.terminate(); return [:] }
        let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        var result: [String: String] = [:]
        for line in out.components(separatedBy: .newlines) {
            guard line.hasPrefix("ANTHROPIC_"), let eq = line.firstIndex(of: "=") else { continue }
            let k = String(line[..<eq])
            let v = String(line[line.index(after: eq)...])
            if !v.isEmpty { result[k] = v }
        }
        return result
    }

    static func make(executablePath: String, removing keysToRemove: [String] = []) -> [String: String] {
        ensureLoginEnvCaptured()   // 缓存空就同步抓一次，保证 ANTHROPIC_AUTH_TOKEN + BASE_URL 都在
        var env = ProcessInfo.processInfo.environment
        for key in keysToRemove {
            env.removeValue(forKey: key)
        }
        env["PATH"] = mergedPATH(existing: env["PATH"], executablePath: executablePath)
        // ⭐ 注入登录 shell 捕获的 ANTHROPIC_* 凭据（GUI 不继承 .zshrc 的根因修复）：
        // **直接覆盖**，不再"空才填"。登录 shell(.zshrc) 是用户 Claude Code 凭据的唯一权威来源，
        // app 进程可能从启动环境继承到同名变量的**错误值**——实测被 Claude Code 工具用 `open` 拉起时
        // 继承了 `ANTHROPIC_BASE_URL=https://api.anthropic.com`(官方端点)；若只"空才填"会保留它，
        // 导致中转 token 发到官方端点 → 401。所以凡登录 shell 有的 key 一律用其真值覆盖。
        for (k, v) in loginShellEnv() where !keysToRemove.contains(k) {
            env[k] = v
        }
        // 天翼云 AK/SK 注入：子进程（claude/codex/git/gateway…）及它再 spawn 的
        // cli-kyzs / ctyun-cli / cli-ext 据此鉴权。AK/SK 都非空才注入（见 CtyunCredentials.envVars）。
        for (k, v) in CtyunCredentials.envVars() {
            env[k] = v
        }
        return env
    }

    private static func mergedPATH(existing: String?, executablePath: String) -> String {
        var entries: [String] = []
        var seen = Set<String>()

        func appendPathList(_ value: String?) {
            guard let value, !value.isEmpty else { return }
            for raw in value.split(separator: ":") {
                appendDir(String(raw))
            }
        }

        func appendDir(_ raw: String) {
            let expanded = (raw as NSString).expandingTildeInPath
            guard !expanded.isEmpty, !seen.contains(expanded) else { return }

            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: expanded, isDirectory: &isDir), isDir.boolValue {
                seen.insert(expanded)
                entries.append(expanded)
            }
        }

        appendPathList(existing)
        appendPathList(UserDefaults.standard.string(forKey: "cliLoginShellPATH"))

        if !executablePath.isEmpty {
            appendDir((executablePath as NSString).deletingLastPathComponent)
        }

        let home = NSHomeDirectory()
        [
            "\(home)/.local/bin",
            "\(home)/.local/share/mise/shims",
            "\(home)/.asdf/shims",
            "\(home)/.asdf/bin",
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ].forEach(appendDir)

        return entries.joined(separator: ":")
    }
}
