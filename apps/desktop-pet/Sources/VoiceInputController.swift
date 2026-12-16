import AVFoundation
import Speech
import AppKit
import QuartzCore

/// 录音 + 语音识别（语音输入：边说边把识别文字灌进输入框）。
///
/// **隔离设计**：本类完全 nonisolated（@unchecked Sendable）。
/// 原因：系统 API（SFSpeechRecognizer、AVAudioNode.installTap、SFSpeechRecognitionTask）
/// 的回调都在后台线程触发。如果类是 @MainActor，编译器把内部 closure 推断为 @MainActor，
/// 在后台线程执行就 SIGTRAP。可变状态用 NSLock 保护。所有 public 方法都线程安全。
///
/// **⭐ 静音端点分段（2026-06-25 根治"停顿/换行丢字"）**：
/// macOS <26 只能用 `SFSpeechRecognizer`，它实时连续识别有两个固疾——
/// ① 单 task ~1 分钟上限超时即停；② 句间停顿时 `bestTranscription.formattedString` 会**回缩甚至清空**
/// （实测 partial 长度 3→1→0），旧代码无脑用它覆盖输入框 → 已显示的字被抹掉。
/// 参考项目会议纪要（`MeetingFileTranscriber`）证实此引擎"会丢内容"，macOS 26+ 才换 `SpeechAnalyzer`。
///
/// 本类借鉴会议纪要 macOS<26 兜底的"分段 + 累积"思路、做成**实时版**：
/// - 用音量检测说话的**自然停顿**（静音持续 `silenceDuration`）→ 把当前段的识别文字**落袋**并入
///   `_committedText`（永久保留、不再依赖会回缩的 formattedString），然后重启识别开新段。
/// - 对外永远发 `_committedText + 当前段 partial`，**单调不回缩**。停顿 = 段边界 = 落袋为安。
/// - 每段一个 `_generation` 代号，旧段 task 的残留回调（cancel/endAudio 后的迟到 final）按代号丢弃，
///   避免污染新段（无竞态）。
/// - 段识别 error（如撞 ~1 分钟上限）→ 自愈：落袋当前段、开新段继续（连续多次 error 才真停）。
///
/// macOS 26+ 的根治是改用 `SpeechAnalyzer` 实时流式（见 memory project-ctyun-pet-voice-engine），待系统升级。
final class VoiceInputController: @unchecked Sendable {
    static let shared = VoiceInputController()

    private var audioEngine = AVAudioEngine()   // var：每次录音重建，绑定当前默认输入设备（修蓝牙耳机切换后收不到音）
    private let recognizer: SFSpeechRecognizer?

    /// 静音判定阈值（computeLevel 0~1）。低于它视为没人说话。环境噪声一般 <0.03，说话 >0.1。
    private static let silenceThreshold: Float = 0.05
    /// 静音持续多久算"一段说完了"→ 落袋开新段。取 0.6s：句间换气/停顿即落袋，越早落袋越不丢字。
    private static let silenceDuration: CFTimeInterval = 0.6
    /// 连续段识别 error 多少次就真停（区分"撞 1 分钟上限自愈" vs "麦克风/引擎真坏"）。
    private static let maxConsecutiveErrors = 4
    /// 切段建新 task 的串行队列（不在音频线程做 recognitionTask 创建这种重活）。
    private let rotationQueue = DispatchQueue(label: "com.ctyun.pet.voice.rotate")

    // NSLock 保护下面的 mutable state
    private let lock = NSLock()
    private var _request: SFSpeechAudioBufferRecognitionRequest?
    private var _task: SFSpeechRecognitionTask?
    private var _isListening: Bool = false
    /// 已"落袋"的前序段累积全文（永不回缩）。
    private var _committedText: String = ""
    /// 当前活跃段的最新 partial（会随识别动态修正，段结束时并入 _committedText）。
    private var _segmentText: String = ""
    /// 段代号：每开新段 +1。旧段 task 的迟到回调按代号丢弃，避免污染新段。
    private var _generation: Int = 0
    /// 当前段是否采到过人声（避免纯静音也乱切段）。
    private var _segmentHasVoice: Bool = false
    /// 最后一次"有人声"的单调时刻（算静音持续时长）。
    private var _lastVoiceTime: CFTimeInterval = 0
    /// 正在切段（rotate 进行中）→ 暂停喂音频 + 去重。
    private var _isRotating: Bool = false
    /// 连续段 error 次数（出字成功即清零）。
    private var _consecutiveErrors: Int = 0

    var isListening: Bool {
        lock.lock(); defer { lock.unlock() }
        return _isListening
    }

    /// 当前完整识别文字 = 已落袋段 + 当前段 partial。
    var currentTranscript: String {
        lock.lock(); defer { lock.unlock() }
        return _committedText + _segmentText
    }

    private init() {
        self.recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
            ?? SFSpeechRecognizer()
    }

    // MARK: - 权限

    /// 请求语音识别 + 麦克风权限。返回 (是否全部授权, 错误描述)。
    func requestPermissions() async -> (Bool, String?) {
        let speechStatus: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { status in
                cont.resume(returning: status)
            }
        }
        switch speechStatus {
        case .authorized:
            let micGranted: Bool = await withCheckedContinuation { cont in
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    cont.resume(returning: granted)
                }
            }
            if micGranted {
                return (true, nil)
            } else {
                return (false, "麦克风权限被拒绝，请到 系统设置 → 隐私与安全性 → 麦克风 中允许 HermesPet")
            }
        case .denied:
            return (false, "语音识别权限被拒绝，请到 系统设置 → 隐私与安全性 → 语音识别 中允许 HermesPet")
        case .restricted:
            return (false, "本设备禁止使用语音识别")
        case .notDetermined:
            return (false, "用户尚未授权")
        @unknown default:
            return (false, "未知权限状态")
        }
    }

    // MARK: - 录音 + 识别

    @discardableResult
    func startListening() -> Bool {
        lock.lock()
        if _isListening {
            lock.unlock()
            return true
        }
        lock.unlock()

        guard let recognizer = recognizer, recognizer.isAvailable else {
            postError("语音识别引擎不可用（可能在加载中文模型，请稍后再试）")
            return false
        }

        // ⭐ 蓝牙耳机/外设切换：AVAudioEngine 的 inputNode 绑定「首次使用时」的默认输入设备、不自动跟随系统切换，
        // 戴蓝牙耳机后 engine 仍收内置麦克风 → 对着耳机说话几乎收不到（乱识别成"你你"）。每次录音前重建 engine。
        audioEngine = AVAudioEngine()
        let input = audioEngine.inputNode
        let format = input.outputFormat(forBus: 0)
        // 无内置麦 / 外设刚断开 / 硬件未就绪时 format 为 sampleRate==0 的无效格式，
        // 直接 installTap 会触发 CoreAudio 断言 NSException 崩。此处尚未 mutate 状态/启动引擎，安全早退。
        guard format.sampleRate > 0, format.channelCount > 0 else {
            postError("音频输入设备不可用，请检查麦克风是否连接")
            return false
        }
        input.removeTap(onBus: 0)

        // 首段 request + task
        let (request, task) = Self.buildRequestTask(recognizer: recognizer, generation: 1)

        lock.lock()
        _request = request
        _task = task
        _isListening = true
        _committedText = ""
        _segmentText = ""
        _generation = 1
        _segmentHasVoice = false
        _lastVoiceTime = CACurrentMediaTime()
        _isRotating = false
        _consecutiveErrors = 0
        lock.unlock()

        // audio tap closure 在后台线程跑。不捕获 self，只走 Self.shared / Self 静态。
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            let level = Self.computeLevel(buffer)
            NotificationCenter.default.post(
                name: .init("HermesPetVoiceLevel"), object: nil, userInfo: ["level": level]
            )
            // 喂音频 + 静音端点检测（一次加锁），返回是否该切段
            if Self.shared.feedAndDetect(buffer, level: level, now: CACurrentMediaTime()) {
                Self.shared.rotationQueue.async { Self.shared.rotateSegment() }
            }
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            input.removeTap(onBus: 0)
            lock.lock(); _isListening = false; _task = nil; _request = nil; lock.unlock()
            task.cancel()
            postError("音频引擎启动失败: \(error.localizedDescription)")
            return false
        }

        NotificationCenter.default.post(name: .init("HermesPetVoiceStarted"), object: nil)
        DispatchQueue.main.async { Haptic.tap(.alignment) }
        return true
    }

    /// 建一段识别 request + task。task 回调按 generation 把结果路由回 onSegmentPartial / onSegmentError。
    private static func buildRequestTask(
        recognizer: SFSpeechRecognizer, generation gen: Int
    ) -> (SFSpeechAudioBufferRecognitionRequest, SFSpeechRecognitionTask) {
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }
        let task = recognizer.recognitionTask(with: request) { result, error in
            if let result = result {
                Self.shared.onSegmentPartial(
                    generation: gen,
                    text: result.bestTranscription.formattedString,
                    isFinal: result.isFinal
                )
            }
            if let error = error {
                Self.shared.onSegmentError(generation: gen, message: error.localizedDescription)
            }
        }
        return (request, task)
    }

    /// 音频 tap 调用（后台线程，一次加锁）：喂当前段音频 + 静音检测。返回是否该切段（落袋开新段）。
    /// buffer 同步传入、不跨并发边界，安全（决策 #22 仅"跨并发边界的 @MainActor completionHandler"才崩）。
    private func feedAndDetect(_ buffer: AVAudioPCMBuffer, level: Float, now: CFTimeInterval) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard _isListening, !_isRotating else { return false }
        _request?.append(buffer)
        if level >= Self.silenceThreshold {
            _lastVoiceTime = now
            _segmentHasVoice = true
        }
        // 当前段采到过人声、且已静音超过阈值 → 一段说完了，该落袋开新段
        return _segmentHasVoice && (now - _lastVoiceTime) >= Self.silenceDuration
}

    /// 当前段识别出 partial / final（后台回调）。按 generation 丢弃旧段迟到回调。
    private func onSegmentPartial(generation gen: Int, text: String, isFinal: Bool) {
        lock.lock()
        guard gen == _generation else { lock.unlock(); return }   // 旧段迟到回调 → 丢弃
        _segmentText = text
        if !text.isEmpty { _consecutiveErrors = 0 }
        let full = _committedText + _segmentText
        lock.unlock()
        NotificationCenter.default.post(
            name: .init("HermesPetVoicePartial"), object: nil, userInfo: ["text": full]
        )
    }

    /// 当前段识别 error（后台回调）。撞 ~1 分钟上限等 → 落袋当前段、开新段自愈；连续多次才真停。
    private func onSegmentError(generation gen: Int, message: String) {
        lock.lock()
        guard gen == _generation, _isListening else { lock.unlock(); return }
        _consecutiveErrors += 1
        let tooMany = _consecutiveErrors >= Self.maxConsecutiveErrors
        lock.unlock()
        if tooMany {
            handleFatalError("语音识别多次中断，请重试")
        } else {
            rotationQueue.async { Self.shared.rotateSegment() }   // 自愈：落袋开新段
        }
    }

    /// 切段：把当前段 partial 落袋进 _committedText，开新段（新 generation）。旧 task endAudio + cancel 丢弃。
    private func rotateSegment() {
        guard let recognizer = recognizer else { return }
        lock.lock()
        guard _isListening, !_isRotating else { lock.unlock(); return }
        _isRotating = true
        let oldReq = _request
        let oldTask = _task
        if !_segmentText.isEmpty { _committedText += _segmentText }   // 落袋（用最新 partial，停顿处已稳）
        _segmentText = ""
        _generation += 1
        let gen = _generation
        let (newReq, newTask) = Self.buildRequestTask(recognizer: recognizer, generation: gen)
        _request = newReq
        _task = newTask
        _segmentHasVoice = false
        _lastVoiceTime = CACurrentMediaTime()
        _isRotating = false
        lock.unlock()

        oldReq?.endAudio()
        oldTask?.cancel()
    }

    /// 停止录音并返回完整文字（点击关闭语音 / 松开热键调用）。
    /// async：endAudio 当前段后短等 ~0.3s 让末段 partial 落定（onSegmentPartial 仍按 gen 更新 _segmentText），
    /// 再把当前段并入落袋，治"最后半句还没回调就被结束"。
    @discardableResult
    func stopListening() async -> String {
        let (wasListening, req) = beginStop()
        guard wasListening else { return currentTranscript }

        req?.endAudio()   // 触发末段最终结果（异步晚到，gen 未变仍会更新 _segmentText）
        try? await Task.sleep(nanoseconds: 300_000_000)   // 0.3s 让末段 partial/final 落定

        let finalText = commitAndStop()
        NotificationCenter.default.post(
            name: .init("HermesPetVoiceFinished"), object: nil, userInfo: ["text": finalText]
        )
        return finalText
    }

    /// 同步抓停止状态（lock 内）：停掉 tap 处理 + 切段，但**不动 generation**，让末段 final 仍能更新 _segmentText。
    private func beginStop() -> (Bool, SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock(); defer { lock.unlock() }
        guard _isListening else { return (false, nil) }
        _isListening = false   // feedAndDetect / rotateSegment 自此早退
        return (true, _request)
    }

    /// 末段 partial 落定后：并入落袋、清理 task/engine，返回完整文字。
    private func commitAndStop() -> String {
        lock.lock()
        if !_segmentText.isEmpty { _committedText += _segmentText }
        _segmentText = ""
        _generation += 1   // 至此让任何迟到回调全部失配丢弃
        let task = _task
        _task = nil
        _request = nil
        let full = _committedText
        lock.unlock()
        task?.cancel()
        stopAudioEngine()
        return full
    }

    func cancelListening() {
        lock.lock()
        guard _isListening else { lock.unlock(); return }
        let t = _task
        _isListening = false
        _committedText = ""
        _segmentText = ""
        _generation += 1   // 失配丢弃所有迟到回调
        _task = nil
        _request = nil
        lock.unlock()

        t?.cancel()
        stopAudioEngine()
        NotificationCenter.default.post(name: .init("HermesPetVoiceCancelled"), object: nil)
    }

    /// 致命错误（连续段 error 超限）：彻底停 + 报错，让用户重试。
    private func handleFatalError(_ message: String) {
        lock.lock()
        let wasListening = _isListening
        _isListening = false
        _generation += 1
        _task = nil
        _request = nil
        lock.unlock()
        stopAudioEngine()
        guard wasListening else { return }
        postError(message)
        NotificationCenter.default.post(name: .init("HermesPetVoiceCancelled"), object: nil)
    }

    // MARK: - Private

    private func stopAudioEngine() {
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        audioEngine.inputNode.removeTap(onBus: 0)
    }

    private func postError(_ message: String) {
        NotificationCenter.default.post(
            name: .init("HermesPetVoiceError"),
            object: nil,
            userInfo: ["message": message]
        )
    }

    /// 估算 PCM buffer 的音量峰值（0~1）。audio thread 调用，static + 不访问任何状态。
    private static func computeLevel(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let channelData = buffer.floatChannelData else { return 0 }
        let channelDataValue = channelData.pointee
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<count {
            let v = channelDataValue[i]
            sum += v * v
        }
        let rms = sqrtf(sum / Float(count))
        let normalized = min(max(rms * 6, 0), 1)
        return normalized
    }
}
