import { useCallback, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { startExport, selectExportsEnabled } from '../redux/slices/exportsSlice.js';

/** At or above this many rows an export is built in the background instead of in the browser. */
export const BACKGROUND_EXPORT_THRESHOLD = 5000;

/**
 * What a page gives the shared Export menu to offer a background export.
 *
 * @param {object} args
 * @param {'your-products'|'tasks'} args.kind
 * @param {() => object} args.getParams   called when the seller confirms; returns what the server needs
 * @param {number} args.estimatedRows     rows the file will roughly have (from counts the page already holds)
 * @returns {null | { estimatedRows:number, threshold:number, start:(format:string)=>Promise<{ok:boolean, error?:string}> }}
 *   null while the feature is off on the server, so the menu keeps its direct download.
 */
const useBackgroundExport = ({ kind, getParams, estimatedRows }) => {
  const dispatch = useDispatch();
  const enabled = useSelector(selectExportsEnabled);

  const start = useCallback(async (format) => {
    const result = await dispatch(startExport({ kind, format, params: getParams ? getParams() : {} }));
    if (startExport.fulfilled.match(result)) return { ok: true };
    return { ok: false, error: result.payload || 'We could not start this report. Please try again.' };
  }, [dispatch, kind, getParams]);

  return useMemo(
    () => (enabled ? { estimatedRows: estimatedRows || 0, threshold: BACKGROUND_EXPORT_THRESHOLD, start } : null),
    [enabled, estimatedRows, start],
  );
};

export default useBackgroundExport;
