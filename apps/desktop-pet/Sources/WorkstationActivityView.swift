import SwiftUI

extension WorkstationActivityProjection.Transition {
    /// The completed turn and the still-running workstation are distinct.
    var displayKey: String {
        if workstationRunning && !running { return "more" }
        return running ? phase.rawValue : outcome
    }

    var tint: Color {
        if isWaiting { return Color(red: 1, green: 0.79, blue: 0.44) }
        if workstationRunning { return Color(red: 0.52, green: 0.78, blue: 1) }
        if success { return .white }
        if outcome == "failed" { return Color(red: 1, green: 0.59, blue: 0.53) }
        return .white.opacity(0.7)
    }

    var symbol: String {
        if isWaiting { return "pause.circle.fill" }
        if workstationRunning {
            switch phase {
            case .read: return "book"
            case .edit: return "pencil.line"
            case .search, .fetch: return "magnifyingglass"
            case .execute: return "terminal"
            case .list: return "folder"
            default: return "ellipsis"
            }
        }
        if success { return "checkmark.circle.fill" }
        switch outcome {
        case "failed": return "exclamationmark.triangle.fill"
        case "incomplete": return "circle.dashed"
        default: return "stop.circle"
        }
    }

    var count: String? {
        guard let completed, let total else { return nil }
        return "\(completed)/\(total)"
    }
}

/// A short, privacy-safe reading of the same turn shown in the composer.
/// No task names, response excerpts, tool arguments or guessed percentages.
struct WorkstationActivityView: View {
    let report: WorkstationActivityProjection.Transition?
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let accent = report?.tint ?? .white.opacity(0.7)
        Button(action: open) {
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 7) {
                    Image(systemName: report?.symbol ?? "bubble.left")
                        .foregroundStyle(accent)
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 17)
                    Text(L("island.workstation." + (report?.displayKey ?? "idle")))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: "arrow.up.right")
                        .foregroundStyle(.white.opacity(0.58))
                        .font(.system(size: 11, weight: .medium))
                }
                if let count = report?.count, let done = report?.completed, let total = report?.total {
                    HStack(spacing: 9) {
                        Text(L("island.workstation.checklist"))
                        GeometryReader { geo in
                            Capsule().fill(.white.opacity(0.18))
                                .overlay(alignment: .leading) {
                                    Capsule().fill(accent)
                                        .frame(width: geo.size.width * CGFloat(done) / CGFloat(total))
                                }
                        }
                        .frame(height: 4)
                        Text(count).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                } else {
                    Text(L("island.workstation.openAction"))
                        .lineLimit(1)
                        .padding(.leading, 24)
                }
            }
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.white.opacity(0.72))
            .padding(.horizontal, 17)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 65, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.white)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: report?.count)
        .accessibilityHint(L("island.workstation.open"))
    }
}
