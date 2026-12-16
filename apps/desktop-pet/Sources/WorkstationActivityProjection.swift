import Foundation
import CoreFoundation

/// Presentation policy only; never changes execution state or saved preferences.
enum CompanionAttentionPolicy {
    static func allowsPassiveFeedback(embedded: Bool, frontmost: Bool, focused: Bool) -> Bool {
        !focused && !(embedded && frontmost)
    }
}

/// Translates the existing companion file into native presentation events.
/// This is delivery deduplication, not another execution state/store.
struct WorkstationActivityProjection {
    enum Phase: String {
        case executing, model, tools, settling, read, fetch, search, list, edit, execute, waiting
    }

    struct Transition: Equatable {
        let runID: String
        let turnID: String
        let outcome: String
        let workstationRunning: Bool
        let startsWorkstation: Bool
        let phase: Phase
        let completed: Int?
        let total: Int?

        var running: Bool { outcome == "running" }
        var success: Bool { outcome == "completed" }
        var finishesWorkstation: Bool { !running && !workstationRunning }
        var announcesCompletion: Bool { success && finishesWorkstation }
        var isWaiting: Bool {
            running ? phase == .waiting : finishesWorkstation && outcome == "awaiting_human"
        }
    }

    private var lastTransition: Transition?

    /// Settings can relaunch only the companion in the middle of a long call.
    /// Restore the same host's visible work, never a previous launch's result.
    mutating func consumeFile(_ url: URL, hostLaunch: Date?, restoring: Bool = false) -> Transition? {
        if let hostLaunch {
            guard let modified = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                  modified >= hostLaunch else { return nil }
        } else if restoring {
            return nil
        }
        guard let data = try? Data(contentsOf: url),
              let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let report = consume(payload) else { return nil }
        // Consume a previous completion for deduplication but never replay the sound.
        if restoring && !report.workstationRunning && !report.isWaiting { return nil }
        return report
    }

    private static func flag(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }

    // JSONSerialization bridges both numbers and booleans to NSNumber.
    // Never draw an invented "1 of N" when the producer supplied true.
    private static func count(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let result = number as? Int, result >= 0 else { return nil }
        return result
    }

    mutating func consume(_ payload: [String: Any]) -> Transition? {
        guard let runID = payload["runId"] as? String, !runID.isEmpty,
              let turnID = payload["turnId"] as? String, !turnID.isEmpty,
              let outcome = payload["outcome"] as? String,
              ["running", "completed", "failed", "cancelled", "awaiting_human", "incomplete"].contains(outcome),
              let running = Self.flag(payload["running"]),
              running == (outcome == "running") else { return nil }
        // Older sidecars only reported one turn; never infer a per-run registry here.
        guard let workstationRunning = Self.flag(payload["workstationRunning"] ?? running) else { return nil }
        guard !running || workstationRunning else { return nil }
        let progress = running ? payload["progress"] as? [String: Any] : nil
        let phase = (progress?["phase"] as? String).flatMap(Phase.init) ?? .executing
        var completed: Int?
        var total: Int?
        if let n = Self.count(progress?["total"]), n > 0,
           let done = Self.count(progress?["completed"]), done <= n {
            completed = done
            total = n
        }
        if let last = lastTransition, last.runID == runID, last.turnID == turnID,
           last.outcome == outcome, last.workstationRunning == workstationRunning,
           last.phase == phase, last.completed == completed, last.total == total {
            return nil
        }
        let transition = Transition(
            runID: runID, turnID: turnID, outcome: outcome,
            workstationRunning: workstationRunning,
            startsWorkstation: workstationRunning && lastTransition?.workstationRunning != true,
            phase: phase, completed: completed, total: total
        )
        lastTransition = transition
        return transition
    }
}
