import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { readComposerDraft, updateComposerDraft } from '../../services/composerDraft';
import { useExpertSelection } from './useExpertSelection';

function readSelection(input: Parameters<typeof useExpertSelection>[0]) {
  let result!: ReturnType<typeof useExpertSelection>;
  function Probe() { result = useExpertSelection(input); return null; }
  renderToStaticMarkup(<Probe />);
  return result;
}

describe('expert selection preserves original execution roles and dormant CLI choices', () => {
  const base = {
    runId: 'role-compatibility', registered: true, executionAgentId: 'legacy',
    disabledReason: null, commands: { selectExpert: vi.fn() },
  };
  it('distinguishes an untouched legacy role from explicitly selecting the default assistant', () => {
    expect(readSelection({ ...base, selectedExpertId: undefined }).selectedId).toBeUndefined();
    expect(readSelection({ ...base, selectedExpertId: null }).selectedId).toBeNull();
  });
  it('does not send a saved native role to CLI and restores it on switching back', () => {
    const input = { ...base, selectedExpertId: 'research' };
    const cli = readSelection({ ...input, supportsExperts: false });
    expect(cli.selectionForSend).toBeUndefined();
    expect(cli.draftSelection).toBeNull();
    expect(cli.selectedId).toBe('research');
    expect(readSelection({ ...input, supportsExperts: true }).selectionForSend).toBeUndefined();
    expect(readSelection({ ...input, supportsExperts: true }).selectedId).toBe('research');
  });
  it('retains an unsent expert choice and composer content while CLI is selected', () => {
    const runId = 'draft-cli-compatibility';
    updateComposerDraft(runId, draft => ({ ...draft, inputValue: '正文与 /skill:example', expertId: 'research' }));
    const input = { ...base, runId, registered: false, selectedExpertId: undefined };
    const cli = readSelection({ ...input, supportsExperts: false });
    expect(cli.selectionForSend).toBeUndefined();
    expect(cli.draftSelection).toBeNull();
    expect(readComposerDraft(runId).inputValue).toBe('正文与 /skill:example');
    expect(readSelection({ ...input, supportsExperts: true }).draftSelection?.id).toBe('research');
  });
  it('recovers the stored text and attachment before changing an unsent role', async () => {
    const runId = 'unread-expert-draft';
    const attachment = { id: 'log', kind: 'file', name: 'training.log' };
    let raw = JSON.stringify({ inputValue: '查两台机器', attachments: [attachment] });
    const storage = { getItem: vi.fn().mockImplementationOnce(() => { throw Error('read unavailable'); })
      .mockImplementation(() => raw), setItem: (_key: string, value: string) => { raw = value; } };
    vi.stubGlobal('localStorage', storage);
    try {
      expect(readComposerDraft(runId).inputValue).toBe('');
      expect(await readSelection({ ...base, runId, registered: false, selectedExpertId: undefined }).select('B')).toBe(true);
      expect(JSON.parse(raw)).toMatchObject({ inputValue: '查两台机器', attachments: [attachment], expertId: 'B' });
    } finally { vi.unstubAllGlobals(); }
  });
  it.each(['B', null])('sends through the saved session selection after choosing %s while the socket still shows A', async id => {
    const input = { ...base, runId: 'delayed-selection', selectedExpertId: 'A' };
    expect(await readSelection(input).select(id)).toBe(true);
    expect(base.commands.selectExpert).toHaveBeenCalledWith(input.runId, id, 'legacy');
    expect(readSelection(input).selectionForSend).toBeUndefined();
  });
});
