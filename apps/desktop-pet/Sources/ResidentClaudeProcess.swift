import Foundation

/// ⭐ 常驻 `claude` 进程复用 —— 根治「Claude Code 每条消息都慢」的核心方案。
///
/// **背景（2026-06-26 实测）**：旧实现每条消息都 spawn 一个 `claude -p` 子进程，固定吃 ~1.4s
/// 启动 + settings 加载 + 鉴权握手。实测 `claude --input-format stream-json` 同一进程从 stdin
/// 连续喂多条 user message → 输出多个 `result`、进程不退（见 memory project-ctyun-pet-claude-resident）。
/// 于是改成：**进程常驻、复用**，首条吃 1.4s，后续秒回。
///
/// **串行模型**：一次只处理一个请求（桌宠一般一次一个对话）。多个并发请求（多窗口）排队等待——
/// 避开「常驻 stdout 多请求响应交织、要按 message id 精确路由」这个最大的坑。串行下「当前请求」唯一，
/// `result` 事件即这轮结束。
///
/// **并发铁律**（项目决策 #5）：`@unchecked Sendable` + NSLock。所有 `continuation.yield/finish` 与
/// `waiter.resume` 一律在**锁外**执行（`yield` 线程安全；`finish` 会同步触发 `onTermination`，锁内调用会重入 NSLock 死锁）。
final class ResidentClaudeProcess: @unchecked Sendable {

    static let shared = ResidentClaudeProcess()

    private let lock = NSLock()

    // ── 进程状态（lock 保护）──
    private var proc: Process?
    private var stdin: FileHandle?
    /// 进程代号：每次重启 +1。旧进程的 stdout/termination 回调靠它校验、自动丢弃（防重启竞态）。
    private var generation = 0
    /// 当前常驻进程的「指纹」= 模型 + 权限 + addDirs + cwd。变了必须重启（env 不能热改）。
    private var currentFingerprint = ""
    private var stderrTail = Data()

    // ── 串行互斥（hand-off mutex，lock 保护）──
    /// true = 有请求正持有「执行权」。交棒时保持 true（直接传给下一个 waiter），无 waiter 才置 false。
    private var locked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    // ── 当前活动请求（lock 保护读写指针；ctx 内部状态只被单一 stdout reader 串行访问）──
    private var current: ClaudeRequestContext?

    private init() {}

    // MARK: - 对外入口

    /// 发起一条常驻请求。**同步**返回流，内部 Task 串行：等执行权 → 确保进程在跑（指纹变则重启）→ 写 stdin → 流式收尾。
    func stream(
        prompt: String,
        executablePath: String,
        env: [String: String],
        addDirs: [String],
        permMode: String,
        cwd: String,
        extraArgs: [String] = [],
        onModel: (@Sendable (String) -> Void)? = nil,
        onUsage: (@Sendable (Int) -> Void)? = nil,
        onUsageDetail: (@Sendable (TokenUsageBreakdown) -> Void)? = nil,
        onActivity: (@Sendable (String) -> Void)? = nil
    ) -> AsyncThrowingStream<String, Error> {
        let (stream, continuation) = AsyncThrowingStream<String, Error>.makeStream()
        let ctx = ClaudeRequestContext(
            continuation: continuation,
            onModel: onModel, onUsage: onUsage, onUsageDetail: onUsageDetail, onActivity: onActivity)

        let work = Task { [weak self] in
            guard let self else { ctx.finish(nil); return }
            await self.acquire()                       // 串行：等前一个请求结束
            // 排队期间被取消？让权给下一个
            if Task.isCancelled || ctx.isFinished {
                self.passLock()
                return
            }
            do {
                try self.startIfNeeded(executablePath: executablePath, env: env,
                                       addDirs: addDirs, permMode: permMode, cwd: cwd, extraArgs: extraArgs)
            } catch {
                self.passLock()
                ctx.finish(APIError.httpError(
                    statusCode: 0,
                    body: "Claude Code 常驻进程启动失败：\(error.localizedDescription)"))
                return
            }
            self.beginRound(ctx: ctx, prompt: prompt)  // 设 current + 写 stdin
        }

        // 消费者取消（用户中断）/ 正常结束都会触发。靠 ctx.isFinished 区分：
        // 已 finished = result 正常收尾，reader 已交棒，不处理；未 finished = 真取消，杀进程重启 + 交棒。
        continuation.onTermination = { [weak self] _ in
            self?.onStreamTerminated(ctx: ctx, work: work)
        }
        return stream
    }

    /// app 启动预热：提前 spawn 常驻进程，把 1.4s 鉴权握手挪到启动后台，首次对话直接秒回。
    /// 只在配了 claude 时跑；失败静默（预热是优化、不是必需）。
    func prewarm(executablePath: String, env: [String: String], addDirs: [String], permMode: String, cwd: String, extraArgs: [String] = []) {
        guard !executablePath.isEmpty else { return }
        Task { [weak self] in
            guard let self else { return }
            await self.acquire()
            defer { self.passLock() }
            do {
                try self.startIfNeeded(executablePath: executablePath, env: env,
                                       addDirs: addDirs, permMode: permMode, cwd: cwd, extraArgs: extraArgs)
                NSLog("[CtyunPet] 常驻 claude 预热完成")
            } catch {
                NSLog("[CtyunPet] 常驻 claude 预热失败: \(error)")
            }
        }
    }

    // MARK: - 串行互斥（hand-off mutex）

    private func acquire() async {
        // 锁操作全放进非 async 的同步闭包（Swift 6 禁止 async 函数体内直接 NSLock.lock）。
        // 空闲则立即 resume 拿到执行权；否则入队，等别人交棒时 resume（locked 一直为 true）。
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            lock.lock()
            if !locked {
                locked = true
                lock.unlock()
                c.resume()
            } else {
                waiters.append(c)
                lock.unlock()
            }
        }
    }

    /// 交出执行权：有 waiter 则交棒（locked 保持 true），否则置 false。resume 在锁外做。
    private func passLock() {
        lock.lock()
        let next = takeNextWaiterLocked()
        lock.unlock()
        next?.resume()
    }

    /// 必须持 lock 调用：取出下一个 waiter（交棒，locked 保持 true）；无 waiter 则 locked=false 返回 nil。
    private func takeNextWaiterLocked() -> CheckedContinuation<Void, Never>? {
        if !waiters.isEmpty { return waiters.removeFirst() }
        locked = false
        return nil
    }

    // MARK: - 进程生命周期

    private func fingerprint(env: [String: String], addDirs: [String], permMode: String, cwd: String, extraArgs: [String]) -> String {
        // 只取影响进程行为的项；ANTHROPIC_MODEL 变了必须重启（T3 中途切模型）；extraArgs（精简开关）变也要重启。绝不写 token（守红线）。
        let model = env["ANTHROPIC_MODEL"] ?? ""
        return [model, permMode, cwd, addDirs.sorted().joined(separator: ":"), extraArgs.joined(separator: " ")].joined(separator: "|")
    }

    /// 必须持执行权调用：进程没在跑 / 指纹变了 → 重启；否则复用。
    private func startIfNeeded(executablePath: String, env: [String: String],
                              addDirs: [String], permMode: String, cwd: String, extraArgs: [String]) throws {
        let fp = fingerprint(env: env, addDirs: addDirs, permMode: permMode, cwd: cwd, extraArgs: extraArgs)
        lock.lock()
        if let p = proc, p.isRunning, fp == currentFingerprint {
            lock.unlock()
            return  // 复用
        }
        teardownProcessLocked()        // 杀旧（含 generation += 1）；首次 proc==nil 时只 ++gen
        let myGen = generation
        lock.unlock()

        let p = Process()
        p.executableURL = URL(fileURLWithPath: executablePath)
        var args = [
            "--input-format", "stream-json",
            "--output-format", "stream-json",
            "--include-partial-messages",
            "--verbose",
            "--permission-mode", permMode
        ]
        for d in addDirs { args.append("--add-dir"); args.append(d) }
        args += extraArgs   // bypassPermissions 下的精简参数（禁全局 MCP/hooks，实测省 ~1.2s/条）
        p.arguments = args
        p.environment = env
        p.currentDirectoryURL = URL(fileURLWithPath: cwd)

        let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
        p.standardInput = inPipe
        p.standardOutput = outPipe
        p.standardError = errPipe

        // stderr：持续排空防 pipe 满阻塞，留尾部供报错
        errPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            self?.appendStderr(d)
        }
        // stdout：常驻长生命周期 reader，按 generation 校验路由到当前请求
        outPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            self?.onStdout(d, gen: myGen)
        }
        p.terminationHandler = { [weak self] proc in
            self?.onProcessExit(gen: myGen, status: proc.terminationStatus)
        }

        try p.run()
        SubprocessRegistry.shared.register(p)

        lock.lock()
        proc = p
        stdin = inPipe.fileHandleForWriting
        currentFingerprint = fp
        stderrTail = Data()
        lock.unlock()
        NSLog("[CtyunPet] 常驻 claude 已启动 gen=\(myGen)")
    }

    /// 必须持 lock 调用：终止当前进程并失效旧回调（generation += 1）。
    private func teardownProcessLocked() {
        if let p = proc {
            p.terminationHandler = nil
            if p.isRunning { p.terminate() }
            SubprocessRegistry.shared.unregister(p)
        }
        proc = nil
        stdin = nil
        currentFingerprint = ""
        generation += 1
    }

    // MARK: - 一轮请求

    private func beginRound(ctx: ClaudeRequestContext, prompt: String) {
        lock.lock()
        current = ctx
        let handle = stdin
        lock.unlock()

        guard let handle else {
            finishRound(ctx: ctx, error: APIError.httpError(statusCode: 0, body: "Claude Code 常驻进程未就绪"))
            return
        }
        // 写一条 stream-json user message。content 用字符串简写（claude 接受 string 或 block 数组）。
        let msg: [String: Any] = ["type": "user", "message": ["role": "user", "content": prompt]]
        do {
            var data = try JSONSerialization.data(withJSONObject: msg)
            data.append(0x0a)
            try handle.write(contentsOf: data)
        } catch {
            finishRound(ctx: ctx, error: APIError.httpError(
                statusCode: 0, body: "写入 Claude Code 失败：\(error.localizedDescription)"))
        }
    }

    /// stdout 字节到达（GCD 串行回调，非锁内执行解析）。
    private func onStdout(_ data: Data, gen: Int) {
        lock.lock()
        guard gen == generation else { lock.unlock(); return }  // 旧进程残留输出，丢弃
        let cur = current
        lock.unlock()

        guard let cur else { return }  // 两轮之间的零散输出（串行下仅 system/init），无害丢弃
        cur.touch()
        let finished = ClaudeCodeClient.ingest(data, ctx: cur)  // yield/finish 在锁外，安全
        if finished {
            // 这轮 result 收尾：清 current + 交棒（ctx.finish 已由 ingest 内部完成）
            lock.lock()
            var next: CheckedContinuation<Void, Never>?
            if current === cur {
                current = nil
                next = takeNextWaiterLocked()
            }
            lock.unlock()
            next?.resume()
        }
    }

    /// 进程意外退出 / 崩溃（terminationHandler）。
    private func onProcessExit(gen: Int, status: Int32) {
        lock.lock()
        guard gen == generation else { lock.unlock(); return }  // 旧进程退出（我主动 teardown 的），忽略
        let cur = current
        current = nil
        proc = nil
        stdin = nil
        currentFingerprint = ""
        let next = takeNextWaiterLocked()
        let errStr = String(data: stderrTail, encoding: .utf8) ?? ""
        lock.unlock()

        next?.resume()  // 下一个请求会触发 startIfNeeded 重启进程
        if let cur, !cur.isFinished {
            let body = errStr.isEmpty ? "Claude Code 常驻进程退出（码 \(status)）" : errStr
            cur.finish(APIError.httpError(statusCode: Int(status), body: body))
        }
        NSLog("[CtyunPet] 常驻 claude 退出 gen=\(gen) status=\(status)")
    }

    /// 消费者侧流终止（正常 result 收尾 or 用户取消）。
    private func onStreamTerminated(ctx: ClaudeRequestContext, work: Task<Void, Never>) {
        if ctx.isFinished { return }  // result 正常收尾触发的，reader 已交棒，无需处理

        // 真·取消：claude 旧 turn 还在跑、无法单独中断 → 杀进程重启，避免旧输出污染下一个请求。
        work.cancel()
        lock.lock()
        if current === ctx {
            current = nil
            teardownProcessLocked()           // gen++ → 旧 reader/termination 回调全失效
            let next = takeNextWaiterLocked()  // 交棒（下一个请求会重启进程）
            lock.unlock()
            next?.resume()
        } else {
            // 还在 waiter 队列里没轮到 / 已结束：work.cancel 已设，轮到时自己跳过 + 交棒
            lock.unlock()
        }
    }

    /// 收尾这轮（出错路径）：finish + 清 current（若是它）+ 交棒。
    private func finishRound(ctx: ClaudeRequestContext, error: Error?) {
        lock.lock()
        var next: CheckedContinuation<Void, Never>?
        if current === ctx {
            current = nil
            next = takeNextWaiterLocked()
        }
        lock.unlock()
        next?.resume()
        ctx.finish(error)
    }

    private func appendStderr(_ d: Data) {
        lock.lock()
        stderrTail.append(d)
        if stderrTail.count > 8192 { stderrTail.removeSubrange(0..<(stderrTail.count - 8192)) }
        lock.unlock()
    }
}
