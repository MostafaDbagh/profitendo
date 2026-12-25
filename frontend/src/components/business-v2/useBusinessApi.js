import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {createBusinessClient} from './requestClient';
export function useBusinessApi() {
 const navigate=useNavigate();
 return useMemo(()=>createBusinessClient({navigate}),[navigate]);
}
export function useLiveSearch(search, query, setQuery, setPage) {
  useEffect(() => {
    const next=search.trim();
    if(next===query)return;
    const timer=setTimeout(()=>{
      setQuery(next);
      setPage(1);
    },220);
    return ()=>clearTimeout(timer);
  },[search,query,setQuery,setPage]);
}
export function useResource(api, path, {retainOnReload=false, refreshKey} = {}) {
  const [state, setState] = useState({ path: null, data: null, error: '' }), [version, refresh] = useState(0);
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    setState(old => retainOnReload && old.path === path && old.data ? old : { path, data: null, error: '' });
    api(path, { signal: controller.signal }).then(data => { if (!controller.signal.aborted) setState({ path, data, error: '' }); }).catch(e => { if (!controller.signal.aborted) setState({ path, data: null, error: e.message }); });
    return () => controller.abort();
  }, [api, path, version, retainOnReload, refreshKey]);
  function reload(options) {
    // Invalidate a consumed preview immediately, even when ordinary refreshes retain form state.
    if (options?.discard === true) setState({ path: null, data: null, error: '' });
    refresh(v => v + 1);
  }
  return { ...(state.path === path ? state : { data: null, error: '' }), reload };
}
