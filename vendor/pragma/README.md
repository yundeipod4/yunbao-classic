# Pragma SDK adopted inputs

`host/bundle-skills.mjs` uses the fixed SDK's shared `pragma.skill@v1`
descriptor, serializers and validator through the original Bundle export host.
The collection seam reads only explicitly selected exact Yunbao Skill bindings;
inspection lists files without installing them. YAML frontmatter parsing and
description-comparison compatibility follow upstream `bfe512f` (an ancestor of
the reviewed `197cc567`), using the already included original YAML parser.
This adapter adds no Skill installer or storage owner; the selected SDK is
recorded in UPSTREAM.json.

The internal `bundle-skill-source` operation additionally returns only selected,
validated payload bytes to Yunbao's existing `capability_pack` owner. Original
descriptor paths, binary bytes and executable flags survive installation; local
keys come from the existing Skill scanner. Retry/pending state remains in that
owner's registry. The existing definition-import endpoint accepts an explicit
`skill-payload` requirement choice. It checks the original publication receipt
first, validates the complete candidate through the original Project serializer,
then installs, remaps exact Capability keys and recognized method rules, and
publishes through the original CAS. Only an exactly matching generated instruction
suffix is replaced; authored prose and opaque extensions survive. Installation
and publication remain separate owners: a publication failure retains the visible
pack for review/retry, not automatic uninstall. The main-window import UI uses
that same review/import port; inspection alone never installs or activates hooks/MCP.

When external Yunbao roles are serialized as native Experts, `project-bundle`
also declares the original task Host's scoped tool names through the existing
workspace-tools Capability. Pure roles normally inherit those tools at task
acceptance; native Experts need explicit contributions to read their bound
Skills and files. This remains a visible target-environment requirement, not
permission: import requires explicit binding and actual writes/commands retain
the original per-task/per-call checks. Already-native tool subsets are unchanged.

This directory preserves the fixed SDK source, original license and attribution,
and Yunbao's reviewed patches. The source archive contains the original nine
libraries required by Core / Interpreter / Local Host / PI, plus tsconfig. It
does not contain Pragma Desktop, CLI, daemon, examples or other Runtime adapters.

`host/project-store.mjs` separately adopts the original
`createDesktopProjectSourceRepository` and its v4/v5 schema/helper closure from
`apps/desktop/src/main/features/projects/pragma-project-store.ts` at the previously adopted
5232703bb8e9802b38b2f0befb71fa53528a7314 revision. Types are erased; imports are supplied by the selected SDK.
The original content store, file locks, publication lookup and checkout leases
remain intact. The small factory binds an explicit Home and the `workmethods`
Project to the original `PragmaProjectService`; it does not copy the Desktop
shell, migration/controller layer, Memory or secret composition. This source is
included in the runtime's `host/` directory with the original license/notice.

The Host preserves Project artifacts as bytes through import, repository reads,
later definition edits and snapshots. The fixed Interpreter's staging/render
implementation passes these values directly to `writeFile`; its TypeScript
interfaces still describe text maps, so this adaptation is covered against both
the pinned source and the packaged runtime, not claimed as a widened upstream
API. Bundle paths, selected-resource closure, publication CAS and checkout leases
are unchanged. Receipts alone are explicitly decoded as JSON. Skill payload
installation remains separate; preserving an image does not give a text Context
adapter image-understanding capability.

`host/project-command.mjs` exposes the Flow editor's original validate/apply
change-set path, following `FlowEditor.publish` and `StudioPage.saveFlowResource`.
Only the edited Flow and supporting RuntimeProfiles are submitted together;
the SDK owns graph/schema validation, revision conflicts and unknown-field
preservation. Publication responses are resolved through the same repository,
including exact retry after later edits. This transport does not run a task or
constitute a completed graphical editor.

`host/project-authoring.mjs` adopts the Expert/Team file-draft closure from
`features/built-in-agents/pragma-agent-project-adapter.ts` and
`management-pagination.ts` at that same 5232703 revision. The original draft files,
bounded semantic review, restart/discard journals and Project publication remain
the implementation. Schemas and approval-aware management tools are imported
from the already included `@pragma/built-in-agents` package through Local Host's
declared dependency; no new SDK dependency is added. Its catalog seam accepts
Yunbao's model/Skill choices and the existing Project service, not Desktop runtime stores,
plugin registration, Git configuration writes or generic Flow/Evaluation editors.
One adopted-source defect is corrected: Mission ownership is checked under the
original draft lock before recovery can publish or move files. The regression
test verifies both foreign-Mission rejection and original-owner recovery.
This internal port does not itself register chat tools or expose a user editor.

`host/authoring-catalog.mjs` adapts that 5232703 revision's `buildExpertCatalog` and
`desktop-bound-resource-policy` using the original SDK schemas and ID derivation.
The Python read adapter obtains current choices from the existing model router
and exact Skill registry/resolver. It does not read credentials or Skill bodies.
Existing exact bindings are reused, not matched by label; only selected
dependencies enter the original publication transaction. Prepare and commit both
check current runtime/effort readiness and actual Skill/tool bindings. SDK
adoption remains pinned, including after the v0.2.54 review.

`host/authoring-executor.mjs` adapts the Desktop built-in-agent composition using
the original `compileBuiltInAgent` and `createPragmaManagementTools`. Only an
explicit built-in single-Expert task receives the scoped Expert/Team tools and
packaged guide reader. Original Execution ownership, exact Mission membership,
commit approval and checkpoint recovery remain authoritative. Read-only tasks
receive no authoring write tools. Existing external role references are supplied
to the same Project service, including on cold recovery; no role copies or new
identity allocation occur. Mission-management, Flow/Evaluation and arbitrary
shell tools are not exposed by this slice. Its task API integration does not
claim completion of the main-window creation/review/editor path.

The task Host follows the same revision's `mission-runner-composition.ts` host
capability composition and Interpreter `compileExpert`. Project-local Experts
keep their original RuntimeProfile, capability selection and tool policy;
external Yunbao roles continue through `resolveExternalInvocable`. A root
execution override is supplied only for an external coordinator. Native tool
contributions use Core's `EXECUTION_CURRENT_EXPERT_ID_ATTR` to select the accepted
member's existing workspace/Skill tools, not the coordinator's scope. Skill
contributions bind exact registry keys and paths. Python still applies its
normal preparation, hooks and explicit file approval; native approval policy is
not weakened. These tool bindings remain Host adaptations, not a role registry.

## Fixed SDK and local adaptations

The SDK archive is Pragma v0.2.75, commit
`34c1c1db6d837bd36108b4f4651f8a6b24cf31bf`. `UPSTREAM.json` owns the
revision and patch order. Its package manifest and complete lock are unchanged:
PI 1.3.0 already includes Undici 8.12.2, so the old PI 0.87.1 dependency override
is retired. Node and Yunbao's root dependency graph remain unchanged.

The v0.2.75 adoption includes native host-process recovery, session/catalog
migrations and owner-deletion fencing. On macOS the original absolute `/bin/ps`
probe works with the packaged Node and empty PATH. The explicit Yunbao Host ports
continue to own workspace approval and accepted task configuration; PI's default
MCP policy does not bypass Python tool preparation or individual write/command
approval. Previous-bundle cold recovery is exercised against v0.2.71.


The original `LICENSE`, `NOTICE` and `TRADEMARKS.md` remain alongside the
archive. Yunbao presentation names do not remove source attribution. The
separately adopted Project/authoring adapters above retain their 5232703 source
identity; they consume the selected newer SDK through tested ports.

The original Run/MissionControl applications compose with Yunbao's existing
Core stores, owner access and Mission-to-Session resolver. No second runtime,
credential store or automatic memory composition is created. Five patches
contain only differences still needed against this fixed upstream:

| Patch | Preserved behavior and original owner |
| --- | --- |
| `pragma-checkpoint-release.patch` | The Local Host execution kernel reuses a durable waiting/terminal checkpoint during recovered-owner settlement. It checkpoints only a still-live human wait, then releases through the original teardown. Both first and already-checkpointed paths have native recovery tests. |
| `pragma-core-yunbao-lifecycle.patch` | Core retains per-Invocation human recovery, partial answers, repeated checkpoint identity, scoped member interruption, Context closure transactions, structured tool effects and idle waiting settlement. A coordinator automatically waiting on a child propagates the human checkpoint reason on Host shutdown so that the pending approval can reopen. It keeps the original journal, controllers, queues and result Promise. |
| `pragma-local-host-yunbao.patch` | Original Mission control validates exact response/member targets, accepts explicit attachments, preserves accepted resource events, numeric usage and native Execution identity. Journal append/replay keeps the original committed cursor; explicit shutdown preserves human checkpoints without recovering cold owners. |
| `pragma-pi-yunbao.patch` | PI consumes accepted models, exact resources and host tool policy, including automatic summary requests. Structured tool results and bounded cancellation retain partial effects. Team/model/tool wire tests remain with the implementation. |
| `pragma-yunbao-host-contracts.patch` | The original compiler consumes optional accepted per-Expert method instructions and structured tool result contracts. This covers team and indirect members without rewriting Project definitions or replacing the compiler. |

These replace the prior 21 patch entrypoints; changes already provided by the
new upstream are not applied a second time. The checkpoint correction addresses
a reproduced duplicate-checkpoint failure, not a longer timeout or new owner.

On recovered work, the host releases the original guarded ownership through
`releaseIfIdle` after draining projections. An approval can arrive during that
drain. A resumed Flow step keeps its Invocation and Context and uses a distinct
Runtime submission ID for usage events. The runner shares Session recovery and
checks for an approved tool request left unclaimed by the same Invocation.
A text-only response cannot finish that step. This check never replays tools
itself. Verify the effect separately using the output file and the tool trace
in `test_pragma_flow_tasks.py` (checkpoint and skip-write cases).

## Skill continuity

`host/skill-revisions.mjs` publishes selected Skill payloads through the native
Capability revision coordinator. The existing accepted Mission binding stores
sourcePath/nativeRevision and the actual payload path. Compilation, read_skill,
reference reads and scripts consume those same bytes. Corrupt/missing new pins
fail explicitly; current installation paths are not substituted.

Pre-revision tasks retain their originally accepted live-path contract. Restoring
one never publishes today's bytes as a fictional historical revision. A partial
new pin still fails. Explicit previous-bundle regression helpers remain only to
test 5232703-to-current continuity; production selects the single UPSTREAM.json
bundle, and never automatically falls back to an old SDK or developer source.

Build instructions belong to [BUILD_FROM_SOURCE](../../docs/BUILD_FROM_SOURCE.md#pragma-sdk-build).
`source/` is derived and ignored. Materialization verifies the fixed archive and
patches, rejects unrelated/mismatched source and never resets local work.
Preserve an existing source directory before a deliberate version change.
Repeating materialization checks patches; it does not certify unchanged source.

The root desktop dependency graph is unchanged. No service starts merely by
building or importing these inputs; automatic Memory / secrets composition is
not selected. The controlled process under `scripts/tests/fixtures/pragma/`
is a test fixture with scripted Providers, not the production Host.

See [Architecture](../../docs/ARCHITECTURE.md) for the separation between
the workstation, the expert host and this SDK, and [Build from source](../../docs/BUILD_FROM_SOURCE.md)
for local build and verification commands.
