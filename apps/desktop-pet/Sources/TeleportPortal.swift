import AppKit
import SwiftUI

/// 桌宠传送门 —— 像素艺术风格圆形门。
///
/// 出现场景：桌宠 chasing 鼠标 / patrol 目标位于灵动岛另一侧时，触发 0.6s 传送动画：
///   阶段 1（0.0-0.2s 出发侧开门）：原地门从 scale 0 弹开 → scale 1，桌宠淡出 + 缩小
///   阶段 2（0.2s 瞬移）：portal NSWindow 跟桌宠 NSWindow 一起 setFrameOrigin 到目标位置
///   阶段 3（0.2-0.4s 到达侧）：目标位置同款门继续保持 scale 1，桌宠淡入 + 放大复原
///   阶段 4（0.4-0.6s 关门）：门 scale 1 → 0 收掉
///
/// 视觉设计（pixel art 风格 viewBox ≈ 24×24）：
///   - 外圈：4 个 mode 主色像素小方块沿圆周顺时针旋转（最外圈光晕）
///   - 门框：8 个 mode 主色像素方块组成八边形，呼吸 ±0.06 opacity
///   - 内部：纯黑底 + 4 颗白色像素小星按四角对角旋转（虫洞感）
///   - 中心：1 颗 mode 主色像素方块作"奇点"
@MainActor
@Observable
final class TeleportPortalState {
    /// 当前展开进度 0~1：0=未出现，1=完全展开。controller 用 withAnimation 改这个值驱动 SwiftUI
    var openness: Double = 0
    /// 门主色（跟桌宠 mode 主色一致）
    var tintColor: Color = .indigo
    /// 穿越状态机。controller 在 teleport() 时序点切 mode 并记 transitT0；
    /// drawPortal 用 (t - transitT0) 自算连续 ramp —— 旋转加速是平滑渐变「越吸越快/抛出最猛后收」，
    /// 而非 withAnimation 的离散跳变（Canvas 读不到 withAnimation 插值中间值，那是加速感不明显的根因）。
    var transitMode: TransitMode = .none
    /// 当前段开始时的 t（timeIntervalSinceReferenceDate，与 TimelineView context.date 同时基）。-1=未开始。
    var transitT0: TimeInterval = -1

    enum TransitMode { case none, suckIn, throwOut, collapse }   // collapse=收尾：粒子缩到一点
}

struct TeleportPortalView: View {
    @Bindable var state: TeleportPortalState
    /// 内部旋转动画相位（自驱动，0~1 循环）
    @State private var rotation: Double = 0

    var body: some View {
        // 性能优化：传送门收起来时（openness 接近 0）停掉 TimelineView。
        // 之前 paused: false 让 Canvas 永远 30fps 跑 sin/cos/Path，即使 .opacity(0) 视觉不可见。
        // 桌宠没在传送时整天空跑动画占 CPU。openness 阈值用 0.01 给 spring 动画收尾留余量。
        TimelineView(.animation(minimumInterval: 1.0/30.0, paused: state.openness < 0.01)) { context in
            Canvas { ctx, size in
                drawPortal(in: &ctx, size: size, t: context.date.timeIntervalSinceReferenceDate)
            }
        }
        .scaleEffect(state.openness)
        .opacity(state.openness)
        .animation(.spring(response: 0.42, dampingFraction: 0.72), value: state.openness)  // 开门更舒缓+少弹跳→星云逐渐浮现（用户：先逐渐出现）
    }

    /// 画一帧像素艺术门
    /// - t 用作旋转 phase 输入（30fps 自驱动，与 TimelineView context.date 同时基）
    /// - 穿越状态机驱动加速：suckIn(吸入，越吸越快)→throwOut(抛出，最猛)→none。
    ///   用 (t - t0) 自算连续 ramp，角速度随段内进度增长，加速感是平滑渐变而非离散跳变。
    private func drawPortal(in ctx: inout GraphicsContext, size: CGSize, t: TimeInterval) {
        let cx = size.width / 2
        let cy = size.height / 2

        // ⭐ 几何解耦（2026-06-27 修「抛出瞬间露方块」）：门主体几何锁死在固定 88pt 基准(gate)，
        // 与实际窗口大小(minDim)无关 → 门窗放大给吸入聚拢/喷出爆发腾空间，但门看起来一样大
        // （gate=88=原窗口尺寸，故门所有几何与改动前完全一致，零视觉变化）。
        // 星云/雾核/爆发/羽化用真实窗口 minDim → 喷出能铺开、吸入能聚深，边界靠羽化收口绝不露方。
        let minDim = min(size.width, size.height)   // 真实窗口域（星云/爆发/羽化活动范围）
        let gate = 88.0                             // 门主体基准画布（固定，与窗口解耦）
        let pixel = gate / 24.0                     // 门元素像素单位（固定，门大小不随窗口变）
        let baseR = gate * 0.42      // 门框半径（固定 ~37）
        let outerR = gate * 0.50     // 外圈光晕半径（固定 ~44）

        // —— 边缘羽化：消灭「方形画布边界」（用户痛点：抛出瞬间整窗被雾核填成方块）——
        // 根因：之前 fadeEnd=0.52*minDim 且雾核 glow 用中心点 fade(恒=1)等于没羽化，喷出段 glow 半径
        // 被 radial 推到比窗口还大 → 方窗裁成矩形。现在 fadeEnd 严格收进窗口半宽内（0.46<0.5），
        // 任何元素(含雾核大椭圆)超 fadeEnd 一律羽化到 0 → 窗口边界永远透明、绝不露方。
        let fadeStart = minDim * 0.40
        let fadeEnd = minDim * 0.46
        // 按半径取羽化系数（供雾核 glow / 冲击环等"大椭圆填充"也能羽化，不只离散点）
        func fadeAtR(_ d: Double) -> Double {
            if d <= fadeStart { return 1 }
            if d >= fadeEnd { return 0 }
            let k = (d - fadeStart) / (fadeEnd - fadeStart)
            return 1 - k * k * (3 - 2 * k)        // smoothstep 内侧 1 → 外侧 0
        }
        func edgeFade(_ x: Double, _ y: Double) -> Double {
            let dx = x - cx, dy = y - cy
            return fadeAtR((dx * dx + dy * dy).squareRoot())
        }

        // —— 空间穿越调色板：由外到内 冷色递进，体现「虫洞/空间纵深」意境 ——
        // 之前门色随 mode 红(ctyunRed)单色到底 → 偏红像火焰爆炸，与穿越感相悖。
        // 虫洞视觉的经典配色是冷色由外到内色温递进：远空深蓝 → 能量紫 → 虫洞青白核心，
        // 外冷内亮的色温梯度本身就在表达「向虫洞深处穿越」的空间纵深。
        let deep = Color(red: 0.10, green: 0.30, blue: 0.66)   // 远空蓝（偏青，整体青蓝统一·贴近截图）
        let edge = Color(red: 0.24, green: 0.58, blue: 0.95)   // 青蓝（虫洞边缘，去紫→更贴近截图青蓝色调）
        let core = Color(red: 0.58, green: 0.86, blue: 1.00)   // 虫洞青白（核心光）

        // —— 计算"穿越加速相位" transit 0~1：随段内进度连续 ramp ——
        // 节奏刻意做成「先慢后突然猛烈」（用户诉求：从慢到快出现 → 突然猛烈加速旋转 → 吸入）：
        // suckIn 段(0.26s)：前 55% 缓慢蓄力(easeInQuad 到 0.25)，后 45% 陡然冲到 0.95(猛烈加速)
        //                  —— 视觉上是慢悠悠转着积蓄 → 瞬间暴涨卷向中心
        // throwOut 段(0.30s)：0.95→1.0 维持峰值（抛出爆发，门冲最快 + 星点外喷）
        // none：0（开门静默 / 收门静默）
        var transit = 0.0
        if state.transitMode != .none, state.transitT0 > 0 {
            let prog = (t - state.transitT0)
            switch state.transitMode {
            case .none: transit = 0
            case .suckIn:
                let p = min(1, prog / 0.26)
                if p < 0.65 {
                    // 前段：蓄力更久更静（节奏强化：慢——把张力攒足）
                    transit = 0.18 * easeInQuad(p / 0.65)
                } else {
                    // 后段：更陡更猛，瞬间暴涨卷吸（节奏强化：突然暴吸，慢快对比拉满）
                    let q = (p - 0.65) / 0.35
                    transit = 0.18 + 0.79 * easeInQuart(q)
                }
            case .throwOut:
                // 0.95→1.0 冲峰：用半波 sin(p·π) 驱动 → 开头猛冲到顶、后段回落（喷出再回收，比单调冲到 1.0 更有爆发弹性）
                let p = min(1, prog / 0.30)
                transit = 0.95 + 0.05 * sin(p * .pi)
            case .collapse:
                // 收尾收缩段：旋转加速（卷着吸进一点）
                let p = min(1, prog / 0.25)
                transit = 0.5 + 0.45 * easeInQuart(p)
            }
        }
        transit = max(0, min(1, transit))
        // suckIn 时星点向心收缩（被吸进去），throwOut 时向外爆发喷涌（被抛出来）。
        var radial = 0.15 * sin(t * 3.0)          // 静态：微外扩微回收
        // 蓄力进度 charge（suckIn 0→1，越攒越满）+ 抛出爆发脉冲 burstOut（throwOut 半波 0→1→0，冲峰再回落）
        // charge 驱动蓄力段中心充能变亮（攒劲感）；burstOut 驱动抛出段整门胀大+亮度冲峰（喷出爆发感）
        var charge = 0.0
        var burstOut = 0.0
        if state.transitT0 > 0 {
            if state.transitMode == .suckIn {
                charge = max(0, min(1, (t - state.transitT0) / 0.26))     // 蓄力进度：0→1 越攒越满
            } else if state.transitMode == .throwOut {
                let p = max(0, min(1, (t - state.transitT0) / 0.30))
                burstOut = sin(p * .pi)                                     // 半波脉冲：开头冲峰中段最高末段回落 → 喷出再回收
            } else if state.transitMode == .collapse {
                charge = max(0, min(1, (t - state.transitT0) / 0.25))      // 收缩时核心攒亮：能量聚到一点（越缩越亮）
            }
        }
        if state.transitMode == .suckIn { radial = -1.85 * (transit / 0.95) }           // 吸入：更深向心猛陷（用户：更有力量）
        if state.transitMode == .throwOut { radial = 1.45 + 0.95 * burstOut }           // 抛出：更猛爆发外扩（用户：更有力量）
        if state.transitMode == .collapse {                                             // 收尾：全部粒子缩到中心一点
            let p = min(1, (t - state.transitT0) / 0.25)
            radial = -1.25 * easeInQuad(p)                                              // -1.25 让 rr 系数→0 = 精确聚到中心点（加速收）
        }

        // ⭐ 不再画黑底圆（"黑洞"根因）—— 传送门是**透明中心的像素光环**，能透出后面的云宝/桌面。
        // 中心改用「能量星点向外脉冲迸发 / 向心收缩」表现虫洞吞吐。

        // 主色脉冲：加速相位下频率 ~2.4x、对比从 0.65±0.35 抬到 0.55±0.45
        // ⚠️ 静态可见性：breathe 基础 0.65（够亮），但 openness<1 时整门被 .scaleEffect/.opacity 收到很小，
        //   门框方块靠 breathe 才显色。为防「开门到顶峰时门色淡到看不清」，把 breathe 基础抬到 0.72。
        let breaSpeed = 4.5 * (1 + transit * 2.4)
        let breathe = (0.72 - transit * 0.10) + (0.35 + transit * 0.10) * sin(t * breaSpeed)
        // 门框自转：基础 0.7rad/s，加速相位下增到 ~5x（suckIn 突然猛冲段拉到峰值，最剧烈的卷吸旋转）
        let frameSpin = 0.7 * (1 + transit * 4.0)

        // —— 八边形门框：8 个柔和光点，加速自转 + 加强呼吸脉冲 ——
        // 用户痛点：之前 8 个 CGRect 像素方块 → 明显的「正方形/方块感」。改椭圆软光点融进星云。
        // 中层用能量紫 edge（虫洞边缘色）；suckIn 时门框半径微收（向云宝收拢包裹），throwOut 时外扩。
        let frameR = baseR * (1 + radial * 0.12)
        for i in 0..<8 {
            let theta = Double(i) * .pi / 4.0 + t * frameSpin
            let x = cx + cos(theta) * frameR
            let y = cy + sin(theta) * frameR
            // 缩小门框点→融入细粒子（用户：外面有些粒子太大）；纯星云方向，弱化"门框大点"
            let pulseScale = 0.55 + transit * 0.22 * sin(t * breaSpeed + Double(i))
            let r = pixel * pulseScale
            let fd = edgeFade(x, y)
            ctx.fill(Path(ellipseIn: CGRect(x: x - r/2, y: y - r/2, width: r, height: r)),
                     with: .color(edge.opacity(breathe * fd)))
        }

        // —— 外圈光晕：4 个柔和光点旋转，加速相位下加速 + 不透明度脉冲加强 ——
        // 最外层用远空深蓝 deep（最冷最远，奠定空间纵深基调）。方块→椭圆 + 边缘羽化（最外圈本就在 fade 区）。
        let outerPhase = t * 1.6 * (1 + transit * 3.3)
        let outerAlpha = 0.62 + transit * 0.30 * abs(sin(t * breaSpeed))   // 基础抬到 0.62，静态时外圈深蓝清晰可见
        for i in 0..<4 {
            let theta = outerPhase + Double(i) * .pi / 2.0
            let x = cx + cos(theta) * outerR
            let y = cy + sin(theta) * outerR
            let r = pixel * (0.5 + transit * 0.15 * abs(sin(t * breaSpeed)))    // 缩小外圈光晕点（用户：外面粒子太大）
            let fd = edgeFade(x, y)
            ctx.fill(Path(ellipseIn: CGRect(x: x - r/2, y: y - r/2, width: r, height: r)),
                     with: .color(deep.opacity(outerAlpha * fd)))
        }

        // —— 星云粒子层：大面积弥散星云，呼吸流动 + 向心吸入 ——
        // 痛点修正：之前 nebulaBase=baseR*1.05 只铺门框一圈窄环，颗粒太稀 → 「几乎没有星云感受」。
        // 现在三招让星云真正「可见 + 柔和 + 流动」：
        // ① 大幅扩面 — 星云基半径抬到 baseR*1.4，覆盖到门框外大片区域（不再只是门框一圈）；
        //   半径分布改为偏外（0.35~1.25），呈「外厚内薄的雾」，向心时自然收向门心。
        // ② 提亮 — 基础不透明度 0.18~0.48 → 0.38~0.80（静态就清晰可见，不再淡到看不见）；吸入时再叠。
        // ③ 加层渲染 — 静态层(随 openness 渐显，给「门周围一直有星云呼吸」) + 流动层(随 transit 加速向心)。
        let nebulaSpin = 2.8 * (1 + transit * 3.8)                    // 流动再加强（用户：粒子流动感更强）+ 加速段更狂旋
        let nebulaPhase = t * nebulaSpin
        let nebulaBase = baseR * 1.4                                  // 星云基半径（铺到门框外大片区域）

        // —— 雾核软光：中心一团柔和渐变光晕，随 radial 收/放（吸入陷向中心变亮变小、抛出胀出变大）——
        // 这一层是「雾」的主体质感：低频、柔边、半透明，给星点粒子一个绵密的底。
        // 用 4 层同心椭圆递减透明度叠出软渐变（比 radialGradient 更稳，免 API 歧义），中心最亮边缘淡出。
        // 雾核用虫洞青白 core（虫洞深处最亮），由内到外经 edge 紫 → deep 深蓝渐隐：色温递进表穿越纵深。
        // ⚠️ 用户反馈「背景过曝」：之前 8 层 + alpha 0.30 太亮糊成一片白，光晕「连成一片没粒子感」。
        //    降到 4 层、基础 alpha 0.16，雾核退为「薄底衬光」，让粒子层次浮起来 → 粒子感回归 + 不过曝。
        let glowR = nebulaBase * (0.40 + radial * 0.20)               // 光晕再收缩（用户：光晕再收缩下）—— 雾核退到很小一团
        let glowA = (0.042 + transit * 0.07 + burstOut * 0.13) * (0.7 + 0.3 * abs(sin(t * 2.0)))  // 再压暗：糊光近乎隐形，纯靠流动粒子（用户：光晕再收缩）
        let glowCols = [core, edge, deep]                            // 内→外 色温递进
        for g in 0..<4 {
            let gf = Double(g) / 3.0                                  // 0→1.0 由内到外
            // ⭐ 半径 cap 在 fadeEnd 内 + 按真实半径羽化（修方块根因：之前用 edgeFade(cx,cy)恒=1，
            //   大椭圆超窗被方裁）。现在每层椭圆半径不超 fadeEnd，且 fadeAtR(gr) 让最外层 alpha→0。
            let gr = min(glowR * (0.26 + gf * 1.05), fadeEnd)
            let ga = glowA * (1.0 - gf * 0.80) * fadeAtR(gr)          // 透明度由高到低 + 边缘羽化到 0
            let gi = min(2, Int(gf * 3.0))                            // 内→外 core→edge→deep
            ctx.fill(Path(ellipseIn: CGRect(x: cx - gr, y: cy - gr, width: gr * 2, height: gr * 2)),
                     with: .color(glowCols[gi].opacity(min(1, max(0, ga)))))
        }

        // —— 雾粒子：120 颗「软晕 + 亮核」微光点 ——
        // 诉求：颗粒更细腻、虚化感、粒子感更强、柔光更足、更绵密（并存）。
        // 根因：之前每颗是单个硬边圆点（纯色 alpha fill）——硬边再小也有像素边界，不够虚化；
        //       又因全半透糊成一团，颗粒层次也淡。
        // 解法：每颗粒子 = 外「软晕」(2 层同心递减 alpha 模拟软渐变) + 内「亮核」(小而清晰的高亮点)：
        //   · 软晕从中心到外缘 alpha 渐隐，边缘近乎透明 → 虚化感 + 柔光感（晕更厚更柔）；
        //   · 亮核比晕中心更亮，是颗粒层次的眼 → 粒子感更强；
        //   两层叠加 = 带柔光晕的微光点，细腻且每颗清晰可辨，重叠处晕相互渗透成绵密雾面。
        // ⚠️ 用户反馈「光晕连成一片没粒子感」「背景过曝」：之前 4 层晕 + alpha 0.40 起太厚 → 粒子被自家
        //    大晕糊成片。降到 2 层、起 alpha 0.22、晕径收到 2.6 倍：每颗粒子小而清晰可辨（颗粒感回归），
        //    重叠处仍是绵密雾（不稀），但不再糊成一片白（不过曝）。粒子数维持 120 保绵密。
        for i in 0..<200 {                                            // 200 颗（再增密度，用户：星云密度+流动更强；窗口 120 surface 小，fill 增加影响有限）
            // 确定性散布：每颗粒子的角度/半径比/相位/频率都由 i 经散布函数得到（不用随机，每帧一致）
            let seed = Double(i)
            let ang = fract(seed * 0.6180339887) * .pi * 2           // 黄金角散布角度
            let radF = 0.30 + sqrt(fract(seed * 0.41)) * 1.02        // sqrt 分布→面密度均匀，外层加密（用户：外层粒子粗糙=外圈周长大粒子疏）
            // ⭐ 漩涡速度：内圈快、外圈慢（开普勒式角速度衰减）→ 粒子绕中心转出螺旋轨迹而非整体刚体转，
            //   星云是「漩涡」而非「光盘」。内圈(radF 小)spinK 大、外圈小。transit 抬角速度到峰值→猛烈卷吸。
            let spinK = (3.4 - radF * 2.2) * (0.5 + fract(seed * 0.7))
            // 低频角度慢漂：每颗粒子在公转之外叠加一个很慢的左右摆动 → 整团雾在「缓慢流动」而非机械转
            let drift = sin(t * (0.22 + fract(seed * 0.5) * 0.34) + fract(seed * 9.1) * .pi * 2) * 0.55  // 漂移更大→流动更明显（用户：呼吸流动）
            let theta = ang + nebulaPhase * spinK + drift
            // 呼吸：每颗独立频率与相位（柔和的明灭涨缩）；下限抬到 0.50 → 永不太暗，雾面始终绵密柔亮
            let bf = 1.2 + fract(seed * 1.3) * 1.8                   // 呼吸频率 1.2~3.0（再放慢，更柔和）
            let bp = fract(seed * 2.1) * .pi * 2                     // 呼吸相位
            let breatheI = 0.42 + 0.58 * (0.5 + 0.5 * sin(t * bf * (1 + transit * 1.6) + bp))  // 明灭对比更强（用户：呼吸）0.42~1.0
            // 蓄力段攒劲收紧（radial<0 → 整体向心聚拢），爆发段随 burstOut 外喷冲峰
            var rr = nebulaBase * radF
            rr *= 1 + radial * 0.80 + burstOut * 0.45                 // radial 驱动整层流向 + 爆发外喷加成
            rr *= 0.80 + 0.34 * (0.5 + 0.5 * sin(t * bf + bp))        // 呼吸涨缩幅度加大（用户：呼吸流动）
            // ⭐ 漩涡向心吸入：粒子轨迹沿圆切向偏移一个角度 → 轨迹变成内卷螺线而非纯径向收。
            //   suckIn(radial<0)时切向偏移随向心强度放大 → 粒子边转边旋进中心（虫洞吸入的「卷」感）；
            //   throwOut 时反向偏移 → 喷出时粒子旋着外散。这是「吸入由慢到快、旋着进去」的关键。
            var inflow = 0.0
            if state.transitMode == .suckIn { inflow = transit * 0.95 }
            else if state.transitMode == .throwOut { inflow = -burstOut * 0.5 }
            let thetaS = theta - inflow
            let x = cx + cos(thetaS) * rr
            let y = cy + sin(thetaS) * rr
            // 调色板：白 / 青白虫洞光 二档，色调统一在冷色 + 青白高光（去红，整体偏空间虫洞）
            let pal = fract(seed * 3.7)
            let c: Color = (pal < 0.45) ? .white : core
            // 基础不透明度 0.50~0.92（再提亮 → 更柔亮绵密）；蓄力攒劲 + 爆发冲亮
            let baseA = 0.40 + 0.40 * fract(seed * 5.1)               // 单颗略降：200 颗叠加更绵密、不过曝
            let alpha = (baseA + transit * 0.20 + burstOut * 0.30) * breatheI
            let fd = edgeFade(x, y)                                  // 边缘羽化：四角粒子淡出 → 消灭方形边界
            let a = min(1, max(0, alpha)) * fd
            // 亮核：小而清晰（0.10~0.18px）→ 粒子的「眼」，颗粒层次来源
            let corePs = pixel * (0.038 + 0.034 * fract(seed * 4.3))  // 亮核再细（用户：粒子再小点）
            // 软晕：2 层同心椭圆递减 alpha，由内到外渐隐（晕更薄更柔 → 粒子清晰可辨不糊成片）
            let haloR = corePs * 3.0                                  // 软晕更大更柔（柔光更足、虚化更绵密）
            for h in 0..<2 {
                let hf = Double(h)
                let hr = haloR * (0.45 + hf * 0.55)                  // 0.45 / 1.00 倍晕径
                let ha = a * (0.22 - hf * 0.14)                      // 0.22 / 0.08 透明度递减（薄柔光，不糊白）
                ctx.fill(Path(ellipseIn: CGRect(x: x - hr, y: y - hr, width: hr * 2, height: hr * 2)),
                         with: .color(c.opacity(ha)))
            }
            // ⭐ 运动拖尾：沿漩涡转动反方向画 4 段递减残影 → 粒子拉成连续流动弧线（用户：粒子更流动）
            for tr in 1...4 {
                let lag = Double(tr) * (0.18 + transit * 0.28)        // 拖尾再加长→流动更强（用户：粒子流动感更强）；加速段拖更狠
                let tx = cx + cos(thetaS - lag) * rr
                let ty = cy + sin(thetaS - lag) * rr
                let ta = a * (0.40 - Double(tr) * 0.085)              // 0.315/0.23/0.145/0.06 递减
                let tps = corePs * (0.90 - Double(tr) * 0.13)
                ctx.fill(Path(ellipseIn: CGRect(x: tx - tps/2, y: ty - tps/2, width: tps, height: tps)),
                         with: .color(c.opacity(max(0, ta) * edgeFade(tx, ty))))
            }
            // 亮核叠在晕中心（比晕最内层更亮，做颗粒「点」）
            ctx.fill(Path(ellipseIn: CGRect(x: x - corePs/2, y: y - corePs/2, width: corePs, height: corePs)),
                     with: .color(c.opacity(a * 0.9)))
        }

        // —— 中心能量漩涡：双环反向对冲 + 每颗星独立错相呼吸 + 公转拖尾（前大后小/前亮后暗）——
        // 骨干星点刻意调小调柔（与星云颗粒尺寸接近），融入星云不再显「几颗粗星点」的突兀感——
        // 它只是星云里稍亮、稍密的两个反向旋转圈，强对冲带来漩涡核心感，而非几个粗方块。
        // ⚠️ 用户痛点：之前星点是 CGRect 方块 → 突兀的几何方块感。改椭圆软光点 + 边缘羽化，彻底融入星云漩涡。
        let burstSpeed = 3.0 * (1 + transit * 2.4)
        let burstPulse = 0.25 + 0.75 * abs(sin(t * burstSpeed)) // 0.25~1 呼吸脉冲
        let burstBase = baseR * (0.62 + transit * 0.16) * (1 + radial * 0.55)  // radial 负→收缩、正→爆发
        // 外环（顺时针）：7 颗白/主色交替 —— 尺寸/亮度下调，融入星云
        let outerStarSpin = 2.4 * (1 + transit * 2.6)
        let outerStarPhase = t * outerStarSpin
        for i in 0..<7 {
            let starBreathe = 0.82 + 0.18 * sin(t * burstSpeed * 1.3 + Double(i) * 0.9)
            let burstR = burstBase * burstPulse * starBreathe
            let theta = outerStarPhase + Double(i) * (.pi * 2 / 7)
            let x = cx + cos(theta) * burstR
            let y = cy + sin(theta) * burstR
            let c: Color = (i % 2 == 0) ? .white : edge                // 外环：白 / 能量紫交替（虫洞边缘）
            // 公转方向拖尾：领先侧略大略亮、尾随侧略小略暗（保留方向感但幅度收窄，不突兀）
            let lead = sin(theta - outerStarPhase)
            let tail = 0.5 + 0.5 * lead
            let r = pixel * (0.30 + 0.18 * tail) * (1 + transit * 0.20)
            ctx.fill(Path(ellipseIn: CGRect(x: x - r/2, y: y - r/2, width: r, height: r)),
                     with: .color(c.opacity(0.40 + 0.32 * tail)))
        }
        // 内环（逆时针）：6 颗全白，半径更小、角速度反向且更快 —— 同样调小调柔，融入星云
        let innerStarSpin = -3.3 * (1 + transit * 3.0)
        let innerStarPhase = t * innerStarSpin
        let innerBase = burstBase * 0.55
        for i in 0..<6 {
            let starBreathe = 0.82 + 0.18 * sin(t * burstSpeed * 1.7 + Double(i) * 1.1)
            let burstR = innerBase * burstPulse * starBreathe
            let theta = innerStarPhase + Double(i) * (.pi * 2 / 6)
            let x = cx + cos(theta) * burstR
            let y = cy + sin(theta) * burstR
            let lead = sin(theta - innerStarPhase)
            let tail = 0.5 + 0.5 * lead
            let r = pixel * (0.22 + 0.14 * tail) * (1 + transit * 0.20)
            ctx.fill(Path(ellipseIn: CGRect(x: x - r/2, y: y - r/2, width: r, height: r)),
                     with: .color(.white.opacity(0.34 + 0.30 * tail)))
        }

        // —— 中心奇点：虫洞青白 core ——
        // 蓄力段(charge)中心攒劲聚能变亮变大（越攒越亮 → 突出"攒劲"感）；
        // 抛出段(burstOut)中心爆闪冲峰（喷出的核心爆发感）。
        let coreSpeed = 5 * (1 + transit * 2.4)
        let coreR = pixel * (0.7 + 0.5 * abs(sin(t * coreSpeed)))
            * (1 + charge * 0.8 + burstOut * 1.4)                 // 攒劲聚大、爆发冲更大
        // ⚠️ 修 bug：之前 coreA = min(1, 1 + burstOut*0.0 + ...) 三个 *0.0 是死代码 → 恒为 1，
        //   爆发时核心只变大不变亮，"青白闪一下"完全看不见。现在爆发时 alpha 冲到顶。
        let coreA = min(1, 0.85 + charge * 0.15 + burstOut * 0.15)
        ctx.fill(Path(ellipseIn: CGRect(x: cx - coreR/2, y: cy - coreR/2, width: coreR, height: coreR)),
                 with: .color(core.opacity(coreA)))                      // 奇点用虫洞青白 core（虫洞深处最亮）
        // 攒劲/爆发时叠一圈白心高光：蓄力段白心渐亮（能量聚拢）、爆发段白心冲峰（喷出闪）
        if charge > 0.02 || burstOut > 0.02 {
            let hlR = coreR * (0.6 + charge * 0.4 + burstOut * 1.0)
            let hlA = min(1, charge * 0.55 + burstOut * 0.9)
            ctx.fill(Path(ellipseIn: CGRect(x: cx - hlR/2, y: cy - hlR/2, width: hlR, height: hlR)),
                     with: .color(.white.opacity(hlA)))
        }

        // —— 爆发耀斑 flare：抛出段"核心青白闪一下"的主体视觉 ——
        // 之前核心闪看不见的根因：coreA 恒为 1（bug）+ 没有独立闪光层。flare 是 burstOut 驱动的大青白软光盘，
        // 半波冲峰时从核心撑到门外、亮度冲顶再淡出 → 这才是"核心青白闪一下"该有的可见爆发。
        if burstOut > 0.02 {
            let flareR = baseR * (0.3 + burstOut * 1.3)            // 0.3→1.6 倍门半径冲峰撑开
            for f in 0..<3 {                                       // 3 层递减青白软光：中心最亮边缘渐隐 → 软闪非硬闪
                let ff = Double(f)
                let fr = min(flareR * (0.4 + ff * 0.5), fadeEnd)   // cap fadeEnd 防大椭圆超窗露方块
                let fa = burstOut * (0.6 - ff * 0.18) * fadeAtR(fr)  // 0.60 / 0.42 / 0.24 + 边缘羽化到 0
                ctx.fill(Path(ellipseIn: CGRect(x: cx - fr, y: cy - fr, width: fr * 2, height: fr * 2)),
                         with: .color(core.opacity(fa)))
            }
        }

        // —— 抛出冲击环：throwOut 开头一道快速外扩亮环（冲击波感 → 喷出的爆发）——
        // 双色：外环能量紫 edge、内环虫洞青白 core → 呼应"核心青白闪、外圈紫蓝"的冷色爆发（非火焰红）。
        if burstOut > 0.02 {
            let ringR = min(baseR * (0.5 + burstOut * 1.5), fadeEnd)  // 0.5→2.0 倍门半径外扩（cap fadeEnd 防环外缘超窗露方）
            let ringW = pixel * (0.6 + burstOut * 0.6)            // 环宽随爆发变粗
            // 外环紫
            let outerRing = Path { p in
                p.addEllipse(in: CGRect(x: cx - ringR, y: cy - ringR, width: ringR * 2, height: ringR * 2))
                let inner = ringR - ringW
                p.addEllipse(in: CGRect(x: cx - inner, y: cy - inner, width: inner * 2, height: inner * 2))
            }
            ctx.fill(outerRing, with: .color(edge.opacity(burstOut * 0.75)))
            // 内环青白（叠在紫环内侧）
            let innerR = max(ringW, ringR - ringW * 0.45)
            let innerRing = Path { p in
                p.addEllipse(in: CGRect(x: cx - innerR, y: cy - innerR, width: innerR * 2, height: innerR * 2))
                let ii = max(0, innerR - ringW * 0.55)
                p.addEllipse(in: CGRect(x: cx - ii, y: cy - ii, width: ii * 2, height: ii * 2))
            }
            ctx.fill(innerRing, with: .color(core.opacity(burstOut * 0.65)))
        }
    }

    /// easeIn 三次：0→1，开头慢后段快（吸入蓄力感）
    private func easeInCubic(_ x: Double) -> Double { let p = max(0, min(1, x)); return p * p * p }
    /// easeIn 四次：0→1，比 cubic 更暴烈——后段近乎瞬间冲顶（突然吸入的猛烈感）
    private func easeInQuart(_ x: Double) -> Double { let p = max(0, min(1, x)); return p * p * p * p }
    /// easeIn 二次：0→1，比 cubic 温和的加速
    private func easeInQuad(_ x: Double) -> Double { let p = max(0, min(1, x)); return p * p }
    /// 小数部分（确定性散布用，避免 Math.random）
    private func fract(_ x: Double) -> Double { x - floor(x) }
}

/// 「场景转场传送门」(D2) —— 复用 `TeleportPortalView`，在桌宠切换 36 场景时于刘海正下方闪一次门动画
/// （八边形门 + 旋转星点 + 主色脉冲，~0.6s）。**不绑桌宠位移、不碰 pixelbao.js**（决策：传送门特效复用为场景切换转场）。
/// 独立窗口范式守决策 #6：NSHostingController + sizingOptions=[] + autoresizingMask + setFrame 与动画分帧。
@MainActor
final class ScenePortalController {
    static var shared: ScenePortalController?
    private let window: NSWindow
    private let state = TeleportPortalState()
    private let size: CGFloat = 120  // 门窗边长（120 平衡：够喷出外扩(半宽 60 > 原 88 的 44)又不让 Canvas surface 太大拖累主线程——150² 经 sample 实测每帧等 GPU surface 阻塞主线程，2026-06-27）
    private var hideWork: DispatchWorkItem?

    init() {
        let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: size, height: size),
                           styleMask: [.borderless], backing: .buffered, defer: true)
        win.level = HermesWindowLevel.dynamicIsland
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = false
        win.ignoresMouseEvents = true
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        win.isReleasedWhenClosed = false
        win.alphaValue = 0
        let host = NSHostingController(rootView: TeleportPortalView(state: state))
        if #available(macOS 13.0, *) { host.sizingOptions = [] }
        host.view.wantsLayer = true
        host.view.layer?.backgroundColor = NSColor.clear.cgColor
        win.contentViewController = host
        host.view.autoresizingMask = [.width, .height]
        win.setContentSize(NSSize(width: size, height: size))
        self.window = win
        Self.shared = self
        // 不再监听 HermesPetScenePortal 自驱固定闪门 —— 改由 CtyunPetOverlay.teleport() 按云宝实时位置编排 openAt/moveTo/close。
    }

    /// 把门窗中心对到屏幕坐标 center（瞬切 setFrame，守决策 #6 不走 animator 通道）。
    private func positionWindow(center: NSPoint) {
        window.setFrame(NSRect(x: center.x - size / 2, y: center.y - size / 2,
                               width: size, height: size), display: false)
    }

    /// 在屏幕坐标 center（= 云宝当前位置）开门：定位 + orderFront + openness 0→1（弹性开门）。
    func openAt(_ center: NSPoint, tint: Color = ctyunRed) {
        positionWindow(center: center)
        state.tintColor = tint
        state.transitMode = .none   // 开门时为静止态
        window.orderFront(nil)
        window.alphaValue = 1
        hideWork?.cancel(); hideWork = nil
        // setFrame 与 openness 动画分到下一 runloop（决策 #6）
        DispatchQueue.main.async { [weak self] in self?.state.openness = 1 }
    }

    /// 门瞬移到新位置（保持开）—— 云宝切 anchor / 场景后身体位置变了，门跟过去贴住。
    func moveTo(_ center: NSPoint) {
        positionWindow(center: center)
    }

    /// 进入「吸入」段：记录段起点 t0，drawPortal 用 (t-t0) 自算 0→0.6 渐快 ramp（越吸越快）。
    /// 必须用 CACurrentMediaTime()——与 TimelineView context.date.timeIntervalSinceReferenceDate 同基准。
    func beginSuckIn() {
        state.transitT0 = CACurrentMediaTime()
        state.transitMode = .suckIn
    }

    /// 进入「抛出」段：重置 t0，ramp 从 0.6 冲到 1.0（抛出瞬间最猛），云宝从 B 旋出时门转最快。
    func beginThrowOut() {
        state.transitT0 = CACurrentMediaTime()
        state.transitMode = .throwOut
    }

    /// 收尾「收缩」段：全部粒子向心缩到中心一点（rr→0）+ 核心攒亮 —— 用户收尾：缩到一点→爆开→消失。
    func beginCollapse() {
        state.transitT0 = CACurrentMediaTime()
        state.transitMode = .collapse
    }

    /// 结束穿越段：转 .none，ramp 自然回落（drawPortal 用 mode=.none 给 0）。
    func endTransit() {
        state.transitMode = .none
    }

    /// 关门：openness 1→0 收门 → 0.45s 后淡出收窗。
    func close() {
        state.openness = 0
        state.transitMode = .none
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.state.openness < 0.01 else { return }
            self.window.alphaValue = 0; self.window.orderOut(nil)
        }
        hideWork?.cancel(); hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.52, execute: work)   // 配合开门 spring 0.42 调长，收门不闪断
    }
}
