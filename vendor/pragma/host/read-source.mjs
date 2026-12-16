/** One explicit Session history/Execution/operation read, not a Host daemon or command runner.
 * All archive parsing, transaction recovery and messages remain original SDK.
 * No owner lease, model/session, Memory/secret composition or default discovery.
 */
import { access, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPragmaSdk } from './sdk.mjs';
import { createMissionSessionPorts } from './mission-sessions.mjs';
import { createPreparedAuthoringReviewReader, createPreparedAuthoringDefinitionReader } from './project-authoring.mjs';
import { readPragmaTaskSource, readPragmaContinuation, readPragmaHumanResponse, readPragmaPreparedDefinition, readPragmaSkillSource } from './pragma-mission-source.mjs';
import { readTaskSkillFile } from './skill-revisions.mjs';

let host;
try {
  const { record, pragmaHome, scope, executionId, operationRequestId, waitForOperation, beforeCursor, pageLimit, continuation, humanResponse, preparedDefinition, skillSource } = JSON.parse(await readText(process.stdin));
  if (!isAbsolute(pragmaHome)) throw { code: 'PRAGMA_SOURCE_INVALID_REF', status: 409,
    message: 'The native archive root must be absolute.' };
  const bundle = dirname(dirname(fileURLToPath(import.meta.url)));
  const sdk = await loadPragmaSdk({ bundle });
  host = sdk.host;
  const requireSdk = createRequire(join(bundle, 'sdk/package.json'));
  const requireHost = createRequire(requireSdk.resolve('@pragma/local-host'));
  const { MissionIdSchema, RequestIdSchema } = await import(pathToFileURL(requireHost.resolve('@pragma/shared/integration')).href);
  const mission = MissionIdSchema.safeParse(record?.runtime_ref?.missionId);
  if (!mission.success) throw { code: 'PRAGMA_SOURCE_INVALID_REF', status: 409,
    message: 'The saved task does not contain an original Mission ID.' };
  // A missing archive is not a request to initialize a new Mission directory.
  let home;
  try {
    home = await realpath(pragmaHome);
    await access(join(home, 'data/missions', mission.data));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw Object.assign(new Error('The saved original Mission archive does not exist.'), {
      code: 'MISSION_NOT_FOUND', status: 404,
    });
  }
  const lifecycle = host.createLocalHostMissionController({ missionsPath: join(home, 'data/missions'),
    retention: { additionalPermanentEventTypes: ['yunbao.resources.bound'] } });
  if (preparedDefinition !== undefined) {
    const definition = await readPragmaPreparedDefinition({ ...preparedDefinition, missionId: mission.data,
      expectedWorkspacePath: record.runtime_ref.workspacePath,
      readMissionSnapshot: value => lifecycle.controller.readSnapshot(value),
      readPreparedDefinition: createPreparedAuthoringDefinitionReader({ sdk, stateRoot: join(home, 'state/pragma') }),
    });
    process.stdout.write(`${JSON.stringify({ definition })}\n`);
  } else if (operationRequestId !== undefined) {
    const requestId = RequestIdSchema.parse(operationRequestId);
    let operation = await lifecycle.controller.getOperation({ missionId: mission.data, requestId });
    if (operation === undefined) throw Object.assign(new Error('The original command receipt does not exist.'), {
      code: 'OPERATION_NOT_FOUND', status: 404,
    });
    if (waitForOperation === true) operation = await lifecycle.controller.waitForTerminalOperation({
      missionId: mission.data, requestId, timeoutMs: 10_000,
    });
    process.stdout.write(`${JSON.stringify({ operation: host.createRunRedactor().redactJson(operation) })}\n`);
  } else if (continuation !== undefined || humanResponse !== undefined) {
    const request = humanResponse ?? continuation;
    const requestId = RequestIdSchema.parse(request.requestId);
    const canonical = humanResponse
      ? { missionId: mission.data, kind: 'respond', target: { executionId: request.executionId, interactionId: request.interactionId },
        payload: { kind: 'respond', response: request.response } }
      : { missionId: mission.data, kind: 'send', target: { executionId: request.executionId },
        payload: { kind: 'send', input: { prompt: request.prompt,
          ...(request.attachments === undefined ? {} : { attachments: request.attachments }),
          ...(request.responseMaxChars === undefined ? {} : { responseMaxChars: request.responseMaxChars }) } } };
    const previous = await lifecycle.controller.getCommand({ missionId: mission.data, requestId });
    let prepared;
    if (previous) {
      if (previous.request.payloadHash !== host.hashMissionCommandPayload(canonical)) {
        throw Object.assign(new Error('同一请求 ID 已用于不同内容或目标；未重新执行。'), {
          code: humanResponse ? 'PRAGMA_RESPONSE_REQUEST_CONFLICT' : 'PRAGMA_CONTINUE_REQUEST_CONFLICT', status: 409,
        });
      }
      // An unknown or terminal result is reconciled from the same native
      // command. A receipt read cannot recover a crashed owner or post again.
      prepared = { existing: { command: previous,
        operation: await lifecycle.controller.getOperation({ missionId: mission.data, requestId }), owner: 'live' } };
    } else {
      const { executions, sessions } = host.createLocalHostCoreStores({ pragmaHome: home });
      prepared = await (humanResponse ? readPragmaHumanResponse : readPragmaContinuation)({
        missionId: mission.data, executionId: request.executionId, interactionId: request.interactionId,
        expectedWorkspacePath: record.runtime_ref.workspacePath, requireReleasedOwner: true,
        readMissionSnapshot: value => lifecycle.controller.readSnapshot(value),
        findMissionPinnedBinding: host.findMissionPinnedBinding,
        ...createMissionSessionPorts({ sdk, controller: lifecycle.controller, executions, sessions }),
        openExecutionView: id => new sdk.core.StoredExecutionView(id, executions),
        readPendingInteraction: id => host.readPendingInteraction(executions, id, mission.data, new Map()) });
    }
    // Internal host preparation only: this branch is not exposed by source HTTP.
    process.stdout.write(`${JSON.stringify({ [humanResponse ? 'humanResponse' : 'continuation']: { ...prepared, missionId: mission.data } })}\n`);
  } else {
    const { executions, sessions } = host.createLocalHostCoreStores({ pragmaHome: home });
    const ports = { runId: record.run_id, scope, executionId, beforeCursor, pageLimit,
      getRunRecord: async () => record,
      queryMission: lifecycle.query.queryMission,
      readMissionSnapshot: input => lifecycle.controller.readSnapshot(input),
      ...createMissionSessionPorts({ sdk, controller: lifecycle.controller, executions, sessions }),
      readPendingInteraction: id => host.readPendingInteraction(executions, id, mission.data, new Map()),
      readAuthoringReview: createPreparedAuthoringReviewReader({ sdk, stateRoot: join(home, 'state/pragma') }),
      parsePromptInput: input => sdk.shared.ExpertPromptInputSchema.parse(input),
      openExecutionView: executionId => new sdk.core.StoredExecutionView(executionId, executions),
      redact: value => host.createRunRedactor().redactJson(value),
    };
    if (skillSource !== undefined) {
      const file = await readPragmaSkillSource({ ...ports, target: skillSource,
        readSkillFile: args => readTaskSkillFile({ sdk, pragmaHome: home, ...args }) });
      process.stdout.write(`${JSON.stringify({ file })}\n`);
    } else {
      const source = await readPragmaTaskSource(ports);
      process.stdout.write(`${JSON.stringify({ source })}\n`);
    }
  }
} catch (error) {
  const original = host?.IntegrationErrorSchema.safeParse(error);
  const code = original?.success ? original.data.code : error.code ?? 'PRAGMA_SOURCE_READ_FAILED';
  const status = code === 'MISSION_NOT_FOUND' ? 404 : error.status ?? 502;
  const payload = { code, status, message: error instanceof Error ? error.message : error.message ?? String(error) };
  const redacted = host ? host.createRunRedactor().redactJson(payload) : payload;
  process.stdout.write(`${JSON.stringify({ error: redacted })}\n`);
  process.exitCode = 1;
}
