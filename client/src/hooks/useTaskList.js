import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import axiosInstance from '../config/axios.config.js';
import { hydrateTaskTexts } from '../redux/slices/TasksSlice.js';

/**
 * Some of the marketplace's tasks (GET /api/pagewise/tasks/list), e.g. the open account tasks
 * or one product's. These pages used to download every task of the marketplace for a handful.
 * Filters apply strictly: a product with no tasks gets none back, never the whole list.
 *
 * @param {Object|null} params - status, category, asin, ... (null: not yet)
 * @param {number} [limit] - at most 200
 * @returns {{ tasks: Array, loading: boolean, loaded: boolean }}
 */
export default function useTaskList(params, limit = 200) {
  const marketplace = useSelector((state) => state.marketplace?.selected);
  const key = params ? JSON.stringify(params) : null;
  const [state, setState] = useState({ key: null, tasks: [], loading: false });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    axiosInstance.get('/api/pagewise/tasks/list', {
      params: { ...JSON.parse(key), strict: '1', limit },
      withCredentials: true,
    })
      .then((res) => {
        if (cancelled) return;
        const data = res.data?.data || {};
        setState({ key, tasks: hydrateTaskTexts(data.tasks || [], data.texts), loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ key, tasks: [], loading: false });
      });
    return () => { cancelled = true; };
  }, [key, limit, marketplace?.country, marketplace?.region]);

  return { tasks: state.key === key ? state.tasks : [], loading: state.loading, loaded: state.key === key };
}
