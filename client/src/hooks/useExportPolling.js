import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import useConversationPolling from '../Components/ESF/useConversationPolling.js';
import { fetchExports, selectHasActiveExport, isActiveExport } from '../redux/slices/exportsSlice.js';
import { addNotification } from '../redux/slices/notificationsSlice.js';

/**
 * Keeps the seller's export list current. Loads it once when the app opens (so a report that finished
 * while the tab was closed shows up), and polls every 5 s only while one is being built.
 *
 * When a report goes from building to ready, a bell notification is added once.
 * Mounted by ExportTray, which lives in the main layout, so it keeps working across pages.
 */
const POLL_MS = 5000;

const useExportPolling = () => {
  const dispatch = useDispatch();
  const hasActive = useSelector(selectHasActiveExport);
  const items = useSelector((state) => state.exports?.items || []);
  const previous = useRef(new Map());

  useEffect(() => {
    dispatch(fetchExports());
  }, [dispatch]);

  // refresh() must reject on failure, so the shared hook can count it
  useConversationPolling(() => dispatch(fetchExports()).unwrap(), { intervalMs: POLL_MS, enabled: hasActive });

  useEffect(() => {
    for (const item of items) {
      const before = previous.current.get(item.id);
      if (before && isActiveExport({ status: before }) && item.status === 'ready') {
        dispatch(addNotification({
          type: 'export',
          title: 'Your report is ready',
          message: `${item.fileName || 'Your report'} is ready to download. It stays available for 1 hour.`,
        }));
      }
    }
    previous.current = new Map(items.map((item) => [item.id, item.status]));
  }, [items, dispatch]);
};

export default useExportPolling;
