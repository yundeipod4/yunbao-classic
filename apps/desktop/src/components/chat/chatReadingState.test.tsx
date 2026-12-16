import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { canonicalSnapshotForMessages } from '../../testSupport/canonicalProjectionFixtures';
import { ChatReadingProvider, ChatReadingScope, forgetChatReadingMessages, type ChatReadingMemory } from './chatReadingState';
import { TurnFold } from './TurnFold';
import { createToolDisclosureState } from './ActivityRun';

describe('conversation reading memory', () => {
  it('never lets a saved closed fold hide a newly mounted live turn', () => {
    const memory: ChatReadingMemory = new Map([['A', new Map([['fold:answer', new Map([
      ['open', {source:undefined, value:false}],
    ])]])]]);
    const html = renderToStaticMarkup(<ChatReadingProvider memory={memory} runId="A">
      <ChatReadingScope blockId="fold:answer"><TurnFold live unitCount={1} t={key=>key}>
        <span>Live work</span>
      </TurnFold></ChatReadingScope>
    </ChatReadingProvider>);
    expect(html).toContain('data-fold-mounted="true"');
    expect(html).toContain('Live work');
  });
  it('restores only the exact run and block without reading state from another session', () => {
    const memory: ChatReadingMemory = new Map([['A', new Map([['fold:answer', new Map([
      ['open', {source:undefined, value:true}],
    ])]])]]);
    const render = (runId: string) => renderToStaticMarkup(
      <ChatReadingProvider memory={memory} runId={runId}><ChatReadingScope blockId="fold:answer">
        <TurnFold unitCount={1} t={key => key}><span>Saved body</span></TurnFold>
      </ChatReadingScope></ChatReadingProvider>,
    );
    expect(render('A')).toContain('data-fold-mounted="true"');
    expect(render('B')).toContain('data-fold-mounted="false"');
    expect(render('A')).toContain('Saved body');
  });

  it('does not auto-open a tool the reader previously closed', () => {
    const item = {type:'tool' as const, blockId:'tool-block', step:{
      id:'tool-id', tool:'TodoWrite', kind:'other' as const, title:'Todos', status:'completed' as const,
    }};
    const restored = createToolDisclosureState([item], () => ({open:false, autoOpened:true}));
    expect(restored.openIds.has('tool-id')).toBe(false);
    expect(restored.autoOpenedIds.has('tool-id')).toBe(true);
  });

  it('forgets acknowledged removed message/block/tool scopes, preserving other messages and runs', () => {
    const snapshot = canonicalSnapshotForMessages([{id:'answer', agent:'云宝助手', text:'Before',
      toolSteps:[{id:'tool-id', tool:'Read', kind:'read', status:'completed', title:'Read'}],
      contentBlocks:[{id:'body',kind:'text',text:'Before'}, {id:'tool-block',kind:'tool',toolStepId:'tool-id'}],
    }]);
    const keys = [`fold:ordered:${snapshot.turns[0].turnId}`,'fold:answer','body:answer','body','tool-block','activity:tool-block','tool-id','unrelated'];
    const run = new Map(keys.map(key => [key,new Map([['open',{source:undefined,value:true}]]) ]));
    const other = new Map(run);
    const memory: ChatReadingMemory = new Map([['A',run],['B',other]]);
    forgetChatReadingMessages(memory,'A',['answer'],snapshot.turns);
    expect([...run.keys()]).toEqual(['unrelated']);
    expect([...other.keys()]).toEqual(keys);
  });
});
