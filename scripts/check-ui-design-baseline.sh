#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

die() {
  printf 'ui design baseline: %s\n' "$*" >&2
  exit 1
}

# verify.sh has already run the full frontend suite. Standalone invocation
# still runs it; this mode skips only that duplicate, never structural checks.
case "${1:-}" in
  ""|--structure-only) ;;
  *) die "usage: $0 [--structure-only]" ;;
esac

# Layer 0: regenerate nothing during validation. The checked-in ABI must be the
# deterministic projection of the active direct dist-web bytes, otherwise every
# downstream visual contract would be validating a stale hand-copied baseline.
python3 scripts/g2_presentation_abi.py --check \
  || die "the generated direct-dist presentation ABI is stale"

# Layer 1: the release UI is the complete import graph reachable from main.tsx.
# This rejects retired owners and raw, local visual vocabularies in every active
# child component; a renamed file or newly added product page cannot bypass it.
python3 scripts/check-active-ui-owners.py --check \
  || die "the active main.tsx UI graph violates the Yunbao UI contract"

# Layer 2: the manifest names every user-visible product domain. These tests
# freeze the exact G2-derived measurements and the Yunbao semantic adaptation,
# instead of protecting old filenames, class strings or component internals.
contract_tests=(
  src/uiContract/productSurfaceManifest.test.ts
  src/uiContract/g2ReferenceVisualContract.test.ts
  src/uiContract/semanticUiContract.test.ts
  src/uiContract/globalCssConvergence.test.ts
  src/uiContract/cssSelectorOwnership.test.ts
  src/uiContract/productSurfacePresentation.test.tsx
)

# Layer 3: every shared primitive is part of the release contract. A product
# surface cannot silently retain old geometry, typography, icon, overlay or
# motion merely because its primitive was missing from a hand-picked gate.
primitive_tests=(
  src/components/ui/YunbaoBrandMark.test.tsx
  src/components/ui/ActionCard.test.tsx
  src/components/ui/ActionToast.test.tsx
  src/components/ui/Badge.test.tsx
  src/components/ui/Banner.test.tsx
  src/components/ui/Button.test.tsx
  src/components/ui/Card.test.tsx
  src/components/ui/Dialog.test.tsx
  src/components/ui/DirectDistPrimitiveContract.test.tsx
  src/components/ui/EmptyState.test.tsx
  src/components/ui/G2DialogContract.test.tsx
  src/components/ui/G2FormControls.test.tsx
  src/components/ui/G2IconMotionContract.test.ts
  src/components/ui/G2IconOwnerContract.test.ts
  src/components/ui/G2MenuContract.test.ts
  src/components/ui/G2MenuPosition.test.ts
  src/components/ui/G2MotionContract.test.ts
  src/components/ui/G2PopoverContract.test.ts
  src/components/ui/G2Select.test.tsx
  src/components/ui/G2Spinner.test.tsx
  src/components/ui/G2Toast.test.tsx
  src/components/ui/G2Tooltip.test.tsx
  src/components/ui/IconButton.test.tsx
  src/components/ui/Kbd.test.tsx
  src/components/ui/Link.test.tsx
  src/components/ui/PanelHeader.test.tsx
  src/components/ui/PanelShell.test.tsx
  src/components/ui/PillFieldDivider.test.tsx
  src/components/ui/PrimitiveOwnership.test.ts
  src/components/ui/ProviderMarkG2Contract.test.ts
  src/components/ui/ResizeHandle.test.tsx
  src/components/ui/SegmentedControl.test.tsx
  src/components/ui/Tabs.test.tsx
  src/components/ui/TopBar.test.tsx
  src/components/ui/WindowChrome.test.tsx
  src/components/ui/YunbaoIcon.test.ts
  src/components/ui/buttonStylesContract.test.ts
  src/components/ui/surfaceStylesContract.test.ts
  src/components/mobile/G2BottomSheet.test.tsx
)

# Layer 4: every Yunbao product domain carries its own executable G2 adaptation
# contract. Reachability and a manifest entry are necessary, but they cannot
# prove that a secondary surface kept its exact type, icon, geometry and motion.
product_surface_tests=(
  src/components/chatTypographyContract.test.tsx
  src/components/ChatMediaG2Contract.test.ts
  src/components/ChatMessageRail.test.ts
  src/components/chat/ChatContextIndicator.test.tsx
  src/components/chatScrollHint.test.ts
  src/components/composerContextContrast.test.ts
  src/services/streamingPresentation.test.ts
  src/components/toolRenderers/ToolStepRenderer.test.tsx
  src/components/toolRenderers/toolMetadata.test.ts
  src/components/toolRenderers/toolRegistry.test.tsx
  src/components/toolRenderers/toolRendererOwnership.test.ts
  src/components/toolRenderers/toolSwarmProjection.test.ts
  src/services/toolSemantics.test.ts
  src/components/chat/AgentDetailContract.test.ts
  src/components/chat/ActivityRun.test.tsx
  src/components/chat/ConversationMessageSurface.test.tsx
  src/components/chat/TurnFold.test.tsx
  src/components/chat/WorkPillRail.test.tsx
  src/components/structuredAgentCards.test.tsx
  src/components/structuredAgentEvidenceCards.test.tsx
  src/components/chat/activityProjection.test.ts
  src/components/chatFeedProjection.test.ts
  src/services/clutchRuntimeDecoder.test.ts
  src/services/yunbaoCanonicalRunContract.test.ts
  src/services/yunbaoRunSnapshotApi.test.ts
  src/services/yunbaoRunSnapshotReducer.test.ts
  src/services/yunbaoRuntimeAdapter.test.ts
  src/components/AgentCapabilityPresentation.test.tsx
  src/components/AgentManagerG2Contract.test.ts
  src/components/CliSettingsPanelsG2Contract.test.ts
  src/components/McpServerHubG2Contract.test.ts
  src/components/G2DialogOwnerContract.test.ts
  src/components/G2HandoffTreeContract.test.ts
  src/components/WorkflowG2ChromeContract.test.ts
  src/components/WorkflowOrchestrationG2Contract.test.ts
  src/components/onboarding/onboardingVisualContract.test.ts
  src/services/onboardingPermissionArchitecture.test.ts
  src/components/NotesEditor.test.ts
  src/components/YunbaoFeaturePanelG2Contract.test.ts
  src/services/yunbaoMuseumContract.test.ts
)

# Layer 5: behavioral fixtures protect single ownership, streaming, work-card
# grouping, Dock geometry, overlays, official KimiMascot activity and feature surfaces.
# Refactors may replace implementations freely while these observable contracts
# remain true.
behavior_tests=(
  src/uiContract/installedVisualGateContract.test.ts
  src/services/messageUiOwnershipContract.test.ts
  src/services/semanticBlockHandshakeContract.test.ts
  src/services/clutchState.test.ts
  src/services/modelsApiProviderCatalog.test.ts
  src/services/modelsApiReasoningContract.test.ts
  src/uiContract/visibleTerminalRetirement.test.ts
  src/services/commandActivityRuntime.test.ts
  src/services/commandDispatchUtils.test.ts
  src/services/chatOutputTarget.test.ts
  src/services/upstreamVisualContract.test.ts
  src/components/shellUiContract.test.tsx
  src/components/settingsVisualContract.test.ts
  src/components/chat/G2ModelPicker.test.tsx
  src/components/chat/ComposerRuntimeControls.test.tsx
  src/components/chat/ComposerToolbarContract.test.tsx
  src/components/G2ComposerMenuContract.test.ts
  src/components/sidebar/SidebarSearchDialogG2Contract.test.tsx
  src/components/sidebar/SidebarViewMenuG2Contract.test.tsx
  src/components/HeaderG2SessionMenuContract.test.ts
  src/components/MarkdownCodeBlockG2Contract.test.ts
  src/components/chat/TranscriptSearchG2Contract.test.ts
  src/components/G2UserTurnContract.test.tsx
  src/components/ApprovalCardContract.test.tsx
  src/components/QuestionCardContract.test.tsx
  src/components/ChatFeedG2OwnerContract.test.ts
  src/components/G2TimelineShellContract.test.ts
  src/components/G2LiveActivitySurfaceContract.test.ts
  src/components/G2StructuredMessageSurfaceContract.test.ts
  src/components/chat/RepositoryDiffContract.test.ts
  src/components/G2FilePreview.test.tsx
  src/components/chatStructuredPresentation.test.tsx
  src/components/chatFeedLayout.test.ts
  src/components/chat/ChatDock.test.tsx
  src/components/chat/QueuedPromptStack.test.tsx
  src/components/chat/UndoToast.test.tsx
  src/components/SystemPreferencesRuntimeCapability.test.tsx
  src/components/WarningToasts.test.tsx
  src/components/chat/workPanels.test.tsx
  src/components/annotationPresentation.test.tsx
  src/components/G2AnnotationAndSelectionContract.test.ts
  src/components/ScratchDiscussionPanel.test.tsx
  src/components/WorkspaceDetailHandoff.test.tsx
  src/components/WorkspaceOverlayOwnership.test.ts
  src/components/RightPanelG2Contract.test.ts
  src/components/handoffPresentation.test.tsx
  src/components/HandoffCard.test.ts
  src/components/G2ExtensionPanelContract.test.ts
  src/components/CurrentContextPanelG2Contract.test.ts
  src/components/NotesChromeOwnership.test.tsx
  src/components/NotesModeG2Contract.test.ts
  src/components/NotesModeG2OwnerContract.test.ts
  src/components/chat/ToolDiffDetailContract.test.ts
  src/components/G2EvidenceRendererContract.test.ts
  src/components/chat/WorkingIndicator.test.tsx
  src/components/ui/YunbaoBrandMark.test.tsx
  src/uiContract/responsiveUiContract.test.tsx
  src/services/responsiveWorkbenchLayout.test.ts
  src/services/notesWindowMotion.test.ts
  src/services/notesBackgroundStatus.test.ts
)

# The arrays above are the auditable minimum contract map. Validate that none
# of those named contracts was silently removed, then run the complete Vitest
# include (`src/**/*.test.{ts,tsx}`) without a file filter. This makes every new
# component, projection, Product/Data preservation and Runtime Port test enter
# the release gate automatically instead of relying on another hand-maintained
# allow-list.
for test_file in \
  "${contract_tests[@]}" \
  "${primitive_tests[@]}" \
  "${product_surface_tests[@]}" \
  "${behavior_tests[@]}"; do
  [[ -f "apps/desktop/$test_file" ]] \
    || die "required frontend contract is missing: $test_file"
done

if [[ "${1:-}" != "--structure-only" ]]; then
  corepack pnpm --filter @yunbao/workstation-desktop test \
    || die "the executable Yunbao UI contract has drifted"
fi

# Keep the visible home artwork and the separate working indicator independent.
python3 scripts/check-g2-brand-logo-contract.py \
  || die "home artwork or the work indicator has drifted"

printf 'ui design baseline: pass (structure; behavior covered by standalone or caller suite)\n'
