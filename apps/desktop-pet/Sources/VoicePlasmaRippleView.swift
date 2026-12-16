import SwiftUI

/// 语音「正在听」背景动效（深色主题）：黑底上的 **密集紫色小方块 LED 星海**（参考图对齐 ultracode）——
/// 纯黑底 + 高对比色阶：暗块读作黑底、亮块 spark 成独立璀璨 LED（**黑缝随亮度动态**：暗块无缝连续、
/// 亮块黑缝独立）。整体从中心**扩散**，涟漪**自带彗星拖尾**（前锋外扩、内侧渐隐，尾与扩散同向一体）。
///
/// 机制：多倍频域扭曲流场（宏观亮区流动 + 细晶莹纹理）＋ 带拖尾的扩散涟漪，采样进方块网格 → 每格亮度；
/// gamma 压中间调拉大明暗对比 = 璀璨；开场从中心径向炸开揭幕；音量越大越亮越快越汹涌。
/// 星光感来自「格子清晰化 + 高对比」，非撒随机点（零散星光用户曾否决）。
///
/// **音量信号**：复用 `VoiceInputController` 广播的 `HermesPetVoiceLevel`（RMS 归一化 0...1，音频 tap
/// 后台线程发出）——照抄 `DynamicIslandController.swift:824` 既有安全范式（onReceive 直接写 @State）。
/// **约束**：只用 Canvas + TimelineView + GraphicsContext 原语（禁 Metal，见 CLAUDE.md 崩溃史）。
struct VoicePlasmaRippleView: View {
    var isActive: Bool

    @State private var smoothedLevel: Float = 0
    @State private var openStart: Date?
    @State private var burstStart: Date?
    @State private var hasBurst = false

    private static let onsetThreshold: Float = 0.06
    private static let openDuration: TimeInterval = 1.15
    private static let burstDuration: TimeInterval = 0.6

    private static let cellSize: CGFloat = 4.6    // 小方块边长（密集 LED 点阵）
    private static let cellGap: CGFloat = 0.6      // 静态缝隙基准（动态黑缝下仅暗块 fallback 用）
    private static let maxInset: CGFloat = 0.5     // 亮块最大黑缝(单边内缩)；暗块→0(连续暗面)
    private static let seamLo: Double = 0.24       // 亮度低于此→无缝(连续暗)
    private static let seamHi: Double = 0.58       // 亮度高于此→满缝(独立 LED)

    // 高对比色阶：暗端纯黑（暗格读作黑底）→ 发光中紫 → 近白星光。拉大明暗对比 = 璀璨。
    private let ramp: [(loc: Double, r: Double, g: Double, b: Double)] = [
        (0.00, 0.00, 0.00, 0.00),   // 纯黑（暗格 = 黑底，衬托亮格跳出）
        (0.30, 0.28, 0.17, 0.46),   // 发光中紫（淡雅一点）
        (0.58, 0.56, 0.37, 0.87),   // 亮紫（淡一点）
        (0.80, 0.86, 0.66, 0.99),   // 浅紫罗兰
        (1.00, 1.00, 0.97, 1.00),   // 近白（晶莹星光/宝石高光）
    ]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !isActive)) { timeline in
            Canvas { ctx, size in
                render(ctx: ctx, size: size, now: timeline.date.timeIntervalSinceReferenceDate)
            }
        }
        .allowsHitTesting(false)
        .drawingGroup()   // 格子锐利清晰、无 blur（实测"太模糊"被否，参考图方块是脆的）
        .onReceive(NotificationCenter.default.publisher(for: .init("HermesPetVoiceLevel"))) { note in
            guard isActive, let raw = note.userInfo?["level"] as? Float else { return }
            smoothedLevel = smoothedLevel * 0.75 + raw * 0.25
            if !hasBurst, smoothedLevel > Self.onsetThreshold {
                hasBurst = true
                burstStart = Date()
            }
        }
        .onAppear { if isActive { openStart = Date() } }
        .onChange(of: isActive) { _, active in
            if active { openStart = Date(); hasBurst = false; burstStart = nil }
            else { openStart = nil; hasBurst = false; burstStart = nil; smoothedLevel = 0 }
        }
    }

    private func smoothstep(_ a: Double, _ b: Double, _ x: Double) -> Double {
        let t = min(max((x - a) / (b - a), 0), 1)
        return t * t * (3 - 2 * t)
    }

    /// 亮度 0...1 → 紫色马赛克色阶。
    private func rampColor(_ x: Double) -> Color {
        let t = min(max(x, 0), 1)
        for i in 0..<(ramp.count - 1) {
            let a = ramp[i], b = ramp[i + 1]
            if t <= b.loc {
                let u = (t - a.loc) / (b.loc - a.loc)
                return Color(red: a.r + (b.r - a.r) * u,
                             green: a.g + (b.g - a.g) * u,
                             blue: a.b + (b.b - a.b) * u)
            }
        }
        let l = ramp[ramp.count - 1]
        return Color(red: l.r, green: l.g, blue: l.b)
    }

    private func render(ctx: GraphicsContext, size: CGSize, now: TimeInterval) {
        guard isActive else { return }
        let w = Double(size.width), h = Double(size.height)
        guard w > 1, h > 1 else { return }
        let lv = Double(smoothedLevel)
        let flowT = now * (1 + lv * 0.7) * 0.62   // 音量越大越快；整体放慢 ~38%(实机反馈"太快")

        // 纯黑底：暗格/缝隙都读作纯黑（黑底衬托亮格 = 高对比璀璨）。
        ctx.fill(Path(CGRect(origin: .zero, size: size)),
                 with: .color(.black))

        // 开场揭幕进度 openT 0→1，front 径向从中心炸开外扫。
        var openT = 1.0
        if let os = openStart {
            let oe = now - os.timeIntervalSinceReferenceDate
            openT = oe < 0 ? 0 : min(oe / Self.openDuration, 1)
        }
        let openActive = openStart != nil && openT < 1
        let front = (1 - pow(1 - min(openT, 1), 3)) * 1.16

        // 说话开口小冲击。
        var burstBrighten = 0.0
        if let bs = burstStart {
            let be = now - bs.timeIntervalSinceReferenceDate
            if be >= 0, be < Self.burstDuration {
                let t = be / Self.burstDuration
                burstBrighten = (1 - t) * (1 - t) * 0.20
            }
        }

        let cols = max(1, Int((size.width / Self.cellSize).rounded()))
        let rows = max(1, Int((size.height / Self.cellSize).rounded()))
        let cw = size.width / CGFloat(cols)
        let ch = size.height / CGFloat(rows)
        let cx = w * 0.5, cy = h * 0.5
        let maxDist = hypot(w * 0.5, h * 0.5)

        for row in 0..<rows {
            let cyN = (Double(row) + 0.5) / Double(rows)
            let py = (Double(row) + 0.5) * Double(ch)
            for col in 0..<cols {
                let cxN = (Double(col) + 0.5) / Double(cols)
                let px = (Double(col) + 0.5) * Double(cw)

                // 域扭曲流场（多倍频）：低频=宏观亮区流动，中/高频=细晶莹纹理，全部随时间连贯漂移（非乱闪）。
                let wx = cxN + 0.16 * sin(cyN * 3.0 + flowT * 0.24)
                let wy = cyN + 0.16 * sin(cxN * 2.6 + flowT * 0.21)
                let o1 = sin(wx * 2.5 + wy * 1.5 + flowT * 0.34)          // 宏观
                let o2 = sin(wx * 5.1 - wy * 4.0 - flowT * 0.48)          // 中频
                let o3 = sin(wx * 9.6 + wy * 8.1 + flowT * 0.62)          // 细晶莹
                let macro = 0.5 + 0.28 * o1 + 0.14 * o2 + 0.08 * o3       // 0..1 流动

                // 距中心归一距离 + 有机 warp（涟漪环用，防死板正圆）。
                let distC = hypot(px - cx, py - cy) / maxDist
                let warpD = distC + 0.05 * sin(px * 0.05 + flowT * 0.9) + 0.05 * sin(py * 0.045 - flowT * 0.8)

                // ⭐ v27 心跳脉冲（A 走向，离线动图 motion_A_pulse 选定）：每 period 秒从中心「砰」
                //   发一道波、扩散消融后有停顿再下一拍 → 节拍律动；波峰(前锋)冲白、向内拖尾渐隐到紫。
                let period = 2.2
                let cyc = (now / period).truncatingRemainder(dividingBy: 1.0)     // 0→1 一拍(真实时间、稳定节拍)
                let pfront = smoothstep(0.0, 1.0, cyc) * 1.15                      // 波前锋从中心扩到边缘(ease)
                let ring = exp(-pow((warpD - pfront) / 0.13, 2))                   // 波峰高斯环(用 warpD 防死板正圆)
                let inner = warpD < pfront ? exp(-(pfront - warpD) / 0.45) * 0.5 : 0   // 内侧拖尾余晖
                let pfade = 1 - smoothstep(0.7, 1.0, cyc)                          // 一拍末渐隐、留停顿
                let amp = 0.95 * (1 - smoothstep(0.0, 0.98, distC))   // 波峰振幅：中心大、向外递减
                var base = 0.030 + 0.11 * macro + (ring + inner) * amp * pfade + lv * 0.2 + burstBrighten
                if openActive {   // 开场径向炸开：高斯亮带绕在 front 上扫过，随 openT→1 衰减
                    let db = distC - front
                    base += exp(-(db * db) / (2 * 0.13 * 0.13)) * (1 - openT) * 1.4
                }
                base *= (0.58 + 0.42 * (1 - smoothstep(0.18, 1.05, distC)))   // 弱化暗角：边缘也有星尘
                var bc = min(max(base, 0), 1)
                bc = pow(bc, 1.12)   // gamma 压中间调 → 暗更暗、亮更亮，方格"跳"出来
                //   ④ 绘制：黑缝随亮度 → 暗块 ins≈0 填满(连续暗面、无缝)、亮块 ins 大(黑缝独立=LED)。
                //   全屏底已黑，只画内格、露出缝即黑底 → 省掉逐格黑 fill、绘制调用减半。
                let ins = Self.maxInset * CGFloat(smoothstep(Self.seamLo, Self.seamHi, bc))
                let rectPx = CGRect(x: CGFloat(col) * cw + ins, y: CGFloat(row) * ch + ins,
                                    width: cw - 2 * ins, height: ch - 2 * ins)
                ctx.fill(Path(rectPx), with: .color(rampColor(bc)))
            }
        }

        // 开场能量核：中心一团亮紫 bloom，先小后大、先亮后隐（前 ~0.5 段），plusLighter 迸发。
        if openActive {
            let coreFade = max(0, 1 - openT / 0.5)
            if coreFade > 0 {
                let br = maxDist * (0.14 + 0.55 * openT)
                var bloom = ctx
                bloom.blendMode = .plusLighter
                bloom.opacity = coreFade * 0.5
                bloom.fill(
                    Path(ellipseIn: CGRect(x: cx - br, y: cy - br, width: br * 2, height: br * 2)),
                    with: .radialGradient(
                        Gradient(colors: [Color(red: 0.82, green: 0.72, blue: 1.0).opacity(0.9),
                                          Color(red: 0.6, green: 0.45, blue: 0.95).opacity(0.25), .clear]),
                        center: CGPoint(x: cx, y: cy), startRadius: 0, endRadius: br))
            }
        }
    }
}
