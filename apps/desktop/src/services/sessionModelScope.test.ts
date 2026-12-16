import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

it('choosing a model in running A then opening idle B cannot save a global default', async () => {
  const raw = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('App.tsx', raw, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let select = '';
  const effects: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleComposerModelSelect') select = node.initializer!.getText(ast);
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && node.arguments[0]?.getText(ast).includes('pendingComposerModelId')) effects.push(node.arguments[0].getText(ast));
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(select).not.toBe('');
  let pending: string | null = null;
  const localWrites = vi.fn(), globalWrites = vi.fn();
  const dependencies = {
    configuredModels: [{ id: 'chosen', name: 'Chosen' }], sessionRunId: 'run-a', isTurnInProgress: true,
    localStorage: { setItem: localWrites }, setActiveModelId: vi.fn(), setSelectedModel: vi.fn(),
    setSessionModelSelection: vi.fn(),
    setPendingComposerModelId: (value: string | null) => { pending = value; },
    saveModelsConfig: globalWrites, syncModelsConfig: vi.fn(), setWorkspacePickError: vi.fn(), t: (key: string) => key,
  };
  const invoke = (source: string, scope: Record<string, unknown>) => {
    const js = ts.transpileModule(`const callback=${source};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return Function(...Object.keys(scope), `${js};return callback;`)(...Object.values(scope));
  };
  invoke(select, dependencies)('chosen');
  for (const effect of effects) invoke(effect, { ...dependencies, sessionRunId: 'run-b', isTurnInProgress: false, pendingComposerModelId: pending })();
  await Promise.resolve();
  expect(localWrites).toHaveBeenCalledWith('clutch_session_model_run-a', 'chosen');
  expect(globalWrites).not.toHaveBeenCalled();
  expect(dependencies.setActiveModelId).not.toHaveBeenCalled();
  expect(dependencies.setSessionModelSelection).toHaveBeenCalledWith({ runId: 'run-a', modelId: 'chosen' });
});
