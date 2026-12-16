/** Adopted from pqpo/pragma 5232703bb8e9802b38b2f0befb71fa53528a7314:
 * Desktop pragma-agent-project-adapter.ts (Expert/Team file-draft closure),
 * management-pagination.ts. Schemas/tools use the packaged built-in-agents module.
 * Original file snapshots, semantic review, restart/discard/commit recovery and
 * transactional publication are retained, with types erased. SDK dependencies
 * and the live Yunbao model/Skill catalog are injected; no Desktop/Memory owner.
 * Flow/Evaluation editors and generic YAML writes are not exposed by this port.
 * Yunbao adaptation checks draft ownership before any recovery side effect.
 * Copyright The Pragma Authors. See ../LICENSE and ../NOTICE.
 */
import { createHash, randomUUID } from 'node:crypto';
import { cp, chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
export function createWorkmethodAuthoring({ sdk, project, stateRoot, draftsRoot, draftsTrashRoot, getCatalog, systemExperts }) {
    const { z } = sdk;
    const { decodePragmaPathSegment, encodePragmaPathSegment, generatePragmaResourceId, withFileLock, decodeShortPageCursor, encodeShortPageCursor, isShortPageCursor, ShortPageCursorError } = sdk.core;
    const { formatPragmaYaml, parsePragmaYaml } = sdk.interpreter;
    const { PRAGMA_DSL_WRITE_API_VERSION, PragmaForwardCompatibleResourceSchema, inspectPragmaUnknownFields, canonicalPragmaResourceRef } = sdk.ast;
    async function buildExpertCatalog() {
        const catalog = await getCatalog();
        return { ...catalog, options: PragmaAgentExpertOptionCatalogSchema.parse(catalog.options) };
    }
    const { PragmaAgentExpertOptionCatalogSchema, PragmaAgentDslDraftSchema, PragmaAgentDslDraftSummarySchema, PragmaAgentDslDraftReviewSchema, PragmaAgentDslDraftReviewPageSchema, PragmaAgentDslDraftInspectionSchema, PragmaAgentChangeSetSchema, PragmaAgentPrepareResultSchema, PragmaAgentProjectCommitSchema } = sdk.builtInAgents;
    function paginateManagementItems(input) {
        const fingerprint = digest(input.fingerprintValue);
        const filterHash = digest(input.filters);
        const binding = { scope: input.scope, filters: filterHash, fingerprint };
        const offset = input.cursor === undefined
            ? 0
            : isShortPageCursor(input.cursor)
                ? decodeManagementShortCursor(input.cursor, binding)
                : decodeLegacyCursor(input.cursor, input.scope, fingerprint, filterHash).offset;
        if (offset > input.items.length)
            throw managementCursorError("cursor_expired");
        const items = [...input.items.slice(offset, offset + input.limit)];
        const nextOffset = offset + items.length;
        return {
            items,
            ...(nextOffset < input.items.length
                ? {
                    nextCursor: encodeShortPageCursor(binding, nextOffset),
                }
                : {}),
        };
    }
    function decodeManagementShortCursor(value, binding) {
        try {
            return decodeShortPageCursor(value, binding);
        }
        catch (error) {
            if (error instanceof ShortPageCursorError)
                throw managementCursorError(error.code);
            throw error;
        }
    }
    function decodeLegacyCursor(value, scope, fingerprint, filterHash) {
        let parsed;
        try {
            if (value.length > 4_096 || !/^[A-Za-z0-9_-]+$/u.test(value)) {
                throw new Error("invalid legacy cursor encoding");
            }
            parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
        }
        catch {
            throw managementCursorError("cursor_invalid");
        }
        if (!isCursorPayload(parsed) || parsed.scope !== scope || parsed.filterHash !== filterHash) {
            throw managementCursorError("cursor_invalid");
        }
        if (parsed.fingerprint !== fingerprint)
            throw managementCursorError("cursor_expired");
        return parsed;
    }
    function isCursorPayload(value) {
        return (typeof value === "object" &&
            value !== null &&
            value.version === 1 &&
            typeof value.scope === "string" &&
            typeof value.fingerprint === "string" &&
            typeof value.filterHash === "string" &&
            Number.isInteger(value.offset) &&
            Number(value.offset) >= 0);
    }
    function digest(value) {
        return createHash("sha256").update(JSON.stringify(value)).digest("hex");
    }
    function managementCursorError(code) {
        const error = new Error(code);
        error.name = "PragmaManagementCursorError";
        return error;
    }
    const CandidateRecordSchema = z
        .object({
        changeSet: PragmaAgentChangeSetSchema,
        resources: z.array(PragmaForwardCompatibleResourceSchema),
        dslDraftId: z.string().uuid().optional(),
        dslDraftMissionId: z.string().uuid().optional(),
    })
        .refine((value) => (value.dslDraftId === undefined) === (value.dslDraftMissionId === undefined), "A DSL draft candidate must carry both its draft and Mission identity.");
    const StoredDslDraftResourceSchema = PragmaAgentDslDraftSchema.shape.resources.element.extend({
        filePath: z.string().min(1).max(4_000),
        baseSha256: z
            .string()
            .regex(/^[a-f0-9]{64}$/u)
            .optional(),
        initialSha256: z.string().regex(/^[a-f0-9]{64}$/u),
        creationDescription: z.string().min(1).max(500).optional(),
    });
    const StoredDslDraftSchema = z
        .object({
        ...PragmaAgentDslDraftSchema.shape,
        workspacePath: z.string().min(1).max(4_000),
        resources: z.array(StoredDslDraftResourceSchema).min(1).max(50),
        submissionHash: z
            .string()
            .regex(/^[a-f0-9]{64}$/u)
            .optional(),
    })
        .strict();
    const DslDraftOwnerSchema = z
        .object({
        schemaVersion: z.literal("pragma.dsl-draft-owner/v1"),
        draftId: z.string().uuid(),
        missionId: z.string().uuid(),
        workspacePath: z.string().min(1).max(4_000),
        state: z.enum(["initializing", "ready"]),
    })
        .strict();
    const DslDraftRestartJournalSchema = z
        .object({
        schemaVersion: z.literal("pragma.dsl-draft-restart/v1"),
        sourceDraftId: z.string().uuid(),
        replacementDraftId: z.string().uuid(),
        missionId: z.string().uuid(),
        sourceSubmissionHash: z.string().regex(/^[a-f0-9]{64}$/u),
        state: z.enum(["initiated", "replacement_created", "completed"]),
        referencePath: z.string().min(1).max(4_000).optional(),
    })
        .strict()
        .refine((value) => (value.state === "initiated") === (value.referencePath === undefined), "A created DSL draft restart replacement must include its reference path.");
    const DslDraftDiscardJournalSchema = z
        .object({
        schemaVersion: z.literal("pragma.dsl-draft-discard/v1"),
        draftId: z.string().uuid(),
        source: z.string().min(1).max(4_000),
        trash: z.string().min(1).max(4_000),
        submissionSource: z.string().min(1).max(4_000).optional(),
        submissionTrash: z.string().min(1).max(4_000).optional(),
        state: z.enum(["prepared", "completed"]),
    })
        .strict()
        .refine((value) => (value.submissionSource === undefined) === (value.submissionTrash === undefined), "DSL draft discard journal submission paths must be paired.");
    const DslDraftCommitJournalSchema = z
        .object({
        schemaVersion: z.literal("pragma.dsl-draft-commit/v1"),
        draftId: z.string().uuid(),
        changeSetId: z.string().uuid(),
        operationId: z.string().min(1),
        state: z.enum(["initiated", "published", "cleanup_pending", "completed"]),
        result: PragmaAgentProjectCommitSchema.optional(),
    })
        .strict()
        .refine((value) => (value.state === "initiated") === (value.result === undefined), "A published DSL draft commit journal must contain its Project result.");
    function createDesktopPragmaAgentProjectPort(options) {
        const candidatePath = (id) => join(options.stateRoot, "change-sets", `${encodePragmaPathSegment(id)}.json`);
        const operationPath = (id) => join(options.stateRoot, "operations", `${encodePragmaPathSegment(id)}.json`);
        const dslDraftsRoot = options.draftsRoot ?? join(options.stateRoot, "dsl-resource-drafts");
        const dslDraftsTrashRoot = options.draftsTrashRoot ?? join(options.stateRoot, "trash", "dsl-resource-drafts");
        const dslDraftRecordPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "draft.json");
        const dslDraftOwnerPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "owner.json");
        const dslDraftSubmissionsPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "submissions");
        const dslDraftDiscardJournalPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "discard.json");
        const dslDraftCommitJournalPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "commit.json");
        const dslDraftRestartJournalPath = (id) => join(dslDraftsRoot, encodePragmaPathSegment(id), "restart.json");
        const dslDraftMutationLockPath = (id) => join(dslDraftsRoot, ".locks", `${encodePragmaPathSegment(id)}.lock`);
        const planResources = async (input) => {
            const snapshot = await options.project.get();
            const authoredResources = [...input.authoredResources];
            const catalog = await buildExpertCatalog(options);
            const knownRefs = new Set([
                ...snapshot.resources.map(canonicalPragmaResourceRef),
                ...authoredResources.map(canonicalPragmaResourceRef),
            ]);
            const dependencies = authoredResources
                .filter((resource) => resource.kind === "Expert")
                .flatMap(expertDependencyRefs)
                .flatMap((ref) => {
                if (knownRefs.has(ref))
                    return [];
                const dependency = catalog.resources.get(ref);
                if (dependency === undefined)
                    return [];
                knownRefs.add(ref);
                return [dependency];
            });
            const requestedResources = [...authoredResources, ...dependencies];
            const refs = requestedResources.map(canonicalPragmaResourceRef);
            if (new Set(refs).size !== refs.length) {
                throw new DslPreparationError("resource.duplicate", "A change-set cannot repeat a ref.");
            }
            assertExpertSelectionsAvailable(authoredResources, snapshot.resources, requestedResources, catalog);
            const preview = await options.project.previewChanges({
                baseRevision: input.expectedProjectRevision,
                upserts: requestedResources,
            });
            return {
                snapshot,
                resources: preview.upserts,
                dependencies,
                diagnostics: preview.diagnostics,
            };
        };
        const prepareResources = async (input) => {
            const authoredResources = [...input.authoredResources];
            const actionDiagnostics = authoredResources.flatMap((resource) => resource.kind !== "Flow"
                ? []
                : Object.entries(resource.spec.graph.steps).flatMap(([stepId, step]) => step.action === undefined
                    ? []
                    : [
                        {
                            severity: "error",
                            code: "environment.flow_action_unavailable",
                            message: "Action steps are not executable in the current Desktop environment.",
                            path: ["spec", "graph", "steps", stepId, "action"],
                        },
                    ]));
            if (actionDiagnostics.length > 0) {
                return PragmaAgentPrepareResultSchema.parse({
                    status: "invalid",
                    diagnostics: actionDiagnostics,
                });
            }
            try {
                const plan = await planResources(input);
                const { dependencies, diagnostics, resources, snapshot } = plan;
                if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
                    return PragmaAgentPrepareResultSchema.parse({ status: "invalid", diagnostics });
                }
                const existing = new Set(snapshot.resources.map(canonicalPragmaResourceRef));
                const review = input.draftReview === undefined
                    ? undefined
                    : createDslDraftReview(analyzeDslDraftReview({
                        draft: input.draftReview.draft,
                        baseResources: (await options.project.getRevision(input.draftReview.draft.baseProjectRevision)).resources,
                        rawResources: input.draftReview.rawResources,
                        authoredResources,
                        effectiveResources: resources.slice(0, authoredResources.length),
                        diagnostics,
                        dependencies,
                        effectivePreviewAvailable: true,
                    }));
                const changeSet = PragmaAgentChangeSetSchema.parse({
                    changeSetId: randomUUID(),
                    projectRevision: input.expectedProjectRevision,
                    diagnostics,
                    changes: resources.map((resource) => ({
                        ref: canonicalPragmaResourceRef(resource),
                        kind: existing.has(canonicalPragmaResourceRef(resource)) ? "updated" : "created",
                        source: formatPragmaYaml(resource),
                    })),
                    ...(review === undefined ? {} : { review }),
                    createdAt: new Date().toISOString(),
                });
                await writeJson(candidatePath(changeSet.changeSetId), {
                    changeSet,
                    resources,
                    ...(input.dslDraftId === undefined ? {} : { dslDraftId: input.dslDraftId }),
                    ...(input.dslDraftMissionId === undefined
                        ? {}
                        : { dslDraftMissionId: input.dslDraftMissionId }),
                });
                return PragmaAgentPrepareResultSchema.parse({ status: "prepared", changeSet });
            }
            catch (error) {
                return PragmaAgentPrepareResultSchema.parse({
                    status: "invalid",
                    diagnostics: diagnosticsFromError(error),
                });
            }
        };
        const validateCandidateForCommit = async (candidate) => {
            const snapshot = await options.project.get();
            const catalog = await buildExpertCatalog(options);
            assertExpertSelectionsAvailable(candidate.resources, snapshot.resources, candidate.resources, catalog);
        };
        const publishCandidate = async (candidate) => {
            const change = {
                baseRevision: candidate.changeSet.projectRevision,
                upserts: candidate.resources,
            };
            const published = candidate.dslDraftId === undefined
                ? await options.project.apply(change)
                : await options.project.applyTransactional(change, candidate.changeSet.changeSetId);
            return PragmaAgentProjectCommitSchema.parse({
                projectId: published.projectId,
                projectRevision: published.revision,
                changedRefs: candidate.changeSet.changes.map((change) => change.ref),
            });
        };
        const readDslDraftRecord = async (draftId) => StoredDslDraftSchema.parse(JSON.parse(await readFile(dslDraftRecordPath(draftId), "utf8")));
        const writeDslDraft = async (draft) => await writeJson(dslDraftRecordPath(draft.draftId), StoredDslDraftSchema.parse(draft));
        const moveDslDraftPathToTrash = async (source, trash) => {
            await mkdir(dirname(trash), { recursive: true, mode: 0o700 });
            try {
                await rename(source, trash);
            }
            catch (error) {
                const code = error.code;
                if (code === "EEXIST" || code === "ENOTEMPTY") {
                    // A cross-device copy may have completed before the process crashed and
                    // removed the source. Treat that destination as an incomplete replay,
                    // rebuild it from the still-authoritative source, then continue.
                    await rm(trash, { recursive: true, force: true });
                    await moveDslDraftPathToTrash(source, trash);
                    return;
                }
                if (code === "EXDEV") {
                    try {
                        await cp(source, trash, { recursive: true, errorOnExist: true });
                    }
                    catch (copyError) {
                        const copyCode = copyError.code;
                        if (copyCode !== "EEXIST" && copyCode !== "ENOTEMPTY")
                            throw copyError;
                        await rm(trash, { recursive: true, force: true });
                        await cp(source, trash, { recursive: true, errorOnExist: true });
                    }
                    await rm(source, { recursive: true, force: true });
                }
                else if (code !== "ENOENT") {
                    throw error;
                }
            }
        };
        const replayDslDraftDiscard = async (draftId) => {
            const journalPath = dslDraftDiscardJournalPath(draftId);
            let journal;
            try {
                journal = DslDraftDiscardJournalSchema.parse(JSON.parse(await readFile(journalPath, "utf8")));
            }
            catch (error) {
                if (error.code === "ENOENT")
                    return;
                throw error;
            }
            if (journal.draftId !== draftId)
                throw new Error("DSL draft discard journal identity mismatch.");
            const draft = await readDslDraftRecord(draftId);
            const expectedSource = join(draft.workspacePath, ".pragma", "dsl-drafts", draft.draftId);
            const expectedSubmissionSource = dslDraftSubmissionsPath(draft.draftId);
            const trashName = relative(resolve(dslDraftsTrashRoot), resolve(journal.trash));
            if (resolve(journal.source) !== resolve(expectedSource) ||
                isAbsolute(trashName) ||
                trashName.includes(sep) ||
                !trashName.startsWith(`${draftId}-`)) {
                throw new Error("DSL draft discard journal contains an invalid path.");
            }
            if (journal.submissionSource !== undefined &&
                (resolve(journal.submissionSource) !== resolve(expectedSubmissionSource) ||
                    resolve(journal.submissionTrash) !==
                        resolve(join(journal.trash, "authoritative-submissions")))) {
                throw new Error("DSL draft discard journal contains an invalid submission path.");
            }
            if (journal.state === "prepared") {
                await makeTreeWritableForCleanup(journal.source);
                await moveDslDraftPathToTrash(journal.source, journal.trash);
                if (journal.submissionSource !== undefined) {
                    await moveDslDraftPathToTrash(journal.submissionSource, journal.submissionTrash);
                }
                journal = DslDraftDiscardJournalSchema.parse({ ...journal, state: "completed" });
                await writeJson(journalPath, journal);
            }
            if (draft.state !== "discarded") {
                if (draft.state === "committed") {
                    throw new Error("A committed DSL draft cannot be discarded.");
                }
                await writeDslDraft(StoredDslDraftSchema.parse({
                    ...draft,
                    state: "discarded",
                    submissionHash: undefined,
                    updatedAt: new Date().toISOString(),
                }));
            }
        };
        const recoverDslDraftDiscard = async (draftId) => {
            await withFileLock(`${dslDraftDiscardJournalPath(draftId)}.lock`, async () => {
                await replayDslDraftDiscard(draftId);
            });
        };
        const findPublishedCandidate = async (candidate) => {
            const snapshot = await options.project.findRevisionByPublicationId(candidate.changeSet.changeSetId);
            return snapshot === undefined
                ? undefined
                : PragmaAgentProjectCommitSchema.parse({
                    projectId: snapshot.projectId,
                    projectRevision: snapshot.revision,
                    changedRefs: candidate.changeSet.changes.map((change) => change.ref),
                });
        };
        const readDslDraftCommitJournal = async (draftId) => {
            try {
                return DslDraftCommitJournalSchema.parse(JSON.parse(await readFile(dslDraftCommitJournalPath(draftId), "utf8")));
            }
            catch (error) {
                if (error.code === "ENOENT")
                    return undefined;
                throw error;
            }
        };
        const replayDslDraftCommit = async (draftId, publicationMode = "recover") => {
            let journal = await readDslDraftCommitJournal(draftId);
            if (journal === undefined)
                return undefined;
            if (journal.draftId !== draftId)
                throw new Error("DSL draft commit journal identity mismatch.");
            if (journal.state === "completed")
                return journal;
            const candidate = await readCandidate(candidatePath(journal.changeSetId));
            if (candidate.dslDraftId !== draftId ||
                candidate.changeSet.changeSetId !== journal.changeSetId) {
                throw new Error("DSL draft commit journal does not match its prepared change-set.");
            }
            if (journal.state === "initiated") {
                let result = publicationMode === "recover" ? await findPublishedCandidate(candidate) : undefined;
                if (result === undefined) {
                    try {
                        result = await publishCandidate(candidate);
                    }
                    catch (error) {
                        if (error.code === "revision_conflict") {
                            await rm(dslDraftCommitJournalPath(draftId), { force: true });
                        }
                        throw error;
                    }
                }
                journal = DslDraftCommitJournalSchema.parse({
                    ...journal,
                    state: "published",
                    result,
                });
                await writeJson(dslDraftCommitJournalPath(draftId), journal);
            }
            const result = journal.result;
            const publishedSnapshot = await options.project.getRevision(result.projectRevision);
            const publishedResources = new Map(publishedSnapshot.resources.map((resource) => [
                canonicalPragmaResourceRef(resource),
                resource,
            ]));
            const expectedChangedRefs = candidate.changeSet.changes.map((change) => change.ref);
            if (result.projectId !== publishedSnapshot.projectId ||
                result.projectRevision <= candidate.changeSet.projectRevision ||
                result.changedRefs.length !== expectedChangedRefs.length ||
                result.changedRefs.some((ref, index) => ref !== expectedChangedRefs[index]) ||
                candidate.resources.some((resource) => {
                    const published = publishedResources.get(canonicalPragmaResourceRef(resource));
                    return (published === undefined ||
                        sha256(formatPragmaYaml(published)) !== sha256(formatPragmaYaml(resource)));
                })) {
                throw new Error("DSL draft commit journal result does not match its Project revision.");
            }
            const draft = await readDslDraftRecord(draftId);
            if (draft.state === "prepared" &&
                draft.preparedChangeSetId === candidate.changeSet.changeSetId) {
                await writeDslDraft(StoredDslDraftSchema.parse({
                    ...draft,
                    state: "committed",
                    submissionHash: undefined,
                    committedProjectRevision: result.projectRevision,
                    updatedAt: new Date().toISOString(),
                }));
            }
            else if (draft.state !== "committed" ||
                draft.preparedChangeSetId !== candidate.changeSet.changeSetId ||
                draft.committedProjectRevision !== result.projectRevision) {
                throw new Error("DSL draft commit recovery found an incompatible draft state.");
            }
            await writeJson(operationPath(journal.operationId), result);
            try {
                journal = DslDraftCommitJournalSchema.parse({ ...journal, state: "cleanup_pending" });
                await writeJson(dslDraftCommitJournalPath(draftId), journal);
                await makeTreeWritableForCleanup(join(draft.workspacePath, ".pragma", "dsl-drafts", draft.draftId));
                await Promise.all([
                    rm(dslDraftSubmissionsPath(draftId), { recursive: true, force: true }),
                    rm(join(draft.workspacePath, ".pragma", "dsl-drafts", draft.draftId), {
                        recursive: true,
                        force: true,
                    }),
                ]);
                journal = DslDraftCommitJournalSchema.parse({ ...journal, state: "completed" });
                await writeJson(dslDraftCommitJournalPath(draftId), journal);
            }
            catch {
                // Publication, draft state, and the idempotency receipt are already durable.
                // Keep cleanup_pending for best-effort maintenance on a later read.
            }
            return journal;
        };
        const readDslDraftLocked = async (draftId, missionId) => {
            // Recovery may publish an already approved transaction. Verify the
            // caller before replay, not after reading the recovered draft.
            requireDslDraftOwner(await readDslDraftRecord(draftId), missionId);
            await replayDslDraftCommit(draftId);
            await recoverDslDraftRestart(draftId);
            await recoverDslDraftDiscard(draftId);
            const draft = await readDslDraftRecord(draftId);
            if (draft.state === "editing") {
                await recoverInterruptedDslDraftPrepare(draft, dslDraftSubmissionsPath(draftId));
            }
            return draft;
        };
        const readDslDraft = async (draftId, missionId) => await withFileLock(dslDraftMutationLockPath(draftId), async () => await readDslDraftLocked(draftId, missionId));
        const requireDslDraftOwner = (draft, missionId) => {
            if (missionId === undefined || draft.missionId !== missionId) {
                throw new Error("DSL draft is owned by another Mission.");
            }
        };
        const toPublicDslDraft = (draft) => {
            const worktree = draft.state === "editing" ? dslDraftWorktreePath(draft) : undefined;
            return PragmaAgentDslDraftSchema.parse({
                schemaVersion: draft.schemaVersion,
                draftId: draft.draftId,
                missionId: draft.missionId,
                baseProjectRevision: draft.baseProjectRevision,
                state: draft.state,
                ...(worktree === undefined ? {} : { draftPath: worktree }),
                resources: draft.resources.map((resource) => ({
                    mode: resource.mode,
                    ref: resource.ref,
                    kind: resource.kind,
                    name: resource.name,
                    relativePath: resource.relativePath,
                    ...(worktree === undefined ? {} : { filePath: join(worktree, resource.relativePath) }),
                    ...(resource.key === undefined ? {} : { key: resource.key }),
                })),
                ...(draft.preparedChangeSetId === undefined
                    ? {}
                    : { preparedChangeSetId: draft.preparedChangeSetId }),
                ...(draft.committedProjectRevision === undefined
                    ? {}
                    : { committedProjectRevision: draft.committedProjectRevision }),
                createdAt: draft.createdAt,
                updatedAt: draft.updatedAt,
            });
        };
        const staleDslDraftRefs = async (draft) => {
            const snapshot = await options.project.get();
            const current = new Map(snapshot.resources.map((resource) => [canonicalPragmaResourceRef(resource), resource]));
            return draft.resources.flatMap((target) => {
                const resource = current.get(target.ref);
                if (target.mode === "create")
                    return resource === undefined ? [] : [target.ref];
                if (resource === undefined)
                    return [target.ref];
                return sha256(formatPragmaYaml(resource)) === target.baseSha256 ? [] : [target.ref];
            });
        };
        const divergentPreparedDslDraftRefs = async (draft) => {
            if (draft.preparedChangeSetId === undefined)
                return [];
            const [base, current, candidate] = await Promise.all([
                options.project.getRevision(draft.baseProjectRevision),
                options.project.get(),
                readCandidate(candidatePath(draft.preparedChangeSetId)),
            ]);
            const baseHashes = new Map(base.resources.map((resource) => [
                canonicalPragmaResourceRef(resource),
                sha256(formatPragmaYaml(resource)),
            ]));
            const currentHashes = new Map(current.resources.map((resource) => [
                canonicalPragmaResourceRef(resource),
                sha256(formatPragmaYaml(resource)),
            ]));
            return candidate.resources.flatMap((resource) => {
                const ref = canonicalPragmaResourceRef(resource);
                const candidateHash = sha256(formatPragmaYaml(resource));
                const currentHash = currentHashes.get(ref);
                return currentHash === candidateHash || currentHash === baseHashes.get(ref) ? [] : [ref];
            });
        };
        const analyzeDslDraftSnapshot = async (draft, snapshot, conflictingRefs) => {
            const sources = draft.resources.map((target) => snapshot.files.get(target.relativePath).source);
            const rawResources = sources.map((source) => {
                try {
                    return parsePragmaYaml(source);
                }
                catch {
                    return undefined;
                }
            });
            const parsed = parsePragmaAgentSources(sources);
            const diagnostics = [...parsed.diagnostics];
            if (conflictingRefs.length > 0) {
                diagnostics.push({
                    severity: "error",
                    code: "project.resource_conflict",
                    message: `Draft targets changed after the draft started: ${conflictingRefs.join(", ")}.`,
                    path: [],
                });
            }
            if (parsed.diagnostics.length === 0) {
                for (const [index, resource] of parsed.resources.entries()) {
                    const target = draft.resources[index];
                    if (canonicalPragmaResourceRef(resource) !== target.ref || resource.kind !== target.kind) {
                        diagnostics.push({
                            severity: "error",
                            code: "resource.identity_changed",
                            message: `Draft file identity must remain ${target.kind} ${target.ref}: ${target.relativePath}.`,
                            resourceRef: target.ref,
                            source: `source:${index}`,
                            path: [],
                        });
                    }
                }
            }
            let effectiveResources = parsed.diagnostics.length === 0 ? parsed.resources : [];
            let dependencies = [];
            let effectivePreviewAvailable = false;
            if (diagnostics.every((diagnostic) => diagnostic.severity !== "error")) {
                try {
                    const plan = await planResources({
                        expectedProjectRevision: draft.baseProjectRevision,
                        authoredResources: parsed.resources,
                    });
                    effectiveResources = plan.resources.slice(0, parsed.resources.length);
                    dependencies = plan.dependencies;
                    effectivePreviewAvailable = true;
                    diagnostics.push(...plan.diagnostics);
                }
                catch (error) {
                    diagnostics.push(...diagnosticsFromError(error));
                }
            }
            return analyzeDslDraftReview({
                draft,
                baseResources: (await options.project.getRevision(draft.baseProjectRevision)).resources,
                rawResources,
                authoredResources: parsed.diagnostics.length === 0 ? parsed.resources : [],
                effectiveResources,
                diagnostics,
                dependencies,
                effectivePreviewAvailable,
            });
        };
        const readDslDraftFileSnapshot = async (draft) => draft.submissionHash === undefined
            ? await scanDslDraftWorktree(draft)
            : await scanDslDraftSubmission(draft, dslDraftSubmissionsPath(draft.draftId));
        const inspectDslDraft = async (draft) => {
            const snapshot = await readDslDraftFileSnapshot(draft);
            const conflictingRefs = await staleDslDraftRefs(draft);
            const analysis = await analyzeDslDraftSnapshot(draft, snapshot, conflictingRefs);
            return PragmaAgentDslDraftInspectionSchema.parse({
                ...toPublicDslDraft(draft),
                workingTreeHash: snapshot.hash,
                stale: conflictingRefs.length > 0,
                conflictingRefs,
                review: createDslDraftReview(analysis),
                changes: draft.resources.map((target) => {
                    const file = snapshot.files.get(target.relativePath);
                    return {
                        ref: target.ref,
                        relativePath: target.relativePath,
                        changed: file.sha256 !== target.initialSha256,
                        sizeBytes: Buffer.byteLength(file.source, "utf8"),
                        sha256: file.sha256,
                    };
                }),
            });
        };
        const readDslDraftReview = async (input) => {
            const snapshot = await readDslDraftFileSnapshot(input.draft);
            const conflictingRefs = await staleDslDraftRefs(input.draft);
            const analysis = await analyzeDslDraftSnapshot(input.draft, snapshot, conflictingRefs);
            const items = dslDraftReviewSectionItems(analysis, input.section).filter((item) => input.ref === undefined ? true : dslDraftReviewItemRef(item) === input.ref);
            return paginateDslDraftReviewItems({
                draftId: input.draft.draftId,
                workingTreeHash: snapshot.hash,
                effectivePreviewAvailable: analysis.effectivePreviewAvailable,
                section: input.section,
                ref: input.ref,
                items,
                cursor: input.cursor,
                limit: input.limit,
            });
        };
        const startDslDraft = async (input) => {
            const workspacePath = await resolveDslDraftWorkspace(input.workspacePath);
            const snapshot = await options.project.get();
            const draftId = input.draftId ?? randomUUID();
            return await withFileLock(dslDraftMutationLockPath(draftId), async () => {
                const worktreePath = dslDraftWorktreePath({ draftId, workspacePath });
                const usedIds = new Set(snapshot.resources.map((resource) => resource.metadata.id));
                const usedRefs = new Set();
                const usedKeys = new Set();
                const prepared = [];
                try {
                    if (input.draftId !== undefined) {
                        try {
                            const existingOwner = DslDraftOwnerSchema.parse(JSON.parse(await readFile(dslDraftOwnerPath(draftId), "utf8")));
                            if (existingOwner.draftId !== draftId ||
                                existingOwner.missionId !== input.missionId ||
                                existingOwner.workspacePath !== workspacePath) {
                                throw new Error("DSL draft restart replacement identity mismatch.");
                            }
                            if (existingOwner.state === "ready")
                                return await readDslDraftRecord(draftId);
                            await rm(join(workspacePath, ".pragma", "dsl-drafts", draftId), {
                                recursive: true,
                                force: true,
                            });
                            await rm(dirname(dslDraftRecordPath(draftId)), { recursive: true, force: true });
                        }
                        catch (error) {
                            if (error.code !== "ENOENT")
                                throw error;
                        }
                    }
                    await writeJson(dslDraftOwnerPath(draftId), DslDraftOwnerSchema.parse({
                        schemaVersion: "pragma.dsl-draft-owner/v1",
                        draftId,
                        missionId: input.missionId,
                        workspacePath,
                        state: "initializing",
                    }));
                    await prepareDslDraftWorkspace(workspacePath, draftId);
                    for (const target of input.targets) {
                        if (target.mode === "edit") {
                            if (usedRefs.has(target.ref))
                                throw new Error(`Duplicate DSL draft target: ${target.ref}`);
                            const resource = snapshot.resources.find((candidate) => canonicalPragmaResourceRef(candidate) === target.ref);
                            if (resource === undefined)
                                throw new Error(`Pragma resource not found: ${target.ref}`);
                            if (resource.kind !== "Expert" && resource.kind !== "ExpertTeam") {
                                throw new Error(`DSL file drafts support only Expert and ExpertTeam: ${target.ref}`);
                            }
                            const source = formatPragmaYaml(resource);
                            const relativePath = dslDraftRelativePath(resource.kind, resource.metadata.id);
                            usedRefs.add(target.ref);
                            prepared.push({
                                source,
                                target: {
                                    mode: "edit",
                                    ref: target.ref,
                                    kind: resource.kind,
                                    name: resource.metadata.name,
                                    relativePath,
                                    filePath: join(worktreePath, relativePath),
                                    baseSha256: sha256(source),
                                    initialSha256: sha256(source),
                                },
                            });
                            continue;
                        }
                        if (usedKeys.has(target.key))
                            throw new Error(`Duplicate DSL draft key: ${target.key}`);
                        usedKeys.add(target.key);
                        const fixed = input.fixedCreates?.get(target.key);
                        let id = fixed?.id ?? generatePragmaResourceId();
                        while (fixed === undefined && usedIds.has(id))
                            id = generatePragmaResourceId();
                        if (fixed !== undefined && usedIds.has(id)) {
                            throw new Error(`Allocated DSL resource ID is no longer available: ${id}`);
                        }
                        usedIds.add(id);
                        const ref = fixed?.ref ?? `${target.kind === "Expert" ? "expert" : "team"}:${id}`;
                        if (usedRefs.has(ref))
                            throw new Error(`Duplicate DSL draft target: ${ref}`);
                        usedRefs.add(ref);
                        const source = newDslDraftSkeleton({ ...target, id });
                        const relativePath = dslDraftRelativePath(target.kind, id);
                        prepared.push({
                            source,
                            target: {
                                mode: "create",
                                key: target.key,
                                ref,
                                kind: target.kind,
                                name: target.name,
                                relativePath,
                                filePath: join(worktreePath, relativePath),
                                initialSha256: sha256(source),
                                creationDescription: fixed?.description ?? target.description,
                            },
                        });
                    }
                    for (const item of prepared) {
                        await mkdir(dirname(item.target.filePath), { recursive: true, mode: 0o700 });
                        await writeFile(item.target.filePath, item.source, { encoding: "utf8", mode: 0o600 });
                    }
                    const now = new Date().toISOString();
                    const draft = StoredDslDraftSchema.parse({
                        schemaVersion: "pragma.dsl-draft/v1",
                        draftId,
                        missionId: input.missionId,
                        baseProjectRevision: snapshot.revision,
                        state: "editing",
                        workspacePath,
                        resources: prepared.map((item) => item.target),
                        createdAt: now,
                        updatedAt: now,
                    });
                    await writeDslDraft(draft);
                    await writeJson(dslDraftOwnerPath(draftId), DslDraftOwnerSchema.parse({
                        schemaVersion: "pragma.dsl-draft-owner/v1",
                        draftId,
                        missionId: input.missionId,
                        workspacePath,
                        state: "ready",
                    }));
                    return draft;
                }
                catch (error) {
                    await rm(join(workspacePath, ".pragma", "dsl-drafts", draftId), {
                        recursive: true,
                        force: true,
                    });
                    await rm(dirname(dslDraftRecordPath(draftId)), { recursive: true, force: true });
                    throw error;
                }
            });
        };
        async function recoverDslDraftRestart(draftId) {
            let journal;
            try {
                journal = DslDraftRestartJournalSchema.parse(JSON.parse(await readFile(dslDraftRestartJournalPath(draftId), "utf8")));
            }
            catch (error) {
                if (error.code === "ENOENT")
                    return;
                throw error;
            }
            if (journal.sourceDraftId !== draftId) {
                throw new Error("DSL draft restart journal identity mismatch.");
            }
            if (journal.state === "completed")
                return;
            let source = await readDslDraftRecord(draftId);
            if (source.missionId !== journal.missionId) {
                throw new Error("DSL draft restart journal does not match its source draft.");
            }
            const targets = source.resources.map((target) => target.mode === "edit"
                ? { mode: "edit", ref: target.ref }
                : {
                    mode: "create",
                    key: target.key,
                    kind: target.kind,
                    name: target.name,
                    description: target.creationDescription,
                });
            const currentRefs = new Set((await options.project.get()).resources.map(canonicalPragmaResourceRef));
            const fixedCreates = new Map(source.resources.flatMap((target) => target.mode !== "create" || currentRefs.has(target.ref)
                ? []
                : [
                    [
                        target.key,
                        {
                            ref: target.ref,
                            id: target.ref.slice(target.ref.indexOf(":") + 1),
                            description: target.creationDescription,
                        },
                    ],
                ]));
            const replacement = await startDslDraft({
                missionId: source.missionId,
                workspacePath: source.workspacePath,
                targets,
                fixedCreates,
                draftId: journal.replacementDraftId,
            });
            const referencePath = journal.state === "initiated"
                ? await materializeDslDraftReference({
                    draft: replacement,
                    source: join(dslDraftSubmissionsPath(source.draftId), journal.sourceSubmissionHash),
                })
                : journal.referencePath;
            if (journal.state === "initiated") {
                journal = DslDraftRestartJournalSchema.parse({
                    ...journal,
                    state: "replacement_created",
                    referencePath,
                });
                await writeJson(dslDraftRestartJournalPath(draftId), journal);
            }
            source = await readDslDraftRecord(draftId);
            if (source.state !== "discarded") {
                await writeDslDraft(StoredDslDraftSchema.parse({
                    ...source,
                    state: "discarded",
                    submissionHash: undefined,
                    updatedAt: new Date().toISOString(),
                }));
            }
            try {
                await makeTreeWritableForCleanup(join(source.workspacePath, ".pragma", "dsl-drafts", source.draftId));
                await Promise.all([
                    rm(dslDraftSubmissionsPath(source.draftId), { recursive: true, force: true }),
                    rm(join(source.workspacePath, ".pragma", "dsl-drafts", source.draftId), {
                        recursive: true,
                        force: true,
                    }),
                ]);
            }
            catch {
                // The source is already terminal; cleanup can be retried by replaying this journal.
                return;
            }
            await writeJson(dslDraftRestartJournalPath(draftId), DslDraftRestartJournalSchema.parse({ ...journal, state: "completed", referencePath }));
        }
        return {
            async startDslDraft(input) {
                return toPublicDslDraft(await startDslDraft(input));
            },
            async listDslDrafts(input) {
                let names = [];
                try {
                    names = (await readdir(dslDraftsRoot, { withFileTypes: true }))
                        .filter((entry) => entry.isDirectory())
                        .map((entry) => entry.name);
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw error;
                }
                const draftIds = names.flatMap((name) => {
                    try {
                        return [decodePragmaPathSegment(name)];
                    }
                    catch {
                        return [];
                    }
                });
                const ownedDraftIds = [];
                for (const draftId of draftIds) {
                    let owner;
                    try {
                        owner = DslDraftOwnerSchema.parse(JSON.parse(await readFile(dslDraftOwnerPath(draftId), "utf8")));
                    }
                    catch {
                        continue;
                    }
                    if (owner.draftId !== draftId || owner.missionId !== input.missionId)
                        continue;
                    if (owner.state === "initializing") {
                        const initializationOutcome = await withFileLock(dslDraftMutationLockPath(draftId), async () => {
                            let currentOwner;
                            try {
                                currentOwner = DslDraftOwnerSchema.parse(JSON.parse(await readFile(dslDraftOwnerPath(draftId), "utf8")));
                            }
                            catch (error) {
                                if (error.code === "ENOENT")
                                    return "missing";
                                throw error;
                            }
                            if (currentOwner.draftId !== draftId ||
                                currentOwner.missionId !== input.missionId ||
                                currentOwner.state === "ready") {
                                if (currentOwner.draftId === draftId &&
                                    currentOwner.missionId === input.missionId &&
                                    currentOwner.state === "ready") {
                                    return "ready";
                                }
                                return "missing";
                            }
                            await rm(join(currentOwner.workspacePath, ".pragma", "dsl-drafts", draftId), {
                                recursive: true,
                                force: true,
                            });
                            await rm(dirname(dslDraftRecordPath(draftId)), { recursive: true, force: true });
                            return "recovered";
                        });
                        if (initializationOutcome === "ready")
                            ownedDraftIds.push(draftId);
                        continue;
                    }
                    ownedDraftIds.push(draftId);
                }
                const drafts = (await Promise.all(ownedDraftIds.map(async (draftId) => await readDslDraft(draftId, input.missionId))))
                    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
                    .map((draft) => PragmaAgentDslDraftSummarySchema.parse({
                    schemaVersion: draft.schemaVersion,
                    draftId: draft.draftId,
                    missionId: draft.missionId,
                    baseProjectRevision: draft.baseProjectRevision,
                    state: draft.state,
                    ...(draft.preparedChangeSetId === undefined
                        ? {}
                        : { preparedChangeSetId: draft.preparedChangeSetId }),
                    ...(draft.committedProjectRevision === undefined
                        ? {}
                        : { committedProjectRevision: draft.committedProjectRevision }),
                    createdAt: draft.createdAt,
                    updatedAt: draft.updatedAt,
                    resourceCount: draft.resources.length,
                    refs: draft.resources.map((resource) => resource.ref),
                }));
                return paginateManagementItems({
                    items: drafts,
                    scope: `list_dsl_drafts:${input.missionId}`,
                    fingerprintValue: drafts.map((draft) => [draft.draftId, draft.updatedAt]),
                    filters: {},
                    cursor: input.cursor,
                    limit: input.limit,
                });
            },
            async inspectDslDraft(input) {
                const draft = await readDslDraft(input.draftId, input.missionId);
                if (draft.state === "committed" || draft.state === "discarded") {
                    throw new Error(`DSL draft is already ${draft.state}.`);
                }
                return await inspectDslDraft(draft);
            },
            async readDslDraftReview(input) {
                const draft = await readDslDraft(input.draftId, input.missionId);
                if (draft.state === "committed" || draft.state === "discarded") {
                    throw new Error(`DSL draft is already ${draft.state}.`);
                }
                return await readDslDraftReview({
                    draft,
                    section: input.section,
                    ref: input.ref,
                    cursor: input.cursor,
                    limit: input.limit,
                });
            },
            async prepareDslDraft(input) {
                return await withFileLock(dslDraftMutationLockPath(input.draftId), async () => {
                    const draft = await readDslDraftLocked(input.draftId, input.missionId);
                    if (draft.state !== "editing")
                        throw new Error("DSL draft is not editable.");
                    const frozenWorktree = await detachDslDraftWorktree(draft);
                    let finalized = false;
                    let detachedFromWorkspace = false;
                    let submission;
                    try {
                        const conflictingRefs = await staleDslDraftRefs(draft);
                        if (conflictingRefs.length > 0) {
                            const snapshot = await createStableDslDraftSubmission(draft, frozenWorktree, dslDraftSubmissionsPath(draft.draftId));
                            submission = snapshot;
                            const finalWorktree = await scanDslDraftFrozenWorktree(draft, frozenWorktree);
                            if (finalWorktree.hash !== snapshot.hash) {
                                await removeDslDraftSubmission(draft, dslDraftSubmissionsPath(draft.draftId), snapshot.hash);
                                return invalidPrepare("dsl.draft_changed", "DSL draft files changed while the candidate was being frozen. Review and prepare again.");
                            }
                            await rm(frozenWorktree, { recursive: true, force: true });
                            detachedFromWorkspace = true;
                            await writeDslDraft(StoredDslDraftSchema.parse({
                                ...draft,
                                state: "conflicted",
                                submissionHash: snapshot.hash,
                                updatedAt: new Date().toISOString(),
                            }));
                            finalized = true;
                            return invalidPrepare("project.resource_conflict", `Draft targets changed after the draft started: ${conflictingRefs.join(", ")}.`);
                        }
                        const snapshot = await createStableDslDraftSubmission(draft, frozenWorktree, dslDraftSubmissionsPath(draft.draftId));
                        submission = snapshot;
                        const finalWorktree = await scanDslDraftFrozenWorktree(draft, frozenWorktree);
                        if (finalWorktree.hash !== snapshot.hash) {
                            return invalidPrepare("dsl.draft_changed", "DSL draft files changed while the candidate was being frozen. Review and prepare again.");
                        }
                        await rm(frozenWorktree, { recursive: true, force: true });
                        detachedFromWorkspace = true;
                        const sources = draft.resources.map((target) => snapshot.files.get(target.relativePath).source);
                        const parsed = parsePragmaAgentSources(sources);
                        if (parsed.diagnostics.length > 0) {
                            return PragmaAgentPrepareResultSchema.parse({
                                status: "invalid",
                                diagnostics: parsed.diagnostics,
                            });
                        }
                        for (const [index, resource] of parsed.resources.entries()) {
                            const target = draft.resources[index];
                            if (canonicalPragmaResourceRef(resource) !== target.ref ||
                                resource.kind !== target.kind) {
                                return invalidPrepare("resource.identity_changed", `Draft file identity must remain ${target.kind} ${target.ref}: ${target.relativePath}.`);
                            }
                        }
                        const result = await prepareResources({
                            expectedProjectRevision: draft.baseProjectRevision,
                            authoredResources: parsed.resources,
                            dslDraftId: draft.draftId,
                            dslDraftMissionId: draft.missionId,
                            draftReview: {
                                draft,
                                rawResources: sources.map((source) => parsePragmaYaml(source)),
                            },
                        });
                        if (result.status !== "prepared") {
                            return result;
                        }
                        const next = StoredDslDraftSchema.parse({
                            ...draft,
                            state: "prepared",
                            submissionHash: snapshot.hash,
                            preparedChangeSetId: result.changeSet.changeSetId,
                            updatedAt: new Date().toISOString(),
                        });
                        await writeDslDraft(next);
                        finalized = true;
                        return result;
                    }
                    finally {
                        if (!finalized) {
                            if (detachedFromWorkspace && submission !== undefined) {
                                await restoreDslDraftWorktreeFromSubmission(draft, join(dslDraftSubmissionsPath(draft.draftId), submission.hash));
                                await removeDslDraftSubmission(draft, dslDraftSubmissionsPath(draft.draftId), submission.hash);
                            }
                            else {
                                await restoreDslDraftWorktree(draft, frozenWorktree);
                            }
                        }
                    }
                });
            },
            async restartDslDraft(input) {
                return await withFileLock(dslDraftMutationLockPath(input.draftId), async () => {
                    requireDslDraftOwner(await readDslDraftRecord(input.draftId), input.missionId);
                    let existingJournal;
                    try {
                        existingJournal = DslDraftRestartJournalSchema.parse(JSON.parse(await readFile(dslDraftRestartJournalPath(input.draftId), "utf8")));
                    }
                    catch (error) {
                        if (error.code !== "ENOENT")
                            throw error;
                    }
                    if (existingJournal !== undefined) {
                        if (existingJournal.missionId !== input.missionId) {
                            throw new Error("DSL draft is owned by another Mission.");
                        }
                        await recoverDslDraftRestart(input.draftId);
                        const completed = DslDraftRestartJournalSchema.parse(JSON.parse(await readFile(dslDraftRestartJournalPath(input.draftId), "utf8")));
                        const replacement = await readDslDraftRecord(completed.replacementDraftId);
                        return PragmaAgentDslDraftSchema.parse({
                            ...toPublicDslDraft(replacement),
                            referencePath: completed.referencePath,
                        });
                    }
                    const current = await readDslDraftLocked(input.draftId, input.missionId);
                    const canRestartPrepared = current.state === "prepared" && (await divergentPreparedDslDraftRefs(current)).length > 0;
                    if (current.state !== "conflicted" && !canRestartPrepared) {
                        throw new Error("Only a conflicted or stale prepared DSL draft can be restarted.");
                    }
                    if (current.submissionHash === undefined) {
                        throw new Error("Restartable DSL draft is missing its immutable reference snapshot.");
                    }
                    await scanDslDraftSubmission(current, dslDraftSubmissionsPath(current.draftId));
                    const journal = DslDraftRestartJournalSchema.parse({
                        schemaVersion: "pragma.dsl-draft-restart/v1",
                        sourceDraftId: current.draftId,
                        replacementDraftId: randomUUID(),
                        missionId: current.missionId,
                        sourceSubmissionHash: current.submissionHash,
                        state: "initiated",
                    });
                    await writeJson(dslDraftRestartJournalPath(current.draftId), journal);
                    await recoverDslDraftRestart(current.draftId);
                    const completed = DslDraftRestartJournalSchema.parse(JSON.parse(await readFile(dslDraftRestartJournalPath(current.draftId), "utf8")));
                    const replacement = await readDslDraftRecord(completed.replacementDraftId);
                    return PragmaAgentDslDraftSchema.parse({
                        ...toPublicDslDraft(replacement),
                        referencePath: completed.referencePath,
                    });
                });
            },
            async discardDslDraft(input) {
                await withFileLock(dslDraftMutationLockPath(input.draftId), async () => {
                    const draft = await readDslDraftLocked(input.draftId, input.missionId);
                    if (draft.state === "discarded")
                        return;
                    if (draft.state === "committed")
                        throw new Error("A committed DSL draft cannot be discarded.");
                    const source = join(draft.workspacePath, ".pragma", "dsl-drafts", draft.draftId);
                    const trash = join(dslDraftsTrashRoot, `${draft.draftId}-${Date.now()}`);
                    const journalPath = dslDraftDiscardJournalPath(draft.draftId);
                    const journal = DslDraftDiscardJournalSchema.parse({
                        schemaVersion: "pragma.dsl-draft-discard/v1",
                        draftId: draft.draftId,
                        source,
                        trash,
                        ...(draft.submissionHash === undefined
                            ? {}
                            : {
                                submissionSource: dslDraftSubmissionsPath(draft.draftId),
                                submissionTrash: join(trash, "authoritative-submissions"),
                            }),
                        state: "prepared",
                    });
                    await withFileLock(`${journalPath}.lock`, async () => {
                        await writeJson(journalPath, journal);
                        await replayDslDraftDiscard(draft.draftId);
                    });
                });
            },
            async list(input) {
                const snapshot = await options.project.get();
                const query = input.query?.trim().toLocaleLowerCase();
                const kinds = input.kinds === undefined ? undefined : new Set(input.kinds);
                const resources = snapshot.resources
                    .map((resource) => ({
                    ref: canonicalPragmaResourceRef(resource),
                    kind: resource.kind,
                    name: resource.metadata.name,
                    description: resource.metadata.description,
                }))
                    .filter((resource) => (kinds === undefined || kinds.has(resource.kind)) &&
                    (query === undefined ||
                        [resource.ref, resource.name, resource.description].some((value) => value.toLocaleLowerCase().includes(query))))
                    .toSorted((left, right) => left.kind.localeCompare(right.kind) ||
                    left.name.localeCompare(right.name) ||
                    left.ref.localeCompare(right.ref));
                const page = paginateManagementItems({
                    items: resources,
                    scope: "list_dsl_resources",
                    fingerprintValue: snapshot.revision,
                    filters: { kinds: input.kinds, query },
                    cursor: input.cursor,
                    limit: input.limit,
                });
                return {
                    projectRevision: snapshot.revision,
                    ...page,
                };
            },
            async read(ref) {
                const snapshot = await options.project.get();
                const resource = snapshot.resources.find((candidate) => canonicalPragmaResourceRef(candidate) === ref);
                const systemResource = resource === undefined ? options.systemExperts.getResource(ref) : undefined;
                const resolved = resource ?? systemResource;
                if (resolved === undefined)
                    throw new Error(`Pragma resource not found: ${ref}`);
                return {
                    ref: canonicalPragmaResourceRef(resolved),
                    kind: resolved.kind,
                    name: resolved.metadata.name,
                    description: resolved.metadata.description,
                    projectRevision: snapshot.revision,
                    origin: systemResource === undefined ? "project" : "system",
                    readOnly: systemResource !== undefined,
                    source: formatPragmaYaml(resolved),
                };
            },
            async listExpertOptions(input) {
                const catalog = (await buildExpertCatalog(options)).options;
                const query = input.query?.trim().toLocaleLowerCase();
                const allItems = expertCatalogItems(catalog, input.category).filter((item) => {
                    if (input.category === "capabilities" &&
                        input.capabilityKind !== undefined &&
                        "kind" in item &&
                        item.kind !== input.capabilityKind) {
                        return false;
                    }
                    return query === undefined || JSON.stringify(item).toLocaleLowerCase().includes(query);
                });
                const items = allItems.toSorted((left, right) => expertOptionSortKey(left).localeCompare(expertOptionSortKey(right)));
                return {
                    category: input.category,
                    ...paginateManagementItems({
                        items,
                        scope: `list_expert_options:${input.category}`,
                        fingerprintValue: items,
                        filters: { query, capabilityKind: input.capabilityKind },
                        cursor: input.cursor,
                        limit: input.limit,
                    }),
                };
            },
            async getChangeSet(changeSetId, missionId) {
                const candidate = await readCandidate(candidatePath(changeSetId));
                if (candidate.dslDraftId !== undefined) {
                    if (candidate.dslDraftMissionId !== missionId) {
                        throw new Error("DSL draft is owned by another Mission.");
                    }
                    requireDslDraftOwner(await readDslDraftRecord(candidate.dslDraftId), missionId);
                }
                return candidate.changeSet;
            },
            async commit(input) {
                const path = operationPath(input.operationId);
                return await withFileLock(`${path}.lock`, async () => {
                    const candidate = await readCandidate(candidatePath(input.changeSetId));
                    if (candidate.changeSet.diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
                        throw new Error("The prepared DSL change-set contains validation errors.");
                    }
                    if (candidate.dslDraftId === undefined) {
                        const completed = await readJson(path);
                        if (completed !== undefined)
                            return PragmaAgentProjectCommitSchema.parse(completed);
                        await validateCandidateForCommit(candidate);
                        const result = await publishCandidate(candidate);
                        await writeJson(path, result);
                        return result;
                    }
                    return await withFileLock(dslDraftMutationLockPath(candidate.dslDraftId), async () => {
                        if (candidate.dslDraftMissionId !== input.missionId) {
                            throw new Error("DSL draft is owned by another Mission.");
                        }
                        const ownedDraft = await readDslDraftRecord(candidate.dslDraftId);
                        requireDslDraftOwner(ownedDraft, input.missionId);
                        const recovered = await replayDslDraftCommit(candidate.dslDraftId);
                        if (recovered !== undefined) {
                            if (recovered.changeSetId !== candidate.changeSet.changeSetId ||
                                recovered.result === undefined) {
                                throw new Error("DSL draft already has a different commit transaction.");
                            }
                            await writeJson(path, recovered.result);
                            return recovered.result;
                        }
                        const completed = await readJson(path);
                        if (completed !== undefined)
                            return PragmaAgentProjectCommitSchema.parse(completed);
                        const draft = await readDslDraftLocked(candidate.dslDraftId, input.missionId);
                        if (draft.state !== "prepared" ||
                            draft.preparedChangeSetId !== candidate.changeSet.changeSetId) {
                            throw new Error("Prepared DSL draft no longer matches its change-set.");
                        }
                        await validateCandidateForCommit(candidate);
                        await writeJson(dslDraftCommitJournalPath(candidate.dslDraftId), DslDraftCommitJournalSchema.parse({
                            schemaVersion: "pragma.dsl-draft-commit/v1",
                            draftId: candidate.dslDraftId,
                            changeSetId: candidate.changeSet.changeSetId,
                            operationId: input.operationId,
                            state: "initiated",
                        }));
                        const committed = await replayDslDraftCommit(candidate.dslDraftId, "publish");
                        const result = committed?.result;
                        if (result === undefined)
                            throw new Error("DSL draft commit recovery produced no result.");
                        await writeJson(path, result);
                        return result;
                    });
                });
            }
        };
    }
    function expertCatalogItems(catalog, category) {
        switch (category) {
            case "runtime-models":
                return [...catalog.runtimeModels];
            case "capabilities":
                return [...catalog.capabilities];
            case "avatars":
                return [...catalog.avatars];
            case "builtin-experts":
                return [...catalog.builtinExperts];
        }
    }
    function expertOptionSortKey(item) {
        if ("runtimeProfileRef" in item)
            return `${item.runtimeName}/${item.providerName}/${item.modelName}`;
        if ("avatarId" in item)
            return `${item.name}/${item.avatarId}`;
        if ("ref" in item)
            return `${item.name}/${item.ref}`;
        return JSON.stringify(item);
    }
    function expertDependencyRefs(resource) {
        return [
            ...(resource.spec.runtime === undefined ? [] : [resource.spec.runtime.ref]),
            ...resource.spec.capabilities.map((capability) => capability.ref),
        ];
    }
    const DSL_DRAFT_REVIEW_MAX_BYTES = 8 * 1_024;
    const DSL_DRAFT_REVIEW_MAX_FIELD_CHANGES = 30;
    const DSL_DRAFT_REVIEW_MAX_FIELD_CHANGES_PER_RESOURCE = 8;
    const DSL_DRAFT_REVIEW_MAX_OMITTED_FIELDS = 30;
    const DSL_DRAFT_REVIEW_MAX_DIAGNOSTICS = 30;
    const DSL_DRAFT_REVIEW_MAX_HOST_DEPENDENCIES = 50;
    const DSL_DRAFT_REVIEW_VALUE_PREVIEW_CHARS = 80;
    function analyzeDslDraftReview(input) {
        const baseByRef = new Map(input.baseResources.map((resource) => [canonicalPragmaResourceRef(resource), resource]));
        const effectiveByRef = new Map(input.effectiveResources.map((resource) => [canonicalPragmaResourceRef(resource), resource]));
        const authoredByRef = new Map(input.authoredResources.map((resource) => [canonicalPragmaResourceRef(resource), resource]));
        const rawByRef = new Map(input.draft.resources.flatMap((target, index) => {
            const raw = input.rawResources[index];
            return raw === undefined ? [] : [[target.ref, raw]];
        }));
        const fieldChanges = [];
        const omittedFields = [];
        for (const target of input.draft.resources) {
            if (target.mode === "create")
                continue;
            const base = baseByRef.get(target.ref);
            const authored = authoredByRef.get(target.ref);
            const effective = effectiveByRef.get(target.ref);
            if (base === undefined || authored === undefined || effective === undefined)
                continue;
            collectDslFieldChanges(target.ref, base, effective, [], fieldChanges);
            const unknownPaths = new Set(inspectPragmaUnknownFields(base, "resource").map((issue) => dslReviewPathKey(issue.path)));
            collectDslOmittedFields(target.ref, base, rawByRef.get(target.ref), effective, [], unknownPaths, omittedFields);
        }
        fieldChanges.sort(compareDslReviewFieldChanges);
        omittedFields.sort((left, right) => dslOmittedFieldPriority(left.effect) - dslOmittedFieldPriority(right.effect) ||
            left.ref.localeCompare(right.ref) ||
            dslReviewPathKey(left.path).localeCompare(dslReviewPathKey(right.path)));
        const hostDependencies = input.dependencies
            .filter((resource) => resource.kind === "Capability" || resource.kind === "RuntimeProfile")
            .map((resource) => ({
            ref: canonicalPragmaResourceRef(resource),
            kind: resource.kind,
            action: "create",
        }))
            .toSorted((left, right) => left.ref.localeCompare(right.ref));
        const diagnostics = input.diagnostics
            .map(compactDslReviewDiagnostic)
            .toSorted((left, right) => dslDiagnosticPriority(left) - dslDiagnosticPriority(right) ||
            left.code.localeCompare(right.code) ||
            dslReviewPathKey(left.path).localeCompare(dslReviewPathKey(right.path)));
        const changedRefs = new Set([
            ...input.draft.resources
                .filter((target) => target.mode === "create")
                .map((target) => target.ref),
            ...fieldChanges.map((change) => change.ref),
        ]);
        const summary = {
            resourceCount: input.draft.resources.length,
            changedResourceCount: changedRefs.size,
            fieldsAdded: fieldChanges.filter((change) => change.change === "added").length,
            fieldsChanged: fieldChanges.filter((change) => change.change === "changed").length,
            fieldsRemoved: fieldChanges.filter((change) => change.change === "removed").length,
            omittedFieldCount: omittedFields.length,
            diagnosticCount: diagnostics.length,
            errorCount: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
            warningCount: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
            hostDependencyCount: hostDependencies.length,
        };
        return {
            effectivePreviewAvailable: input.effectivePreviewAvailable,
            summary,
            diagnostics,
            fieldChanges,
            omittedFields,
            hostDependencies,
        };
    }
    function createDslDraftReview(input) {
        const { diagnostics, fieldChanges, hostDependencies, omittedFields, summary } = input;
        const selectedDiagnostics = [];
        const selectedFieldChanges = [];
        const selectedOmittedFields = [];
        const selectedHostDependencies = [];
        const build = () => PragmaAgentDslDraftReviewSchema.parse({
            unknownFieldPolicy: "preserve-additive",
            effectivePreviewAvailable: input.effectivePreviewAvailable,
            summary,
            diagnostics: selectedDiagnostics,
            fieldChanges: selectedFieldChanges,
            omittedFields: selectedOmittedFields,
            hostDependencies: selectedHostDependencies,
            truncation: {
                diagnostics: dslReviewTruncation(diagnostics.length, selectedDiagnostics.length),
                fieldChanges: dslReviewTruncation(fieldChanges.length, selectedFieldChanges.length),
                omittedFields: dslReviewTruncation(omittedFields.length, selectedOmittedFields.length),
                hostDependencies: dslReviewTruncation(hostDependencies.length, selectedHostDependencies.length),
            },
        });
        const tryAdd = (items, item, maximum) => {
            if (items.length >= maximum)
                return;
            items.push(item);
            if (Buffer.byteLength(JSON.stringify(build()), "utf8") > DSL_DRAFT_REVIEW_MAX_BYTES) {
                items.pop();
            }
        };
        for (const diagnostic of diagnostics.filter((item) => item.severity === "error")) {
            tryAdd(selectedDiagnostics, diagnostic, DSL_DRAFT_REVIEW_MAX_DIAGNOSTICS);
        }
        for (const omitted of omittedFields) {
            tryAdd(selectedOmittedFields, omitted, DSL_DRAFT_REVIEW_MAX_OMITTED_FIELDS);
        }
        const fieldChangesPerResource = new Map();
        const tryAddFieldChange = (change) => {
            const count = fieldChangesPerResource.get(change.ref) ?? 0;
            if (count >= DSL_DRAFT_REVIEW_MAX_FIELD_CHANGES_PER_RESOURCE)
                return;
            const before = selectedFieldChanges.length;
            tryAdd(selectedFieldChanges, change, DSL_DRAFT_REVIEW_MAX_FIELD_CHANGES);
            if (selectedFieldChanges.length > before) {
                fieldChangesPerResource.set(change.ref, count + 1);
            }
        };
        for (const change of fieldChanges.filter((item) => item.change === "removed")) {
            tryAddFieldChange(change);
        }
        for (const dependency of hostDependencies) {
            tryAdd(selectedHostDependencies, dependency, DSL_DRAFT_REVIEW_MAX_HOST_DEPENDENCIES);
        }
        for (const change of fieldChanges.filter((item) => item.change !== "removed")) {
            tryAddFieldChange(change);
        }
        for (const diagnostic of diagnostics.filter((item) => item.severity === "warning")) {
            tryAdd(selectedDiagnostics, diagnostic, DSL_DRAFT_REVIEW_MAX_DIAGNOSTICS);
        }
        return build();
    }
    function dslDraftReviewSectionItems(analysis, section) {
        switch (section) {
            case "diagnostics":
                return analysis.diagnostics;
            case "fieldChanges":
                return analysis.fieldChanges;
            case "omittedFields":
                return analysis.omittedFields;
            case "hostDependencies":
                return analysis.hostDependencies;
        }
    }
    function dslDraftReviewItemRef(item) {
        if ("ref" in item)
            return item.ref;
        return "resourceRef" in item ? item.resourceRef : undefined;
    }
    function paginateDslDraftReviewItems(input) {
        for (let limit = Math.min(input.limit, 30); limit >= 1; limit -= 1) {
            const page = paginateManagementItems({
                items: input.items,
                scope: `read_dsl_draft_review:${input.draftId}:${input.section}`,
                fingerprintValue: {
                    workingTreeHash: input.workingTreeHash,
                    effectivePreviewAvailable: input.effectivePreviewAvailable,
                    items: input.items,
                },
                filters: { ref: input.ref ?? null },
                cursor: input.cursor,
                limit,
            });
            const candidate = PragmaAgentDslDraftReviewPageSchema.parse({
                draftId: input.draftId,
                workingTreeHash: input.workingTreeHash,
                effectivePreviewAvailable: input.effectivePreviewAvailable,
                section: input.section,
                ...(input.ref === undefined ? {} : { ref: input.ref }),
                total: input.items.length,
                items: page.items,
                ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
            });
            if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= DSL_DRAFT_REVIEW_MAX_BYTES) {
                return candidate;
            }
        }
        throw new Error("A DSL draft review detail exceeds the bounded response budget.");
    }
    function collectDslFieldChanges(ref, before, after, path, output, beforeExists = true, afterExists = true) {
        if (beforeExists && afterExists && isDeepStrictEqual(before, after))
            return;
        if (beforeExists && afterExists && isDslReviewRecord(before) && isDslReviewRecord(after)) {
            const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
            for (const key of keys) {
                collectDslFieldChanges(ref, before[key], after[key], [...path, key], output, Object.hasOwn(before, key), Object.hasOwn(after, key));
            }
            return;
        }
        output.push({
            ref,
            path: compactDslReviewPath(path),
            change: !beforeExists ? "added" : !afterExists ? "removed" : "changed",
            ...(beforeExists ? { before: summarizeDslReviewValue(before) } : {}),
            ...(afterExists ? { after: summarizeDslReviewValue(after) } : {}),
        });
    }
    function collectDslOmittedFields(ref, base, raw, effective, path, unknownPaths, output) {
        if (Array.isArray(base) && Array.isArray(raw)) {
            const availableRawIndexes = new Set(raw.keys());
            const availableEffectiveIndexes = new Set(Array.isArray(effective) ? effective.keys() : []);
            for (const [index, entry] of base.entries()) {
                const rawIndex = findDslReviewArrayEntry(raw, entry, availableRawIndexes, index);
                if (rawIndex === undefined)
                    continue;
                availableRawIndexes.delete(rawIndex);
                const effectiveIndex = Array.isArray(effective)
                    ? findDslReviewArrayEntry(effective, entry, availableEffectiveIndexes, index)
                    : undefined;
                if (effectiveIndex !== undefined)
                    availableEffectiveIndexes.delete(effectiveIndex);
                collectDslOmittedFields(ref, entry, raw[rawIndex], effectiveIndex === undefined || !Array.isArray(effective)
                    ? undefined
                    : effective[effectiveIndex], [...path, index], unknownPaths, output);
            }
            return;
        }
        if (!isDslReviewRecord(base))
            return;
        for (const key of Object.keys(base).toSorted()) {
            const nextPath = [...path, key];
            if (!isDslReviewRecord(raw) || !Object.hasOwn(raw, key)) {
                output.push({
                    ref,
                    path: compactDslReviewPath(nextPath),
                    effect: unknownPaths.has(dslReviewPathKey(nextPath))
                        ? "preserved_unknown"
                        : isDslReviewRecord(effective) && Object.hasOwn(effective, key)
                            ? "defaulted"
                            : "removed",
                });
                continue;
            }
            collectDslOmittedFields(ref, base[key], raw[key], isDslReviewRecord(effective) ? effective[key] : undefined, nextPath, unknownPaths, output);
        }
    }
    function findDslReviewArrayEntry(entries, original, availableIndexes, fallbackIndex) {
        if (isDslReviewRecord(original)) {
            for (const key of ["id", "ref", "name", "key"]) {
                const identity = original[key];
                if (typeof identity !== "string" && typeof identity !== "number")
                    continue;
                const match = [...availableIndexes].find((index) => isDslReviewRecord(entries[index]) && entries[index][key] === identity);
                if (match !== undefined)
                    return match;
            }
        }
        return availableIndexes.has(fallbackIndex) ? fallbackIndex : undefined;
    }
    function summarizeDslReviewValue(value) {
        if (value === null)
            return { type: "null", preview: "null" };
        if (typeof value === "string") {
            const characters = [...value];
            return {
                type: "string",
                preview: characters.length <= DSL_DRAFT_REVIEW_VALUE_PREVIEW_CHARS
                    ? value
                    : `${characters.slice(0, 40).join("")}…${characters.slice(-39).join("")}`,
                size: characters.length,
            };
        }
        if (typeof value === "number")
            return { type: "number", preview: String(value) };
        if (typeof value === "boolean")
            return { type: "boolean", preview: String(value) };
        if (Array.isArray(value)) {
            const identities = value.slice(0, 3).map(dslReviewValueIdentity);
            return {
                type: "array",
                preview: truncateDslReviewPreview(`[${identities.join(", ")}${value.length > 3 ? ", …" : ""}]`),
                size: value.length,
            };
        }
        if (isDslReviewRecord(value)) {
            const keys = Object.keys(value).toSorted();
            return {
                type: "object",
                preview: truncateDslReviewPreview(`{${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ", …" : ""}}`),
                size: keys.length,
            };
        }
        return { type: "string", preview: truncateDslReviewPreview(String(value)) };
    }
    function dslReviewValueIdentity(value) {
        if (isDslReviewRecord(value)) {
            for (const key of ["ref", "id", "name", "key"]) {
                if (typeof value[key] === "string" || typeof value[key] === "number") {
                    return `${key}:${String(value[key])}`;
                }
            }
            return `{${Object.keys(value).slice(0, 2).join(",")}}`;
        }
        return String(value);
    }
    function truncateDslReviewPreview(value) {
        return truncateDslReviewText(value, DSL_DRAFT_REVIEW_VALUE_PREVIEW_CHARS);
    }
    function truncateDslReviewText(value, maximum) {
        const characters = [...value];
        return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join("")}…`;
    }
    function compactDslReviewPath(path) {
        const segments = path.length <= 20 ? [...path] : [...path.slice(0, 10), "…", ...path.slice(-9)];
        return segments.map((segment) => typeof segment === "string" ? truncateDslReviewText(segment, 80) : segment);
    }
    function isDslReviewRecord(value) {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function compareDslReviewFieldChanges(left, right) {
        return (dslFieldChangePriority(left) - dslFieldChangePriority(right) ||
            left.ref.localeCompare(right.ref) ||
            dslReviewPathKey(left.path).localeCompare(dslReviewPathKey(right.path)));
    }
    function dslFieldChangePriority(change) {
        if (change.change === "removed")
            return 0;
        const first = change.path[0];
        const second = change.path[1];
        if (first === "apiVersion" || first === "kind" || first === "metadata")
            return 1;
        if (first === "spec" &&
            (second === "runtime" || second === "capabilities" || second === "contextStores")) {
            return 1;
        }
        return 2;
    }
    function dslOmittedFieldPriority(effect) {
        return effect === "removed" ? 0 : effect === "defaulted" ? 1 : 2;
    }
    function dslDiagnosticPriority(diagnostic) {
        return diagnostic.severity === "error" ? 0 : 1;
    }
    function compactDslReviewDiagnostic(diagnostic) {
        return {
            severity: diagnostic.severity,
            code: diagnostic.code,
            message: truncateDslReviewText(diagnostic.message, 500),
            ...(diagnostic.resourceRef === undefined ? {} : { resourceRef: diagnostic.resourceRef }),
            ...(diagnostic.source === undefined || isAbsolute(diagnostic.source)
                ? {}
                : { source: truncateDslReviewText(diagnostic.source, 200) }),
            path: compactDslReviewPath(diagnostic.path),
        };
    }
    function dslReviewPathKey(path) {
        return JSON.stringify(path);
    }
    function dslReviewTruncation(total, returned) {
        return { total, returned, omitted: total - returned };
    }
    function assertExpertSelectionsAvailable(authored, current, dependencies, catalog) {
        const byRef = new Map([...current, ...dependencies].map((resource) => [
            canonicalPragmaResourceRef(resource),
            resource,
        ]));
        for (const expert of authored.filter((resource) => resource.kind === "Expert")) {
            if (expert.spec.yunbaoRole?.examplePrompts !== undefined) {
                z.array(z.string().min(1).regex(/\S/u).refine(value => [...value].length <= 500,
                    "示例问题不能超过 500 字")).max(3).parse(expert.spec.yunbaoRole.examplePrompts);
            }
            if (expert.spec.runtime === undefined) {
                throw new Error(`Expert ${expert.metadata.id} must select a Runtime model.`);
            }
            const runtime = byRef.get(expert.spec.runtime.ref);
            if (runtime?.kind !== "RuntimeProfile" || !catalog.readyRuntimeRefs.has(expert.spec.runtime.ref)) {
                throw new Error(`Expert Runtime profile is unavailable: ${expert.spec.runtime.ref}.`);
            }
            const config = runtime.spec.config;
            if (typeof config.runtimeId !== "string" ||
                typeof config.providerId !== "string" ||
                typeof config.model !== "string" ||
                !catalog.availableModels.has(runtimeModelIdentity(config.runtimeId, config.providerId, config.model))) {
                throw new Error(`Expert Runtime model is unavailable: ${expert.spec.runtime.ref}.`);
            }
            for (const reference of expert.spec.capabilities) {
                const capability = byRef.get(reference.ref);
                if (capability?.kind !== "Capability")
                    continue;
                if (!catalog.readyCapabilityRefs.has(reference.ref)) {
                    throw new Error(`Expert capability is unavailable: ${reference.ref}.`);
                }
                if ((reference.kind === "tools") !== catalog.capabilityTools.has(reference.ref)) {
                    throw new Error(`Expert capability kind does not match its actual Host binding: ${reference.ref}.`);
                }
                if (reference.kind === "tools" && (reference.tools ?? []).some(name => !catalog.capabilityTools.get(reference.ref)?.has(name))) {
                    throw new Error(`Expert tool selection is unavailable: ${reference.ref}.`);
                }
            }
        }
    }
    function runtimeModelIdentity(runtimeId, providerId, modelId) {
        return JSON.stringify([runtimeId, providerId, modelId]);
    }
    function parsePragmaAgentResource(source) {
        const resource = PragmaForwardCompatibleResourceSchema.parse(parsePragmaYaml(source));
        if (resource.kind !== "Expert" &&
            resource.kind !== "ExpertTeam" &&
            resource.kind !== "Flow" &&
            resource.kind !== "Automation" &&
            resource.kind !== "Evaluation") {
            throw new Error("default Agent can only create or update Expert, ExpertTeam, Flow, Evaluation, and Automation resources.");
        }
        return resource;
    }
    function parsePragmaAgentSources(sources, sourceIndexOffset = 0) {
        const resources = [];
        const diagnostics = [];
        sources.forEach((source, index) => {
            try {
                resources.push(parsePragmaAgentResource(source));
            }
            catch (error) {
                diagnostics.push(...diagnosticsFromError(error, `source:${sourceIndexOffset + index}`));
            }
        });
        return { resources, diagnostics };
    }
    function invalidPrepare(code, message) {
        return PragmaAgentPrepareResultSchema.parse({
            status: "invalid",
            diagnostics: [{ severity: "error", code, message, path: [] }],
        });
    }
    function sha256(value) {
        return createHash("sha256").update(value).digest("hex");
    }
    function dslDraftWorktreePath(draft) {
        return join(draft.workspacePath, ".pragma", "dsl-drafts", draft.draftId, "worktree");
    }
    function dslDraftRelativePath(kind, id) {
        return `${kind === "Expert" ? "experts" : "teams"}/${id}.pragma.yaml`;
    }
    async function resolveDslDraftWorkspace(requested) {
        if (!isAbsolute(requested))
            throw new Error("DSL draft workspace must be absolute.");
        return await realpath(requested).catch(() => {
            throw new Error("DSL draft workspace is unavailable.");
        });
    }
    async function prepareDslDraftWorkspace(workspacePath, draftId) {
        let current = workspacePath;
        for (const component of [".pragma", "dsl-drafts", draftId]) {
            current = join(current, component);
            try {
                if ((await lstat(current)).isSymbolicLink())
                    throw new Error("DSL draft path escapes workspace.");
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    throw error;
            }
        }
        const worktree = join(current, "worktree");
        await mkdir(worktree, { recursive: true, mode: 0o700 });
        const canonical = await realpath(worktree);
        if (!isWithinPath(workspacePath, canonical))
            throw new Error("DSL draft path escapes workspace.");
        // Yunbao workspace policy owns ignore rules; authoring does not alter user Git configuration.
    }
    async function scanDslDraftWorktree(draft) {
        const worktree = dslDraftWorktreePath(draft);
        return await scanDslDraftWorkspaceTree(draft, worktree, "worktree");
    }
    async function scanDslDraftFrozenWorktree(draft, frozenWorktree) {
        return await scanDslDraftWorkspaceTree(draft, frozenWorktree, "frozen worktree");
    }
    async function scanDslDraftWorkspaceTree(draft, root, label) {
        const status = await lstat(root);
        if (!status.isDirectory() || status.isSymbolicLink()) {
            throw new Error(`DSL draft ${label} must be a real directory.`);
        }
        const canonical = await realpath(root);
        if (!isWithinPath(draft.workspacePath, canonical)) {
            throw new Error(`DSL draft ${label} escapes its Mission workspace.`);
        }
        return await scanDslDraftFiles(root, draft.resources);
    }
    async function detachDslDraftWorktree(draft) {
        const worktree = dslDraftWorktreePath(draft);
        const frozenWorktree = join(dirname(worktree), "frozen-worktree");
        try {
            await lstat(frozenWorktree);
            try {
                await lstat(worktree);
                throw new Error("DSL draft has both editable and frozen worktrees.");
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    throw error;
            }
            await scanDslDraftFrozenWorktree(draft, frozenWorktree);
            return frozenWorktree;
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
        await scanDslDraftWorktree(draft);
        await rename(worktree, frozenWorktree);
        try {
            await scanDslDraftFrozenWorktree(draft, frozenWorktree);
            return frozenWorktree;
        }
        catch (error) {
            await restoreDslDraftWorktree(draft, frozenWorktree);
            throw error;
        }
    }
    async function restoreDslDraftWorktree(draft, frozenWorktree) {
        try {
            await rename(frozenWorktree, dslDraftWorktreePath(draft));
        }
        catch (error) {
            throw new Error("DSL draft worktree could not be restored after an unsuccessful prepare.", {
                cause: error,
            });
        }
    }
    async function restoreDslDraftWorktreeFromSubmission(draft, source) {
        const worktree = dslDraftWorktreePath(draft);
        const temporary = `${worktree}.${randomUUID()}.tmp`;
        await rm(temporary, { recursive: true, force: true });
        try {
            await cp(source, temporary, { recursive: true, errorOnExist: true });
            await scanDslDraftWorkspaceTree(draft, temporary, "restored worktree");
            await rename(temporary, worktree);
        }
        finally {
            await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    async function recoverInterruptedDslDraftPrepare(draft, submissionsRoot) {
        try {
            await scanDslDraftWorktree(draft);
            return;
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
        const frozen = join(dirname(dslDraftWorktreePath(draft)), "frozen-worktree");
        try {
            await scanDslDraftFrozenWorktree(draft, frozen);
            await restoreDslDraftWorktree(draft, frozen);
            return;
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
        let submissions = [];
        try {
            submissions = (await readdir(submissionsRoot, { withFileTypes: true }))
                .filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/u.test(entry.name))
                .map((entry) => entry.name);
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
        if (submissions.length !== 1) {
            throw new Error("Interrupted DSL draft prepare has no unambiguous recovery snapshot.");
        }
        const source = join(submissionsRoot, submissions[0]);
        const snapshot = await scanDslDraftFiles(source, draft.resources);
        if (snapshot.hash !== submissions[0]) {
            throw new Error("Interrupted DSL draft prepare snapshot identity mismatch.");
        }
        await restoreDslDraftWorktreeFromSubmission(draft, source);
        await rm(source, { recursive: true, force: true });
    }
    async function scanDslDraftFiles(root, resources) {
        const rootStatus = await lstat(root);
        if (!rootStatus.isDirectory() || rootStatus.isSymbolicLink()) {
            throw new Error("DSL draft snapshot root must be a real directory.");
        }
        const canonicalRoot = await realpath(root);
        const expected = new Set(resources.map((resource) => resource.relativePath));
        const allowedDirectories = new Set(resources.map((resource) => resource.relativePath.split("/")[0]));
        const actual = new Set();
        for (const entry of await readdir(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || !allowedDirectories.has(entry.name)) {
                throw new Error(`Unexpected DSL draft entry: ${entry.name}`);
            }
            const directory = join(root, entry.name);
            for (const child of await readdir(directory, { withFileTypes: true })) {
                const relativePath = `${entry.name}/${child.name}`;
                if (!child.isFile() || child.isSymbolicLink() || !expected.has(relativePath)) {
                    throw new Error(`Unexpected DSL draft entry: ${relativePath}`);
                }
                const canonicalFile = await realpath(join(directory, child.name));
                if (!isWithinPath(canonicalRoot, canonicalFile)) {
                    throw new Error(`DSL draft file escapes workspace: ${relativePath}`);
                }
                actual.add(relativePath);
            }
        }
        if (actual.size !== expected.size || [...expected].some((path) => !actual.has(path))) {
            throw new Error("DSL draft files were deleted or renamed.");
        }
        const files = new Map();
        for (const path of [...expected].toSorted()) {
            const source = await readFile(join(root, path), "utf8");
            if (Buffer.byteLength(source, "utf8") > 2_000_000) {
                throw new Error(`DSL draft file exceeds 2000000 bytes: ${path}`);
            }
            files.set(path, { source, sha256: sha256(source) });
        }
        const hash = sha256([...files]
            .map(([path, file]) => `${path}\0${file.sha256}\0${Buffer.byteLength(file.source, "utf8")}`)
            .join("\n"));
        return { hash, files };
    }
    async function scanDslDraftSubmission(draft, submissionsRoot) {
        if (draft.submissionHash === undefined) {
            throw new Error("DSL draft has no immutable submission.");
        }
        const snapshot = await scanDslDraftFiles(join(submissionsRoot, draft.submissionHash), draft.resources);
        if (snapshot.hash !== draft.submissionHash) {
            throw new Error("DSL draft submission content hash does not match its identity.");
        }
        return snapshot;
    }
    async function removeDslDraftSubmission(draft, submissionsRoot, hash) {
        if (draft.submissionHash === hash)
            return;
        await rm(join(submissionsRoot, hash), { recursive: true, force: true });
    }
    async function materializeDslDraftReference(input) {
        const destination = join(input.draft.workspacePath, ".pragma", "dsl-drafts", input.draft.draftId, "reference");
        try {
            await cp(input.source, destination, { recursive: true, errorOnExist: true });
        }
        catch (error) {
            const code = error.code;
            if (code !== "EEXIST" && code !== "ENOTEMPTY")
                throw error;
            const [source, existing] = await Promise.all([
                scanDslDraftFiles(input.source, input.draft.resources),
                scanDslDraftFiles(destination, input.draft.resources),
            ]);
            if (source.hash !== existing.hash) {
                throw new Error("Existing DSL draft reference does not match its source snapshot.", {
                    cause: error,
                });
            }
        }
        await makeTreeReadonly(destination);
        return destination;
    }
    async function makeTreeReadonly(root) {
        for (const entry of await readdir(root, { withFileTypes: true })) {
            const path = join(root, entry.name);
            if (entry.isDirectory() && !entry.isSymbolicLink()) {
                await makeTreeReadonly(path);
                await chmod(path, 0o500);
                continue;
            }
            if (!entry.isFile() || entry.isSymbolicLink()) {
                throw new Error("DSL draft reference contains an unsupported filesystem entry.");
            }
            await chmod(path, 0o400);
        }
        await chmod(root, 0o500);
    }
    async function makeTreeWritableForCleanup(root) {
        try {
            await chmod(root, 0o700);
            for (const entry of await readdir(root, { withFileTypes: true })) {
                const path = join(root, entry.name);
                if (entry.isDirectory() && !entry.isSymbolicLink()) {
                    await makeTreeWritableForCleanup(path);
                }
                else if (entry.isFile() && !entry.isSymbolicLink()) {
                    await chmod(path, 0o600);
                }
            }
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
    async function createStableDslDraftSubmission(draft, frozenWorktree, submissionsRoot) {
        const first = await scanDslDraftFrozenWorktree(draft, frozenWorktree);
        const second = await scanDslDraftFrozenWorktree(draft, frozenWorktree);
        if (first.hash !== second.hash)
            throw new Error("DSL draft changed while it was being prepared.");
        const destination = join(submissionsRoot, first.hash);
        try {
            const existing = await scanDslDraftFiles(destination, draft.resources);
            if (existing.hash !== first.hash) {
                throw new Error("DSL draft submission content hash does not match its directory identity.");
            }
            return existing;
        }
        catch (error) {
            if (error.code !== "ENOENT") {
                const message = error instanceof Error ? error.message : String(error);
                if (!message.includes("ENOENT"))
                    throw error;
            }
        }
        const temporary = `${destination}.${randomUUID()}.tmp`;
        try {
            for (const [path, file] of first.files) {
                const output = join(temporary, path);
                await mkdir(dirname(output), { recursive: true, mode: 0o700 });
                await writeFile(output, file.source, { encoding: "utf8", mode: 0o600 });
            }
            const copied = await scanDslDraftFiles(temporary, draft.resources);
            if (copied.hash !== first.hash)
                throw new Error("DSL draft snapshot verification failed.");
            await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
            await rename(temporary, destination);
            return copied;
        }
        catch (error) {
            if (error.code === "EEXIST") {
                const existing = await scanDslDraftFiles(destination, draft.resources);
                if (existing.hash !== first.hash) {
                    throw new Error("DSL draft submission content hash does not match its directory identity.", {
                        cause: error,
                    });
                }
                return existing;
            }
            throw error;
        }
        finally {
            await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    function newDslDraftSkeleton(input) {
        const metadata = [
            `apiVersion: ${PRAGMA_DSL_WRITE_API_VERSION}`,
            `kind: ${input.kind}`,
            "metadata:",
            `  id: ${input.id}`,
            `  name: ${JSON.stringify(input.name)}`,
            `  description: ${JSON.stringify(input.description)}`,
            "  tags: []",
        ];
        if (input.kind === "Expert") {
            return [
                ...metadata,
                "spec:",
                '  scope: "" # REQUIRED: describe the Expert boundary.',
                '  instructions: "" # REQUIRED: describe the Expert behavior.',
                "  capabilities: []",
                "  toolApprovals: {}",
                "  contextStores: []",
                "  plugins: []",
                "  tools: []",
                "",
            ].join("\n");
        }
        return [
            ...metadata,
            "spec:",
            "  coordinator:",
            '    ref: "" # REQUIRED: use an exact Expert ref.',
            "  members: [] # REQUIRED: add at least one Expert ref.",
            "  instructions: |-",
            "    # Optional shared collaboration instructions.",
            "  contextStores: []",
            "  delegation:",
            "    permissions:",
            "      interact: {}",
            "    maxConcurrency: 4",
            "    maxDepth: 3",
            "    runtimes: {}",
            "",
        ].join("\n");
    }
    function isWithinPath(root, candidate) {
        const child = relative(resolve(root), resolve(candidate));
        return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
    }
    function diagnosticsFromError(error, source) {
        if (error instanceof DslPreparationError) {
            return [
                {
                    severity: "error",
                    code: error.code,
                    message: error.message,
                    ...(source === undefined ? {} : { source }),
                    path: [],
                },
            ];
        }
        if (error instanceof z.ZodError) {
            return error.issues.map((issue) => ({
                severity: "error",
                code: "schema.invalid",
                message: issue.message,
                ...(source === undefined ? {} : { source }),
                path: issue.path.filter((segment) => typeof segment !== "symbol"),
            }));
        }
        return [
            {
                severity: "error",
                code: "source.parse",
                message: error instanceof Error ? error.message : String(error),
                ...(source === undefined ? {} : { source }),
                path: [],
            },
        ];
    }
    class DslPreparationError extends Error {
        code;
        constructor(code, message) {
            super(message);
            this.code = code;
            this.name = "DslPreparationError";
        }
    }
    async function readCandidate(path) {
        const value = await readJson(path);
        if (value === undefined)
            throw new Error("Prepared DSL change-set not found.");
        return CandidateRecordSchema.parse(value);
    }
    async function readJson(path) {
        try {
            return JSON.parse(await readFile(path, "utf8"));
        }
        catch (error) {
            if (error.code === "ENOENT")
                return undefined;
            throw error;
        }
    }
    async function writeJson(path, value) {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
            await rename(temporary, path);
        }
        finally {
            await rm(temporary, { force: true }).catch(() => undefined);
        }
    }
    return createDesktopPragmaAgentProjectPort({ project, stateRoot, draftsRoot, draftsTrashRoot, systemExperts });
}

/** Read-only projection of the original immutable candidate. getChangeSet checks
 * its retained draft owner without recovery, catalog lookup or Project writes.
 * The same reader serves live requests and cold historical receipts. */
export function createPreparedAuthoringReviewReader({ sdk, stateRoot }) {
    const { getChangeSet } = createWorkmethodAuthoring({ sdk, stateRoot });
    return async ({ changeSetId, missionId }) => {
        const changeSet = await getChangeSet(changeSetId, missionId);
        return {
            changeSetId: changeSet.changeSetId,
            projectRevision: changeSet.projectRevision,
            changes: changeSet.changes.map(change => {
                const resource = sdk.ast.PragmaForwardCompatibleResourceSchema.parse(
                    sdk.interpreter.parsePragmaYaml(change.source));
                // The original bounded semantic review owns previews and its
                // explicit truncation counts. Never repeat unbounded YAML on
                // every source/observation frame.
                return { ref: change.ref, action: change.kind, resourceKind: resource.kind,
                    name: resource.metadata.name, description: resource.metadata.description };
            }),
            review: changeSet.review,
        };
    };
}

/** Reuse the original bounded YAML reader, including its input/output schemas.
 * No Mission mutations or Project writer are supplied to this read-only port. */
export function createPreparedAuthoringDefinitionReader({ sdk, stateRoot }) {
    const { getChangeSet } = createWorkmethodAuthoring({ sdk, stateRoot });
    return async ({ missionId, ...input }) => {
        const tool = sdk.builtInAgents.createPragmaManagementTools(
            { project: { getChangeSet }, missions: {} }, { missionId })
            .find(item => item.name === 'read_prepared_dsl_change');
        const result = await tool.call(input);
        if (result.isError) throw Object.assign(new Error(result.details.message), {
            code: 'PRAGMA_DEFINITION_READ_FAILED',
            status: result.details.code === 'invalid_input' ? 400 : result.details.code === 'not_found' ? 404 : 502,
        });
        return result.details;
    };
}
