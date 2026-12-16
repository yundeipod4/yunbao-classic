/** Adopted from pqpo/pragma 5232703bb8e9802b38b2f0befb71fa53528a7314,
 * apps/desktop/src/main/features/projects/pragma-project-store.ts.
 * The original repository, v4/v5 manifests, CAS, publication lookup and checkout
 * leases are retained. Types are erased; imports use the selected packaged SDK.
 * No Electron, migration of another Desktop Home, Memory or credential store.
 * Adoption fix: publication deduplication stays inside the original commit lock
 * and also applies when a concurrent caller has already rebased to the new head.
 * Copyright The Pragma Authors. See ../LICENSE and ../NOTICE.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
/** Original Project owner for reusable definitions, not a user workspace or Runtime. */
export function createWorkmethodProject({ sdk, pragmaHome, externalResourceRefs = new Set() }) {
    if (!pragmaHome || !isAbsolute(pragmaHome)) throw new Error('A workmethod Project requires an explicit absolute Pragma Home.');
    const paths = new sdk.core.PragmaPaths({
        pragmaHome
    });
    const repository = repositoryFromSdk({
        projectsPath: paths.projectsRoot(),
        objectsPath: paths.contentObjectsRoot(),
        projectViewsPath: paths.projectViewsCacheRoot()
    }, sdk);
    const projectId = 'workmethods';
    const service = new sdk.interpreter.PragmaProjectService({
        repository, externalResourceRefs, loggerProvider: sdk.core.createNoopLoggerProvider()
    });
    return { projectId, repository, service,
        async readResourceClosure(revision, ref, read = closure => closure) {
            // Same native closure used by Desktop bundle preparation. Keep the
            // checkout lease while validating/reading; no compilation or Runtime.
            const location = await repository.getRevision(projectId, revision);
            if (location === undefined) throw Object.assign(new Error(`Pragma project revision not found: ${projectId}@${revision}`), {
                status: 409, code: 'PROJECT_REVISION_MISSING'
            });
            return await repository.withCheckout(location, async checkedOut => {
                const project = await sdk.interpreter.loadPragmaProject(checkedOut.entryFile, {
                    requireLock: true, externalResourceRefs,
                    revisionCompilerVersion: checkedOut.compilerVersion,
                    sourceIdentity: checkedOut.snapshotHash ?? checkedOut.projectFingerprint,
                });
                try {
                    if (!project.listResources().some(resource => sdk.ast.canonicalPragmaResourceRef(resource) === ref)) {
                        throw Object.assign(new Error(`Pragma resource not found in selected revision: ${ref}`), {
                            status: 409, code: 'PROJECT_REFERENCE_MISSING'
                        });
                    }
                    const diagnostics = await project.validateFor(ref);
                    if (diagnostics.some(item => item.severity === 'error')) {
                        throw new sdk.interpreter.PragmaProjectValidationError(diagnostics);
                    }
                    return await read({ projectId, revision, resources: project.listResourceClosure(ref), diagnostics }, checkedOut);
                } finally {
                    await project.dispose();
                }
            });
        },
        // Original Desktop authoring port, backed by the same ProjectService.
        // No second project cache, publication ledger or resource registry.
        authoring: {
            get: () => service.get(projectId),
            getRevision: revision => service.get(projectId, revision),
            apply: changeSet => service.applyChangeSet({ projectId, changeSet }),
            applyTransactional: (changeSet, publicationId) => service.applyChangeSet({
                projectId, changeSet, publicationId: sdk.z.string().uuid().parse(publicationId)
            }),
            async findRevisionByPublicationId(publicationId) {
                const location = await repository.getRevisionByPublicationId(projectId, publicationId);
                return location === undefined ? undefined : await service.get(projectId, location.revision);
            },
            async previewChanges(input) {
                // Adopted Desktop previewChanges: materialize the same merged
                // candidate the commit will use, including additive unknowns.
                const candidate = await service.materializeChangeSet(projectId, input);
                const byRef = new Map(candidate.resources.map(resource => [
                    sdk.ast.canonicalPragmaResourceRef(resource), resource
                ]));
                const upserts = (input.upserts ?? []).map(resource => {
                    const ref = sdk.ast.canonicalPragmaResourceRef(
                        sdk.ast.PragmaForwardCompatibleResourceSchema.parse(resource));
                    const effective = byRef.get(ref);
                    if (effective === undefined) throw new Error(`Materialized Pragma resource not found: ${ref}`);
                    return effective;
                });
                return { upserts, diagnostics: await service.validate({
                    resources: candidate.resources, artifacts: candidate.artifacts
                }) };
            }
        }
    };
}
function repositoryFromSdk(options, sdk) {
    const { ContentAddressedStore, withFileLock } = sdk.core;
    const { PragmaProjectRevisionConflictError, parsePragmaYaml } = sdk.interpreter;
    const { LocalHostProjectManifestSchema: ProjectManifestSchema, LocalHostProjectRevisionManifestSchema: ProjectRevisionManifestSchema } = sdk.host;
    const { z } = sdk;
    const LegacyProjectV4ManifestSchema = z.object({
        schemaVersion: z.literal("pragma.desktop-project/v4"),
        projectId: z.string().min(1),
        headRevision: z.number().int().positive(),
        updatedAt: z.string().datetime()
    }).strict();
    const LegacyProjectRevisionV4ManifestSchema = z.object({
        schemaVersion: z.literal("pragma.project-revision/v4"),
        projectId: z.string().min(1),
        revision: z.number().int().positive(),
        parentRevision: z.number().int().positive().optional(),
        snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
        projectFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        compilerVersion: z.string().min(1),
        createdAt: z.string().datetime()
    }).strict();
    function createDesktopProjectSourceRepository(options) {
        const writeStorageVersion = options.writeStorageVersion ?? 5;
        const projectPath = (projectId)=>join(options.projectsPath, projectId);
        const manifestPath = (projectId)=>join(projectPath(projectId), "project.json");
        const revisionManifestPath = (projectId, revision)=>join(projectPath(projectId), "revisions", `${revision}.json`);
        const commitLockPath = (projectId)=>join(projectPath(projectId), ".commit.lock");
        const objects = new ContentAddressedStore(options.objectsPath);
        const projectViewsPath = options.projectViewsPath;
        const projectViewLeasesPath = join(dirname(projectViewsPath), "project-view-leases");
        const projectViewLocksPath = join(dirname(projectViewsPath), "project-view-locks");
        const readManifest = async (projectId)=>{
            try {
                const raw = JSON.parse(await readFile(manifestPath(projectId), "utf8"));
                const current = ProjectManifestSchema.safeParse(raw);
                if (current.success) return current.data;
                const legacy = LegacyProjectV4ManifestSchema.safeParse(raw);
                if (!legacy.success) {
                    throw new PragmaProjectStoreError("unsupported_format", "This Desktop project uses an unsupported pre-v2 format. Remove it manually or export it before upgrading.");
                }
                return legacy.data;
            } catch (error) {
                if (error.code === "ENOENT") return undefined;
                throw error;
            }
        };
        const readRevisionManifest = async (projectId, revision)=>{
            try {
                const raw = JSON.parse(await readFile(revisionManifestPath(projectId, revision), "utf8"));
                const current = ProjectRevisionManifestSchema.safeParse(raw);
                if (current.success) return current.data;
                const legacy = LegacyProjectRevisionV4ManifestSchema.safeParse(raw);
                if (!legacy.success) {
                    throw new PragmaProjectStoreError("unsupported_format", `Project revision manifest is invalid: ${projectId}@${revision}.`);
                }
                return legacy.data;
            } catch (error) {
                if (error.code === "ENOENT") return undefined;
                throw error;
            }
        };
        const ensureView = async (snapshotHash)=>{
            const target = join(projectViewsPath, snapshotHash);
            const marker = join(target, ".pragma-snapshot");
            return await withFileLock(join(projectViewLocksPath, snapshotHash), async ()=>{
                if (await hasSnapshotMarker(marker, snapshotHash)) return target;
                await rm(target, {
                    recursive: true,
                    force: true
                });
                const temporary = join(projectViewsPath, `.${snapshotHash}.${randomUUID()}.tmp`);
                await rm(temporary, {
                    recursive: true,
                    force: true
                });
                await mkdir(temporary, {
                    recursive: true,
                    mode: 0o700
                });
                try {
                    await objects.materializeTree(snapshotHash, temporary, {
                        touchObjects: true
                    });
                    await writeFile(join(temporary, ".pragma-snapshot"), `${snapshotHash}\n`, {
                        mode: 0o600
                    });
                    await mkdir(projectViewsPath, {
                        recursive: true,
                        mode: 0o700
                    });
                    try {
                        await rename(temporary, target);
                    } catch (error) {
                        const code = errorCode(error);
                        if (code !== "EEXIST" && code !== "ENOTEMPTY" || !await hasSnapshotMarker(marker, snapshotHash)) {
                            throw error;
                        }
                    }
                    return target;
                } finally{
                    await rm(temporary, {
                        recursive: true,
                        force: true
                    });
                }
            }, {
                timeoutMs: 30_000,
                staleMs: 300_000
            });
        };
        const location = async (projectId, revision)=>{
            const manifest = await readRevisionManifest(projectId, revision);
            if (manifest === undefined) return undefined;
            const rootDir = await ensureView(manifest.snapshotHash);
            return {
                projectId,
                revision,
                rootDir,
                entryFile: join(rootDir, "pragma.yaml"),
                snapshotHash: manifest.snapshotHash,
                projectFingerprint: manifest.projectFingerprint,
                compilerVersion: manifest.compilerVersion,
                updatedAt: manifest.createdAt,
                publicationId: manifest.schemaVersion === "pragma.project-revision/v5" ? manifest.publicationId : undefined
            };
        };
        const requireLocation = async (projectId, revision)=>{
            const committed = await location(projectId, revision);
            if (committed === undefined) {
                throw new PragmaProjectStoreError("project_io", `Project revision ${projectId}@${revision} was committed but could not be read back.`);
            }
            return committed;
        };
        const findRevisionByPublicationId = async (projectId, publicationId)=>{
            const manifest = await readManifest(projectId);
            if (manifest === undefined) return undefined;
            for(let revision = manifest.headRevision; revision >= 1; revision -= 1){
                const candidate = await readRevisionManifest(projectId, revision);
                if (candidate?.schemaVersion === "pragma.project-revision/v5" && candidate.publicationId === publicationId) {
                    return await requireLocation(projectId, revision);
                }
            }
            return undefined;
        };
        return {
            async withCheckout (project, operation) {
                const snapshotHash = project.snapshotHash;
                if (snapshotHash === undefined) return await operation(project);
                const viewName = basename(project.rootDir);
                const leaseDirectory = join(projectViewLeasesPath, viewName);
                const viewLock = join(projectViewLocksPath, viewName);
                let lease;
                while(lease === undefined){
                    lease = await withFileLock(viewLock, async ()=>viewName !== snapshotHash || await hasSnapshotMarker(join(project.rootDir, ".pragma-snapshot"), snapshotHash) ? await createProjectViewLease(leaseDirectory) : undefined);
                    if (lease === undefined) await ensureView(snapshotHash);
                }
                try {
                    return await operation(project);
                } finally{
                    await withFileLock(viewLock, async ()=>{
                        await rm(lease, {
                            force: true
                        });
                        await removeEmptyDirectory(leaseDirectory);
                    });
                }
            },
            async getHead (projectId) {
                const manifest = await readManifest(projectId);
                return manifest === undefined ? undefined : await location(projectId, manifest.headRevision);
            },
            async getRevision (projectId, revision) {
                if (!Number.isInteger(revision) || revision < 1) return undefined;
                return await location(projectId, revision);
            },
            async getRevisionByPublicationId (projectId, publicationId) {
                return await findRevisionByPublicationId(projectId, publicationId);
            },
            async readFiles (project) {
                // ProjectService's staging/render path passes artifact contents
                // directly to writeFile. Keep bytes here so later definition
                // edits cannot decode and corrupt already-published attachments.
                const files = await readProjectFiles(project.rootDir);
                return new Map([
                    ...files
                ].filter(([path])=>path !== ".pragma-snapshot"));
            },
            async commit (input) {
                return await withFileLock(commitLockPath(input.projectId), async ()=>{
                    const current = await readManifest(input.projectId);
                    const actualRevision = current?.headRevision ?? 0;
                    if (input.publicationId !== undefined) {
                        const published = await findRevisionByPublicationId(input.projectId, input.publicationId);
                        if (published !== undefined) return published;
                    }
                    if (actualRevision !== input.expectedRevision) {
                        throw new PragmaProjectRevisionConflictError(input.expectedRevision, actualRevision);
                    }
                    const snapshotFiles = new Map();
                    for (const [relativePath, contents] of input.files){
                        assertProjectRelativePath(relativePath);
                        snapshotFiles.set(relativePath, Buffer.from(contents));
                    }
                    const snapshot = await objects.putSnapshot(snapshotFiles);
                    const previous = actualRevision === 0 ? undefined : await readRevisionManifest(input.projectId, actualRevision);
                    if (input.publicationId === undefined && input.forceRevision !== true && previous?.snapshotHash === snapshot.root.hash) {
                        return await requireLocation(input.projectId, actualRevision);
                    }
                    const lockSource = input.files.get("pragma.lock.yaml");
                    if (lockSource === undefined) throw new Error("Project snapshot is missing pragma.lock.yaml.");
                    const lock = z.object({
                        compilerVersion: z.string().min(1),
                        projectFingerprint: z.string().regex(/^[a-f0-9]{64}$/)
                    }).passthrough().parse(parsePragmaYaml(lockSource));
                    const revision = actualRevision + 1;
                    const createdAt = new Date().toISOString();
                    const revisionManifest = ProjectRevisionManifestSchema.parse({
                        schemaVersion: "pragma.project-revision/v5",
                        projectId: input.projectId,
                        revision,
                        ...actualRevision === 0 ? {} : {
                            parentRevision: actualRevision
                        },
                        snapshotHash: snapshot.root.hash,
                        projectFingerprint: lock.projectFingerprint,
                        compilerVersion: lock.compilerVersion,
                        createdAt,
                        ...input.publicationId === undefined ? {} : {
                            publicationId: input.publicationId
                        }
                    });
                    const storedRevisionManifest = writeStorageVersion === 4 ? LegacyProjectRevisionV4ManifestSchema.parse({
                        ...revisionManifest,
                        schemaVersion: "pragma.project-revision/v4"
                    }) : revisionManifest;
                    await writeAtomically(revisionManifestPath(input.projectId, revision), `${JSON.stringify(storedRevisionManifest, undefined, 2)}\n`);
                    await writeAtomically(manifestPath(input.projectId), `${JSON.stringify(writeStorageVersion === 4 ? LegacyProjectV4ManifestSchema.parse({
                        schemaVersion: "pragma.desktop-project/v4",
                        projectId: input.projectId,
                        headRevision: revision,
                        updatedAt: createdAt
                    }) : ProjectManifestSchema.parse({
                        schemaVersion: "pragma.desktop-project/v5",
                        projectId: input.projectId,
                        headRevision: revision,
                        updatedAt: createdAt
                    }), undefined, 2)}\n`);
                    return await requireLocation(input.projectId, revision);
                }, {
                    timeoutMs: 30_000,
                    staleMs: 300_000
                });
            }
        };
    }
    return createDesktopProjectSourceRepository(options);
}
export class PragmaProjectStoreError extends Error {
    code;
    diagnostics;
    conflict;
    referencedBy;
    constructor(code, message, diagnostics = [], conflict = undefined, referencedBy = []){
        super(message), this.code = code, this.diagnostics = diagnostics, this.conflict = conflict, this.referencedBy = referencedBy;
        this.name = "PragmaProjectStoreError";
    }
}
async function hasSnapshotMarker(marker, snapshotHash) {
    try {
        return (await readFile(marker, "utf8")).trim() === snapshotHash;
    } catch (error) {
        if (errorCode(error) === "ENOENT") return false;
        throw error;
    }
}
function assertProjectRelativePath(path) {
    const root = resolve("/pragma-desktop-project");
    const target = resolve(root, path);
    const child = relative(root, target);
    if (path.trim() === "" || isAbsolute(path) || child.startsWith("..") || isAbsolute(child)) {
        throw new PragmaProjectStoreError("project_invalid", `Project file path escapes its root: ${path}`);
    }
    if (path === ".pragma-snapshot" || path === ".pragma-compiler-view") {
        throw new PragmaProjectStoreError("project_invalid", `Project file path is reserved for checkout metadata: ${path}`);
    }
}
async function readProjectFiles(root, base = root) {
    const files = new Map();
    for (const entry of (await readdir(root, {
        withFileTypes: true
    }))){
        const path = join(root, entry.name);
        if (entry.isDirectory()) {
            for (const [child, contents] of (await readProjectFiles(path, base)))files.set(child, contents);
        } else if (entry.isFile()) {
            files.set(relative(base, path).split(sep).join("/"), await readFile(path));
        }
    }
    return files;
}
async function createProjectViewLease(directory) {
    while(true){
        try {
            await mkdir(directory, {
                recursive: true,
                mode: 0o700
            });
        } catch (error) {
            if (errorCode(error) === "ENOENT") continue;
            throw error;
        }
        const lease = join(directory, `${randomUUID()}.lease`);
        try {
            await writeFile(lease, `${JSON.stringify({
                pid: process.pid,
                createdAt: new Date().toISOString()
            })}\n`, {
                mode: 0o600
            });
            return lease;
        } catch (error) {
            const code = errorCode(error);
            if (code !== "ENOENT" && code !== "EINVAL") throw error;
        }
    }
}
async function removeEmptyDirectory(path) {
    try {
        await rmdir(path);
    } catch (error) {
        const code = errorCode(error);
        if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    }
}
function errorCode(error) {
    return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
async function writeAtomically(path, contents) {
    await mkdir(dirname(path), {
        recursive: true,
        mode: 0o700
    });
    const temporaryPath = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, contents, {
        mode: 0o600
    });
    await rename(temporaryPath, path);
}
