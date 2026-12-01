import {useState} from 'react';
import api from '../lib/api';
import { useResource } from '../components/business-v2/useBusinessApi';

async function readData(path, options) {
  let response;
  try {
    response = await api.get(path, options);
  } catch (error) {
    const status = error.response?.status;
    if (status === 401) throw new Error('SESSION_EXPIRED');
    if (status === 403) throw new Error('FORBIDDEN');
    if (status === 429) throw new Error('TOO_MANY_REQUESTS');
    if (status >= 500) throw new Error('SERVER_UNAVAILABLE');
    if (error.code === 'ECONNABORTED') throw new Error('REQUEST_TIMEOUT');
    throw new Error(status ? 'REQUEST_REJECTED' : 'NETWORK_ERROR');
  }
  return response.data;
}

async function getList(path, options) {
  const data = await readData(path, options);
  if (!Array.isArray(data)) throw new Error('INVALID_SERVER_RESPONSE');
  return data;
}

async function getPage(path, options) {
  const data = await readData(path, options);
  if (!Array.isArray(data?.items) || !Number.isInteger(data.page) || data.page < 1 ||
      !Number.isInteger(data.pageSize) || data.pageSize < 1 || !Number.isInteger(data.total) || data.total < 0) {
    throw new Error('INVALID_SERVER_RESPONSE');
  }
  return data;
}

export function useLegacyList(path) {
  return useResource(getList, path);
}

export function useLegacyDocumentPage(path) {
  const [page, setPage] = useState(1);
  const resource = useResource(getPage, path + '?page=' + page);
  return {...resource, setPage};
}

export function useLocalTablePage(rows, filterKey = '') {
  const [requested, setRequested] = useState({key: filterKey, page: 1});
  const total = rows?.length ?? 0;
  const pageSize = 25;
  const requestedPage = requested.key === filterKey ? requested.page : 1;
  const page = rows == null ? requestedPage : Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  // Keep the current page valid through searches and removals, including when a filter is cleared.
  if (requested.key !== filterKey || requested.page !== page) setRequested({key: filterKey, page});
  return {page, pageSize, total, items: rows?.slice((page - 1) * pageSize, page * pageSize),
    setPage: next => setRequested({key: filterKey, page: next})};
}
