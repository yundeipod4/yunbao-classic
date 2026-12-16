import SwiftUI

/// 新用户首次引导（v1.4，天翼云·云宝版）。
///
/// 设计：云宝当主角（统一立绘 `yunbao-face.png`）；天翼云红 #df0428 主色；
/// 内容**卡片化**让显示更充分；新增「选形象」一屏（11 款云宝形态网格，点选高亮存 UserDefaults `ctyunForm`）；
/// 配置步骤（选 AI 配 Key / 懂你能力 / 快捷键）保留并天翼云化。
struct OnboardingView: View {
    let viewModel: ChatViewModel

    @State private var step = 0
    private let totalSteps = 4

    @State private var providerIndex = 0
    @State private var apiKey = ""
    @State private var keySaved = false

    /// 远程 presets.json 可在运行时收缩，providerIndex 可能越界 → 安全取值，越界回退首项
    private var currentPreset: ProviderPreset? {
        let all = ProviderPreset.all
        return all.indices.contains(providerIndex) ? all[providerIndex] : all.first
    }

    @AppStorage("userIntentEnabled") private var intentEnabled = false
    @AppStorage("userMemoryEnabled") private var memoryEnabled = false

    /// 选中的云宝形象标识：`base` / `f_00` … `f_21`。默认基础云宝。
    @AppStorage("ctyunForm") private var selectedForm = CtyunForm.base.id

    /// 天翼云红主色 #df0428
    private var accent: Color { CtyunForm.brandRed }

    var body: some View {
        ZStack {
            // 不透明底：挡住后面的聊天内容，让引导页读起来是「独立欢迎页」而非半透明盖层
            // （之前用 .regularMaterial 半透明 → 聊天内容透出来，大云宝立绘看着像盖在聊天上的 bug）
            Color(NSColor.windowBackgroundColor).ignoresSafeArea()
            Rectangle().fill(.regularMaterial).ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    languagePicker
                    Spacer()
                    Button(L("onboarding.nav.skip")) { viewModel.completeOnboarding() }
                        .buttonStyle(.plain).font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 12).padding(.vertical, 5)
                        .background(Capsule().fill(Color.secondary.opacity(0.12)))
                        .help("跳过引导（之后可在设置里重新配置）")
                }
                .padding(.horizontal, 18).padding(.top, 14)

                // 品牌头 —— 贯穿每一页固定在顶部
                brandMark
                    .padding(.top, 2).padding(.bottom, 10)

                // ⚠️ 决策 #21：ScrollView 不要被 GeometryReader 包裹。
                ScrollView {
                    stepContent
                        .padding(.horizontal, 22).padding(.top, 10).padding(.bottom, 6)
                        .frame(maxWidth: .infinity)
                }

                navBar
            }
        }
        // 全屏彩色光环：停在第 1 屏（欢迎）就一直亮着呼吸，离开第 1 屏才收
        .onAppear { updateEntranceGlow() }
        .onChange(of: step) { _, _ in updateEntranceGlow() }
        .onDisappear { IntelligenceOverlayController.shared.hide() }
    }

    private func updateEntranceGlow() {
        if step == 0 {
            IntelligenceOverlayController.shared.show(playSound: false)
        } else {
            IntelligenceOverlayController.shared.hide()
        }
    }

    @ViewBuilder
    private var stepContent: some View {
        switch step {
        case 0: welcomeStep
        case 1: formStep
        case 2: providerStep
        default: capabilitiesStep
        }
    }

    // MARK: - ① 欢迎（云宝立绘 + 持续呼吸光环）

    private var welcomeStep: some View {
        VStack(spacing: 18) {
            WelcomeHero(accent: accent)

            VStack(spacing: 12) {
                HStack(spacing: 7) {
                    pixelStar
                    Text(L("onboarding.welcome.greeting"))
                        .font(.system(size: 20, weight: .semibold))
                    pixelStar
                }

                Text(L("onboarding.welcome.body"))
                .foregroundStyle(.secondary)
                .font(.system(size: 15))
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(18)
            .frame(maxWidth: .infinity)
            .background(cardBG)

            Text(L("onboarding.welcome.hint"))
                .font(.system(size: 14)).foregroundStyle(.tertiary)
        }
    }

    /// 语言选择（中文 / English）—— 新用户首屏顶栏就能选，切了整个引导即时切换（Observation 自动重渲染）
    private var languagePicker: some View {
        @Bindable var locale = LocaleManager.shared
        return Picker("", selection: $locale.language) {
            ForEach(AppLanguage.allCases) { lang in
                Text(lang.displayName).tag(lang)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .frame(width: 150)
    }

    /// 天翼云·云宝字标（品牌头，贯穿每一页固定在顶部）
    private var brandMark: some View {
        VStack(spacing: 6) {
            (Text("天翼云").foregroundStyle(accent)
             + Text("·云宝").foregroundStyle(.primary.opacity(0.92)))
                .font(.system(size: 38, weight: .heavy, design: .rounded))
                .tracking(0.5)
            Text(L("onboarding.brand.tagline"))
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(.tertiary)
                .tracking(4)
        }
    }

    // MARK: - ② 选形象（11 款云宝形态网格，点选高亮存 UserDefaults）

    private var formStep: some View {
        VStack(alignment: .leading, spacing: 14) {
            stepHeader(icon: "sparkles", title: L("onboarding.form.title"))

            Text(L("onboarding.form.intro"))
                .font(.system(size: 14)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 12)], spacing: 12) {
                ForEach(CtyunForm.all) { form in
                    FormPickerCard(form: form,
                                   accent: accent,
                                   isSelected: selectedForm == form.id) {
                        withAnimation(AnimTok.snappy) { selectedForm = form.id }
                    }
                }
            }
        }
    }

    // MARK: - ③ 选 AI 配 Key

    private var providerStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            stepHeader(icon: "cloud.fill", title: L("onboarding.provider.title"))

            VStack(alignment: .leading, spacing: 14) {
                Text(L("onboarding.provider.intro"))
                    .font(.system(size: 14)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 10) {
                    Image(systemName: "cloud.fill")
                        .font(.system(size: 20)).foregroundStyle(accent)
                        .frame(width: 32, height: 32)
                    Text(L("onboarding.provider.label")).font(.system(size: 14)).foregroundStyle(.secondary)
                    Spacer()
                    Picker("", selection: $providerIndex) {
                        ForEach(Array(ProviderPreset.all.enumerated()), id: \.offset) { idx, p in
                            Text(p.localizedDisplayName).tag(idx)
                        }
                    }
                    .labelsHidden().frame(width: 150)
                    .onChange(of: providerIndex) { _, _ in keySaved = false }
                }

                if let preset = currentPreset,
                   let signup = preset.signupURL,
                   let url = URL(string: signup) {
                    Link(destination: url) {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.right.square")
                            Text(L("onboarding.provider.applyKey", preset.displayName))
                        }.font(.system(size: 13))
                    }
                }

                SecureField(L("onboarding.provider.keyPlaceholder"), text: $apiKey)
                    .textFieldStyle(.roundedBorder).font(.system(size: 14))
                    .onChange(of: apiKey) { _, _ in keySaved = false }

                HStack {
                    Button { saveProviderConfig() } label: {
                        Label(keySaved ? L("onboarding.provider.saved") : L("onboarding.provider.save"), systemImage: keySaved ? "checkmark.circle.fill" : "square.and.arrow.down")
                            .font(.system(size: 14))
                    }
                    .buttonStyle(.borderedProminent).tint(accent)
                    .disabled(apiKey.trimmingCharacters(in: .whitespaces).isEmpty)
                    if keySaved {
                        Text(L("onboarding.provider.savedHint")).font(.system(size: 13)).foregroundStyle(.green)
                    }
                    Spacer()
                }

                Text(L("onboarding.provider.footnote"))
                    .font(.system(size: 13)).foregroundStyle(.tertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(cardBG)
        }
    }

    // MARK: - ④ 懂你能力（4 个 opt-in 开关，每个一张卡）

    private var capabilitiesStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            stepHeader(icon: "heart.text.square.fill", title: L("onboarding.capabilities.title"))

            Text(L("onboarding.capabilities.intro"))
                .font(.system(size: 14)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            optInCard(title: L("onboarding.capabilities.activity.title"),
                      desc: L("onboarding.capabilities.activity.desc"),
                      isOn: Binding(get: { viewModel.activityRecordingEnabled },
                                    set: { viewModel.activityRecordingEnabled = $0 }))
            optInCard(title: L("onboarding.capabilities.intent.title"),
                      desc: L("onboarding.capabilities.intent.desc"),
                      isOn: $intentEnabled)
            optInCard(title: L("onboarding.capabilities.memory.title"),
                      desc: L("onboarding.capabilities.memory.desc"),
                      isOn: $memoryEnabled)
            optInCard(title: L("onboarding.capabilities.launch.title"),
                      desc: L("onboarding.capabilities.launch.desc"),
                      isOn: Binding(get: { viewModel.isLaunchAtLoginOn },
                                    set: { viewModel.setLaunchAtLogin($0) }))
        }
    }

    // MARK: - 小组件

    private var pixelStar: some View {
        RoundedRectangle(cornerRadius: 1).fill(accent).frame(width: 7, height: 7).opacity(0.85)
    }

    private var cardBG: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(Color.primary.opacity(0.05))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(.primary.opacity(0.08), lineWidth: 0.5))
    }

    private func stepHeader(icon: String, title: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon).font(.system(size: 20)).foregroundStyle(accent)
            Text(title).font(.system(size: 18, weight: .semibold))
        }
    }

    private func optInCard(title: String, desc: String, isOn: Binding<Bool>) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 15, weight: .medium))
                Text(desc).font(.system(size: 13)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            // 开关统一靠右、垂直居中，几张卡右边对齐
            Toggle("", isOn: isOn).labelsHidden().toggleStyle(.switch).tint(accent)
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading).background(cardBG)
    }

    // MARK: - 底部导航 + 署名

    private var navBar: some View {
        VStack(spacing: 10) {
            HStack(spacing: 6) {
                ForEach(0..<totalSteps, id: \.self) { i in
                    Circle().fill(i == step ? accent : Color.primary.opacity(0.18))
                        .frame(width: 6, height: 6)
                }
            }

            HStack {
                if step > 0 {
                    Button(L("onboarding.nav.prev")) { withAnimation(.easeInOut(duration: 0.18)) { step -= 1 } }
                        .buttonStyle(.plain).font(.system(size: 14)).foregroundStyle(.secondary)
                }
                Spacer()
                if step < totalSteps - 1 {
                    Button(L("onboarding.nav.next")) { withAnimation(.easeInOut(duration: 0.18)) { step += 1 } }
                        .buttonStyle(.borderedProminent).tint(accent).font(.system(size: 14))
                } else {
                    Button(L("onboarding.nav.start")) { viewModel.completeOnboarding() }
                        .buttonStyle(.borderedProminent).tint(accent).font(.system(size: 14, weight: .semibold))
                }
            }

            // 署名
            Text(L("onboarding.credit.prefix"))
                .foregroundStyle(.secondary)
                .font(.system(size: 14))
                .padding(.top, 4)
        }
        .padding(.horizontal, 18).padding(.vertical, 14)
        .background(.ultraThinMaterial)
    }

    // MARK: - 保存服务商配置

    private func saveProviderConfig() {
        guard let preset = currentPreset else { return }
        UserDefaults.standard.set(preset.id, forKey: "directAPIProviderID")
        viewModel.directAPIBaseURL = preset.baseURL
        viewModel.directAPIModel = preset.model(for: viewModel.directAPIResponsePreference)
        viewModel.directAPIKey = apiKey.trimmingCharacters(in: .whitespaces)
        viewModel.morningBriefingBackend = .directAPI
        withAnimation(AnimTok.snappy) { keySaved = true }
    }
}

// MARK: - 云宝形象定义

/// 首启「选形象」用的云宝形态。`id` 存进 UserDefaults `ctyunForm`；`imageName` 是
/// bundle `forms/` 子目录里的 PNG 文件名（不带扩展名），由 build.sh 拷进 .app。
struct CtyunForm: Identifiable, Equatable {
    let id: String          // 存储标识：base / f_00 …
    let imageName: String   // bundle forms/ 下的 PNG 名（不带 .png）
    let nameKey: String     // L10n key

    /// 天翼云红主色 #df0428
    static let brandRed = Color(red: 0xDF / 255.0, green: 0x04 / 255.0, blue: 0x28 / 255.0)

    // base 复用根 Resources/yunbao-face.png（与灵动岛/头像 CtyunFaceView 同一张），删了冗余的 forms/e_30.png
    static let base = CtyunForm(id: "base", imageName: "yunbao-face", nameKey: "onboarding.form.base")

    static let all: [CtyunForm] = [
        base,
        CtyunForm(id: "f_00", imageName: "f_00", nameKey: "onboarding.form.f_00"),
        CtyunForm(id: "f_01", imageName: "f_01", nameKey: "onboarding.form.f_01"),
        CtyunForm(id: "f_02", imageName: "f_02", nameKey: "onboarding.form.f_02"),
        CtyunForm(id: "f_03", imageName: "f_03", nameKey: "onboarding.form.f_03"),
        CtyunForm(id: "f_04", imageName: "f_04", nameKey: "onboarding.form.f_04"),
        CtyunForm(id: "f_05", imageName: "f_05", nameKey: "onboarding.form.f_05"),
        CtyunForm(id: "f_10", imageName: "f_10", nameKey: "onboarding.form.f_10"),
        CtyunForm(id: "f_11", imageName: "f_11", nameKey: "onboarding.form.f_11"),
        CtyunForm(id: "f_12", imageName: "f_12", nameKey: "onboarding.form.f_12"),
        CtyunForm(id: "f_21", imageName: "f_21", nameKey: "onboarding.form.f_21"),
    ]

    /// 从 bundle `forms/` 加载该形态立绘；base(imageName "yunbao-face") 回退到根 Resources（与 CtyunFaceView 共用，
    /// 已删冗余 forms/e_30.png）。其余形态(f_00…f_21)仍在 forms/ 子目录。找不到回退空 NSImage，绝不崩。
    func loadImage() -> NSImage {
        let url = Bundle.main.url(forResource: imageName, withExtension: "png", subdirectory: "forms")
                  ?? Bundle.main.url(forResource: imageName, withExtension: "png")
        if let url, let img = NSImage(contentsOf: url) {
            return img
        }
        return NSImage()
    }
}

// MARK: - 选形象卡片

/// 单张云宝形态卡：立绘 + 形态名；选中时天翼云红描边 + 角标勾。
/// ⚠️ 图片 `.resizable().scaledToFit()` 别撑变形（守任务约束）。
private struct FormPickerCard: View {
    let form: CtyunForm
    let accent: Color
    let isSelected: Bool
    let onTap: () -> Void

    @State private var hovered = false
    private let image: NSImage

    init(form: CtyunForm, accent: Color, isSelected: Bool, onTap: @escaping () -> Void) {
        self.form = form
        self.accent = accent
        self.isSelected = isSelected
        self.onTap = onTap
        self.image = form.loadImage()
    }

    var body: some View {
        Button(action: onTap) {
            VStack(spacing: 6) {
                ZStack(alignment: .topTrailing) {
                    Image(nsImage: image)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .frame(width: 64, height: 64)
                        .padding(8)
                        .frame(maxWidth: .infinity)

                    if isSelected {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 16))
                            .foregroundStyle(.white, accent)
                            .padding(5)
                    }
                }
                Text(L(form.nameKey))
                    .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                    .foregroundStyle(isSelected ? Color.primary : .secondary)
                    .lineLimit(1)
                    .padding(.bottom, 8)
            }
            .frame(maxWidth: .infinity)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(isSelected ? accent.opacity(0.10) : Color.primary.opacity(0.05))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(isSelected ? accent : .primary.opacity(hovered ? 0.2 : 0.08),
                            lineWidth: isSelected ? 2 : 0.5)
            )
            .scaleEffect(hovered && !isSelected ? 1.02 : 1.0)
        }
        .buttonStyle(.plain)
        .animation(AnimTok.snappy, value: isSelected)
        .animation(AnimTok.snappy, value: hovered)
        .onHover { hovered = $0 }
    }
}

// MARK: - 欢迎页 hero（云宝立绘 + 持续呼吸光环，天翼云红）

private struct WelcomeHero: View {
    let accent: Color
    @State private var breathe = false

    /// 加载一次缓存的基础云宝立绘（base 复用根 Resources/yunbao-face.png，见 CtyunForm.base）
    private static let heroImage: NSImage = CtyunForm.base.loadImage()

    var body: some View {
        ZStack {
            // 持续呼吸的天翼云红光环
            Circle()
                .fill(
                    RadialGradient(colors: [accent.opacity(0.55), accent.opacity(0.0)],
                                   center: .center, startRadius: 10, endRadius: 110)
                )
                .frame(width: 200, height: 200)
                .blur(radius: 30)
                .opacity(breathe ? 0.85 : 0.45)
                .scaleEffect(breathe ? 1.06 : 0.9)

            Image(nsImage: Self.heroImage)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: 96, height: 96)
        }
        .frame(height: 168)
        .onAppear {
            withAnimation(.easeInOut(duration: 2.0).repeatForever(autoreverses: true)) { breathe = true }
        }
    }
}
