import AppKit
import WebKit

/// 禁掉 WKWebView 原生右键菜单的子类：桌宠只有自定义「场景菜单」（monitor 弹 NSMenu），
/// 浏览器默认菜单（Reload 等）对像素桌宠毫无意义、漏出来非常出戏（用户报 Image#51）。
final class PetNoMenuWebView: WKWebView {
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        menu.removeAllItems()
    }
}

/// WKWebView 加载/失败日志（诊断 pet-host.html 是否真加载到）。独立 NSObject，非 @MainActor，回调里只 NSLog。
private final class PetNavLogger: NSObject, WKNavigationDelegate {
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        NSLog("[CtyunPet] ✅ pet-host.html 加载完成 url=\(w.url?.absoluteString ?? "nil")")
        // 页面就绪（window.ctyunPet 已挂载）→ 通知 overlay 应用桌宠纵向锚点（刘海/底部）
        NotificationCenter.default.post(name: .init("HermesPetPetHostLoaded"), object: nil)
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) {
        NSLog("[CtyunPet] ❌ didFail: \(e.localizedDescription)")
    }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        NSLog("[CtyunPet] ❌ didFailProvisional: \(e.localizedDescription)")
    }
}

/// 接收网页 `webkit.messageHandlers.petPos.postMessage({x,y,w,h})` 的桥接器。
///
/// WKScriptMessageHandler 的 `didReceive` 在 macOS 26 SDK 标 `@MainActor`，所以这里直接标
/// `@MainActor`；回调里只把视口包围盒回传给 overlay（弱引用，避免 WKUserContentController 强持 overlay）。
@MainActor
private final class PetPosHandler: NSObject, WKScriptMessageHandler {
    weak var overlay: CtyunPetOverlay?
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: Any],
              let x = d["x"] as? Double, let y = d["y"] as? Double,
              let w = d["w"] as? Double, let h = d["h"] as? Double else { return }
        overlay?.updatePetViewportRect(x: x, y: y, w: w, h: h)
    }
}

/// 像素云宝桌宠叠加窗 ☁️ —— 替代原版 Clawd 桌面漫步彩蛋。
///
/// 无边框、透明、**命中区外点击穿透**的 NSWindow，铺满主屏可见区，里面放一个**透明背景**的 WKWebView
/// 加载 bundle 里的 `pet/pet-host.html`，由网页把「像素云宝」渲染到桌面底部走动。
///
/// 透明关键（WKWebView 在透明窗上默认渲黑，必须三处齐全）：
///   ① 窗口 isOpaque=false + backgroundColor=.clear；② WKWebView `drawsBackground=false`（私有 KVC）+ 自身 layer 透明；
///   ③ 网页 body 背景 transparent（pet-host.html 已设）。
///
/// 命中检测（灵动岛同款，决策 #2）：窗口铺满全屏，常态 `ignoresMouseEvents=true` 全穿透到桌面。
/// 网页把云宝**视口包围盒**节流推过来 → 转**屏幕坐标**存 `petHitRect`；NSEvent global+local
/// monitor 监听 `.mouseMoved`，鼠标进 `petHitRect` → 切 `ignoresMouseEvents=false`（窗口抓住点击，
/// click-catcher 收双击），出区 → 切回 `true`。窗口 frame 永不变（决策 #1/#6，只切 ignoresMouseEvents）。
@MainActor
final class CtyunPetOverlay {
    static let shared = CtyunPetOverlay()

    private var window: NSWindow?
    private var webView: WKWebView?
    /// 拖文件接收窗：跟随云宝的非穿透小窗（移植原版 ClawdWalkOverlay 思路；主窗口全穿透接不了拖放）
    private var dropView: PetDropView?   // 接拖层：web 的同窗上层兄弟，真实 hitTest，frame 贴云宝同步
    private var posLogCount = 0   // dropWindow 坐标日志节流计数
    private var dragResumeWork: DispatchWorkItem?   // 拖离云宝后延迟恢复巡游的防抖任务（拖文件悬停 pause→drop/离开延迟 resume）
    /// ⭐ 拖放进行中标志：true 期间 updatePetViewportRect 绝不 setFrame（冻结接收带）。
    /// 根因（2026-06-29 日志实锤）——拖放会话期间云宝照走 → dropWindow 每帧 setFrame →
    /// AppKit 拖放目标追踪被冲垮 → 松手时 prepare/performDragOperation 不触发（=「第二次拖没反应」）。
    /// 冻结是确定性修复，不依赖 JS `ctyunPet.pause(true)` 是否真停（实测它没拦住进行中的走动 tween）。
    private var isDragActive = false
    /// 拖文件接收带在云宝包围盒(已含 hitPadding 20)四周再扩这么多 pt：收紧成「碰到/盖到云宝才触发」，不要"有距离就+"。
    private let dropExtra: CGFloat = 24
    /// Only neutral breaks may play automatically in the workstation.
    private var idleSceneTimer: Timer?
    private var gallery: PetGalleryController?
    /// 任务进行中（thinking/工具场景占用桌宠）→ 轮播让位，不打断真实任务表达。
    private var petBusy = false
    private var completionResetTask: Task<Void, Never>?
    private let navLogger = PetNavLogger()
    private let posHandler = PetPosHandler()
    private var isShown = false

    // 命中区（屏幕坐标，已 y 翻转）。nil = 还没拿到云宝位置。
    private var petHitRect: NSRect?
    private var mouseInside = false

    // NSEvent monitors（show 时装，hide 时拆）
    private var globalMonitor: Any?
    private var localMonitor: Any?

    // 命中区四周留较大 padding：鼠标「靠近」云宝就触发暂停/可点（不用精准压上），交互更顺手
    private let hitPadding: CGFloat = 20

    private init() {}

    func show() {
        if isShown { window?.orderFront(nil); return }
        guard let screen = NSScreen.main else { return }
        let frame = screen.visibleFrame

        // --- 透明无边框窗口 ---
        let w = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        // 桌宠使用普通桌面层：非激活 accessory app 的普通窗口会排在当前应用窗口之后，
        // 不会盖住工作内容；但不能再降到 normal-1——该层会被 Finder 的桌面层压住，
        // 造成 helper 虽在运行却完全不可见。
        w.level = .normal
        w.isOpaque = false
        w.backgroundColor = .clear
        w.hasShadow = false
        w.ignoresMouseEvents = true                  // 常态全穿透；命中区内由 monitor 动态切 false
        w.isMovableByWindowBackground = false
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        w.isReleasedWhenClosed = false

        // --- WKWebView config：注册 petPos message handler ---
        posHandler.overlay = self
        let ucc = WKUserContentController()
        ucc.add(posHandler, name: "petPos")
        let config = WKWebViewConfiguration()
        config.userContentController = ucc

        // --- 透明 WKWebView（禁原生右键菜单：桌宠只有自定义场景菜单，浏览器「Reload」不该漏出）---
        let web = PetNoMenuWebView(frame: NSRect(origin: .zero, size: frame.size), configuration: config)
        web.navigationDelegate = navLogger
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")          // 私有 KVC：WKWebView 不画背景
        web.wantsLayer = true
        web.layer?.backgroundColor = NSColor.clear.cgColor
        web.layer?.isOpaque = false
        if #available(macOS 12.0, *) { web.underPageBackgroundColor = .clear }

        // --- 容器：纯 NSView 持有 WKWebView（视觉）。点击/双击/右键由 NSEvent monitor 自判命中派发。---
        // ⚠️ 容器不再是 PetDropView、也不注册拖放：拖放统一交给独立 dropWindow 的 PetDropView（scoped 到云宝那条带），
        //   避免「整窗都接拖放 → 拖到屏幕任何地方都进对话」。
        let container = NSView(frame: NSRect(origin: .zero, size: frame.size))
        container.autoresizingMask = [.width, .height]
        web.frame = container.bounds
        container.addSubview(web)

        // ⭐⭐ 接拖层（严格复刻原版 ClawdWalkOverlay line 761/771：dropView 盖在 renderer 之上、独占拖放）。
        //   原版 renderer 是 NSHostingView（不抢拖放）；fork 换成 WKWebView **自带拖放目标**，会在云宝像素那块截胡。
        //   解法：PetDropView 盖在 web 之上、用「真实 hitTest」直接接住拖放（盖到云宝身上也接得到、不 defer 给 web）。
        //   ——独立 dropWindow + hitTest→nil 那套在云宝身上必然 defer 给下层 web、被截胡，是反复没修好的死结，已弃用。
        //   点击/右键靠原生 NSEvent monitor + 主窗 ignoresMouseEvents 动态穿透，与本层互不影响。
        //   frame 由 updatePetViewportRect 贴着云宝同步（scoped：碰到云宝才触发，拖老远不触发）。
        let dropView = PetDropView(frame: .zero)
        dropView.registerForDraggedTypes([.fileURL])
        container.addSubview(dropView)   // 必在 web 之后 add → 盖在 web 之上
        self.dropView = dropView

        w.contentView = container

        // --- 加载 bundle 内 pet/pet-host.html ---
        if let htmlURL = Bundle.main.url(forResource: "pet-host", withExtension: "html", subdirectory: "pet") {
            NSLog("[CtyunPet] 加载 \(htmlURL.path)")
            web.loadFileURL(htmlURL, allowingReadAccessTo: htmlURL.deletingLastPathComponent())
        } else {
            NSLog("[CtyunPet] ⚠️ 未找到 bundle 内 pet/pet-host.html")
        }

        self.window = w
        self.webView = web
        w.orderFront(nil)
        PetDropView.dlog("=== app start: in-window dropView on top of web @ \(Date()) ===")

        wireEmotions()
        installMouseMonitors()
        isShown = true
    }

    // MARK: - 命中检测：视口坐标 → 屏幕坐标

    /// 网页推来的云宝**视口包围盒**（左上原点，单位 pt）→ 存成**屏幕坐标矩形**（AppKit 左下原点）。
    ///
    /// 坐标换算：窗口铺满 `screen.visibleFrame`，WKWebView 顶满窗口。视口左上原点 → 屏幕左下原点：
    ///   - screenX = window.frame.minX + viewportX
    ///   - 视口 y 向下增；AppKit y 向上增。包围盒在视口里上边距顶 viewportY、下边 viewportY+h，
    ///     翻到屏幕坐标后矩形**下边** = 窗口顶 (frame.maxY) 减去视口下边 → screenY = frame.maxY - (viewportY + h)
    func updatePetViewportRect(x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat) {
        guard let win = window else { return }
        let f = win.frame
        let pad = hitPadding
        let screenX = f.minX + x - pad
        let screenY = f.maxY - (y + h) - pad
        petHitRect = NSRect(x: screenX, y: screenY, width: w + pad * 2, height: h + pad * 2)
        // HENGDAI: drop window spans full screen width (x fixed full, only y/height follow pet),
        //   not a narrow window chasing pet's moving x. Fixes 'second drag fails': old narrow
        //   window moved with pet -> on mouse-up it had slipped away -> prepareForDragOperation
        //   never fired. Band only takes drops (hitTest->nil lets mouse pass; click/hover still
        //   use petHitRect for precise hit). 拖文件横带:全屏宽接收带,云宝走到哪都接得住.
        // ⭐ 拖放进行中冻结接收带：绝不 setFrame（churn 会冲垮 AppKit 拖放目标追踪 → 松手 prepare/perform 不触发）。
        //   petHitRect 上面已照常更新，点击/hover 命中不受影响；带子由 HermesPetPetDragHovering 监听在 draggingEntered
        //   时一次性扩成全宽 generous 带并冻住，云宝拖放期间继续走也不影响这个静止靶。
        if isDragActive {
            // 冻结：拖放进行中保持当前接收区，不跟云宝走动（配合 pause 让云宝也定住）
        } else if let hit = petHitRect {
            // ⭐ 接收区 = 贴着云宝的小框（pet 包围盒四周扩 dropExtra）：碰到/盖到云宝才触发 ➕。
            //   dropView 是 web 的同窗上层兄弟（contentView 坐标 = 窗口基坐标）→ 屏幕坐标小框换算成窗口坐标设给它。
            dropView?.frame = win.convertFromScreen(hit.insetBy(dx: -dropExtra, dy: -dropExtra))
        } else {
            dropView?.frame = .zero
        }
        posLogCount += 1
        if posLogCount % 40 == 1, let b = dropView?.frame, let hr = petHitRect {   // 节流：记接收区(窗口坐标)+hitRect+原始视口
            PetDropView.dlog("dropView x=\(Int(b.minX)) y=\(Int(b.minY)) w=\(Int(b.width)) h=\(Int(b.height)) drag=\(isDragActive) | hit minY=\(Int(hr.minY)) | vp y=\(Int(y)) h=\(Int(h)) [inwin-v6]")
        }
        // 位置可能在鼠标静止时变（云宝走动），主动按当前鼠标重判一次穿透态
        evaluatePassthrough(at: NSEvent.mouseLocation)
    }

    /// 装全局 + 本地 monitor：mouseMoved 追命中区切穿透；leftMouseDown/rightMouseDown 直接判命中+派发。
    ///
    /// ⭐ 照灵动岛范式（DynamicIslandController 用 monitor 自判 clickRect.contains 直接调 onTapped）——
    /// 点击**不**依赖「进区切 ignoresMouseEvents=false 后让某个 view 收 mouseDown」(原 catcher 方案在
    /// 无边框非 key 全屏穿透窗下根本收不到点击)，而是 monitor 读全局鼠标位置自判 petHitRect.contains 直接派发手势。
    /// global+local 都挂同一掩码：穿透态点击穿到别 app→global 收；非穿透态点击落本窗→local 收，互不重复。
    private func installMouseMonitors() {
        let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDown, .rightMouseDown]
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] ev in
            MainActor.assumeIsolated { _ = self?.handleMonitorEvent(ev) }
        }
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] ev in
            var consumed = false
            MainActor.assumeIsolated { consumed = self?.handleMonitorEvent(ev) ?? false }
            // 命中桌宠的右键被场景菜单消费 → 吞掉事件，别再传给 WKWebView
            //（否则它会叠弹浏览器默认菜单「Reload」，用户报 Image#51）。
            return consumed ? nil : ev
        }
    }

    /// 双击自判时间窗：global monitor 下 NSEvent.clickCount 在穿透窗不可靠，改用单调时钟自管两次左键间隔。
    private var lastLeftDownAt: TimeInterval = 0

    /// monitor 统一回调：移动→切穿透；左键命中→自判双击开对话；右键命中→弹场景菜单。
    /// 返回 true = 事件已消费（local monitor 据此吞掉，不再传 WKWebView）。
    @discardableResult
    private func handleMonitorEvent(_ ev: NSEvent) -> Bool {
        let p = NSEvent.mouseLocation
        switch ev.type {
        case .mouseMoved:
            evaluatePassthrough(at: p)
        case .leftMouseDown:
            guard let rect = petHitRect, rect.contains(p) else { return false }
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastLeftDownAt < 0.4 { lastLeftDownAt = 0; handleDoubleClick() }
            else { lastLeftDownAt = now }
        case .rightMouseDown:
            guard let rect = petHitRect, rect.contains(p) else { return false }
            window?.ignoresMouseEvents = false      // 让右键菜单 popUp 的响应链可用
            mouseInside = true
            showScenarioMenu()
            return true    // 场景菜单已弹，吞掉右键防 WKWebView 叠弹「Reload」
        default:
            break
        }
        return false
    }

    private func removeMouseMonitors() {
        if let g = globalMonitor { NSEvent.removeMonitor(g); globalMonitor = nil }
        if let l = localMonitor { NSEvent.removeMonitor(l); localMonitor = nil }
    }

    /// 鼠标屏幕坐标 vs 命中矩形：区内 → 窗口抓点击；区外 → 穿透桌面。
    private func evaluatePassthrough(at point: NSPoint) {
        guard let win = window, let rect = petHitRect else {
            if mouseInside { mouseInside = false; window?.ignoresMouseEvents = true }
            return
        }
        let inside = rect.contains(point)
        if inside == mouseInside { return }                     // 状态没变不动窗口
        mouseInside = inside
        win.ignoresMouseEvents = !inside                        // 区内 false 抓点击 / 区外 true 穿透
        // 鼠标进云宝 → 停下巡游 + 触发 hero「挥手打招呼」(hello)，好交互又有反馈；离开 → 回 idle 继续走。
        if inside {
            js("window.ctyunPet&&(ctyunPet.pause(true),ctyunPet.greet())")
        } else {
            // 离开 → 回 idle；是否恢复巡游取决于「桌宠动效」开关：quietMode 开则保持暂停(不乱走)，否则继续走。
            if !isDragActive { js("window.ctyunPet&&ctyunPet.pause(false)") }
        }
    }

    // MARK: - 手势

    /// 区内双击云宝 → 打开对话窗（复用全局通知，AppDelegate 监听后 ChatWindowController.show()）。
    private func handleDoubleClick() {
        NotificationCenter.default.post(name: .init("YunbaoOpenWorkstationRequested"), object: nil)
    }

    // MARK: - 右键场景菜单

    /// 右键云宝 → 在鼠标位置弹「切换场景」菜单。
    /// 遍历 `CtyunScenario.allCases` 建项（title=displayName，image=SF Symbol，当前场景打勾），
    /// 点击 → `handleScenarioPick` 设 `CtyunScenario.current` 并冒气泡反馈。
    @MainActor
    func showScenarioMenu() {
        let menu = AppDelegate.isEmbeddedInWorkstation ? makeWorkstationMenu() : makeStandaloneScenarioMenu()
        // 在当前鼠标屏幕位置弹出：转成窗口坐标后用 popUp(positioning:at:in:)。
        guard let contentView = window?.contentView else { return }
        let screenPoint = NSEvent.mouseLocation
        let windowPoint = window?.convertPoint(fromScreen: screenPoint) ?? .zero
        let viewPoint = contentView.convert(windowPoint, from: nil)
        menu.popUp(positioning: nil, at: viewPoint, in: contentView)
    }

    func makeWorkstationMenu() -> NSMenu {
        let menu = NSMenu()
        for (key, destination, icon) in [
            ("open", "workstation", "macwindow"),
            ("experts", "open_experts", "person.2"),
            ("notes", "open_notes", "square.and.pencil"),
            ("museum", "open_museum", "archivebox"),
        ] {
            let item = NSMenuItem(title: L("app.workstationMenu.\(key)"),
                                  action: #selector(openWorkstationDestination(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = destination
            item.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let gallery = NSMenuItem(title: L("app.workstationMenu.gallery"),
                                 action: #selector(openMotionGallery), keyEquivalent: "")
        gallery.target = self
        gallery.image = NSImage(systemSymbolName: "square.grid.2x2", accessibilityDescription: nil)
        menu.addItem(gallery)
        menu.addItem(.separator())
        menu.addPetQuitItem(title: L("app.menu.quit"))
        return menu
    }

    @objc private func openMotionGallery() {
        if gallery == nil {
            gallery = PetGalleryController { [weak self] in self?.gallery = nil }
        }
        gallery?.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func openWorkstationDestination(_ sender: NSMenuItem) {
        guard let destination = sender.representedObject as? String else { return }
        NotificationCenter.default.post(name: .init("YunbaoOpenWorkstationRequested"), object: nil,
                                        userInfo: ["destination": destination])
    }

    private func makeStandaloneScenarioMenu() -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false

        // 语音转文字入口：右键桌宠 → 说话 → 识别文字填进输入框确认发（也可点输入栏🎤）
        // 标题不带 emoji：image 已是 SF Symbol mic.fill，跟下面场景项（纯文字 + SF Symbol）风格统一，
        // 否则「🎤 emoji + mic.fill image」= 两个麦克风、跟场景列表不协调。
        let voice = NSMenuItem(title: "说话转文字发任务",
                               action: #selector(voiceMenuItemClicked),
                               keyEquivalent: "")
        voice.target = self
        if let mic = NSImage(systemSymbolName: "mic.fill", accessibilityDescription: "语音转文字") {
            voice.image = mic
        }
        menu.addItem(voice)

        // 云宝定制（#56 A'，Image#74）：右键直达工作台笔记模式（经 inbox action=open_notes 深链）
        let notes = NSMenuItem(title: "打开笔记",
                               action: #selector(notesMenuItemClicked),
                               keyEquivalent: "")
        notes.target = self
        if let img = NSImage(systemSymbolName: "square.and.pencil", accessibilityDescription: "打开笔记") {
            notes.image = img
        }
        menu.addItem(notes)
        menu.addItem(.separator())

        // 顶部不可点标题项
        let header = NSMenuItem(title: "切换场景", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)
        menu.addItem(.separator())

        let current = CtyunScenario.current
        for scenario in CtyunScenario.allCases {
            let item = NSMenuItem(title: scenario.displayName,
                                  action: #selector(scenarioMenuItemClicked(_:)),
                                  keyEquivalent: "")
            item.target = self
            item.representedObject = scenario.rawValue        // enum 不是 @objc，用 rawValue 字符串存
            item.state = (scenario == current) ? .on : .off
            if let img = NSImage(systemSymbolName: scenario.icon, accessibilityDescription: scenario.displayName) {
                item.image = img
            }
            menu.addItem(item)
        }

        menu.addItem(.separator())
        menu.addPetQuitItem(title: L("app.menu.quit"))

        return menu
    }

    /// 「打开笔记」点击 → 通知 AppDelegate 唤起工作台并直达笔记模式（云宝定制 #56 A'）
    @objc private func notesMenuItemClicked() {
        js("window.ctyunPet&&ctyunPet.bubble('带你去写笔记～')")
        NotificationCenter.default.post(name: .init("YunbaoOpenNotesRequested"), object: nil)
    }

    /// 菜单项点击（主线程，@MainActor 安全）。从 representedObject 取回场景 → 切换 + 反馈。
    @objc private func scenarioMenuItemClicked(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let scenario = CtyunScenario(rawValue: raw) else { return }
        CtyunScenario.current = scenario
        // 云宝头顶冒气泡反馈（pet-host.html 的 bubble 桥接 API；中文需转义）。
        let escaped = scenario.displayName.replacingOccurrences(of: "\\", with: "\\\\")
                                          .replacingOccurrences(of: "'", with: "\\'")
        js("window.ctyunPet&&ctyunPet.bubble('已进入「\(escaped)」场景')")
        // 右键选场景是明确用户操作：只经专用入口唤起母应用，避免后台广播抢前台。
        NotificationCenter.default.post(name: .init("YunbaoOpenWorkstationRequested"), object: nil)
    }

    /// 右键菜单「语音转文字发任务」→ 点击切换语音转文字：开录→说话→（点麦克风或再触发）停 →
    /// 识别文字填进输入框让你确认发（不自动发、不进连续陪聊）。AppDelegate 监听 toggle VoiceInputController。
    @objc private func voiceMenuItemClicked() {
        // 启动语音工作流面板（刘海下方可编辑面板：录音→编辑→优化/选场景/发送），不再走旧的"灌聊天窗输入框"流程。
        NotificationCenter.default.post(name: .init("HermesPetVoiceWorkflowStart"), object: nil)
    }

    /// 把 app 任务事件映射成云宝情绪（决策：情绪=任务事件直驱，不做养成）。只在首次 show() 接一次。
    /// The workstation owns this display. Hover and drop handlers can pause
    /// movement but must never acknowledge or clear a request for approval.
    func display(_ report: WorkstationActivityProjection.Transition) {
        completionResetTask?.cancel()
        let scene: String
        if report.isWaiting {
            scene = "attention"
        } else if report.workstationRunning {
            switch report.phase {
            case .read, .list: scene = "reading"
            case .search, .fetch: scene = "monitor"
            case .edit: scene = "working:1"
            case .execute: scene = "working"
            case .tools: scene = "conducting"
            default: scene = "thinking"
            }
        } else if report.success { scene = "happy" }
        else if report.outcome == "failed" { scene = "error" }
        else { scene = "idle" }
        js("window.ctyunPet&&ctyunPet.setScene('\(scene)')")
        guard report.finishesWorkstation, !report.isWaiting, scene != "idle" else { return }
        completionResetTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled else { return }
            self?.js("window.ctyunPet&&ctyunPet.setScene('idle')")
        }
    }

    private func wireEmotions() {
        let nc = NotificationCenter.default
        func on(_ name: String, _ script: @escaping @Sendable () -> String) {
            nc.addObserver(forName: .init(name), object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.js(script()) }
            }
        }
        // 任务进行 → 思考态 + 暂停空闲轮播；完成 → 报喜 2s 回 idle + 恢复轮播
        if !AppDelegate.isEmbeddedInWorkstation {
            nc.addObserver(forName: .init("HermesPetTaskStarted"), object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.completionResetTask?.cancel()
                    self?.petBusy = true
                    self?.js("window.ctyunPet&&ctyunPet.setScene('thinking',true)")
                }
            }
            nc.addObserver(forName: .init("HermesPetTaskFinished"), object: nil, queue: .main) { [weak self] note in
                let success = (note.userInfo?["success"] as? Bool) ?? false
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.completionResetTask?.cancel()
                    self.petBusy = false
                    self.js("window.ctyunPet&&ctyunPet.setScene('\(success ? "happy" : "idle")',true)")
                    if success {
                        self.completionResetTask = Task { @MainActor [weak self] in
                            try? await Task.sleep(nanoseconds: 2_000_000_000)
                            guard !Task.isCancelled else { return }
                            self?.js("window.ctyunPet&&ctyunPet.setScene('idle')")
                        }
                    }
                }
            }
            // 工具调用 → 按工具种类切对应场景(pixelbao 现成 36 场景)，桌宠"显示任务信息"。
            nc.addObserver(forName: .init("HermesPetToolStarted"), object: nil, queue: .main) { [weak self] note in
                let name = (note.userInfo?["name"] as? String) ?? ""
                let file = (note.userInfo?["file_path"] as? String).map { ($0 as NSString).lastPathComponent } ?? ""
                MainActor.assumeIsolated { self?.showToolScene(name: name, file: file) }
            }
            // 桌宠纵向位置：页面就绪 + 设置项变更时，按 UserDefaults 应用锚点（默认刘海顶部）
        }
        on("HermesPetPetHostLoaded") { Self.anchorScript() }
        on("HermesPetPetPositionChanged") { Self.anchorScript() }
        // 桌宠大小：页面就绪 + 设置项「桌宠大小」档位变更时，按 UserDefaults petWalkSizeScale 注入 scale
        // （SettingsView 改档位即 post PetWalkSizeScale.didChangeNotification，这里终于有当前桌宠在听）
        on("HermesPetPetHostLoaded") { Self.scaleScript() }
        on(PetWalkSizeScale.didChangeNotification.rawValue) { Self.scaleScript() }
        // 「桌宠动效」开关(quietMode)：页面就绪 + 开关变更时，quietMode 开则暂停桌宠巡游(不乱走)。
        // 同 petWalkSizeScale 一样，原本只有停用的旧桌宠在听，新桌宠此前不读 → 开关是死的，现接上。
        on("HermesPetPetHostLoaded") { Self.animationScript() }
        on("HermesPetPetAnimationsChanged") { Self.animationScript() }
        // A newly created web view must inherit a live task before idle gestures.
        nc.addObserver(forName: .init("HermesPetPetHostLoaded"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                if AppDelegate.isEmbeddedInWorkstation, let report = IslandWorkInfoState.shared.report,
                   report.workstationRunning || report.isWaiting {
                    self?.display(report)
                }
                self?.startIdleShowcase()
            }
        }
        // ⭐ 拖文件悬停云宝 → pause 巡游让 dropWindow 从「移动靶」变「静止靶」（修「第一次拖有反应、第二次失效」：
        //   拖放会话期间系统不发 mouseMoved → 云宝照走 → dropWindow 高速移动 → 松手时已溜走、drop 落空）。
        //   松开/拖离 → 延迟 0.4s 恢复，0.4s 内若再次进入即取消，防 enter/exit 边界抖动反复 pause/resume。
        nc.addObserver(forName: .init("HermesPetPetDragHovering"), object: nil, queue: .main) { [weak self] note in
            let hovering = (note.userInfo?["hovering"] as? Bool) ?? false
            MainActor.assumeIsolated {
                guard let self = self else { return }
                if hovering {
                    self.dragResumeWork?.cancel(); self.dragResumeWork = nil
                    // ⭐ 拖放悬停云宝：① pause(true) 让云宝定住(不再满屏跑) ② isDragActive 冻结接收带(不跟动)。
                    //   两者一起，接收区稳稳停在云宝身上 → 松手必落区内。draggingUpdated 周期续命防误解冻。
                    self.isDragActive = true
                    self.js("window.ctyunPet&&ctyunPet.pause(true)")
                } else {
                    self.dragResumeWork?.cancel()
                    let work = DispatchWorkItem { [weak self] in
                        MainActor.assumeIsolated {
                            guard let self = self else { return }
                            self.isDragActive = false   // 解冻：接收带恢复每帧跟随云宝（1.5s 防抖确认确实拖离/已 drop）
                            // 复用鼠标离开云宝的恢复逻辑：quietMode 开则保持暂停(不乱走)，否则继续巡游。
                            if !self.mouseInside { self.js("window.ctyunPet&&ctyunPet.pause(false)") }
                        }
                    }
                    self.dragResumeWork = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)   // 拉长防抖：拖放中短暂离带不误解冻、不让云宝中途又跑
                }
            }
        }
        // 注：不再「聊天时隐藏桌宠」——桌宠窗层级已压到所有窗口之下(.normal-1)，聊天窗天然盖住它，
        // 桌宠稳定留在桌面（露出处可见），不会浮上聊天窗。比靠通知/Timer 隐藏可靠。
    }

    /// 工具种类 → pixelbao 场景（桌宠按「在干什么」表达，用现成 36 场景）；写改类带文件名气泡 = 显示任务信息。
    private func showToolScene(name: String, file: String) {
        let n = name.lowercased()
        let scene: String
        if n.contains("write") || n.contains("edit") { scene = "saving" }
        else if n.contains("read") || n.contains("grep") || n.contains("glob") || n.contains("search") { scene = "reading" }
        else if n.contains("bash") || n.contains("command") || n.contains("exec") || n.contains("shell") { scene = "deploying" }
        else if n.contains("web") || n.contains("fetch") || n.contains("http") || n.contains("upload") { scene = "uploading" }
        else { scene = "working" }
        js("window.ctyunPet&&ctyunPet.setScene('\(scene)',true)")
        // 写改类带文件名气泡（最有「任务信息」价值）；其余只切场景不冒泡，避免刷屏。
        if scene == "saving", !file.isEmpty {
            let esc = file.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
            js("window.ctyunPet&&ctyunPet.bubble('\(esc)')")
        }
    }

    /// Standalone-only scene pool. The workstation gets the full set in its gallery.
    /// 排除负面(alert/angry/error/cry/pout)、纯状态(thinking/happy)、交互态(hello/thanks/question)、工具态(saving/reading/…由真实任务触发)。
    private static let idleShowcaseScenes = [
        "coffee", "drink", "celebrate", "cheer", "love", "snapshot", "laugh", "dozing", "sleeping",
        "backup", "cdn", "database", "migrating", "monitor", "packaging", "scaling", "shield", "training",
        "balancing", "carrying", "conducting", "juggling", "sweeping", "cleanup", "watering", "coldstart", "attention"
    ]

    /// 启动空闲场景轮播：每 ~13s，若桌宠空闲（无任务 + 鼠标没在它身上 + 非 quietMode），
    /// 随机演一个展示型场景 ~4.5s 再回 idle 继续巡游 —— 让几十个场景轮流露脸，不再反复就那几个。
    private func startIdleShowcase() {
        idleSceneTimer?.invalidate()
        let embedded = AppDelegate.isEmbeddedInWorkstation
        let t = Timer(timeInterval: embedded ? 55 : 13, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                guard !self.petBusy, !self.isDragActive, !self.mouseInside,
                      SoundManager.allowsPassiveFeedback,
                      !UserDefaults.standard.bool(forKey: "quietMode") else { return }
                if embedded {
                    // JS checks whether a foreground state or gesture owns the
                    // view. Its timeout never changes a task or permission.
                    if self.isShown { self.js("window.ctyunPet&&ctyunPet.relax()") }
                    return
                }
                // 正式版：整体穿越频次 ~20%（大部分原地展示场景、保持默认形象；少数穿越）；穿越时两种形式 4:6。
                // 〔待办·场景调度策略〕场景轮换是否覆盖全部形象、是否按对话/任务匹配切换 —— 后续单独迭代。
                if Int.random(in: 0..<10) < 2 {
                    // 20% 穿越
                    let away = (self.currentAnchor == "top") ? "bottom" : "top"
                    if Int.random(in: 0..<10) < 4 {
                        // 4 成现有 top↔bottom 穿梭（穿越后展示 showcase）
                        let scene = Self.idleShowcaseScenes.randomElement() ?? "coffee"
                        self.teleport(toAnchor: away, toScene: scene)
                        DispatchQueue.main.asyncAfter(deadline: .now() + 4.5) { [weak self] in
                            guard let self, !self.petBusy, !self.mouseInside else { return }
                            self.js("window.ctyunPet&&ctyunPet.setScene('idle')")
                        }
                    } else {
                        // 6 成新「头顶星云坠落」叙事（坠落后回 idle 默认）
                        self.teleportDramatic(toAnchor: away)
                    }
                } else {
                    // 80% 原地展示一个 showcase 场景（不穿越，桌宠当前位置切场景 4.5s 回 idle）
                    let scene = Self.idleShowcaseScenes.randomElement() ?? "coffee"
                    self.js("window.ctyunPet&&ctyunPet.setScene('\(scene)',true)")
                    DispatchQueue.main.asyncAfter(deadline: .now() + 4.5) { [weak self] in
                        guard let self, !self.petBusy, !self.mouseInside else { return }
                        self.js("window.ctyunPet&&ctyunPet.setScene('idle')")
                    }
                }
            }
        }
        // .common mode：拖窗口/菜单弹出期间也不暂停轮播
        RunLoop.main.add(t, forMode: .common)
        idleSceneTimer = t
    }

    private var teleporting = false
    /// 云宝当前实际锚点（top/bottom）—— 瞬移在两者间交替穿梭、停在新位置不回原位；初始读用户设置。
    private lazy var currentAnchor: String = (UserDefaults.standard.string(forKey: Self.petPositionKey) == "bottom") ? "bottom" : "top"

    /// ⭐ 云宝瞬移（带位置移动 —— A 点被虫洞吞没、B 点被虫洞抛出，体现穿越感）。
    /// 云宝是 web 定点桌宠、水平位置由 pixelbao 控制不能改（红线），但垂直能动：`setAnchor` 切 top(刘海下)↔bottom(桌面底) = 移动大半屏。
    /// 虫洞的「先出现 → 吸入（内旋收缩）→ 抛出（外喷爆发）→ 加速旋转」**全部由传送门窗口 Canvas 承担**（可控、无 transform 残影风险）；
    /// 云宝本体只做 alpha 淡出/淡入 + teleport 场景自带旋出缩放（不碰 WebKit layer transform）。
    /// 时序：
    ///   t=0.00 门在云宝当前(A)位置弹开成型（云宝仍可见 —— 「虫洞先出现」）
    ///   t=0.18 进「吸入」段：门渐快旋转(0→0.6) + 星点内旋收缩 + 云宝在 A 淡出（被吞没，在 A 消失）
    ///   t=0.42 进「抛出」段：门冲到最快(→1.0) + 星点外喷爆发 + setAnchor 到对侧 B + teleport 姿态(旋出缩放)
    ///              + 门跟到 B + 云宝在 B 淡入（从虫洞被抛出，B 侧旋出放大）
    ///   t=0.72 抛出完成 → 结束穿越（门回落） → t=0.82 收门 → t=0.98 切场景清理
    /// - toAnchor: 目标位置 'top'/'bottom'（移动到这）；toScene: 淡入后展示场景（nil→idle）。
    func teleport(toAnchor anchor: String, toScene scene: String? = nil) {
        guard isShown, !teleporting, let w = window, w.isVisible, let rect = petHitRect else { return }
        teleporting = true
        let fromCenter = NSPoint(x: rect.midX, y: rect.midY)
        js("window.ctyunPet&&ctyunPet.pause(true)")   // 停巡游，免得动画期间云宝位移

        // 阶段1 (t=0)：门在云宝当前(A)位置弹开成型（云宝仍可见 —— 「虫洞先出现」）
        ScenePortalController.shared?.openAt(fromCenter)

        // 阶段2 (t=0.45)：星云先逐渐出现(更久)→ 再进「吸入」段暴吸（用户：出现长一点，先逐渐出现再突然吸入）
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, self.teleporting, let w = self.window else { return }
            ScenePortalController.shared?.beginSuckIn()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.24
                ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
                w.animator().alphaValue = 0
            }

            // 阶段3 (t=0.42)：「抛出」段 —— 门冲到最快 + 星点外喷爆发 + 瞬移到 B + 旋出姿态 + 云宝在 B 淡入
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.24) { [weak self] in
                guard let self, self.teleporting, let w = self.window else { return }
                ScenePortalController.shared?.beginThrowOut()
                self.js("window.ctyunPet&&ctyunPet.setAnchor('\(anchor)')")       // ⭐ 瞬移到对侧（A→B）
                self.currentAnchor = anchor                                       // 记住停在新位置
                self.js("window.ctyunPet&&ctyunPet.setScene('teleport',true)")    // 瞬移姿态：旋转弹入缩放+星星环绕（B 侧旋出）
                // 等一帧让网页把云宝新(B)位置 push 上来，门跟过去贴住 B
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
                    guard let self, let r = self.petHitRect else { return }
                    ScenePortalController.shared?.moveTo(NSPoint(x: r.midX, y: r.midY))
                }
                // 云宝在 B 淡入（teleport 场景 keyframe 自带旋出+放大，配合门外喷爆发 → 从虫洞抛出感）
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.30
                    ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                    w.animator().alphaValue = 1
                }

                // 阶段4 (t=0.72)：收尾爆散①—— 门粒子全部缩到一点（collapse：rr→0 聚中心 + 核心攒亮）
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.30) { [weak self] in
                    guard let self else { return }
                    ScenePortalController.shared?.beginCollapse()
                    // 阶段5 (t=0.97)：收尾爆散②—— 爆开一下（复用 throwOut：爆发外喷 + 青白爆闪）
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                        guard let self else { return }
                        ScenePortalController.shared?.beginThrowOut()
                        // 阶段6 (t=1.10)：爆开瞬间整体淡出消失 + 清理 + 恢复巡游
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.13) { [weak self] in
                            guard let self else { return }
                            ScenePortalController.shared?.close()
                            self.window?.alphaValue = 1   // 防御：确保云宝可见
                            if let scene {
                                self.js("window.ctyunPet&&ctyunPet.setScene('\(scene)',true)")
                            } else {
                                self.js("window.ctyunPet&&ctyunPet.setScene('idle')")
                            }
                            self.js("window.ctyunPet&&ctyunPet.pause(false)")
                            self.teleporting = false
                        }
                    }
                }
            }
        }
    }

    /// ⭐ 戏剧化瞬移（新场景，idle 时 6 成概率）：头顶星云 → 云宝被吸上去 → 穿越 → 对侧头顶星云先现 → 云宝坠落砸落地 → 收尾爆散。
    /// 复用 ScenePortalController 星云渲染 + collapse 收尾；与现有 teleport(top↔bottom 穿梭)并存、互不影响。
    func teleportDramatic(toAnchor anchor: String) {
        guard isShown, !teleporting, let w = window, w.isVisible, let rect = petHitRect else { return }
        teleporting = true
        let headA = NSPoint(x: rect.midX, y: rect.maxY + 16)   // A：云宝头顶上方（星云在头顶聚拢）
        js("window.ctyunPet&&ctyunPet.pause(true)")

        // ① 头顶开星云（逐渐浮现，复用 openAt + spring 0.42）
        ScenePortalController.shared?.openAt(headA)

        // ② t=0.45：星云收拢 + 云宝被吸上去（suckUp JS opacity 自己控制飞升消失——不用 Swift alpha，否则 0.4s 透明会盖住飞升动作）
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, self.teleporting, self.window != nil else { return }
            ScenePortalController.shared?.beginSuckIn()
            self.js("window.ctyunPet&&ctyunPet.setScene('suckUp',true)")

            // ③ t=0.95：等 suckUp 飞升动作播完(.5s) → 穿越到对侧 B + 门移到 B 头顶（云宝此刻已飞走消失）
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.50) { [weak self] in
                guard let self, self.teleporting else { return }
                self.js("window.ctyunPet&&ctyunPet.setAnchor('\(anchor)')")
                self.currentAnchor = anchor
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
                    guard let self, let r = self.petHitRect else { return }
                    ScenePortalController.shared?.moveTo(NSPoint(x: r.midX, y: r.maxY + 16))
                }

                // ④ t=1.05：B 头顶星云爆发 → 云宝从星云喷出坠落（dropIn 砸落地）
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.20) { [weak self] in
                    guard let self, let w = self.window else { return }
                    ScenePortalController.shared?.beginThrowOut()
                    self.js("window.ctyunPet&&ctyunPet.setScene('dropIn',true)")
                    w.alphaValue = 1

                    // ⑤ t=1.55：坠落落地后 → 门收尾爆散（缩到点→爆开→消失）
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.50) { [weak self] in
                        guard let self else { return }
                        ScenePortalController.shared?.beginCollapse()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                            guard let self else { return }
                            ScenePortalController.shared?.beginThrowOut()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.13) { [weak self] in
                                guard let self else { return }
                                ScenePortalController.shared?.close()
                                self.window?.alphaValue = 1
                                self.js("window.ctyunPet&&ctyunPet.setScene('idle')")
                                self.js("window.ctyunPet&&ctyunPet.pause(false)")
                                self.teleporting = false
                            }
                        }
                    }
                }
            }
        }
    }

    /// 读「桌宠位置」偏好（UserDefaults `ctyunPetPosition`，默认 top=刘海下），生成 setAnchor 调用脚本。
    /// nonisolated：只读 UserDefaults（线程安全），让 `{ Self.anchorScript() }` 是普通 `() -> String`。
    nonisolated static let petPositionKey = "ctyunPetPosition"
    nonisolated static func anchorScript() -> String {
        let pos = (UserDefaults.standard.string(forKey: petPositionKey) == "bottom") ? "bottom" : "top"
        return "window.ctyunPet&&ctyunPet.setAnchor('\(pos)')"
    }

    /// 读「桌宠大小」档位（UserDefaults `petWalkSizeScale`，5 档 0.7/0.85/1.0/1.2/1.5，默认 1.0），
    /// 生成 setScale 调用脚本注入桌宠网页。nonisolated：只读 UserDefaults，线程安全。
    nonisolated static func scaleScript() -> String {
        var s = UserDefaults.standard.double(forKey: PetWalkSizeScale.storageKey)
        if s <= 0 { s = PetWalkSizeScale.default }
        return "window.ctyunPet&&ctyunPet.setScale(\(s))"
    }

    /// 读「桌宠动效」开关（UserDefaults `quietMode`），同时停止巡游和图层动画，独立于悬停暂停。
    /// nonisolated：只读 UserDefaults，线程安全。
    nonisolated static func animationScript() -> String {
        let quiet = UserDefaults.standard.bool(forKey: "quietMode")
        return "window.ctyunPet&&ctyunPet.setQuiet(\(quiet ? "true" : "false"))"
    }

    func hide() {
        removeMouseMonitors()
        window?.ignoresMouseEvents = true
        mouseInside = false
        window?.orderOut(nil)
        isShown = false
    }

    /// ⭐ 聊天窗打开/关闭时由 ChatWindowController **直接调用**（不靠通知/Timer，最可靠）：
    /// 聊天窗是透明圆角浮窗，桌宠即便层级在它之下也会从透明输入区「透」上来 → 聊天一开就把桌宠 orderOut。
    func setHiddenForChat(_ hidden: Bool) {
        guard isShown, let w = window else { return }
        if hidden { w.orderOut(nil) } else { w.orderFront(nil) }
    }

    /// 调网页桥接 API（情绪/事件映射用）。
    func js(_ script: String) { webView?.evaluateJavaScript(script, completionHandler: nil) }

    // MARK: - TODO 后续轮次
    // - 右键（rightMouseDown）弹场景菜单（已留 onRightClick 占位）。
    // - 跨屏跟随 / 屏幕参数变化重新对齐 frame（多屏时 petHitRect 换算需带对应 screen 偏移）。
}

/// 桌宠拖拽接收层：拖文件到桌宠 → 读绝对路径 → 通知 ChatViewModel 加进对话附件（决策 #9 路径模式，不读全文）。
/// ⭐ 同步读 pasteboard（`readObjects`），不走 `NSItemProvider` 异步回调，避开决策 #22 的 @MainActor 崩。
final class PetDropView: NSView {
    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        registerForDraggedTypes([.fileURL])   // 自注册：放进独立 drop 窗口里也能接拖放
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) unsupported") }

    /// 拖放诊断写文件（log show 在本机读不到本 app 的 NSLog，故落 /tmp 文件，由 Read 工具核验）。
    /// nonisolated：只写文件不碰 UI，需从 observer 的 nonisolated 上下文也能调。
    nonisolated static func dlog(_ s: String) {
        let url = URL(fileURLWithPath: "/tmp/ctyunpet-drag.log")
        guard let data = "\(s)\n".data(using: .utf8) else { return }
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile(); h.write(data); try? h.close()
        } else { try? data.write(to: url) }
    }

    /// ⭐ 不再 override hitTest→nil：本接拖层现在是 WKWebView 的**同窗上层兄弟**，必须用「真实 hitTest」
    /// 才能在云宝像素那块直接接住拖放（hitTest→nil 会 defer 给下层 web、被它截胡 = 反复没修好的死结）。
    /// 鼠标点击/右键不受影响：桌宠点击靠原生 NSEvent monitor，且主窗 ignoresMouseEvents 在区外常态穿透、
    /// 区内本接拖层 mouseDown 不消费（默认 NSView 行为），monitor 照样判命中派发。

    override func draggingExited(_ sender: NSDraggingInfo?) {
        PetDropView.dlog("draggingExited @ \(Date())")
        // 拖离云宝 → 通知 CtyunPetOverlay 恢复巡游（延迟防抖，见监听处）。
        NotificationCenter.default.post(
            name: .init("HermesPetPetDragHovering"), object: nil, userInfo: ["hovering": false]
        )
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        PetDropView.dlog("draggingEntered @ \(Date())")
        // ⭐ 拖文件悬停云宝 → 通知 pause 巡游，让 dropWindow 从「移动靶」变「静止靶」（否则云宝走动、松手时
        //   dropWindow 已溜走 → prepareForDragOperation 不触发 → 第二次起拖不上。根因详见监听处注释）。
        NotificationCenter.default.post(
            name: .init("HermesPetPetDragHovering"), object: nil, userInfo: ["hovering": true]
        )
        return .copy   // ⭐ 对齐原版：无条件 .copy。之前用 canReadObject 条件，false 时返回 [] → drop 被拒、performDragOperation 不触发（正是"拖了没反应"的根因）
    }
    /// 悬停期间持续返回 .copy，保持拖放有效（对齐原版，无条件）。
    nonisolated(unsafe) private static var lastHoverPost: TimeInterval = 0
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        // ⭐ 持续悬停也周期性续命 hovering:true（节流 ~5Hz）：取消任何因短暂 exit 排下的「恢复巡游」防抖，
        //   保证整段拖放云宝一直定住、接收带一直冻住——拖到一半云宝不会又跑了（修「第二次拖要满屏找」）。
        let now = ProcessInfo.processInfo.systemUptime
        if now - Self.lastHoverPost > 0.2 {
            Self.lastHoverPost = now
            NotificationCenter.default.post(
                name: .init("HermesPetPetDragHovering"), object: nil, userInfo: ["hovering": true])
        }
        return .copy
    }
    /// ⭐ 对齐原版 FileDropView（之前移植漏了）：不返回 true 则 performDragOperation 不触发。
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        PetDropView.dlog("prepareForDragOperation @ \(Date())")
        return true
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = (sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: nil) as? [URL]) ?? []
        let paths = urls.map { $0.path }.filter { !$0.isEmpty }
        PetDropView.dlog("performDragOperation: \(paths.count) file(s) @ \(Date())")
        // drop 完成 → 退出 hover 暂停态，恢复巡游（延迟防抖）。
        NotificationCenter.default.post(
            name: .init("HermesPetPetDragHovering"), object: nil, userInfo: ["hovering": false]
        )
        guard !paths.isEmpty else { return false }
        NotificationCenter.default.post(
            name: .init("HermesPetPetFilesDropped"), object: nil, userInfo: ["paths": paths]
        )
        return true
    }
}
