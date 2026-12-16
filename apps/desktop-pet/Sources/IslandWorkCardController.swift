import AppKit
import SwiftUI

/// 「灵动岛工作信息卡」—— hover 灵动岛时，刘海下方丝滑滑出一张紧凑卡，
/// 显示**当前任务进展 + 后台对话 + 最近回复摘要**。补上「关了系统信息后 hover 一片空白」的体验缺口。
///
/// **为什么独立窗口**：灵动岛 NSWindow 一旦 setFrame 改尺寸，macOS 26 上 NSHostingView 反推几何 →
/// NSException 必崩（决策 #1/#6）。所以 hover 想展示多行信息只能走独立窗口，范式完全照搬
/// `SystemStatsPanelController`（NSHostingController + sizingOptions=[] + 顶满屏幕物理顶 + 黑色融合刘海）。
///
/// **与系统信息面板的分工（不打架）**：二者都监听灵动岛 hover；本卡只在「系统信息开关**关闭**」时弹
/// （此时 `SystemStatsPanelController` 不弹、hover 下方本是空白，由本卡补位）。开着系统信息时让位给它。
@MainActor
final class IslandWorkCardController {
    static var shared: IslandWorkCardController?

    private let window: NSWindow
    private let state = IslandWorkInfoState.shared
    /// 内容区固定高（让位区之外）：容下 mode 行 + 任务行 + 后台行 + 摘要行，克制不臃肿。
    private let contentHeight: CGFloat = AppDelegate.isEmbeddedInWorkstation ? 70 : 118

    // hover 接力：灵动岛在 hover 或卡片自身在 hover，都算"应显示"
    private var islandHovering = false
    private var panelHovering = false
    private var hideWork: DispatchWorkItem?
    private var showWork: DispatchWorkItem?
    /// 悬停多久才弹（鼠标到刘海/胶囊几乎立即下来，跟手）
    private let showDelay: TimeInterval = 0.1

    /// 卡片宽 = 灵动岛真实窗宽（刘海核心宽 + 80），与灵动岛本体严格同宽 → 卡顶接胶囊底无"肩膀"、视觉连贯。
    /// （原 +48 外扩比 idle 胶囊宽出一截，hover 弹卡时左右露肩显割裂，去掉。）
    private func cardWidth(on screen: NSScreen) -> CGFloat {
        let notchW: CGFloat
        if screen.safeAreaInsets.top > 0,
           let l = screen.auxiliaryTopLeftArea,
           let r = screen.auxiliaryTopRightArea {
            notchW = r.minX - l.maxX
        } else {
            notchW = 180
        }
        return max(260, notchW + 80)
    }

    init() {
        let win = TopMergedStatsPanel(
            contentRect: NSRect(x: 0, y: 0, width: 280, height: contentHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        win.level = HermesWindowLevel.dynamicIsland
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = false
        win.ignoresMouseEvents = false
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        win.isReleasedWhenClosed = false
        win.alphaValue = 0
        win.isFloatingPanel = true
        win.hidesOnDeactivate = false
        self.window = win

        // 决策 #6：NSHostingController + sizingOptions=[]，禁 SwiftUI 反推 setFrame；autoresizingMask 补回避免内容偏移。
        let host = NSHostingController(rootView: IslandWorkCardRoot(state: state))
        if #available(macOS 13.0, *) { host.sizingOptions = [] }
        host.view.wantsLayer = true
        host.view.layer?.backgroundColor = NSColor.clear.cgColor
        win.contentViewController = host
        host.view.autoresizingMask = [.width, .height]
        win.setContentSize(NSSize(width: 280, height: contentHeight))

        Self.shared = self
        positionUnderIsland()

        let nc = NotificationCenter.default
        nc.addObserver(forName: .init("HermesPetGeometry"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.positionUnderIsland() }
        }
        // 灵动岛 hover 进出
        nc.addObserver(forName: .init("HermesPetIslandHoverChanged"), object: nil, queue: .main) { [weak self] note in
            let hovering = (note.userInfo?["hovering"] as? Bool) ?? false
            MainActor.assumeIsolated { self?.islandHovering = hovering; self?.evaluate() }
        }
        // 卡片自身 hover（鼠标从灵动岛滑下来落到卡上）→ 接力，避免一离岛就消失
        nc.addObserver(forName: .init("HermesPetWorkCardHover"), object: nil, queue: .main) { [weak self] note in
            let hovering = (note.userInfo?["hovering"] as? Bool) ?? false
            MainActor.assumeIsolated { self?.panelHovering = hovering; self?.evaluate() }
        }

        // ── 数据源（全是现成通知，不碰 ChatViewModel）──
        nc.addObserver(forName: .init("HermesPetModeChanged"), object: nil, queue: .main) { [weak self] note in
            let raw = note.userInfo?["mode"] as? String
            MainActor.assumeIsolated {
                if let raw { self?.state.modeRaw = raw }
            }
        }
        nc.addObserver(forName: .init("HermesPetTaskStarted"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.state.taskActive = true
                self.state.toolName = ""; self.state.toolArg = ""
                self.state.stepStarted = 0; self.state.stepEnded = 0
                self.state.taskStartedAt = Date()
            }
        }
        nc.addObserver(forName: .init("HermesPetToolStarted"), object: nil, queue: .main) { [weak self] note in
            let name = note.userInfo?["name"] as? String
            let arg = (note.userInfo?["arg"] as? String) ?? ""
            MainActor.assumeIsolated {
                guard let self else { return }
                self.state.stepStarted += 1
                if let name { self.state.toolName = name }
                self.state.toolArg = arg
            }
        }
        nc.addObserver(forName: .init("HermesPetToolEnded"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.state.stepEnded += 1 }
        }
        nc.addObserver(forName: .init("HermesPetTaskFinished"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.state.taskActive = false
                self.state.taskStartedAt = nil
            }
        }
        nc.addObserver(forName: .init("HermesPetBackgroundStreamingChanged"), object: nil, queue: .main) { [weak self] note in
            let count = (note.userInfo?["count"] as? Int) ?? 0
            let acts = (note.userInfo?["activities"] as? [[String: String]]) ?? []
            let titles = acts.compactMap { $0["title"] }.filter { !$0.isEmpty }
            MainActor.assumeIsolated {
                guard let self else { return }
                self.state.backgroundCount = count
                self.state.backgroundTitles = titles
            }
        }
        nc.addObserver(forName: .init("HermesPetResponseReady"), object: nil, queue: .main) { [weak self] note in
            let summary = (note.userInfo?["content"] as? String).map { Self.summarize($0) }
            let raw = note.userInfo?["modeRaw"] as? String
            MainActor.assumeIsolated {
                guard let self else { return }
                if let summary { self.state.lastReplySummary = summary }
                if let raw { self.state.modeRaw = raw }
                if SoundManager.allowsPassiveFeedback { self.autoShowSummary() }
            }
        }
    }

    /// 回复摘要：取首个非空行、去常见 markdown 符号、截 ~60 字。
    private nonisolated static func summarize(_ content: String) -> String {
        var s = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let firstLine = s.split(separator: "\n")
            .map({ $0.trimmingCharacters(in: .whitespaces) })
            .first(where: { !$0.isEmpty }) {
            s = firstLine
        }
        for sym in ["#", "*", "`", ">", "-"] where s.hasPrefix(sym) {
            s = String(s.drop(while: { String($0) == sym || $0 == " " }))
        }
        s = s.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
        if s.count > 60 { s = String(s.prefix(60)) + "…" }
        return s
    }

    /// AI 跑任务时工作卡会优先弹 → 系统面板据此让位（避免两窗重叠）。
    static var wantsPriority: Bool {
        guard let controller = shared else { return false }
        return controller.state.taskActive || controller.state.report != nil
    }

    private var clearFeedback: DispatchWorkItem?

    /// Don't infer progress from elapsed time or the number of tools seen so far.
    /// A single accepted snapshot drives the notch, its hover card and the mini pill.
    func display(_ report: WorkstationActivityProjection.Transition, restoring: Bool = false) {
        clearFeedback?.cancel()
        state.report = report
        if !report.workstationRunning && !report.isWaiting {
            let release = DispatchWorkItem { [weak self] in
                guard let self, self.state.report == report else { return }
                self.state.report = nil
                self.evaluate()
            }
            clearFeedback = release
            DispatchQueue.main.asyncAfter(deadline: .now() + 6, execute: release)
        }
        let expanded = islandHovering || panelHovering
        if expanded || state.visible {
            if expanded { evaluate() }
            return
        }
        let important = report.isWaiting || report.finishesWorkstation
        guard !restoring && important && SoundManager.allowsPassiveFeedback,
              PermissionWindowController.shared?.isShowing != true else { return }
        showBriefly(seconds: 3.2)
    }

    /// 是否允许弹：① permission 卡占位时不弹；② **AI 跑任务时一定弹**（看得见 AI 在做什么，盖过系统面板）；
    /// ③ 空闲时维持原逻辑——系统信息**关闭**才补位（开着让系统面板接管 CPU/内存）。
    private var gateOK: Bool {
        if PermissionWindowController.shared?.isShowing == true { return false }
        if Self.wantsPriority { return true }   // AI 干活 → 任务信息优先，无视系统信息开关
        let ud = UserDefaults.standard
        let statsEnabled = ud.object(forKey: "systemStatsEnabled") == nil || ud.bool(forKey: "systemStatsEnabled")
        return !statsEnabled
    }

    private func evaluate() {
        if (islandHovering || panelHovering) && gateOK {
            scheduleShow()
        } else {
            showWork?.cancel(); showWork = nil
            scheduleHide()
        }
    }

    private func scheduleShow() {
        hideWork?.cancel(); hideWork = nil
        guard !state.visible, showWork == nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.showWork = nil
            guard (self.islandHovering || self.panelHovering), self.gateOK else { return }
            self.show()
        }
        showWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + showDelay, execute: work)
    }

    private func show() {
        hideWork?.cancel(); hideWork = nil
        guard !state.visible else { return }
        positionUnderIsland()   // setFrame 定位（瞬切）
        window.orderFront(nil)
        window.alphaValue = 1
        postPanelOpen(true)   // 让灵动岛保持 idle 紧凑，卡片当"下拉信息区"
        // ⭐ setFrame(positionUnderIsland) 与 SwiftUI spring 分到下一 runloop，避免同帧撞 CA commit 卡顿（决策 #6）
        let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        withAnimation(reduce ? nil : .easeOut(duration: 0.19)) {
            state.visible = true
        }
    }

    private func postPanelOpen(_ open: Bool) {
        NotificationCenter.default.post(
            name: .init("HermesPetWorkCardOpen"), object: nil, userInfo: ["open": open]
        )
    }

    /// ★融合卡：AI 回复完成自动弹的 8s 收起 work（hover 时取消、不收）。
    private var autoHideWork: DispatchWorkItem?

    /// ★融合卡：AI 回复完成 → 自动弹摘要卡（绕过 hover gate，自动弹不依赖鼠标），8s 后无 hover 则收。
    private func autoShowSummary() {
        guard !state.lastReplySummary.isEmpty else { return }
        if PermissionWindowController.shared?.isShowing == true { return }
        showBriefly(seconds: 8)
    }

    private func showBriefly(seconds: TimeInterval) {
        guard !DisplayMode.isMini else { return }
        NotificationCenter.default.post(name: .init("HermesPetSystemStatsForceHide"), object: nil)
        show()
        autoHideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.islandHovering || self.panelHovering { return }   // hover 中：留着不收
            self.scheduleHide()
        }
        autoHideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    private func scheduleHide() {
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.islandHovering || self.panelHovering { return }
            self.postPanelOpen(false)
            let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            withAnimation(reduce ? nil : .easeOut(duration: 0.12)) { self.state.visible = false }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { [weak self] in
                guard let self, !self.state.visible else { return }
                self.window.alphaValue = 0
                self.window.orderOut(nil)
            }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.07, execute: work)   // 鼠标移走几乎立即收（随放随收）
    }

    /// 顶部让位区高度（=灵动岛核心高 + 余量），照搬系统面板，让内容落在刘海下方。
    private func topZone(coreH: CGFloat, isNotch: Bool) -> CGFloat {
        isNotch ? coreH + 16 : 30
    }

    /// 把卡片顶到屏幕物理最顶、宽高居中（瞬切 setFrame(display:false) 守决策 #1/#6，绝不走 animator 通道）。
    private func positionUnderIsland() {
        guard let screen = HermesIslandGeometry.targetScreen() else { return }
        let centerX = HermesIslandGeometry.islandCenterX(on: screen)
        let coreH = HermesIslandGeometry.islandCoreHeight(on: screen)
        let zone = topZone(coreH: coreH, isNotch: screen.safeAreaInsets.top > 0)
        state.topInset = zone
        let w = cardWidth(on: screen)
        let total = contentHeight + zone
        let x = centerX - w / 2
        let y = screen.frame.maxY - total
        window.setFrame(NSRect(x: x, y: y, width: w, height: total), display: false)
    }
}

// MARK: - 状态

@MainActor
@Observable
final class IslandWorkInfoState {
    static let shared = IslandWorkInfoState()
    var report: WorkstationActivityProjection.Transition?

    var visible = false
    var topInset: CGFloat = 37
    // 任务进展
    var taskActive = false
    var toolName = ""
    var toolArg = ""
    var stepStarted = 0
    var stepEnded = 0
    var taskStartedAt: Date?
    // 后台对话
    var backgroundCount = 0
    var backgroundTitles: [String] = []
    // 最近回复摘要
    var lastReplySummary = ""
    var modeRaw = "directAPI"
}

// MARK: - SwiftUI

/// 「水滴润下来」展开动画：卡从刘海口纵向压缩(0.36)、横向微收(0.85)起步，**顶部锚点**向下「流」到全尺寸。
/// 遵循 `Animatable` → 配 `show()` 的低阻尼 spring，progress 会过冲 >1 再回落，纵向 scale 随之过冲 →
/// 视觉上像一滴水从刘海正下方垂下来、轻轻回弹一下。比直接 `.move(edge:.top)` 更有「润下来」的液态质感。
private struct DropletExpand: ViewModifier, Animatable {
    var progress: Double
    nonisolated var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }
    func body(content: Content) -> some View {
        content
            .scaleEffect(x: 0.85 + 0.15 * progress, y: 0.36 + 0.64 * progress, anchor: .top)
            .opacity(min(1, progress * 1.5))   // 前段快速浮现，后段纯拉伸回弹（水滴已显形、只在「垂」）
    }
}
private extension AnyTransition {
    static var dropletDown: AnyTransition {
        .modifier(active: DropletExpand(progress: 0), identity: DropletExpand(progress: 1))
    }
}

struct IslandWorkCardRoot: View {
    @Bindable var state: IslandWorkInfoState

    var body: some View {
        ZStack {
            if state.visible {
                IslandWorkCardView(state: state)
                    // 展开从刘海顶「降下来」(move)；收回用 scale-from-top「向上收缩」+淡出 —— 不滑全高、原地收起，
                    // 收回明显更快不拖沓。NSHostingController(sizingOptions=[])+分帧下几何 transition 安全（决策#6）。
                    .transition(.asymmetric(
                        insertion: .dropletDown,   // 水滴从刘海正下方润下来（配 show() 低阻尼 spring 回弹）
                        removal: .opacity.combined(with: .scale(scale: 0.9, anchor: .top))
                    ))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onHover { hovering in
            NotificationCenter.default.post(
                name: .init("HermesPetWorkCardHover"), object: nil, userInfo: ["hovering": hovering]
            )
        }
    }
}

/// 信息卡本体：顶部让位区（黑色融合刘海）+ 下方 任务进展 / 后台 / 摘要。
struct IslandWorkCardView: View {
    @Bindable var state: IslandWorkInfoState

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: state.topInset)
            if AppDelegate.isEmbeddedInWorkstation {
                WorkstationActivityView(report: state.report) {
                    NotificationCenter.default.post(name: .init("YunbaoOpenWorkstationRequested"), object: nil)
                }
            } else {
                VStack(alignment: .leading, spacing: 7) {
                    modeRow
                    taskRow
                    if state.backgroundCount > 0 { backgroundRow }
                    if showSummary { summaryRow }
                }
                // ⭐ 去掉 maxHeight:.infinity → 内容自然高度，黑卡只包实际内容、不再撑满留黑空白（治"下方一大块黑空"）
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .padding(.horizontal, 16)
                .padding(.top, 9)
                .padding(.bottom, 11)
            }
        }
        .background(
            UnevenRoundedRectangle(bottomLeadingRadius: 18, bottomTrailingRadius: 18, style: .continuous)
                .fill(Color.black)
        )
        // 卡顶部对齐窗口顶，剩余窗口区透明（接本体收缩后的刘海黑，而不是一块黑色空白）
        .frame(maxHeight: .infinity, alignment: .top)
    }

    /// 摘要行：有最近回复、且当前没在跑任务时才显示（跑任务时让位给实时进展）。
    private var showSummary: Bool {
        !state.lastReplySummary.isEmpty && !state.taskActive
    }

    // 任务进展行
    @ViewBuilder private var taskRow: some View {
        HStack(spacing: 9) {
            CtyunFaceView(size: 20)
            if state.taskActive {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(Self.verb(state.toolName))
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.white)
                        if state.stepStarted >= 2 {
                            Text("· \(min(state.stepEnded + 1, state.stepStarted))/\(state.stepStarted)")
                                .font(.system(size: 10, weight: .medium, design: .monospaced))
                                .foregroundStyle(.white.opacity(0.55))
                        }
                        Spacer(minLength: 0)
                        elapsedLabel
                    }
                    if !Self.friendlyArg(state.toolName, state.toolArg).isEmpty {
                        Text(Self.friendlyArg(state.toolName, state.toolArg))
                            .font(.system(size: 10))
                            .foregroundStyle(.white.opacity(0.55))
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }

                }
            } else {
                Text(state.lastReplySummary.isEmpty ? "空闲 · 随时待命" : "刚刚完成 · 已就绪")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.white.opacity(0.82))
                Spacer(minLength: 0)
            }
        }
    }

    // 实时耗时（TimelineView 平滑，不开计时器）
    @ViewBuilder private var elapsedLabel: some View {
        if let start = state.taskStartedAt {
            TimelineView(.periodic(from: Date(), by: 1.0)) { ctx in
                let s = max(0, Int(ctx.date.timeIntervalSince(start)))
                Text("\(s)s")
                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                    .foregroundStyle(.white.opacity(0.55))
            }
        }
    }

    // 后台对话行
    private var backgroundRow: some View {
        HStack(spacing: 7) {
            Circle().fill(ctyunRed).frame(width: 6, height: 6)
                .shadow(color: ctyunRed.opacity(0.6), radius: 2)
            Text("\(state.backgroundCount) 个对话进行中")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.white.opacity(0.8))
            if let first = state.backgroundTitles.first, !first.isEmpty {
                Text("· \(first)")
                    .font(.system(size: 11))
                    .foregroundStyle(.white.opacity(0.5))
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 0)
        }
    }

    // 最近回复摘要行
    private var summaryRow: some View {
        HStack(alignment: .top, spacing: 7) {
            Image(systemName: "text.bubble")
                .font(.system(size: 10))
                .foregroundStyle(.white.opacity(0.45))
                .padding(.top, 1)
            Text(state.lastReplySummary)
                .font(.system(size: 11))
                .foregroundStyle(.white.opacity(0.62))
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }

    /// 工具名 → 中文动词。覆盖 OpenCodeHTTPClient.mapToolName 的全部输出（Read/Write/Edit/Bash/Search/WebFetch/Task/Todo），
    /// 比本体灵动岛那个退化成"正在调用"的颗粒度更细。
    fileprivate static func verb(_ name: String) -> String {
        switch name {
        case "Read": return "云宝正在读取"
        case "Write": return "云宝正在写入"
        case "Edit", "MultiEdit": return "云宝正在编辑"
        case "Bash": return "云宝正在执行"
        case "Search", "Grep", "Glob", "LS": return "云宝正在查找"
        case "WebFetch", "WebSearch", "Fetch": return "云宝正在查资料"
        case "Task": return "云宝正在思考"
        case "Todo": return "云宝正在规划"
        default: return "云宝正在工作"
        }
    }

    /// 工具参数 → 友好「大致进展」描述：去掉原始命令/长路径。已知天翼云 CLI 给业务意图，否则压成命令骨架。
    fileprivate static func friendlyArg(_ name: String, _ raw: String) -> String {
        let r = raw.trimmingCharacters(in: .whitespaces)
        guard !r.isEmpty else { return "" }
        // 已知天翼云 CLI → 业务意图（比裸命令路径直观）
        if r.contains("cli-kyzs") || r.contains("kyzs") {
            if r.contains("ide") || r.contains("dev") { return "科研开发机" }
            if r.contains("job") || r.contains("train") { return "训练作业" }
            if r.contains("file") || r.contains("data") { return "科研文件" }
            return "科研助手"
        }
        if r.contains("ctyun-cli") { return "云资源" }
        if r.contains("cli-ext") || r.contains("eci") { return "ECI 容器" }
        // 通用：把含路径的 token 压成最后一段，留命令骨架（bash /Users/…/cli-x sub → bash cli-x sub），截断
        let parts = r.split(separator: " ").prefix(4).map { tok -> String in
            let s = String(tok)
            return s.contains("/") ? (s as NSString).lastPathComponent : s
        }
        var out = parts.joined(separator: " ")
        if out.count > 28 { out = String(out.prefix(28)) + "…" }
        return out
    }

    // mode 引擎 + 模型名（顶行）：一眼看到「用哪个引擎/模型在干活」（P0-0b）
    private var modeRow: some View {
        HStack(spacing: 6) {
            Circle().fill(Self.modeColor(state.modeRaw)).frame(width: 7, height: 7)
                .shadow(color: Self.modeColor(state.modeRaw).opacity(0.7), radius: 2)
            Text(Self.modeName(state.modeRaw))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.white.opacity(0.92))
            Text(Self.modelLabel(state.modeRaw))
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(.white.opacity(0.48))
                .lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
    }

    /// mode rawValue → 主色（CLAUDE.md mode 主色表；codex 原色 #1C2A3A 太暗，用亮版保证黑卡可见）。
    fileprivate static func modeColor(_ raw: String) -> Color {
        switch raw {
        case "hermes":                  return Color(red: 0xE8/255.0, green: 0xC9/255.0, blue: 0x7A/255.0)
        case "direct_api", "directAPI": return Color(red: 0xFF/255.0, green: 0x4A/255.0, blue: 0x1A/255.0)
        case "openclaw":                return Color(red: 0xB4/255.0, green: 0xC5/255.0, blue: 0xE8/255.0)
        case "claude_code", "claudeCode": return Color(red: 0xDE/255.0, green: 0x88/255.0, blue: 0x6D/255.0)
        case "codex":                   return Color(red: 0x6E/255.0, green: 0x8A/255.0, blue: 0xC0/255.0)
        default:                        return ctyunRed
        }
    }
    /// mode rawValue → 显示名（硬编码，不依赖 @MainActor 的 AgentMode.displayName）。
    fileprivate static func modeName(_ raw: String) -> String {
        switch raw {
        case "hermes":                  return "云宝"
        case "direct_api", "directAPI": return "在线 AI"
        case "openclaw":                return "OpenClaw"
        case "claude_code", "claudeCode": return "Claude Code"
        case "codex":                   return "Codex"
        default:                        return raw
        }
    }
    /// mode rawValue → 当前模型名（对齐 ChatViewModel.currentModelLabel 的读取 key 与兜底值）。
    fileprivate static func modelLabel(_ raw: String) -> String {
        let ud = UserDefaults.standard
        func v(_ k: String, _ fb: String) -> String { let s = ud.string(forKey: k) ?? ""; return s.isEmpty ? fb : s }
        switch raw {
        case "hermes":                  return v("hermesModel", "默认")
        case "direct_api", "directAPI": return v("directAPIModel", "deepseek")
        case "openclaw":                return v("openClawModel", "默认")
        case "claude_code", "claudeCode": return v("claudeCodeModel", "Claude")
        case "codex":                   return v("codexModel", "Codex")
        default:                        return ""
        }
    }
}
