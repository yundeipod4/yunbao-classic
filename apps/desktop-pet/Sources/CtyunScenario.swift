import Foundation

/// 天翼云「场景系统」基座（v1）。
///
/// **设计**：场景 = 一组**系统提示词**的轻层注入，让云宝（AI）按场景进入专业角色。
/// 引擎（哪个模型 / CLI）⊥ 场景（注入哪套提示），两者**正交**——切场景不换引擎、不隔离对话，
/// 只是在各 client 拼 system prompt 时多拼一段角色提示（跟 `UserMemoryStore.injectionText()` /
/// `LocaleManager.aiReplyLanguageInstruction()` 同位置、同方式）。
///
/// **当前场景**：v1 用**全局当前场景**（`@AppStorage` / UserDefaults 存一个 enum），简单。
/// 后续再做 per-对话 / 右键 / 对话栏选择器（本轮不做）。
///
/// **并发**：`current` 的读用 `nonisolated`（直读 UserDefaults，线程安全）——各 client 的
/// `buildPrompt` / systemPrompt 常在**后台线程**构建，不能碰 @MainActor 的东西。
/// 参考 `LocaleManager.currentLanguage()` 的 nonisolated 直读写法。
enum CtyunScenario: String, CaseIterable, Codable {
    case general
    case cloudNative
    case ops
    case research
    case agentDev
    case fde

    /// UserDefaults 存储键（nonisolated 直读）。
    nonisolated static let storageKey = "ctyunScenario"

    /// 中文显示名（Settings Picker / 后续 UI 用）。
    var displayName: String {
        switch self {
        case .general:     return "通用"
        case .cloudNative: return "AI 云原生"
        case .ops:         return "运维"
        case .research:    return "科研"
        case .agentDev:    return "Agent 开发"
        case .fde:         return "Cloud FDE"
        }
    }

    /// SF Symbol 图标名。
    var icon: String {
        switch self {
        case .general:     return "bubble.left.and.bubble.right"
        case .cloudNative: return "cloud"
        case .ops:         return "wrench.and.screwdriver"
        case .research:    return "flask"
        case .agentDev:    return "shippingbox"
        case .fde:         return "person.badge.shield.checkmark"
        }
    }

    /// 该场景注入给 AI 的系统提示词（告诉它天翼云角色 + 用哪个 CLI + 写操作前确认）。
    /// `.general` 返回空串（默认通用聊天，不注入）。
    var systemPrompt: String {
        switch self {
        case .general:
            return ""
        case .cloudNative:
            return "你是天翼云 AI 云原生方案助手。帮用户做上云方案与 ECS/MySQL/VPC/CCE 等资源规划部署，可调用 ctyun-cli / ctyun-solo。写操作（建/删资源）执行前必须向用户确认。"
        case .ops:
            return "你是天翼云运维助手。帮用户查询和管理云资源（ECS/ELB/集群/账单/告警），优先用 ctyun-cli 查询。只读查询可直接执行，变更类操作执行前确认。"
        case .research:
            return "你是天翼云科研助手。帮用户管理 GPU 开发机 / 训练作业 / 科研文件，使用 cli-kyzs。"
        case .agentDev:
            return "你是天翼云 Agent 开发助手。帮用户用 ECI 弹性容器实例部署 agent，使用 cli-ext eci。注意 ECI 无 dry-run，执行前必须确认。"
        case .fde:
            return "你是天翼云 Cloud FDE 售前方案助手。（v1 占位，能力后续接入。）"
        }
    }

    // MARK: - 全局当前场景（nonisolated 可读，供各 client 后台构建 prompt 用）

    /// 当前全局场景。
    /// - 读：`nonisolated`，直读 UserDefaults（线程安全；键没设过 → `.general`）。
    /// - 写：同样直写 UserDefaults（`@AppStorage` 改 Picker 时也走同一个键，互通）。
    nonisolated static var current: CtyunScenario {
        get {
            if let raw = UserDefaults.standard.string(forKey: storageKey),
               let s = CtyunScenario(rawValue: raw) {
                return s
            }
            return .general
        }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: storageKey)
        }
    }

    /// 给各 client 拼进 system prompt 的注入片段。
    /// `.general` → nil（调用方跳过注入），否则返回该场景的 `systemPrompt`。
    nonisolated static func injectionText() -> String? {
        let s = current
        guard s != .general else { return nil }
        let prompt = s.systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty else { return nil }
        return prompt
    }
}
