import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

const mockGet = vi.fn();
const mockPost = vi.fn();
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => mockGet(...a), post: (...a) => mockPost(...a) } }));

const { default: reducer, fetchExports, startExport, dismissExport, selectExportsEnabled, selectHasActiveExport, isActiveExport } = await import('../../redux/slices/exportsSlice.js');

const makeStore = () => configureStore({ reducer: { exports: reducer } });
const item = (over = {}) => ({ id: 'e1', kind: 'tasks', status: 'running', ...over });

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

describe('exportsSlice', () => {
  it('starts with the feature unknown (not enabled)', () => {
    const store = makeStore();
    expect(store.getState().exports.enabled).toBeNull();
    expect(selectExportsEnabled(store.getState())).toBe(false);
  });

  it('loads the list and the enabled flag', async () => {
    mockGet.mockResolvedValue({ data: { data: { enabled: true, exports: [item()] } } });
    const store = makeStore();
    await store.dispatch(fetchExports());
    expect(mockGet).toHaveBeenCalledWith('/api/exports', { withCredentials: true });
    expect(selectExportsEnabled(store.getState())).toBe(true);
    expect(selectHasActiveExport(store.getState())).toBe(true);
  });

  it('a server with the feature off reads as disabled', async () => {
    mockGet.mockResolvedValue({ data: { data: { enabled: false, exports: [] } } });
    const store = makeStore();
    await store.dispatch(fetchExports());
    expect(selectExportsEnabled(store.getState())).toBe(false);
  });

  it('a failed poll keeps the list the seller already had', async () => {
    const store = makeStore();
    mockGet.mockResolvedValueOnce({ data: { data: { enabled: true, exports: [item({ status: 'ready' })] } } });
    await store.dispatch(fetchExports());
    mockGet.mockRejectedValueOnce(new Error('network'));
    await store.dispatch(fetchExports());
    expect(store.getState().exports.items).toHaveLength(1);
    expect(store.getState().exports.error).toBeTruthy();
  });

  it('starting an export posts to the kind and adds it to the list', async () => {
    mockPost.mockResolvedValue({ data: { data: { export: item({ id: 'e2', status: 'queued' }), alreadyRunning: false } } });
    const store = makeStore();
    const result = await store.dispatch(startExport({ kind: 'tasks', format: 'csv', params: { filters: {} } }));
    expect(mockPost).toHaveBeenCalledWith('/api/exports/tasks', { format: 'csv', params: { filters: {} } }, { withCredentials: true });
    expect(startExport.fulfilled.match(result)).toBe(true);
    expect(store.getState().exports.items[0].id).toBe('e2');
  });

  it('a refused start keeps the server\'s message for the seller', async () => {
    mockPost.mockRejectedValue({ response: { data: { message: 'You can prepare up to 3 reports an hour.' } } });
    const store = makeStore();
    const result = await store.dispatch(startExport({ kind: 'tasks', format: 'csv', params: {} }));
    expect(startExport.rejected.match(result)).toBe(true);
    expect(store.getState().exports.startError).toBe('You can prepare up to 3 reports an hour.');
  });

  it('dismissing hides an export; starting it again shows it', async () => {
    const store = makeStore();
    store.dispatch(dismissExport('e1'));
    expect(store.getState().exports.dismissed).toContain('e1');
    mockPost.mockResolvedValue({ data: { data: { export: item({ id: 'e1', status: 'queued' }) } } });
    await store.dispatch(startExport({ kind: 'tasks', format: 'csv', params: {} }));
    expect(store.getState().exports.dismissed).not.toContain('e1');
  });

  it('isActiveExport is true only while queued or running', () => {
    expect(isActiveExport({ status: 'queued' })).toBe(true);
    expect(isActiveExport({ status: 'running' })).toBe(true);
    expect(isActiveExport({ status: 'ready' })).toBe(false);
    expect(isActiveExport({ status: 'failed' })).toBe(false);
  });
});
