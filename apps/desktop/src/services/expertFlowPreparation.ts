import type { ExpertFlowSource, ExpertFlowTaskDraft, FlowInputSchema } from '@yunbao/workstation-shared-types';

/** Adapted from Pragma 5232703 SchemaInputForm (AGPL-3.0). Optional fields
 * remain absent; blank numbers remain blank until explicitly entered, not 0. */
export function initialFlowInput(schema: FlowInputSchema): unknown {
  switch (schema.type) {
    case 'object': return Object.fromEntries(Object.entries(schema.properties)
      .filter(([name]) => schema.required?.includes(name)).map(([name, field]) => [name, initialFlowInput(field)]));
    case 'array': return [];
    case 'boolean': return false;
    default: return '';
  }
}

export function prepareNativeFlow(source: ExpertFlowSource, workspaceId: string): ExpertFlowTaskDraft {
  const { name, description, inputSchema, participants, contextSources } = source.preparation;
  return { executorKind: 'flow', workspaceId,
    source: { projectId: source.projectId, revision: source.revision, ref: source.ref },
    name, description, inputSchema, flowInput: inputSchema ? initialFlowInput(inputSchema) as Record<string, unknown> : {},
    members: participants, contextSources, permissionMode: 'read_only' };
}
