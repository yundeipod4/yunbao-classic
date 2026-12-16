import Foundation

@main
struct PetActivityProjectionTests {
    static func main() {
        let host = URL(fileURLWithPath: "/tmp/候选 (QA).app")
        for folder in ["Contents/Resources/embedded-pet", "Contents/Helpers"] {
            let helper = host.appendingPathComponent(folder + "/云宝桌宠.app")
            precondition(WorkstationHost.container(of: helper)?.path == host.path)
        }
        precondition(WorkstationHost.container(of: host.appendingPathComponent("云宝桌宠.app")) == nil)
        precondition(WorkstationHost.container(of: URL(fileURLWithPath: "/tmp/Contents/Helpers/云宝桌宠.app")) == nil)
        precondition(WorkstationHost.container(of: URL(fileURLWithPath: "/tmp/云宝桌宠.app")) == nil)
        precondition(CompanionAttentionPolicy.allowsPassiveFeedback(embedded: false, frontmost: true, focused: false))
        precondition(CompanionAttentionPolicy.allowsPassiveFeedback(embedded: true, frontmost: false, focused: false))
        precondition(!CompanionAttentionPolicy.allowsPassiveFeedback(embedded: true, frontmost: true, focused: false))
        precondition(!CompanionAttentionPolicy.allowsPassiveFeedback(embedded: true, frontmost: false, focused: true))
        var projection = WorkstationActivityProjection()
        func payload(_ outcome: String, _ run: String = "run-a", _ turn: String = "turn-a") -> [String: Any] {
            ["runId": run, "turnId": turn, "outcome": outcome, "running": outcome == "running"]
        }
        precondition(projection.consume(["running": false]) == nil)
        precondition(projection.consume(payload("running"))?.running == true)
        precondition(projection.consume(payload("running")) == nil)
        precondition(projection.consume(payload("awaiting_human"))?.success == false)
        precondition(projection.consume(payload("awaiting_human")) == nil)
        // Approval resumes the same turn; its eventual completion must still work.
        precondition(projection.consume(payload("running"))?.running == true)
        precondition(projection.consume(payload("completed"))?.success == true)
        for _ in 0..<100 {
            precondition(projection.consume(payload("completed")) == nil)
        }
        var changedMetadata = payload("completed")
        changedMetadata["model"] = "updated label"
        changedMetadata["summary"] = "same completion"
        precondition(projection.consume(changedMetadata) == nil)
        // Darwin may coalesce start and finish. A distinct turn is not suppressed.
        precondition(projection.consume(payload("completed", "run-a", "turn-b"))?.success == true)
        precondition(projection.consume(payload("completed", "run-b", "turn-b"))?.runID == "run-b")
        for outcome in ["failed", "cancelled", "incomplete"] {
            precondition(projection.consume(payload(outcome))?.success == false)
            precondition(projection.consume(payload(outcome)) == nil)
        }
        precondition(projection.consume(payload("unknown")) == nil)
        var invalid = payload("completed", "run-c")
        invalid["running"] = true
        precondition(projection.consume(invalid) == nil)
        precondition(projection.consume(payload("completed", "")) == nil)

        // One native busy state, projected from Runner; not a Swift run registry.
        var concurrent = WorkstationActivityProjection()
        func concurrentPayload(_ outcome: String, _ run: String, _ busy: Bool) -> [String: Any] {
            var result = payload(outcome, run)
            result["workstationRunning"] = busy
            return result
        }
        precondition(concurrent.consume(concurrentPayload("running", "a", true))?.startsWorkstation == true)
        precondition(concurrent.consume(concurrentPayload("running", "b", true))?.startsWorkstation == false)
        let firstCompletion = concurrent.consume(concurrentPayload("completed", "a", true))!
        precondition(firstCompletion.success && firstCompletion.workstationRunning)
        precondition(!firstCompletion.announcesCompletion)
        precondition(!firstCompletion.startsWorkstation && !firstCompletion.finishesWorkstation)
        precondition(concurrent.consume(concurrentPayload("completed", "a", true)) == nil)
        let lastCompletion = concurrent.consume(concurrentPayload("completed", "b", false))!
        precondition(lastCompletion.success && lastCompletion.finishesWorkstation)
        precondition(concurrent.consume(concurrentPayload("completed", "b", false)) == nil)
        for outcome in ["failed", "cancelled", "awaiting_human", "incomplete"] {
            precondition(concurrent.consume(concurrentPayload("running", "a", true))?.startsWorkstation == true)
            let partial = concurrent.consume(concurrentPayload(outcome, "a", true))!
            precondition(!partial.success && !partial.finishesWorkstation)
            precondition(concurrent.consume(concurrentPayload(outcome, "b", false))?.finishesWorkstation == true)
        }
        // Coalesced start is safe: a partial completion still establishes busy.
        var coalesced = WorkstationActivityProjection()
        precondition(coalesced.consume(concurrentPayload("completed", "a", true))?.startsWorkstation == true)
        precondition(coalesced.consume(concurrentPayload("cancelled", "b", false))?.finishesWorkstation == true)
        var invalidAggregate = concurrentPayload("running", "new", false)
        precondition(coalesced.consume(invalidAggregate) == nil)
        invalidAggregate["workstationRunning"] = "false"
        precondition(coalesced.consume(invalidAggregate) == nil)

        var live = WorkstationActivityProjection()
        var report = payload("running")
        report["progress"] = ["phase": "read", "completed": 0, "total": 3]
        let reading = live.consume(report)!
        precondition(reading.phase == .read && reading.startsWorkstation)
        precondition(reading.completed == 0 && reading.total == 3)
        precondition(live.consume(report) == nil)
        report["progress"] = ["phase": "edit", "completed": 1, "total": 3]
        let editing = live.consume(report)!
        precondition(editing.phase == .edit && !editing.startsWorkstation)
        precondition(editing.completed == 1 && editing.total == 3)
        report["progress"] = ["phase": "edit", "completed": 2, "total": 3]
        precondition(live.consume(report)?.completed == 2)
        report["progress"] = ["phase": "waiting", "completed": 2, "total": 3]
        precondition(live.consume(report)?.isWaiting == true)
        let paused = live.consume(payload("awaiting_human"))!
        precondition(paused.isWaiting && !paused.success && paused.total == nil)
        let another = live.consume(concurrentPayload("completed", "else", true))!
        precondition(!another.isWaiting && another.workstationRunning && another.total == nil)
        var inexact = WorkstationActivityProjection()
        report["progress"] = ["phase": "PRIVATE", "completed": 5, "total": 3]
        let sanitized = inexact.consume(report)!
        precondition(sanitized.phase == .executing && sanitized.total == nil && sanitized.completed == nil)
        report["progress"] = ["phase": "search", "completed": true, "total": 2]
        precondition(inexact.consume(report)?.total == nil)
        let encoded = try! JSONSerialization.data(withJSONObject: [
            "outcome": "running", "runId": "run", "turnId": "turn", "running": true,
            "progress": ["phase": "model", "completed": 1, "total": 1],
        ])
        let decoded = try! JSONSerialization.jsonObject(with: encoded) as! [String: Any]
        let finalizing = live.consume(decoded)!
        precondition(finalizing.total == 1 && finalizing.completed == 1 && !finalizing.success)
        precondition(live.consume(payload("cancelled"))?.total == nil)
        let activity = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: activity) }
        func put(_ body: [String: Any]) {
            try! JSONSerialization.data(withJSONObject: body).write(to: activity, options: .atomic)
        }
        var resumed = WorkstationActivityProjection()
        put(decoded)
        precondition(resumed.consumeFile(activity, hostLaunch: .distantFuture, restoring: true) == nil)
        precondition(resumed.consumeFile(activity, hostLaunch: nil, restoring: true) == nil)
        let restored = resumed.consumeFile(activity, hostLaunch: .distantPast, restoring: true)
        precondition(restored?.runID == finalizing.runID && restored?.turnID == finalizing.turnID)
        precondition(restored?.phase == .model && restored?.total == 1 && restored?.completed == 1)
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast) == nil)
        put(payload("awaiting_human"))
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast, restoring: true)?.isWaiting == true)
        put(payload("completed"))
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast, restoring: true) == nil)
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast) == nil)
        put(payload("completed", "another"))
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast)?.announcesCompletion == true)
        var badFlag = payload("running")
        badFlag["running"] = 1
        put(badFlag)
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast) == nil)
        badFlag["running"] = true
        badFlag["workstationRunning"] = 1
        put(badFlag)
        precondition(resumed.consumeFile(activity, hostLaunch: .distantPast) == nil)
        print("pet activity regression passed")
    }
}
