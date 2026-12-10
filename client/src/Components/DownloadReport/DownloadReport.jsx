import React, { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion } from "framer-motion";
import * as ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { saveAs } from 'file-saver';
import { Download, ChevronDown, FileText, FileSpreadsheet, Loader2 } from 'lucide-react';
import BackgroundExportDialog from '../Exports/BackgroundExportDialog.jsx';

const DownloadReport = ({ 
    data, 
    filename = 'report', 
    buttonText = 'Export',
    buttonClass = '',
    showIcon = true,
    prepareDataFunc = null,
    // One line at the top of the menu saying what the file holds (which cards, which dates)
    description = '',
    // Optional: lets a very large export be built by the server instead of in this browser tab.
    // { estimatedRows, threshold, start(format) => Promise<{ ok, error? }> } (see useBackgroundExport).
    // Below the threshold, or when absent, the export is built here exactly as before.
    backgroundExport = null
}) => {
    const [showDownloadOptions, setShowDownloadOptions] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const [pendingFormat, setPendingFormat] = useState(null);
    const [backgroundStarting, setBackgroundStarting] = useState(false);
    const [backgroundError, setBackgroundError] = useState('');
    const downloadRef = useRef(null);

    const goesToBackground = Boolean(backgroundExport) && (backgroundExport.estimatedRows || 0) >= (backgroundExport.threshold || 0);

    const confirmBackgroundExport = async () => {
        if (!pendingFormat || backgroundStarting) return;
        setBackgroundStarting(true);
        setBackgroundError('');
        try {
            const result = await backgroundExport.start(pendingFormat);
            if (result && result.ok) {
                setPendingFormat(null);
            } else {
                setBackgroundError((result && result.error) || 'We could not start this report. Please try again.');
            }
        } catch {
            setBackgroundError('We could not start this report. Please try again.');
        } finally {
            setBackgroundStarting(false);
        }
    };

    const closeBackgroundDialog = () => {
        if (backgroundStarting) return;
        setPendingFormat(null);
        setBackgroundError('');
    };

    useEffect(() => {
        function handleClickOutside(e) {
            if (downloadRef.current && !downloadRef.current.contains(e.target)) {
                setShowDownloadOptions(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        }
    }, []);

    // Prepare data for export (prepareDataFunc may be async, e.g. to fetch all pages)
    const prepareExportData = async () => {
        if (prepareDataFunc) {
            return await prepareDataFunc();
        }
        return data || [];
    };

    // Download as Excel
    const downloadExcel = async () => {
        if (isExporting) return;
        setShowDownloadOptions(false);
        if (goesToBackground) { setPendingFormat('xlsx'); return; }
        setIsExporting(true);
        try {
            const exportData = await prepareExportData();
            
            // null means the page already told the user why (e.g. still loading)
            if (exportData === null) return;
            if (!exportData || exportData.length === 0) {
                alert('No data available for export');
                return;
            }
            
            const workbook = new ExcelJS.Workbook();
            const worksheet = workbook.addWorksheet('Report');
            
            // Check if data is 2D array (like CSV format) or JSON objects
            if (Array.isArray(exportData) && Array.isArray(exportData[0])) {
                // Handle 2D array format
                exportData.forEach((row, index) => {
                    worksheet.addRow(row);
                    // Style first row as header if it's likely to be headers
                    if (index === 0) {
                        worksheet.getRow(1).font = { bold: true };
                        worksheet.getRow(1).fill = {
                            type: 'pattern',
                            pattern: 'solid',
                            fgColor: { argb: 'FFE0E0E0' }
                        };
                    }
                });
                
                // Set column widths for 2D array
                const columnCount = exportData.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
                worksheet.columns = Array(columnCount).fill().map(() => ({ width: 30 }));
            } else {
                // Handle JSON object format
                if (exportData.length > 0) {
                    const headers = Object.keys(exportData[0]);
                    worksheet.addRow(headers);
                    
                    exportData.forEach(row => {
                        worksheet.addRow(Object.values(row));
                    });
                    
                    // Set column widths for JSON objects
                    worksheet.columns = headers.map(() => ({ width: 30 }));
                    
                    // Style header row
                    worksheet.getRow(1).font = { bold: true };
                    worksheet.getRow(1).fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FFE0E0E0' }
                    };
                }
            }
            
            const fileName = `${filename}_${new Date().toISOString().split('T')[0]}.xlsx`;
            
            // Write and download file
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            saveAs(blob, fileName);
        } catch (error) {
            console.error('Error downloading Excel:', error);
            alert('Error downloading Excel file. Please check console for details.');
        } finally {
            setIsExporting(false);
        }
    };

    // Download as CSV
    const downloadCSV = async () => {
        if (isExporting) return;
        setShowDownloadOptions(false);
        if (goesToBackground) { setPendingFormat('csv'); return; }
        setIsExporting(true);
        try {
            const exportData = await prepareExportData();
            
            // null means the page already told the user why (e.g. still loading)
            if (exportData === null) return;
            if (!exportData || exportData.length === 0) {
                alert('No data available for export');
                return;
            }
            
            let csv;
            
            // Check if data is 2D array (like CSV format) or JSON objects
            if (Array.isArray(exportData) && Array.isArray(exportData[0])) {
                // Handle 2D array format - convert to CSV directly
                csv = Papa.unparse(exportData, { header: false });
            } else {
                // Handle JSON object format
                csv = Papa.unparse(exportData, { header: true });
            }
            
            if (!csv || csv.trim() === '') {
                alert('No data could be converted to CSV format');
                return;
            }
            
            const fileName = `${filename}_${new Date().toISOString().split('T')[0]}.csv`;
            // BOM so Excel reads currency symbols (€, £, ₹) correctly
            const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
            saveAs(blob, fileName);
        } catch (error) {
            console.error('Error downloading CSV:', error);
            alert('Error downloading CSV file. Please check console for details.');
        } finally {
            setIsExporting(false);
        }
    };

    // Use dashboard styling if no custom buttonClass provided
    const defaultButtonClass = 'flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-all duration-200 shadow-sm hover:shadow text-sm font-medium';
    const finalButtonClass = buttonClass || defaultButtonClass;

    return (
        <>
            <div className="relative" ref={downloadRef} data-download-button>
                <button 
                    className={finalButtonClass}
                    onClick={() => setShowDownloadOptions(!showDownloadOptions)}
                    disabled={isExporting}
                >
                    {showIcon && (isExporting ? <Loader2 className='w-4 h-4 animate-spin' /> : <Download className='w-4 h-4' />)}
                    {isExporting ? 'Exporting...' : buttonText}
                    <ChevronDown className="w-4 h-4" />
                </button>
                <AnimatePresence>
                    {showDownloadOptions && (
                        <motion.div
                            initial={{ opacity: 0, y: -10, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: -10, scale: 0.95 }}
                            transition={{ duration: 0.2 }}
                            className={`absolute top-full right-0 mt-2 z-50 bg-[#151922] shadow-xl rounded-xl border border-[#2E3542] overflow-hidden ${description ? 'w-[300px]' : 'min-w-[162px]'}`}
                        >
                            {description && (
                                <p className="px-3 py-2.5 text-xs leading-snug text-[#9AA4B2] bg-[#1B202A] border-b border-[#2E3542]" data-testid="export-description">
                                    {description}
                                </p>
                            )}
                            <div className="py-1">
                                <button
                                    className="w-full flex items-center gap-2 px-3 py-2 text-[#D5DAE1] hover:bg-[#1B202A] transition-colors duration-200"
                                    onClick={downloadCSV}
                                >
                                    <FileText className="w-4 h-4 text-[#32D583]" />
                                    <span className="text-sm font-medium">Download as CSV</span>
                                </button>
                                <button
                                    className="w-full flex items-center gap-2 px-3 py-2 text-[#D5DAE1] hover:bg-[#1B202A] transition-colors duration-200"
                                    onClick={downloadExcel}
                                >
                                    <FileSpreadsheet className="w-4 h-4 text-[#F2686C]" />
                                    <span className="text-sm font-medium">Download as Excel</span>
                                </button>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
            <BackgroundExportDialog
                format={pendingFormat}
                estimatedRows={backgroundExport ? backgroundExport.estimatedRows : 0}
                starting={backgroundStarting}
                error={backgroundError}
                onConfirm={confirmBackgroundExport}
                onCancel={closeBackgroundDialog}
            />
        </>
    );
};

export default DownloadReport; 