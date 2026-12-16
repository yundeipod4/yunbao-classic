import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateWorkspace, addWorkspace } from './workspaceApi';

describe('workspace activation ordering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('finishes an in-flight mutation before selecting the latest workspace, skipping cancelled waiting requests', async () => {
    let finishFirst!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockImplementation(() => Promise.resolve(Response.json({ id:'c', name:'C', workspace_path:'/c' })));
    vi.stubGlobal('fetch', fetchMock);
    const a = new AbortController(), b = new AbortController();
    const first = activateWorkspace('a', a.signal).catch(error => error);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const second = activateWorkspace('b', b.signal).catch(error => error);
    const last = activateWorkspace('c');
    a.abort();b.abort();
    await Promise.resolve();await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finishFirst(Response.json({ id:'a', name:'A', workspace_path:'/a' }));
    expect(await first).toMatchObject({ name:'AbortError' });
    expect(await second).toMatchObject({ name:'AbortError' });
    expect(await last).toMatchObject({ id:'c' });
    expect(fetchMock.mock.calls.map(call=>call[0])).toEqual(['/api/workspaces/a/activate','/api/workspaces/c/activate']);
  });

  it('reports a mutation failure but does not block a later valid selection', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail:'Workspace unavailable' },{status:409}))
      .mockResolvedValueOnce(Response.json({ id:'b',name:'B',workspace_path:'/b' }));
    vi.stubGlobal('fetch',fetchMock);
    const first=activateWorkspace('a');
    const next=activateWorkspace('b');
    await expect(first).rejects.toThrow('Workspace unavailable');
    await expect(next).resolves.toMatchObject({id:'b'});
  });

  it('serializes adding a workspace with activation because both change the server active project', async () => {
    let finish!:(response:Response)=>void;
    const fetchMock=vi.fn()
      .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
      .mockResolvedValueOnce(Response.json({id:'new',name:'New',workspace_path:'/new'}));
    vi.stubGlobal('fetch',fetchMock);
    const selecting=activateWorkspace('old');
    await vi.waitFor(()=>expect(fetchMock).toHaveBeenCalledOnce());
    const adding=addWorkspace('/new');
    await Promise.resolve();await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledOnce();
    finish(Response.json({id:'old',name:'Old',workspace_path:'/old'}));
    await selecting;await adding;
    expect(fetchMock.mock.calls.map(call=>call[0])).toEqual(['/api/workspaces/old/activate','/api/workspaces']);
  });
});
