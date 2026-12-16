import AppKit
import SwiftUI

/// 语音工作流面板：右键「说话转文字发任务」→ 刘海下方弹一张**可编辑**面板。
/// 流程：录音 → 实时转写 → 停 → 编辑框 + [✨优化][场景▾][发送→] → 按场景发送执行 + 开聊天窗。
///
/// **区别于 `VoiceTranscriptOverlay`**：那个是只读、不接鼠标的轻量字幕（给按住 ⌘⇧V 用）；
/// 本面板要交互（编辑/按钮/选择器），所以独立窗口、接鼠标、可成为 key（TextEditor 才能输入）。
///
/// **不串扰**：本面板激活时（`isActive`），ChatViewModel / VoiceTranscriptOverlay 的 VoicePartial
/// 观察者跳过（不再灌聊天窗输入框、不冒字幕条），由本面板独占转写（照 VoiceChatController.isSessionActive 模式）。
///
/// 窗口范式照搬 `SystemStatsPanelController`（决策 #1/#6：NSHostingController + sizingOptions=[]）。
@MainActor
final class VoiceWorkflowPanelController {
    static var shared: VoiceWorkflowPanelController?
    /// 面板正在用 → 各处 VoicePartial 观察者据此让位。
    static var isActive: Bool { shared?.state.isVisible ?? false }

    private let window: NSWindow
    private let state = VoiceWorkflowState()
    private let panelWidth: CGFloat = 460
    private let panelHeight: CGFloat = 208

    init() {
        // 用 TopMergedStatsPanel：canBecomeKey=true（TextEditor 需要 key 才能接键盘）+ constrainFrameRect 不约束。
        let win = TopMergedStatsPanel(
            contentRect: NSRect(x: 0, y: 0, width: panelWidth, height: panelHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true
        )
        win.level = HermesWindowLevel.dynamicIsland
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = true
        win.ignoresMouseEvents = false
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        win.isReleasedWhenClosed = false
        win.alphaValue = 0
        win.isFloatingPanel = true
        win.becomesKeyOnlyIfNeeded = true
        win.hidesOnDeactivate = false

        let host = NSHostingController(rootView: VoiceWorkflowRoot(
            state: state,
            onStop: { VoiceWorkflowPanelController.shared?.stopRecording() },
            onOptimize: { VoiceWorkflowPanelController.shared?.optimize() },
            onCancelOptimize: { VoiceWorkflowPanelController.shared?.cancelOptimize() },
            onSend: { VoiceWorkflowPanelController.shared?.send() },
            onCancel: { VoiceWorkflowPanelController.shared?.cancel() }
        ))
        if #available(macOS 13.0, *) { host.sizingOptions = [] }
        host.view.wantsLayer = true
        host.view.layer?.backgroundColor = NSColor.clear.cgColor
        win.contentViewController = host
        host.view.autoresizingMask = [.width, .height]
        win.setContentSize(NSSize(width: panelWidth, height: panelHeight))
        self.window = win

        Self.shared = self
        registerNotifications()
    }

    private func registerNotifications() {
        let nc = NotificationCenter.default
        // 右键「说话转文字发任务」→ 启动
        nc.addObserver(forName: .init("HermesPetVoiceWorkflowStart"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.start() }
        }
        // 录音实时转写（仅听音阶段灌）
        nc.addObserver(forName: .init("HermesPetVoicePartial"), object: nil, queue: .main) { [weak self] note in
            let text = (note.userInfo?["text"] as? String) ?? ""
            MainActor.assumeIsolated {
                guard let self, self.state.isVisible, self.state.phase == .listening else { return }
                self.state.transcript = text
            }
        }
        // 停录最终结果 → 进编辑态
        nc.addObserver(forName: .init("HermesPetVoiceFinished"), object: nil, queue: .main) { [weak self] note in
            let text = (note.userInfo?["text"] as? String) ?? ""
            MainActor.assumeIsolated {
                guard let self, self.state.isVisible else { return }
                if !text.isEmpty { self.state.transcript = text }
                self.toEditing()
            }
        }
        // 优化结果回填
        nc.addObserver(forName: .init("HermesPetVoiceWorkflowOptimized"), object: nil, queue: .main) { [weak self] note in
            let text = (note.userInfo?["text"] as? String) ?? ""
            MainActor.assumeIsolated {
                guard let self else { return }
                if !text.isEmpty { self.state.transcript = text }
                self.state.phase = .editing
            }
        }
    }

    private func start() {
        state.transcript = ""
        state.phase = .listening
        state.selectedScenario = CtyunScenario.current
        state.isVisible = true
        positionWindow()
        window.orderFront(nil)
        window.alphaValue = 1
        _ = VoiceInputController.shared.startListening()
    }

    private func stopRecording() {
        Task { @MainActor in
            _ = await VoiceInputController.shared.stopListening()  // VoiceFinished 通知里 toEditing()
        }
    }

    /// 进编辑态：激活 app + 让窗口成为 key，TextEditor 才能接键盘（光标/换行/编辑）。
    /// nonactivatingPanel 默认不激活 app，TextEditor 就拿不到键盘焦点 → 没光标、打不了字、换不了行。
    private func toEditing() {
        state.phase = .editing
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.async { [weak self] in self?.window.makeKeyAndOrderFront(nil) }
    }

    private func optimize() {
        let text = state.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        state.phase = .optimizing
        NotificationCenter.default.post(
            name: .init("HermesPetVoiceWorkflowOptimize"), object: nil, userInfo: ["text": text]
        )
    }

    /// 优化进行中用户点「取消」：取消后台优化任务 + 面板退回编辑态（保留当前文字）。
    private func cancelOptimize() {
        NotificationCenter.default.post(name: .init("HermesPetVoiceWorkflowOptimizeCancel"), object: nil)
        state.phase = .editing
    }

    private func send() {
        let text = state.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        NotificationCenter.default.post(
            name: .init("HermesPetVoiceWorkflowSend"), object: nil,
            userInfo: ["text": text, "scenario": state.selectedScenario.rawValue]
        )
        close()
    }

    private func cancel() {
        VoiceInputController.shared.cancelListening()
        close()
    }

    private func close() {
        state.isVisible = false
        window.resignKey()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self else { return }
            if !self.state.isVisible { self.window.alphaValue = 0; self.window.orderOut(nil) }
        }
    }

    /// 摆到刘海正下方、水平居中。
    private func positionWindow() {
        guard let screen = HermesIslandGeometry.targetScreen() else { return }
        let coreH = HermesIslandGeometry.islandCoreHeight(on: screen)
        let x = HermesIslandGeometry.islandCenterX(on: screen) - panelWidth / 2
        let y = screen.frame.maxY - coreH - 16 - panelHeight
        window.setFrame(NSRect(x: x, y: y, width: panelWidth, height: panelHeight), display: false)
    }
}

// MARK: - 状态

@MainActor
@Observable
final class VoiceWorkflowState {
    enum Phase { case listening, editing, optimizing }
    var isVisible = false
    var phase: Phase = .listening
    var transcript: String = ""
    var selectedScenario: CtyunScenario = .general
}

// MARK: - SwiftUI

struct VoiceWorkflowRoot: View {
    @Bindable var state: VoiceWorkflowState
    let onStop: () -> Void
    let onOptimize: () -> Void
    let onCancelOptimize: () -> Void
    let onSend: () -> Void
    let onCancel: () -> Void

    var body: some View {
        ZStack {
            if state.isVisible {
                VoiceWorkflowCard(state: state, onStop: onStop, onOptimize: onOptimize, onCancelOptimize: onCancelOptimize, onSend: onSend, onCancel: onCancel)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.horizontal, 8)
        .padding(.top, 6)
        .animation(.spring(response: 0.4, dampingFraction: 0.88), value: state.isVisible)
    }
}

struct VoiceWorkflowCard: View {
    @Bindable var state: VoiceWorkflowState
    let onStop: () -> Void
    let onOptimize: () -> Void
    let onCancelOptimize: () -> Void
    let onSend: () -> Void
    let onCancel: () -> Void

    @FocusState private var editorFocused: Bool
    @State private var micBreathe = false
    @State private var flowT01: CGFloat = 0   // 流光扫掠进度 0→1(顶部流光条)

    /// 编辑态顶部流光扫掠条（HTML 定稿）：透明底融入背景 + 一道紫白流光来回扫、两端柔化渐隐、无星。
    /// 只有流光扫过才亮 → 突出、没扫到不偏紫；延续听音态紫色气质，比常驻呼吸条更克制。
    private var breathingBar: some View {
        let barW: CGFloat = 360, lightW: CGFloat = 275
        return Capsule()
            .fill(LinearGradient(
                colors: [.clear,
                         Color(red: 0.64, green: 0.46, blue: 1.0).opacity(0.32),   // 长尾渐入(彗星尾)
                         Color(red: 0.82, green: 0.66, blue: 1.0).opacity(0.92),
                         .white, .white,                                            // 白核·璀璨(彗星头,双白更亮)
                         Color(red: 0.82, green: 0.66, blue: 1.0).opacity(0.92),
                         Color(red: 0.64, green: 0.46, blue: 1.0).opacity(0.32),   // 长尾渐出
                         .clear],
                startPoint: .leading, endPoint: .trailing))
            .frame(width: lightW, height: 5)
            .blur(radius: 2.0)                                   // 柔和辉光=彗星拖尾感(替 shadow，免被 clip 丢光)
            .offset(x: -lightW + (barW + lightW) * flowT01)      // -lightW → barW 来回穿梭
            .frame(width: barW, height: 4, alignment: .leading)
            .mask(LinearGradient(colors: [.clear, .black, .black, .clear],
                                 startPoint: .leading, endPoint: .trailing))   // 两端柔化渐隐
            .padding(.top, 7)
            .onAppear {
                withAnimation(.easeInOut(duration: 2.6).repeatForever(autoreverses: true)) { flowT01 = 1 }
            }
    }
    private var isListening: Bool { state.phase == .listening }
    private var isOptimizing: Bool { state.phase == .optimizing }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // 标题行
            HStack(spacing: 8) {
                Image(systemName: isListening ? "mic.fill" : "waveform")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(ctyunRed)
                    // 轻呼吸：呼应"正在听"这个进行时状态，比原来完全静止的图标多一点交互感
                    .opacity(isListening && micBreathe ? 0.55 : 1)
                    .animation(isListening ? AnimTok.breathe : .default, value: micBreathe)
                    .onAppear { micBreathe = true }
                Text(isListening ? "正在听…说完点「停止」" : "确认 · 选场景 · 发送")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(.white)
                Spacer()
                Button(action: onCancel) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14)).foregroundStyle(.white.opacity(0.4))
                }
                .buttonStyle(.plain)
            }

            if isListening {
                Text(state.transcript.isEmpty ? "…" : state.transcript)
                    .font(.system(size: 13))   // 对齐主聊天窗正文字号(13pt)
                    .foregroundStyle(.white.opacity(state.transcript.isEmpty ? 0.4 : 0.95))
                    .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
                Button(action: onStop) {
                    Label("停止", systemImage: "stop.fill").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent).tint(ctyunRed).controlSize(.large)
            } else {
                ZStack(alignment: .topLeading) {
                    if state.transcript.isEmpty {
                        Text("说点什么，或在这里编辑…")
                            .font(.system(size: 14)).foregroundStyle(.white.opacity(0.35))
                            .padding(.horizontal, 13).padding(.top, 14).allowsHitTesting(false)
                    }
                    TextEditor(text: $state.transcript)
                        .font(.system(size: 14))
                        .foregroundStyle(.white)
                        .scrollContentBackground(.hidden)
                        .scrollIndicators(.never)   // 藏掉右侧白色滚动条（深底上极扎眼）
                        .focused($editorFocused)
                        .frame(height: 76)
                        .padding(8)
                }
                .background(RoundedRectangle(cornerRadius: 10).fill(Color.black.opacity(0.74)))   // 编辑框更深(突出流光璀璨)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(red: 0.60, green: 0.50, blue: 0.95).opacity(0.20), lineWidth: 0.6))
                // 进编辑态自动聚焦 → 出光标、能直接打字/换行（延一帧等 window 成 key）
                .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { editorFocused = true } }

                HStack(spacing: 8) {
                    // 优化：紫玻璃 chip（呼应听音态紫，替代系统白按钮）
                    Button(action: { isOptimizing ? onCancelOptimize() : onOptimize() }) {
                        Label(isOptimizing ? "取消" : "优化", systemImage: isOptimizing ? "xmark" : "sparkles")
                            .font(.system(size: 13, weight: .medium)).foregroundStyle(.white)
                            .padding(.horizontal, 14).padding(.vertical, 7)
                            .background(Capsule().fill(Color(red: 0.34, green: 0.24, blue: 0.54).opacity(0.78)))
                            .overlay(Capsule().stroke(Color(red: 0.72, green: 0.58, blue: 1.0).opacity(0.45), lineWidth: 0.6))
                    }
                    .buttonStyle(.plain)

                    // 场景：深色 chip 菜单（替代系统白 Picker）
                    Menu {
                        ForEach(CtyunScenario.allCases, id: \.self) { s in
                            Button(s.displayName) { state.selectedScenario = s }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(state.selectedScenario.displayName)
                            Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold))
                        }
                        .font(.system(size: 13, weight: .medium)).foregroundStyle(.white.opacity(0.92))
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .background(Capsule().fill(Color(red: 0.17, green: 0.16, blue: 0.23)))   // 实色深底(不透桌面→字清晰+协调)
                        .overlay(Capsule().stroke(.white.opacity(0.20), lineWidth: 0.6))
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()

                    Spacer()

                    // 发送：红 CTA（品牌色焦点），Capsule 统一形状
                    Button(action: onSend) {
                        Label("发送", systemImage: "paperplane.fill")
                            .font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
                            .padding(.horizontal, 16).padding(.vertical, 7)
                            .background(Capsule().fill(ctyunRed))
                    }
                    .buttonStyle(.plain).disabled(isOptimizing).opacity(isOptimizing ? 0.5 : 1)
                }
            }
        }
        .padding(16)
        // 圆角统一成跟主聊天窗一致的 14（原 18）。"正在听"态：水波纹动效自身就是不透明背景，
        // 不再叠毛玻璃/黑色 scrim——那两层会把紫色冲淡到几乎看不见（v1 的问题）。
        // 编辑态：维持原毛玻璃+scrim，不受影响。
        .background(
            ZStack {
                if isListening {
                    VoicePlasmaRippleView(isActive: isListening)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                } else {
                    // 编辑态：柔边毛玻璃(糊桌面) + 深邃暗底为主(紫仅极淡点缀、突出流光；HTML 定稿)
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(.ultraThinMaterial)
                    // 近不透明深底：盖住毛玻璃透进来的桌面亮光 → 真深邃、突出流光(仅边缘留一点毛玻璃感)
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(red: 0.025, green: 0.022, blue: 0.045).opacity(0.95))
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(
                        RadialGradient(colors: [Color(red: 0.11, green: 0.09, blue: 0.17).opacity(0.5), .clear],
                                       center: UnitPoint(x: 0.5, y: 0.30), startRadius: 20, endRadius: 300))
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(
                        LinearGradient(colors: [Color(red: 0.34, green: 0.26, blue: 0.54).opacity(0.13), .clear],
                                       startPoint: .top, endPoint: .center))
                }
            }
        )
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color(red: 0.6, green: 0.55, blue: 0.8).opacity(0.08), lineWidth: 0.5))   // 极淡边、减少边界感(柔边)
        .overlay(alignment: .top) { if !isListening { breathingBar } }   // 编辑态顶部流光扫掠条
    }
}
