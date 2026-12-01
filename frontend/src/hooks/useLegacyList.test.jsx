import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {useLegacyList, useLegacyDocumentPage, useLocalTablePage} from './useLegacyList';
import api from '../lib/api';

jest.mock('react-router-dom', () => ({useNavigate: jest.fn()}), {virtual: true});
jest.mock('../lib/api', () => ({get: jest.fn()}));

function List({path}) {
  const {data, error, reload} = useLegacyList(path);
  if (error) return <button onClick={reload}>{error}</button>;
  return <output>{data ? JSON.stringify(data) : 'Loading'}</output>;
}

global.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  api.get.mockReset();
});

test.each(['/products','/sales','/purchases','/inventory','/returns','/expenses'])(
  '%s distinguishes a failed request from an empty list and retries the same endpoint', async path => {
    api.get.mockRejectedValueOnce({response: {status: 503}}).mockResolvedValueOnce({data: []});
    await act(async () => root.render(<List path={path}/>));
    expect(host.querySelector('button').textContent).toBe('SERVER_UNAVAILABLE');
    await act(async () => host.querySelector('button').click());
    expect(host.textContent).toBe('[]');
    expect(api.get.mock.calls.map(([url]) => url)).toEqual([path,path]);
  }
);

test('a delayed response from the previous list cannot overwrite the new one', async () => {
  let complete;
  api.get.mockReturnValueOnce(new Promise(resolve => {complete = resolve;}))
    .mockResolvedValueOnce({data: ['new']});
  await act(async () => root.render(<List path="/sales"/>));
  await act(async () => root.render(<List path="/returns"/>));
  await act(async () => complete({data: ['old']}));
  expect(api.get.mock.calls[0][1].signal.aborted).toBe(true);
  expect(host.textContent).toBe('["new"]');
});

test('a failed second document page retries page two and keeps its full-history count', async () => {
  function Documents() {
    const {data, error, setPage, reload} = useLegacyDocumentPage('/expenses');
    if (error) return <button onClick={reload}>{error}</button>;
    return <button onClick={() => setPage(2)}>{data && [data.page, data.total, data.amount].join('/')}</button>;
  }
  const page = {items: [{}], pageSize: 25, total: 40, amount: 200};
  api.get.mockResolvedValueOnce({data: {...page, page: 1}})
    .mockRejectedValueOnce({response: {status: 503}}).mockResolvedValueOnce({data: {...page, page: 2}});
  await act(async () => root.render(<Documents/>));
  await act(async () => host.querySelector('button').click());
  expect(host.textContent).toBe('SERVER_UNAVAILABLE');
  await act(async () => host.querySelector('button').click());
  expect(host.textContent).toBe('2/40/200');
  expect(api.get.mock.calls.map(([url]) => url)).toEqual(['/expenses?page=1','/expenses?page=2','/expenses?page=2']);
});

test('refresh preserves a local page until results arrive and clamps it after deletions', async () => {
  function Rows({rows, query}) {
    const result = useLocalTablePage(rows, query);
    return <button onClick={() => result.setPage(2)}>{result.page}</button>;
  }
  const render = (rows, query = '') => act(async () => root.render(<Rows {...{rows, query}}/>));
  const rows = Array.from({length: 27}, (_, i) => i);
  await render(rows);
  await act(async () => host.querySelector('button').click());
  await render(null);
  await render(rows);
  expect(host.textContent).toBe('2');
  await render(rows.slice(0, 25));
  expect(host.textContent).toBe('1');
  await render(rows);
  await act(async () => host.querySelector('button').click());
  await render(rows, 'new filter');
  expect(host.textContent).toBe('1');
});
