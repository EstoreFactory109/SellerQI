/**
 * The question asked before a large report is built by the server instead of in the browser tab.
 * Shared by the Export menu (DownloadReport) and the Tasks page.
 */
const BackgroundExportDialog = ({ format, estimatedRows = 0, starting = false, error = '', onConfirm, onCancel }) => {
  if (!format) return null;
  const formatLabel = format === 'xlsx' ? 'Excel' : 'CSV';
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Prepare report in the background"
      data-testid="background-export-dialog"
    >
      <div className="w-full max-w-md rounded-xl bg-[#151922] border border-[#2E3542] p-5 shadow-2xl">
        <h3 className="text-base font-semibold text-[#F8FAFC]">This is a large report</h3>
        <p className="mt-2 text-sm text-[#9AA4B2]">
          It has about {Number(estimatedRows || 0).toLocaleString()} rows. We&apos;ll prepare it in the background, so you can keep working,
          leave this page or even close the browser. It stays available to download for 1 hour.
        </p>
        {format === 'xlsx' && estimatedRows > 100000 && (
          <p className="mt-2 text-xs text-[#F5A524]">Excel files this large are slow to open. CSV is recommended.</p>
        )}
        {error && <p className="mt-2 text-sm text-[#F2686C]" role="alert">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={starting} className="px-3 py-2 rounded-lg text-sm text-[#D5DAE1] hover:bg-[#1B202A] disabled:opacity-60">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={starting} className="px-3 py-2 rounded-lg text-sm font-medium bg-[#E5484D] hover:bg-[#B92B31] text-white disabled:opacity-60">
            {starting ? 'Starting…' : `Prepare ${formatLabel} report`}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BackgroundExportDialog;
