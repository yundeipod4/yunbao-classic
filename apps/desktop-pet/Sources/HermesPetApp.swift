import SwiftUI
import AppKit

@main
struct HermesPetApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        Settings {
            EmptyView()
        }
    }
}

// MARK: - App Delegate

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    /// 是否作为「云宝工作台」的内嵌桌宠运行。
    /// 工作台通过 Tauri resource 打包到 …/Contents/Resources/embedded-pet/；旧安装包的
    /// …/Contents/Helpers/ 位置仍兼容，避免升级时误当成独立桌宠而抢前台。
    /// 内嵌时桌宠只作桌面悬浮角色：绝不占 Dock、不抢前台 —— Dock 里只留「云宝工作台」一个产品图标。
    nonisolated static let isEmbeddedInWorkstation: Bool =
        Bundle.main.bundleIdentifier == WorkstationHost.companionIdentifier
            || WorkstationHost.container(of: Bundle.main.bundleURL) != nil

    private static var workstationActivity = WorkstationActivityProjection()

    private var statusItem: NSStatusItem?
    private var chatWindow: ChatWindowController?
    private var viewModel: ChatViewModel?
    private var islandController: DynamicIslandController?
    /// Permission UI 独立窗口控制器（v1.3+，监听 NotificationCenter 自驱）
    private var permissionWindowController: PermissionWindowController?
    /// 灵动岛「第三形态」菜单栏常驻迷你胶囊控制器（仅 DisplayMode.mini 时创建，替代大灵动岛）
    private var miniIslandController: MiniIslandController?
    /// 语音陪聊「会说话的脸」独立窗口控制器（⌘⇧L 唤起，守决策 #1 独立于灵动岛）
    private var voiceChatController: VoiceChatController?
    /// 任务回复摘要卡片控制器（v1.2.7-dev）—— 聊天窗关着时 task 完成 → 灵动岛下方弹摘要
    private var responseSummaryController: ResponseSummaryWindowController?
    /// 意图建议卡片控制器（v1.3 Phase 2）—— 识别到"重复 / 报错"等 pattern 时弹建议
    private var intentSuggestionController: IntentSuggestionWindowController?


    /// 菜单栏小怪兽图标（呼应 App 图标里的像素外星人）。
    /// 做成 template 图：菜单栏会自动按浅色/深色着色，且仍能被 contentTintColor 染成
    /// 绿/红/灰来表达连接状态。只画一次缓存复用（updateAll 轮询会反复取用）。
    private lazy var monsterMenuBarImage: NSImage = Self.makeMonsterMenuBarImage()

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 头号崩溃定位：尽早安装异常捕获（swizzle reportException + 未捕获异常处理器），
        // 把 NSException 的 reason + 调用栈落盘，CrashReporter 上报时带上（见 ExceptionLogger 注释 + issues #25~#35）。
        ExceptionLogger.install()

        let embedded = AppDelegate.isEmbeddedInWorkstation
        if !embedded {
            SchemaMigrator.runMigrations()
            startStandaloneEngines()
        }

        // Dock 图标显隐 —— Info.plist 默认 LSUIElement=true 不占 Dock。
        // ⭐ 内嵌于云宝工作台时：桌宠只作桌面悬浮角色，强制 .accessory、绝不占 Dock。
        // 用户在设置里开「显示 Dock 图标」时切 .regular —— 仅独立运行时生效。
        if !AppDelegate.isEmbeddedInWorkstation && UserDefaults.standard.bool(forKey: "showDockIcon") {
            NSApp.setActivationPolicy(.regular)
        }

        let vm = embedded ? nil : ChatViewModel()
        viewModel = vm
        if !embedded { setupWorkbenchCommandListener() }

        // Dock 图标偏好（默认开，v1.3）—— showDockIcon 的 didSet 在 init 不触发，启动时显式应用一次。
        // 内嵌模式强制 .accessory（无 Dock 图标），只有独立运行才尊重 showDockIcon 偏好。
        NSApp.setActivationPolicy(
            (vm?.showDockIcon == true) ? .regular : .accessory
        )

        // 独立桌宠保留原生聊天窗；内嵌工作台只提供桌宠/刘海，不创建第二套聊天窗。
        // 这个隐藏 NSWindow 过去会参与 reopen/activation，造成工作台最小化后又抢回前台。
        if let vm {
            chatWindow = ChatWindowController(viewModel: vm)
        }

        // 灵动岛胶囊 —— 形态三选一（决策 #1）
        // 第三形态 mini：不创建大灵动岛（连它的全局点击/hover 监听都不挂，避免空刘海误触），
        // 改用菜单栏常驻迷你胶囊 MiniIslandController。
        if DisplayMode.isMini {
            let mini = MiniIslandController()
            mini.onTapped = { [weak self] in
                if let vm = self?.viewModel, case .disconnected = vm.connectionStatus {
                    vm.checkConnection()
                }
                self?.toggleChatWindow()
            }
            mini.activate()
            self.miniIslandController = mini
        } else {
            let island = DynamicIslandController()
            island.show()
            island.onTapped = { [weak self] in
                // 错误态（连接断开）下点击灵动岛 → 顺便重新检测一次连接，再打开聊天
                if let vm = self?.viewModel,
                   case .disconnected = vm.connectionStatus {
                    vm.checkConnection()
                }
                self?.toggleChatWindow()
            }
            self.islandController = island
        }

        // Permission UI 独立窗口 —— 监听 NotificationCenter 自驱，独立于灵动岛 NSWindow
        self.permissionWindowController = PermissionWindowController()

        // 语音陪聊「会说话的脸」独立窗口（⌘⇧L 唤起）—— 悬浮刘海下方，独立于灵动岛本体
        if !embedded { self.voiceChatController = VoiceChatController() }

        // 系统信息仪表盘独立窗口 —— hover 灵动岛时在刘海下方展开完整仪表盘（自驱，靠 static shared 持有）
        _ = SystemStatsPanelController()
        // 上次把系统监控卡片钉在桌面的话，原位置还原
        SystemStatsPinController.shared.restoreIfNeeded()
        // 灵动岛工作信息卡 —— 关了系统信息时，hover 在刘海下方补一张「任务进展 + 后台 + 摘要」小卡（自驱）
        _ = IslandWorkCardController()
        _ = ScenePortalController()   // D2：桌宠切换 36 场景时，刘海下方闪传送门转场（监听 HermesPetScenePortal 自驱）
        if !embedded { startStandaloneHooks() }

        // 菜单栏图标：左键切换窗口，右键弹菜单（含"退出"）
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            button.image = monsterMenuBarImage
            button.action = #selector(handleStatusItemClick(_:))
            button.target = self
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        islandController?.setStatusItem(item)   // mini 模式无大灵动岛 → no-op
        statusItem = item

        // 快问浮窗 controller 绑定 ViewModel + 聊天窗，便于"转聊天窗"按钮联动
        if let vm {
            QuickAskWindowController.shared.attach(viewModel: vm, chatWindow: chatWindow)

            // 语音陪聊绑定 ViewModel（陪聊请求复用 vm.streamOneShotAsk 跟随当前 mode）
            voiceChatController?.attach(viewModel: vm)

            // ⌘⇧L / 旧入口 → 连续语音陪聊（听→想→说，会朗读回复）
            NotificationCenter.default.addObserver(forName: .init("HermesPetToggleVoiceChat"), object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.voiceChatController?.toggle() }
            }
        } else {
            wireWorkstationInput()
        }

        // ⭐ 输入栏🎤 / 桌宠「语音对话发任务」→ **点击切换的语音转文字**（点开始录→说话→再点停 →
        // 识别文字填进输入框让你审阅/修改/确认发，不自动发、不进连续陪聊）。这才是用户要的"说话→显示→问是否发送"。
        NotificationCenter.default.addObserver(forName: .init("HermesPetToggleVoiceInput"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self = self else { return }
                if VoiceInputController.shared.isListening {
                    self.stopVoiceInputAndSend()   // 停录 → 等 isFinal → 填输入框
                } else {
                    self.startVoiceInput()          // 请求权限 → 显示聆听光环 → 开录（实时字幕）
                }
            }
        }

        if embedded {
            // A global Darwin broadcast could start dictation in another
            // installation. The parent resolves its bundled helper first.
            let voiceChannel = "com.ctyun.yunbao.voice.toggle.\(ProcessInfo.processInfo.processIdentifier)"
            CFNotificationCenterAddObserver(
                CFNotificationCenterGetDarwinNotifyCenter(), nil,
                { _, _, _, _, _ in
                    NotificationCenter.default.post(name: .init("HermesPetToggleVoiceInput"), object: nil)
                },
                voiceChannel as CFString, nil, .deliverImmediately
            )
            observeWorkstationActivity()
        }

        // 清理旧版保存在桌宠偏好设置中的按键绑定。
        for action in ["toggleChat", "captureScreen", "voiceInput", "quickAsk", "pinLastAnswer",
                       "knowledgeGraph", "notes", "meeting", "voiceChat"] {
            UserDefaults.standard.removeObject(forKey: "hotkey.\(action)")
        }

        if !embedded {
            startPolling()
            _ = ScreenCapture.requestScreenRecordingPermission()
        }

        // 触发字幕窗 controller 初始化（init 时自己注册 Voice 通知，不需要 AppDelegate 后续维护）
        _ = VoiceTranscriptOverlayController.shared
        // 语音工作流面板（右键「说话转文字发任务」→ 刘海下方可编辑面板：录音→编辑→优化/选场景/发送，自驱）
        _ = VoiceWorkflowPanelController()

        // Clawd 头顶情绪气泡 controller —— 同样在 init 注册通知
        _ = ClawdBubbleOverlayController.shared

        // 灵动岛下方选项菜单 —— AI 输出编号列表时弹出，让用户从灵动岛位置直接选
        _ = ChoiceMenuOverlayController.shared

        // 桌面 Pin 卡片 —— 启动时恢复已持久化的 pin 到屏幕右上角
        // 双击 pin → 转新对话（注入 ChatViewModel 入口）
        if let vm {
            PinCardController.shared.onOpenInChat = { [weak vm] pin in
                vm?.openPinAsConversation(pin: pin)
            }
            PinCardController.shared.bootstrap()
        }

        // 全局鼠标跟踪 —— Clawd 的眼睛跟着鼠标看
        MouseTrackingController.shared.start()

        // 系统 idle 检测 —— 3min 无活动 → 灵动岛圆点 dim + 飘 z + Clawd 漫步触发
        IdleStateTracker.shared.start()

        // 像素云宝桌宠叠加窗 ☁️ —— 透明、点击全穿透的 WKWebView 叠加窗，加载 pet/pet-host.html，
        // 由网页把像素云宝渲染到桌面底部走动，替代原版 Clawd 螃蟹桌宠。
        CtyunPetOverlay.shared.show()

        // Clawd 桌面漫步彩蛋（原版）—— 已被云宝叠加窗替代，先停用（保留文件，后续若需手势可复用其窗口/几何逻辑）
        // ClawdWalkController.shared.start(viewModel: vm)

        // 用户活动记录 —— 持续记录用户在用什么 app / 窗口、键盘节奏，让 AI 能"看见"用户做什么。
        // 默认开启（首次会弹 Accessibility 权限框，用户可在设置里关）。
        // The workstation does not opt users into recording by default.
        let preferences = UserDefaults.standard
        let intentEnabled = preferences.bool(forKey: "userIntentEnabled")
        let record = preferences.object(forKey: "activityRecordingEnabled") as? Bool
        if record ?? !embedded {
            ActivityRecorder.shared.start()
        }
        if !embedded || intentEnabled {
            let store = ActivityRecorder.shared.queryStore
            UserIntentRecorder.shared.start(store: store)
            IntentPatternDetector.shared.attach(store: store)
            intentSuggestionController = IntentSuggestionWindowController()
            IntentNotificationManager.shared.start(viewModel: vm, store: store)
        }

        if let vm {
            MorningBriefingService.shared.generateIfNeeded(viewModel: vm)
            PeriodicReviewService.shared.generateIfNeeded(viewModel: vm)
            maybeShowOnboarding(vm: vm)
        }

        // 监听任务完成 → 播放清脆"叮~"音效
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleTaskFinishedSound(_:)),
            name: .init("HermesPetTaskFinished"),
            object: nil
        )

        // Clawd 桌面漫步上点击 → 打开聊天窗口
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenChatRequested(_:)),
            name: .init("HermesPetOpenChatRequested"),
            object: nil
        )

        // 内嵌 helper 不把遗留的「打开聊天」广播当作唤起主窗口的命令：这类广播既有
        // 明确点击，也有连接检查、恢复历史等后台路径。后者若调用 NSWorkspace.open，会让
        // 已最小化或后台的工作台无故抢回前台。桌宠/刘海的明确用户点击改走下面专用事件。
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenWorkstationRequested(_:)),
            name: .init("YunbaoOpenWorkstationRequested"),
            object: nil
        )

        // 会议纪要结果窗「打开笔记」按钮 → 进写作模式（笔记列表顶部即刚存的纪要）
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleEnterWritingMode),
            name: .init("HermesPetEnterWritingMode"),
            object: nil
        )

        // 云宝定制（#56 A'，Image#74）：桌宠右键「打开笔记」→ 唤起工作台并直达笔记模式
        //（inbox action=open_notes，工作台前端消费后 enterNotesMode）
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenWorkstationNotes),
            name: .init("YunbaoOpenNotesRequested"),
            object: nil
        )

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleActivateWorkflow(_:)),
            name: .init("HermesPetActivateWorkflow"),
            object: nil
        )
    }

    /// Only the separate developer target owns a chat engine. The embedded
    /// helper must not start gateways, warm up providers or install CLI hooks.
    private func startStandaloneEngines() {
        ModelCatalog.shared.loadCachedAndRefresh()
        // 启动后立即异步预热 CLI 探测 —— 用 zsh -lic 走用户真实 PATH 找 claude / codex，
        // 找到的路径写入 UserDefaults，让后续 ClaudeCodeClient / CodexClient 的 spawn 用对路径。
        Task.detached(priority: .utility) {
            _ = await CLIAvailability.claudeAvailable()
            _ = await CLIAvailability.codexAvailable()
            // 探测完成后回到主线程让 connectionStatus 用最新路径再检一次
            await MainActor.run { [weak self] in
                self?.viewModel?.checkConnection()
            }
        }

        // ⭐ ReasoningProxy 必须**先于** opencode server 启动：本地 SSE 过滤代理，剥掉推理模型
        // （智谱 GLM / DeepSeek V4 / Kimi K2.x / OpenAI o1+）的 reasoning_content，避免思考过程泄漏成正文。
        // 监听随机端口，OpenCodeConfigGenerator 把所有 provider baseURL 改写到本代理。
        // ⚠️ 顺序关键：opencode server start 时会 `await proxy 就绪` 再生成 opencode.json；proxy 必须已在
        // 路上，否则 server 等不到端口 → 配置 fallback 成"直连 provider"绕过过滤 → 推理泄漏（曾经的「有时输出不好」）。
        ReasoningProxy.shared.start()

        // 在线 AI 模式的引擎：启动 bundled opencode 的 headless server。
        // App 启动就拉起（用户决策，TODO.md「P0-在线 AI 内核换代」Phase 1）。
        // 失败不阻塞 App 启动 —— 设置面板会展示 lastError 让用户诊断，
        // 后续 OpenCodeClient 请求时如果发现 isReady=false 会尝试重启
        Task.detached(priority: .utility) {
            do {
                try await OpenCodeServerManager.shared.start()
                NSLog("[OpenCode] server ready at %@",
                      OpenCodeServerManager.shared.serverURL?.absoluteString ?? "?")
            } catch {
                NSLog("[OpenCode] server start failed: %@", "\(error)")
            }
        }

        // Hermes 模式的本地运行时：检测用户机器上是否装了 hermes，装了就自动 spawn
        // `hermes gateway run` 子进程，免去用户打开终端启服务的麻烦。没装则什么都不做（设置面板会显示
        // "未找到 hermes 命令"提示用户）。8642 端口已被占用（用户终端手起 / launchd service）会自动避让。
        Task.detached(priority: .utility) {
            await HermesGatewayManager.shared.startIfAvailable()
            await MainActor.run { [weak self] in
                // U5: gateway ready → 自动启用 .hermes mode（除非用户曾经手动关过）
                let status = HermesGatewayManager.shared.status
                if case .running = status {
                    EnabledModesStore.shared.autoEnableIfNotExplicitlyDisabled(.hermes)
                } else if case .external = status {
                    EnabledModesStore.shared.autoEnableIfNotExplicitlyDisabled(.hermes)
                }
                self?.viewModel?.checkConnection()
            }
        }

        // OpenClaw 模式的本地运行时：检测用户机器是否装了 openclaw（npm 全局装）。
        // 装了就自动读 ~/.openclaw/openclaw.json 拿 token / port，自动 enable chatCompletions endpoint
        // （OpenClaw 安全默认 disable，HermesPet 静默改 config + 重启 daemon），然后拉起 daemon。
        // 没装则什么都不做（设置面板会显示"未装 openclaw 命令"+ 一键安装命令复制按钮）。
        Task.detached(priority: .utility) {
            await OpenClawGatewayManager.shared.startIfAvailable()
            await MainActor.run { [weak self] in
                // U5: daemon ready → 自动启用 .openclaw mode（除非用户曾经手动关过）
                if case .running = OpenClawGatewayManager.shared.status {
                    EnabledModesStore.shared.autoEnableIfNotExplicitlyDisabled(.openclaw)
                }
                self?.viewModel?.checkConnection()
            }
        }

        // U5: Claude Code / Codex CLI 自动探测 —— 装了就自动启用对应 mode
        Task.detached(priority: .utility) {
            let hasClaude = await CLIAvailability.claudeAvailable()
            let hasCodex  = await CLIAvailability.codexAvailable()
            await MainActor.run {
                if hasClaude { EnabledModesStore.shared.autoEnableIfNotExplicitlyDisabled(.claudeCode) }
                if hasCodex  { EnabledModesStore.shared.autoEnableIfNotExplicitlyDisabled(.codex) }
            }
        }

        Task.detached(priority: .utility) {
            await ProviderPresetRegistry.shared.refreshFromRemote()
        }
    }

    private func startStandaloneHooks() {
        ClaudeCodeClient().warmupResident()   // ⭐ 启动预热常驻 claude 进程（spawn + 鉴权握手挪到后台），首次对话也秒回

        // 任务回复摘要卡片 —— 监听 HermesPetResponseReady 自驱（v1.2.7-dev）
        self.responseSummaryController = ResponseSummaryWindowController()

        // Permission hook server + Claude / Codex CLI hook 安装。
        // 不论 permissionUIEnabled 开关如何，server 都启动（端口固定后才能写 hook 配置）
        // 由 ChatViewModel.permissionUIEnabled didSet 控制是否真注入 hook 到 ~/.claude/settings.json
        do {
            try PermissionHookServer.shared.start()
            // 如果用户上次启用着，立即注入 hook（用户开关同步在 ChatViewModel didSet）
            if UserDefaults.standard.bool(forKey: "permissionUIEnabled") {
                let port = PermissionHookServer.shared.port
                if port > 0 {
                    PermissionHookInstaller.installClaudeHook(port: port)
                    PermissionHookInstaller.installCodexHook(port: port)
                } else {
                    // server start 异步绑定端口，延迟到下一个 runloop 再写
                    DispatchQueue.main.async {
                        let p = PermissionHookServer.shared.port
                        if p > 0 {
                            PermissionHookInstaller.installClaudeHook(port: p)
                            PermissionHookInstaller.installCodexHook(port: p)
                        }
                    }
                }
            }
        } catch {
            NSLog("[PermissionHookServer] start failed: %@", "\(error)")
        }
    }

    private func observeWorkstationActivity() {
        let hostLaunch = NSRunningApplication.runningApplications(withBundleIdentifier: WorkstationHost.identifier)
            .first { app in
                guard let host = app.bundleURL?.resolvingSymlinksInPath() else { return false }
                return Bundle.main.bundleURL.resolvingSymlinksInPath().path.hasPrefix(host.path + "/")
            }?.launchDate
        CFNotificationCenterAddObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), nil,
            { _, _, _, _, _ in
                NotificationCenter.default.post(name: .init("HermesPetWorkstationActivity"), object: nil)
            },
            "com.ctyun.yunbao.activity" as CFString, nil, .deliverImmediately
        )
        NotificationCenter.default.addObserver(
            forName: .init("HermesPetWorkstationActivity"), object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                AppDelegate.refreshWorkstationActivity(hostLaunch: hostLaunch, restoring: false)
            }
        }
        AppDelegate.refreshWorkstationActivity(hostLaunch: hostLaunch, restoring: true)
    }

    private static func refreshWorkstationActivity(hostLaunch: Date?, restoring: Bool) {
        let url = CompanionStorage.root.appendingPathComponent("workstation-activity.json")
        guard let report = workstationActivity.consumeFile(url, hostLaunch: hostLaunch, restoring: restoring) else { return }
        IslandWorkCardController.shared?.display(report, restoring: restoring)
        CtyunPetOverlay.shared.display(report)
        if !restoring && report.announcesCompletion { SoundManager.play(.voiceFinish) }
    }

    /// The main composer owns attachments, dictation and suggested drafts.
    /// No secondary conversation is created by an embedded input gesture.
    private func wireWorkstationInput() {
        let center = NotificationCenter.default
        center.addObserver(forName: .init("HermesPetPetFilesDropped"), object: nil, queue: .main) { [weak self] note in
            guard let paths = note.userInfo?["paths"] as? [String], !paths.isEmpty else { return }
            MainActor.assumeIsolated {
                self?.openWorkstation(inbox: ["action": "attach", "files": paths], focusReason: "file_drop")
            }
        }
        for (event, action) in [("HermesPetVoiceFinished", "voice"), ("YunbaoSuggestedDraft", "draft")] {
            center.addObserver(forName: .init(event), object: nil, queue: .main) { [weak self] note in
                let text = (note.userInfo?["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                MainActor.assumeIsolated {
                    if text.isEmpty {
                        center.post(name: .init("HermesPetScreenshotAdded"), object: nil,
                                    userInfo: ["text": L("vm.banner.voice.notHeard"), "count": 0])
                        return
                    }
                    self?.openWorkstation(inbox: ["action": action, "text": text], focusReason: "user_gesture")
                }
            }
        }
    }

    /// 陈列页点了某 workflow → 激活它 + 唤起聊天窗（关着就先开），让用户在输入栏喂内容。
    @objc private func handleActivateWorkflow(_ note: Notification) {
        guard let id = note.userInfo?["id"] as? String, let vm = viewModel else { return }
        if ChatWindowController.shared?.isVisible != true { toggleChatWindow() }
        vm.activateWorkflow(id)
    }

    @objc private func handleEnterWritingMode() {
        guard let vm = viewModel else { return }
        if ChatWindowController.shared?.isVisible == true {
            vm.isWritingMode = true
        } else {
            toggleWritingMode()   // 没开聊天窗 → 先开再进写作模式
        }
    }

    /// App 退出前：杀掉所有还在跑的 Claude/Codex 子进程，避免僵尸进程
    func applicationWillTerminate(_ notification: Notification) {
        // 先关 ReasoningProxy（OpenCodeServerManager 之前关，让正在 forward 的请求有机会收尾）
        if !AppDelegate.isEmbeddedInWorkstation { ReasoningProxy.shared.stop() }
        // 优雅 terminate opencode server（让它有机会 flush SQLite）
        if !AppDelegate.isEmbeddedInWorkstation { OpenCodeServerManager.shared.terminate() }
        // 我们 spawn 的 hermes gateway 也一起停（外部管理的会自动跳过，详见 HermesGatewayManager.terminate()）
        if !AppDelegate.isEmbeddedInWorkstation { HermesGatewayManager.shared.terminate() }
        let count = SubprocessRegistry.shared.runningCount
        if count > 0 {
            print("[Lifecycle] 退出时清理 \(count) 个未结束的子进程")
        }
        SubprocessRegistry.shared.terminateAll()
        // 让 ActivityRecorder 把当前会话落盘
        ActivityRecorder.shared.stop()
    }

    /// Clawd 桌面漫步上单击 / 双击都会触发此通知，统一回到打开聊天窗口
    /// ⭐ 点 Dock 云宝图标 → 恢复聊天窗。macOS 不会自动弹回最小化窗口，必须 app 自己处理：
    /// 最小化在 Dock 的先 `deminiaturize` 弹回（触发 windowDidDeminiaturize 还原层级/让位）；否则走正常呼出。
    /// （桌宠/刘海最小化后消失是设计，恢复入口就靠点 Dock 图标这一处。）
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard !AppDelegate.isEmbeddedInWorkstation else { return false }
        if let win = chatWindow, win.isMiniaturized {
            win.deminiaturize()
        } else {
            handleOpenChatRequested(Notification(name: .init("HermesPetOpenChatRequested")))
        }
        return true
    }

    @objc private func handleOpenChatRequested(_ note: Notification) {
        guard !AppDelegate.isEmbeddedInWorkstation else { return }
        // 如果当前没在 chat 窗口（比如断连状态），同时检查一次连接
        if let vm = viewModel, case .disconnected = vm.connectionStatus {
            vm.checkConnection()
        }
        // 已显示则不重复打开（toggle 会反向收起），只在隐藏时才呼出
        if chatWindow?.isVisible == true { return }
        toggleChatWindow()
    }

    /// 内嵌桌宠的用户手势专用入口。只允许真实点击唤起母应用，避免后台通知夺回焦点。
    @objc private func handleOpenWorkstationRequested(_ note: Notification) {
        guard AppDelegate.isEmbeddedInWorkstation else {
            handleOpenChatRequested(note)
            return
        }
        let reason = (note.userInfo?["reason"] as? String) ?? "user_gesture"
        if let destination = note.userInfo?["destination"] as? String, destination != "workstation" {
            // 导航与附件分别保存。菜单跳转不覆盖尚待工作台接收的文件或文字。
            let url = CompanionStorage.root.appendingPathComponent("workstation-navigation.txt")
            do {
                try destination.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                NSAlert(error: error).runModal()
                return
            }
        }
        openWorkstation(focusReason: reason)
    }

    /// AI 回复完成时的音效反馈（跟按住语音的 "duang" 区分）
    @objc private func handleTaskFinishedSound(_ note: Notification) {
        let success = (note.userInfo?["success"] as? Bool) ?? false
        guard success else { return }   // 失败/取消静默，避免烦人
        SoundManager.play(.voiceFinish)
    }

    @objc func toggleFromMenuBar() {
        toggleChatWindow()
    }

    /// 菜单栏图标的点击分发：
    /// - 左键 / 单击：切换聊天窗口（保留原有快捷行为）
    /// - 右键 / Control+左键：弹出菜单（截屏、退出 等）
    @objc func handleStatusItemClick(_ sender: Any?) {
        guard let event = NSApp.currentEvent else {
            toggleChatWindow()
            return
        }
        let isRightClick = event.type == .rightMouseUp
            || (event.type == .leftMouseUp && event.modifierFlags.contains(.control))
        if isRightClick {
            showStatusMenu()
        } else {
            toggleChatWindow()
        }
    }

    /// 在菜单栏图标下方弹出菜单（用完即清，避免左键也被劫持）
    private func showStatusMenu() {
        let menu = AppDelegate.isEmbeddedInWorkstation
            ? CtyunPetOverlay.shared.makeWorkstationMenu()
            : makeStandaloneStatusMenu()
        statusItem?.menu = menu
        statusItem?.button?.performClick(nil)
        statusItem?.menu = nil
    }

    private func makeStandaloneStatusMenu() -> NSMenu {
        let menu = NSMenu()

        let openItem = NSMenuItem(title: L("app.menu.toggleChat"), action: #selector(toggleFromMenuBar), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)

        let captureItem = NSMenuItem(title: L("app.menu.capture"), action: #selector(menuCaptureScreen), keyEquivalent: "")
        captureItem.target = self
        menu.addItem(captureItem)

        menu.addItem(.separator())

        let briefingItem = NSMenuItem(title: L("app.menu.briefing"), action: #selector(menuGenerateBriefing), keyEquivalent: "")
        briefingItem.target = self
        menu.addItem(briefingItem)

        let reviewItem = NSMenuItem(title: L("app.menu.review"), action: #selector(menuGeneratePeriodicReview), keyEquivalent: "")
        reviewItem.target = self
        menu.addItem(reviewItem)

        let onboardingItem = NSMenuItem(title: L("app.menu.onboarding"), action: #selector(menuShowOnboarding), keyEquivalent: "")
        onboardingItem.target = self
        menu.addItem(onboardingItem)

        let exportPinsItem = NSMenuItem(title: L("app.menu.exportPins"), action: #selector(menuExportPins), keyEquivalent: "")
        exportPinsItem.target = self
        exportPinsItem.isEnabled = !PinStore.shared.pins.isEmpty
        menu.addItem(exportPinsItem)

        let notesItem = NSMenuItem(title: L("notes.menu.openNotes"), action: #selector(menuOpenNotes), keyEquivalent: "")
        notesItem.target = self
        menu.addItem(notesItem)

        // 舰队工作流（实验）—— Clawd 当队长，把任务拆成多路子 Agent 并行干，再汇总
        let fleetItem = NSMenuItem(title: "🚀 舰队工作流（实验）", action: #selector(menuOpenFleet), keyEquivalent: "")
        fleetItem.target = self
        menu.addItem(fleetItem)

        // 打开云宝工作台——统一入口，取代桌宠自带的实验工作台
        let workbenchItem = NSMenuItem(title: "🛠 打开云宝工作台", action: #selector(menuOpenWorkbench), keyEquivalent: "")
        workbenchItem.target = self
        menu.addItem(workbenchItem)

        // AI 看屏幕 / 接管窗口（v1.6，实验性功能——仅在设置→实验性 打开后才出现）
        if ExperimentalStore.shared.screenTakeoverEnabled {
            if ScreenTakeoverController.shared.isActive {
                let stopItem = NSMenuItem(title: "⏹ 停止接管", action: #selector(menuStopTakeover), keyEquivalent: "")
                stopItem.target = self
                menu.addItem(stopItem)
            } else {
                let takeoverItem = NSMenuItem(title: "🦞 接管一个窗口…", action: #selector(menuStartTakeover), keyEquivalent: "")
                takeoverItem.target = self
                menu.addItem(takeoverItem)
            }

            let styleItem = NSMenuItem(title: "✏️ 设置回复风格…", action: #selector(menuSetReplyStyle), keyEquivalent: "")
            styleItem.target = self
            menu.addItem(styleItem)
        }

        menu.addItem(.separator())

        // 独立版才允许检查自己的更新。内嵌桌宠由工作台整体构建和替换，
        // 绝不能连接 HermesPet 上游并把外部 app 安装进工作台。
        if !AppDelegate.isEmbeddedInWorkstation {
            let checker = UpdateChecker.shared
            let updateTitle: String
            if checker.hasUpdate, let v = checker.latestVersion {
                updateTitle = L("app.menu.update.available", v)
            } else {
                updateTitle = L("app.menu.update.check", checker.currentVersion)
            }
            let updateItem = NSMenuItem(title: updateTitle, action: #selector(menuCheckUpdate), keyEquivalent: "")
            updateItem.target = self
            menu.addItem(updateItem)
            menu.addItem(.separator())
        }

        menu.addPetQuitItem(title: L("app.menu.quit"))

        return menu
    }

    @objc private func menuCaptureScreen() {
        captureScreenAndAttach()
    }

    @objc private func menuOpenNotes() {
        toggleWritingMode()
    }

    @objc private func menuOpenFleet() {
        guard let vm = viewModel else { return }
        FleetTheaterController.shared.present(vm: vm)
    }

    /// 桌宠右键「打开笔记」→ 唤起工作台 + inbox 捎带 open_notes 指令（云宝定制 #56 A'）
    @objc private func handleOpenWorkstationNotes() {
        openWorkstation(inbox: ["action": "open_notes"])
    }

    @objc private func menuOpenWorkbench() {
        // ⭐ 统一入口：打开云宝工作台（Clutch 三栏主窗），不再弹桌宠自带的实验工作台。
        // 「工作空间/项目」由云宝工作台左栏承载（goal：一个产品 = 云宝工作台）。
        openWorkstation()
    }

    /// 工作台「指挥」监听：工作台 post 指令通知 → 用选定 mode 调 AI，把该 tab 文件夹注入为工作目录。
    /// 解耦（不让工作台持 vm 引用）；AI 干活的工具事件经 HermesPetToolStarted/Ended 通知自动回流工作台面板（决策 #13）。
    /// closure 走 NotificationCenter Sendable 上下文 → `MainActor.assumeIsolated` hop（决策 #5）。
    private func setupWorkbenchCommandListener() {
        NotificationCenter.default.addObserver(forName: .init("HermesPetWorkbenchCommand"), object: nil, queue: .main) { [weak self] note in
            // 决策 #5：先在 Sendable 上下文抽出 String 值，别把 task-isolated `note` 带进 assumeIsolated
            let info = note.userInfo
            guard let prompt = info?["prompt"] as? String,
                  let dir = info?["directory"] as? String,
                  let modeRaw = info?["mode"] as? String,
                  let tag = info?["sessionTag"] as? String else { return }
            let history = info?["history"] as? String ?? ""
            MainActor.assumeIsolated {
                guard let self, let vm = self.viewModel, let mode = AgentMode(rawValue: modeRaw) else { return }
                self.runWorkbenchCommand(vm: vm, prompt: prompt, history: history, directory: dir, mode: mode, tag: tag)
            }
        }
    }

    private func runWorkbenchCommand(vm: ChatViewModel, prompt: String, history: String, directory: String, mode: AgentMode, tag: String) {
        // 重启后回灌的历史段落（只有磁盘恢复的 tab 首次发送才非空）
        let historySection = history.isEmpty ? "" : """

        以下是你和用户之前的对话记录（供你接上上下文，不要重复回答，也不要复述）：
        \(history)

        """
        let full = """
        你的工作目录是：\(directory)
        \(historySection)
        用户要求：\(prompt)

        请直接在上面这个目录里操作文件（读写都用该目录下的绝对路径），不要反问要不要做、直接动手。完成后用一两句话说明你做了什么。
        """
        NotificationCenter.default.post(name: .init("HermesPetTaskStarted"), object: nil)   // 全局：灵动岛进度
        // ⭐ 审计 #7：再发一条**带 tag 的**工作台专属 task 通知，让工作台只认发起命令的那个 tab。
        // 否则工作台监听全局 TaskStarted/Finished，舰队/工作流/早报等任何地方的 AI 活动都会冲乱它的 tab。
        NotificationCenter.default.post(name: .init("HermesPetWorkbenchTaskStarted"), object: nil, userInfo: ["tag": tag])
        Task { @MainActor in
            do {
                for try await chunk in vm.streamOneShotAsk(prompt: full, modeOverride: mode,
                                                           recordToActivity: false, injectMemory: false,
                                                           sessionTag: tag, workingDirectory: directory) {
                    // AI 流式吐的文字 → 按 tag 回流工作台右栏渲染（工具事件另走全局通知）
                    NotificationCenter.default.post(name: .init("HermesPetWorkbenchReply"), object: nil,
                                                    userInfo: ["tag": tag, "delta": chunk])
                }
                NotificationCenter.default.post(name: .init("HermesPetTaskFinished"), object: nil, userInfo: ["success": true])
                NotificationCenter.default.post(name: .init("HermesPetWorkbenchTaskFinished"), object: nil, userInfo: ["tag": tag, "success": true])
            } catch {
                // 失败原因也回流，让用户在右栏直接看到（否则面板瞬间回到「待命中」，错误被吞）
                NotificationCenter.default.post(name: .init("HermesPetWorkbenchReply"), object: nil,
                                                userInfo: ["tag": tag, "delta": "\n\n⚠️ 出错了：\(error.localizedDescription)"])
                NotificationCenter.default.post(name: .init("HermesPetTaskFinished"), object: nil, userInfo: ["success": false])
                NotificationCenter.default.post(name: .init("HermesPetWorkbenchTaskFinished"), object: nil, userInfo: ["tag": tag, "success": false])
            }
        }
    }

    /// 切聊天窗的「写作模式」(三栏:文件侧栏 + 文档画布 + 对话)。聊天窗没开就先开再进。
    private func toggleWritingMode() {
        guard let vm = viewModel else { return }
        if ChatWindowController.shared?.isVisible == true {
            vm.isWritingMode.toggle()
        } else {
            toggleChatWindow()
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 450_000_000)   // 等展开动画结束(isAnimating 清掉)再放大
                self?.viewModel?.isWritingMode = true
            }
        }
    }

    /// 🦞 接管一个窗口（弹窗口选择菜单 → 选自动盯防 / 手动指挥）。
    @objc private func menuStartTakeover() {
        guard let vm = viewModel else { return }
        ScreenTakeoverController.shared.presentStarterMenu(viewModel: vm)
    }

    @objc private func menuStopTakeover() {
        ScreenTakeoverController.shared.stop()
    }

    /// ✏️ 设置「回复风格说明」—— 注入自动回复 prompt，让回复更像用户本人。
    @objc private func menuSetReplyStyle() {
        let alert = NSAlert()
        alert.messageText = "设置回复风格"
        alert.informativeText = "用一两句话描述你说话的风格（自动回复会模仿）。\n例如：口语化、简短、爱用「哈哈」、少用句号、偶尔带 emoji。"
        let tf = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 60))
        tf.stringValue = ReplyStyleStore.shared.styleDescription
        tf.placeholderString = "我说话的风格是…"
        tf.lineBreakMode = .byWordWrapping
        tf.usesSingleLineMode = false
        tf.cell?.wraps = true
        tf.cell?.isScrollable = false
        alert.accessoryView = tf
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        ReplyStyleStore.shared.styleDescription = tf.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        NotificationCenter.default.post(
            name: .init("HermesPetClawdBubble"),
            object: nil,
            userInfo: ["text": "回复风格已保存 ✏️", "duration": 2.5]
        )
    }

    @objc private func menuGenerateBriefing() {
        guard let vm = viewModel else { return }
        MorningBriefingService.shared.generateNow(viewModel: vm)
    }

    @objc private func menuGeneratePeriodicReview() {
        guard let vm = viewModel else { return }
        PeriodicReviewService.shared.generateNow(viewModel: vm)
    }

    /// 手动唤出新手引导（老用户也能"重看引导"；新用户首启自动弹）
    @objc private func menuShowOnboarding() {
        guard let vm = viewModel else { return }
        vm.showOnboarding = true
        if chatWindow?.isVisible != true { toggleChatWindow() }
    }

    @objc private func menuExportPins() {
        PinCardController.shared.exportAllPinsToMarkdown()
    }

    /// 菜单栏「检查更新」点击：
    /// - 有新版 → 直接调 downloadAndInstall 一键流程
    /// - 没新版 / 没检查过 → 触发 silently=false 检查，结果通过 alert 反馈
    @objc private func menuCheckUpdate() {
        guard !AppDelegate.isEmbeddedInWorkstation else { return }
        let checker = UpdateChecker.shared
        if checker.hasUpdate {
            Task { @MainActor in await checker.downloadAndInstall() }
        } else {
            Task { @MainActor in
                await checker.check(silently: false)
                if checker.hasUpdate {
                    // 检查后发现有新版 → 直接弹窗确认是否下载
                    let alert = NSAlert()
                    alert.messageText = L("app.alert.update.found.title", checker.latestVersion ?? "")
                    alert.informativeText = L("app.alert.update.found.message", checker.currentVersion)
                    alert.alertStyle = .informational
                    alert.addButton(withTitle: L("app.alert.update.found.install"))
                    alert.addButton(withTitle: L("app.alert.update.found.later"))
                    if alert.runModal() == .alertFirstButtonReturn {
                        await checker.downloadAndInstall()
                    }
                } else {
                    let alert = NSAlert()
                    alert.messageText = L("app.alert.update.latest.title")
                    alert.informativeText = L("app.alert.update.latest.message", checker.currentVersion)
                    if let err = checker.lastError {
                        alert.informativeText = err
                        alert.alertStyle = .warning
                    }
                    alert.addButton(withTitle: L("app.alert.update.latest.ok"))
                    alert.runModal()
                }
            }
        }
    }

    /// ⭐ 云宝工作台整合：桌宠/灵动岛/热键/菜单的"打开对话"全部汇聚到这里。
    /// 不再开云宝自带聊天窗，改为唤起外部「云宝工作台.app」——全局唯一对话框（Clutch 三栏）。
    private func toggleChatWindow() {
        // Status item, notch and mini pill are explicit taps. A plain Reopen
        // deliberately does not unminimize a workstation in the background.
        openWorkstation(focusReason: AppDelegate.isEmbeddedInWorkstation ? "user_gesture" : nil)
    }

    /// 唤起并前置「云宝工作台.app」；可选把数据写进收件箱供工作台读取（拖文件/语音转写）。
    private func openWorkstation(
        inbox: [String: Any]? = nil,
        focusReason: String? = nil
    ) {
        guard let host = WorkstationHost.application else {
            NSLog("[Workstation] No matching host for this companion")
            return
        }
        if let inbox = inbox {
            let dir = CompanionStorage.root
            // One atomic file per action. The sidecar reads by creation
            // sequence, so rapid drops never overwrite pending dictation.
            let now = Date().timeIntervalSince1970
            let name = "workstation-inbox-\(Int64(now * 1_000_000))-\(UUID().uuidString).json"
            var payload = inbox
            payload["ts"] = now
            if let paths = inbox["files"] as? [String] {
                payload["directories"] = paths.filter { path in
                    var directory: ObjCBool = false
                    return FileManager.default.fileExists(atPath: path, isDirectory: &directory) && directory.boolValue
                }
            }
            do {
                let data = try JSONSerialization.data(withJSONObject: payload)
                try data.write(to: dir.appendingPathComponent(name), options: .atomic)
            } catch {
                NSAlert(error: error).runModal()
                return
            }
        }
        // Reopen 本身不能一概恢复窗口，否则 helper 的后台健康检查会让已最小化的工作台抢前台。
        // 只有桌宠真实点击/拖放等用户手势写一次性 marker，Tauri 收到 Reopen 后才恢复主窗。
        if let focusReason {
            let markerURL = CompanionStorage.root
                .appendingPathComponent("workstation-focus-request.json")
            let marker: [String: Any] = [
                "reason": focusReason,
                "ts": Date().timeIntervalSince1970,
            ]
            do {
                let data = try JSONSerialization.data(withJSONObject: marker, options: [])
                try data.write(to: markerURL, options: .atomic)
            } catch {
                NSAlert(error: error).runModal()
                return
            }
        }
        // ⚠️ 决策 #22：openApplication(completionHandler:) 的回调闭包被推断为 @MainActor，
        // 但 LaunchServices 在后台队列回调 → swift_task_isCurrentExecutor 断言 → SIGTRAP 必崩。
        // 改用同步无回调的 open(_:)（打开 .app 天然激活并置前；已运行则前置），零 isolation 风险。
        if !NSWorkspace.shared.open(host) {
            NSLog("[Workstation] Unable to activate owning application")
        }
    }

    /// 新用户首次引导：仅"真·新用户"显示（老用户静默标记跳过，不打扰）。
    /// 真·新用户 = 没配过任何后端 + 没有带消息的对话。判定为新用户就显示引导 + 自动把聊天窗弹一次。
    private func maybeShowOnboarding(vm: ChatViewModel) {
        let d = UserDefaults.standard
        guard !d.bool(forKey: "onboardingCompleted") else { return }

        let hasProvider = !((d.string(forKey: "directAPIProviderID") ?? "").isEmpty)
        let hasHermesKey = !((d.string(forKey: "apiKey") ?? "").isEmpty)
        let hasLegacyDirectKey = !((d.string(forKey: "directAPIKey") ?? "").isEmpty)
        // ⚠️ 新用户首启会自动建一个「只含 assistant 欢迎语」的默认对话（见 ChatViewModel.init 的
        // firstLaunch greeting），所以"聊过天 = 老用户"必须看**用户真正发过消息**(role == .user)，
        // 不能用 `!messages.isEmpty` —— 否则那条欢迎语本身就让 hasConversation=true，每个新装用户
        // 都被误判成老用户、引导永远不弹（v1.2.14 起的隐藏 bug，v1.2.15 修复）。
        let hasConversation = vm.conversations.contains { conv in
            conv.messages.contains { $0.role == .user }
        }
        if hasProvider || hasHermesKey || hasLegacyDirectKey || hasConversation {
            d.set(true, forKey: "onboardingCompleted")   // 老用户：静默跳过
            return
        }

        vm.showOnboarding = true
        // 自动把聊天窗弹出来一次（新用户大概率还不知道点胶囊能呼出）。延迟到灵动岛/桌宠都就位后。
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self = self, self.chatWindow?.isVisible != true else { return }
            self.toggleChatWindow()
        }
    }

    // MARK: - 语音输入（push-to-talk）

    /// Cmd+Shift+V 按下：请求权限后启动录音。第一次按会弹麦克风 / 语音识别权限框。
    private func startVoiceInput() {
        // 防抖：如果已经在听写，忽略重复按下
        guard !VoiceInputController.shared.isListening else { return }
        // 互斥：语音陪聊(⌘⇧L)进行中忽略 push-to-talk，避免两个 AVAudioEngine 争抢同一输入设备
        guard !VoiceChatController.isSessionActive else { return }

        Task { @MainActor in
            let (granted, errorMessage) = await VoiceInputController.shared.requestPermissions()
            if granted {
                // Apple Intelligence 风格光环 + duang 音效，显示在录音前
                IntelligenceOverlayController.shared.show()
                _ = VoiceInputController.shared.startListening()
            } else {
                NotificationCenter.default.post(
                    name: .init("HermesPetScreenshotAdded"),
                    object: nil,
                    userInfo: ["text": L("app.banner.voice.failed", errorMessage ?? L("app.banner.voice.cannotStart")), "count": 0]
                )
            }
        }
    }

    /// Cmd+Shift+V 松开：停止录音，把最终识别文字交给 ViewModel 自动发送
    private func stopVoiceInputAndSend() {
        guard VoiceInputController.shared.isListening else { return }
        IntelligenceOverlayController.shared.hide()
        // stopListening 现为 async（松手后等 isFinal 把最后半句补全、治吞字）→ 包进 Task，不阻塞主线程。
        // 已在 @MainActor 上下文构造，Task{@MainActor in} 起点即主线程，不触发执行器断言（守决策 #22）。
        // ⭐ 不再调 submitVoiceInput：识别结果已由 ChatViewModel 的 HermesPetVoicePartial 观察者实时灌
        //    输入框（边说边显示 + 动态修正）；stopListening 内部 post 的 HermesPetVoiceFinished 触发
        //    最终填充 + 开窗 + 抢焦点。这里只负责停录。
        Task { @MainActor in
            _ = await VoiceInputController.shared.stopListening()
        }
    }

    /// Cmd+Shift+P 全局热键调用：把当前对话**最后一条 assistant 消息**钉到桌面。
    /// 找不到（对话还没回复 / 仍在流式生成）→ 通过截图通知通道弹灵动岛提示
    private func pinLastAssistantAnswer() {
        guard let vm = viewModel else { return }
        let active = vm.conversations.first(where: { $0.id == vm.activeConversationID })

        // 找最后一条 assistant + 非流式 + content 不空的消息
        let target = active?.messages
            .reversed()
            .first(where: { $0.role == .assistant && !$0.isStreaming && !$0.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })

        guard let msg = target, let conv = active else {
            NotificationCenter.default.post(
                name: .init("HermesPetScreenshotAdded"),
                object: nil,
                userInfo: ["text": L("app.banner.pin.none"), "count": 0]
            )
            return
        }

        let result = PinCardController.pin(
            content: msg.content,
            mode: conv.mode,
            conversationID: conv.id,
            messageID: msg.id
        )
        let msgText: String
        switch result {
        case .added:     msgText = L("app.banner.pin.added")
        case .duplicate: msgText = L("app.banner.pin.duplicate")
        case .full:      msgText = L("app.banner.pin.full")
        }
        NotificationCenter.default.post(
            name: .init("HermesPetScreenshotAdded"),
            object: nil,
            userInfo: ["text": msgText, "count": 0]
        )
    }

    /// Cmd+Shift+J 全局热键调用：截当前屏幕并附加到聊天框。
    /// 不主动打开窗口 —— 灵动岛弹一个「截图已添加」通知，用户想看再点开。
    private func captureScreenAndAttach() {
        guard let vm = viewModel else { return }
        let chatWindow = self.chatWindow
        let wasVisible = chatWindow?.isVisible ?? false

        vm.captureScreenAndAttach { [weak chatWindow] hide, done in
            // 只在原本就开着的情况下才隐藏/恢复，否则全程不打扰
            guard wasVisible else { done(); return }
            if hide {
                // hide 是 0.22s 退出动画，必须等动画 completion 才能截图
                chatWindow?.hide { done() }
            } else {
                let anchor: NSView? = self.islandController?.pillWindow.contentView ?? self.statusItem?.button
                chatWindow?.show(near: anchor)
                done()   // 恢复不需要等
            }
        }
    }

    // MARK: - Polling

    private var iconTimer: Timer?

    private func startPolling() {
        updateAll()
        iconTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.updateAll()
            }
        }
    }

    private func updateAll() {
        guard let vm = viewModel else { return }

        // Update menu bar icon color
        if let button = statusItem?.button {
            button.image = monsterMenuBarImage
            switch vm.connectionStatus {
            case .connected, .unknown:
                // 正常状态：不染色 → template 图自动按浅色/深色菜单栏切换黑白
                button.contentTintColor = nil
            case .disconnected:
                // 仅断开时染红做警示
                button.contentTintColor = .systemRed
            }
        }

        // Update Dynamic Island status — 直接 post 通知，大灵动岛（onReceive）和 mini 胶囊都监听这个。
        // 不再走 islandController?.updateStatus（mini 模式无大灵动岛会漏掉状态更新）。
        NotificationCenter.default.post(
            name: .init("HermesPetStatusChanged"),
            object: nil,
            userInfo: ["status": vm.connectionStatus]
        )
    }


    /// 用点阵画出 App 图标小怪兽的极简头像版（圆脑袋 + 两只小眼），返回 template NSImage。
    /// 8×7 网格，每格 2pt → 16×14pt，正好填满菜单栏图标高度，小尺寸下最清晰耐看。
    /// "1" = 实心像素，"0" = 透明（眼睛是挖空，菜单栏背景透出来）。
    /// 第 0 行在顶部（flipped:false 下 y 要翻转）。
    private static func makeMonsterMenuBarImage() -> NSImage {
        let rows = [
            "01111110",
            "11111111",
            "11011011",
            "11111111",
            "11111111",
            "11111111",
            "01111110",
        ]
        let cols = rows[0].count
        let lines = rows.count
        let cell: CGFloat = 2
        let size = NSSize(width: CGFloat(cols) * cell, height: CGFloat(lines) * cell)

        let image = NSImage(size: size, flipped: false) { _ in
            NSColor.black.setFill()
            for (r, line) in rows.enumerated() {
                let y = CGFloat(lines - 1 - r) * cell   // 第 0 行画在最上面
                for (c, ch) in line.enumerated() where ch == "1" {
                    let rect = NSRect(x: CGFloat(c) * cell, y: y, width: cell, height: cell)
                    NSBezierPath(rect: rect).fill()
                }
            }
            return true
        }
        image.isTemplate = true   // 关键：菜单栏自动适配明暗 + 支持 contentTintColor 染色
        return image
    }
}
