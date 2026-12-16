/** Original Mission association resolver; no session scans or synthetic ids.
 * Old bundles predate this API and own Sessions directly by Mission id. */
export function createMissionSessionPorts({ sdk, controller, executions, sessions }) {
  const resolve = sdk.host.createMissionSessionAssociationResolver
    ? sdk.host.createMissionSessionAssociationResolver({ controller, executions, sessions })
    : async missionId => missionId;
  return {
    resolveSessionId: resolve,
    readSession: async missionId => {
      const id = await resolve(missionId);
      return id === undefined ? undefined : await sessions.get(id);
    },
    listPrompts: async missionId => {
      const id = await resolve(missionId);
      return id === undefined ? [] : await sessions.listPrompts(id);
    },
    listSessionEvents: async missionId => {
      const id = await resolve(missionId);
      return id === undefined ? [] : await sessions.listEvents(id);
    },
  };
}
