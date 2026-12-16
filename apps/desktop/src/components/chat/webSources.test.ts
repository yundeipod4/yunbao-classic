import { describe, expect, it } from 'vitest';
import { projectWebSourceCalls, webSourceReceipt } from './webSourceProjection';

const fetchCall = { id:'call', kind:'fetch' as const, status:'completed' as const, url:'https://example.com/' };
const receipt = (payload: unknown) => ({status:'complete',text:JSON.stringify(payload)});
describe('original web tool evidence, not model assertions', () => {
  it('separates search hits and SERP redirects from fetched bodies', () => {
    const search = {results:[{url:'https://example.com/',title:'Example'},{url:'javascript:alert(1)',title:'unsafe'}]};
    expect(webSourceReceipt({...fetchCall,kind:'search'}, receipt(search))[0]?.status).toBe('hit');
    expect(webSourceReceipt(fetchCall, receipt({...search,redirected_from_web_fetch:true}))).toHaveLength(1);
    expect(webSourceReceipt(fetchCall, receipt({...search,redirected_from_web_fetch:true}))[0]?.status).toBe('hit');
  });
  it('requires actual HTTP/body/truncation fields before declaring a read', () => {
    expect(webSourceReceipt(fetchCall, receipt({url:fetchCall.url,status:200,text:'body',truncated:false}))[0]?.status).toBe('read');
    expect(webSourceReceipt(fetchCall, receipt({url:fetchCall.url,status:200,text:'body',truncated:true}))[0]?.status).toBe('truncated');
    expect(webSourceReceipt(fetchCall, receipt({status:200}))[0]?.status).toBe('unavailable');
    expect(webSourceReceipt(fetchCall, receipt({url:fetchCall.url,status:403,text:'error',truncated:false}))[0]?.status).toBe('failed');
    expect(webSourceReceipt({...fetchCall,status:'failed'}, receipt({url:fetchCall.url,status:200,text:'body',truncated:false}))[0]?.status).toBe('failed');
  });
  it('does not recover private, missing or cropped receipts from previews', () => {
    expect(webSourceReceipt(fetchCall, {status:'withheld'})[0]).toMatchObject({status:'unavailable',url:undefined});
    expect(webSourceReceipt(fetchCall, {status:'truncated',text:'{}'})[0]?.status).toBe('unavailable');
    expect(webSourceReceipt(fetchCall, {status:'complete',text:'{"url":'})[0]?.status).toBe('unavailable');
    expect(webSourceReceipt(fetchCall, undefined)[0]?.status).toBe('unavailable');
  });
  it('projects only concrete web calls, not local grep or assistant prose', () => {
    const block = (tool: string) => ({kind:'tool',payload:{id:tool,tool,status:'completed',arguments:{url:fetchCall.url}}}) as any;
    expect(projectWebSourceCalls([block('web_search'),block('web_fetch'),block('grep'),block('Search')]).map(call=>call.kind))
      .toEqual(['search','fetch']);
  });
});
