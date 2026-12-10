import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useSelector, useDispatch } from "react-redux";
import { AnimatePresence, motion } from "framer-motion";
import { useSearchParams, useNavigate } from "react-router-dom";
import { AlertTriangle, TrendingUp, Box, Filter, ChevronDown, Activity, LineChart, Layers, ShoppingBag, CheckCircle } from 'lucide-react';
import { IssuesTableRowsSkeleton, IssuesCategoryPageSkeleton } from '../Skeleton/PageSkeletons.jsx';
import axiosInstance from '../../config/axios.config.js';
import {
  fetchIssuesSummary,
  fetchRankingIssues,
  fetchConversionIssues,
  fetchInventoryIssues,
  fetchAccountIssues
} from '../../redux/slices/PageDataSlice';

/**
 * Build a Map from ASIN to product info for O(1) lookups.
 * @param {Array} productList - TotalProduct or productWiseError array
 * @returns {Map<string, object>}
 */
const buildProductInfoMap = (productList) => {
  const map = new Map();
  if (Array.isArray(productList)) {
    productList.forEach(p => {
      if (p?.asin) map.set(p.asin, p);
    });
  }
  return map;
};

const formatMessageWithHighlight = (message) => {
  if (!message) return { mainText: '', highlightedText: '' };
  
  const patterns = [
    /^(.*?)(The Characters used are:\s*.+)$/i,
    /^(.*?)(The characters which are used:\s*.+)$/i,
    /^(.*?)(The words Used are:\s*.+)$/,
    /^(.*?)(The words used are:\s*.+)$/i,
    /^(.*?)(The special characters used are:\s*.+)$/i,
    /^(.*?)(Only \d+ units available.*)$/i,
    /^(.*?)(Currently \d+ units available.*)$/i,
    /^(.*?)(\d+ units available.*)$/i,
    /^(.*?)(Reason:\s*.+)$/i,
    /^(.*?)(Problem:\s*.+)$/i,
    /^(.*?)(With \d+ page views.+)$/i,
    /^(.*?)(Amazon recommends replenishing \d+ units.*)$/i,
    /^(.*?)(Unfulfillable Quantity:\s*\d+\s*units)$/i,
  ];
  
  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match && match[2]) {
      return {
        mainText: match[1].trim(),
        highlightedText: match[2].trim()
      };
    }
  }
  
  return { mainText: message, highlightedText: '' };
};

const FormattedMessage = ({ message }) => {
  const { mainText, highlightedText } = formatMessageWithHighlight(message);
  
  return (
    <>
      {mainText && <span>{mainText}</span>}
      {highlightedText && (
        <>
          <br />
          <strong className="text-[#F8FAFC] mt-1 block">{highlightedText}</strong>
        </>
      )}
    </>
  );
};

const RankingTableSection = ({ data, pagination, loading, onLoadMore }) => {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const country = useSelector((state) => state.Dashboard?.DashBoardInfo?.Country ?? state.currency?.country);
  const region = useSelector((state) => state.Dashboard?.DashBoardInfo?.Region);
  const [isFixModalOpen, setIsFixModalOpen] = useState(false);
  const [fixContext, setFixContext] = useState({ asin: '', sku: '', title: '' });
  const [fixForm, setFixForm] = useState({
    title: '',
    description: '',
    bulletpoints: [''],
    backendKeywords: ''
  });
  const [titleSuggestions, setTitleSuggestions] = useState([]);
  const [generateTitleLoading, setGenerateTitleLoading] = useState(false);
  const [generateTitleError, setGenerateTitleError] = useState(null);
  const [applyLoading, setApplyLoading] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const [applySuccessMessage, setApplySuccessMessage] = useState(null);
  const applySuccessTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (applySuccessTimeoutRef.current) clearTimeout(applySuccessTimeoutRef.current);
    };
  }, []);

  const flattenedData = useMemo(() => {
    const sections = ['TitleResult', 'BulletPoints', 'Description'];
    const sectionLabels = {
      TitleResult: 'Title',
      BulletPoints: 'Bullet Points',
      Description: 'Description'
    };

    const issueLabels = {
      RestictedWords: 'Restricted Words',
      checkSpecialCharacters: 'Special Characters',
      charLim: 'Character Limit',
      // Title-only checks from Amazon's product title requirements
      wordRepetition: 'Word Repetition',
      capitalization: 'Capitalization'
    };

    const sectionKeyToAttribute = {
      TitleResult: 'title',
      BulletPoints: 'bulletpoints',
      Description: 'description'
    };

    const extractErrors = (item) => {
      const errorRows = [];
      const sku = item.sku || '';
      const fixedAttributes = item.fixedAttributes || {};

      sections.forEach((sectionKey) => {
        const section = item.data?.[sectionKey];

        if (section) {
          Object.keys(issueLabels).forEach((checkKey) => {
            const check = section[checkKey];
            if (check?.status === 'Error') {
              const attributeKey = sectionKeyToAttribute[sectionKey];
              const isFixed = !!fixedAttributes[attributeKey]?.fixed;
              errorRows.push({
                asin: item.asin,
                sku: sku,
                title: item.Title || item.data?.Title || 'N/A',
                issueHeading: `${sectionLabels[sectionKey]} | ${issueLabels[checkKey]}`,
                message: check.Message,
                solution: check.HowTOSolve,
                attributeKey,
                isFixed
              });
            }
          });
        }
      });

      // Extract backend keywords errors (charLim and dublicateWords at root level)
      const backendCharLim = item.data?.charLim;
      const backendDuplicate = item.data?.dublicateWords;
      const isBackendFixed = !!fixedAttributes['generic_keyword']?.fixed;
      
      if (backendCharLim?.status === 'Error' || backendCharLim?.status === 'Warning') {
        const msg = backendCharLim.Message || '';
        const isTooLong = msg.includes('exceed') || msg.includes('250');
        const isTooShort = msg.includes('only') || msg.includes('missing');
        errorRows.push({
          asin: item.asin,
          sku: sku,
          title: item.Title || item.data?.Title || 'N/A',
          issueHeading: `Backend Keywords | ${isTooLong ? 'Too Long' : isTooShort ? 'Too Short' : 'Character Limit'}`,
          message: backendCharLim.Message,
          solution: backendCharLim.HowTOSolve,
          attributeKey: 'backend',
          backendErrorType: isTooLong ? 'too_long' : 'too_short',
          isFixed: isBackendFixed
        });
      }
      
      if (backendDuplicate?.status === 'Error') {
        errorRows.push({
          asin: item.asin,
          sku: sku,
          title: item.Title || item.data?.Title || 'N/A',
          issueHeading: 'Backend Keywords | Duplicate Words',
          message: backendDuplicate.Message,
          solution: backendDuplicate.HowTOSolve,
          attributeKey: 'backend',
          backendErrorType: 'duplicate',
          isFixed: isBackendFixed
        });
      }

      return errorRows;
    };

    return (data ?? []).flatMap(extractErrors);
  }, [data]);

  const hasMore = pagination?.hasMore ?? false;

  const openFixModal = (row) => {
    setFixContext({
      asin: row.asin,
      sku: row.sku,
      title: row.title,
      attributeKey: row.attributeKey || 'title',
      backendErrorType: row.backendErrorType || null
    });
    setFixForm({
      title: '',
      description: '',
      bulletpoints: [''],
      backendKeywords: ''
    });
    setTitleSuggestions([]);
    setGenerateTitleError(null);
    setApplyError(null);
    setIsFixModalOpen(true);
  };

  const closeFixModal = () => {
    setIsFixModalOpen(false);
    setGenerateTitleError(null);
    setApplyError(null);
  };

  const handleFixSubmit = (e) => {
    e.preventDefault();
    setApplyError(null);

    const dataToBeUpdated = fixContext.attributeKey === 'title'
      ? 'title'
      : fixContext.attributeKey === 'description'
        ? 'description'
        : fixContext.attributeKey === 'backend'
          ? 'generic_keyword'
          : 'bulletpoints';

    let valueToBeUpdated;
    if (dataToBeUpdated === 'title') {
      valueToBeUpdated = fixForm.title?.trim() || '';
    } else if (dataToBeUpdated === 'description') {
      valueToBeUpdated = fixForm.description?.trim() || '';
    } else if (dataToBeUpdated === 'generic_keyword') {
      valueToBeUpdated = fixForm.backendKeywords?.trim() || '';
    } else {
      const bullets = Array.isArray(fixForm.bulletpoints) ? fixForm.bulletpoints : [fixForm.bulletpoints || ''];
      valueToBeUpdated = bullets.map((b) => String(b ?? '').trim()).filter(Boolean);
    }

    if (dataToBeUpdated === 'title' && !valueToBeUpdated) {
      setApplyError('Please enter a title.');
      return;
    }
    if (dataToBeUpdated === 'description' && !valueToBeUpdated) {
      setApplyError('Please enter a description.');
      return;
    }
    if (dataToBeUpdated === 'generic_keyword' && !valueToBeUpdated) {
      setApplyError('Please enter backend keywords.');
      return;
    }
    if (dataToBeUpdated === 'bulletpoints' && (!valueToBeUpdated || (Array.isArray(valueToBeUpdated) && valueToBeUpdated.length === 0))) {
      setApplyError('Please enter at least one bullet point.');
      return;
    }

    const sku = fixContext.sku?.trim();
    if (!sku) {
      setApplyError('SKU is required to update the listing. This row may not have a SKU.');
      return;
    }
    if (!country || !region) {
      setApplyError('Country and region are required. Please ensure you have selected a marketplace.');
      return;
    }

    setApplyLoading(true);
    axiosInstance.post('/api/listings/update-product-content', {
      sku,
      country,
      region,
      dataToBeUpdated,
      valueToBeUpdated
    })
      .then(() => {
        closeFixModal();
        dispatch(fetchRankingIssues());
        setApplySuccessMessage('It will be displayed on your catalog once Amazon accepts it.');
        if (applySuccessTimeoutRef.current) clearTimeout(applySuccessTimeoutRef.current);
        applySuccessTimeoutRef.current = setTimeout(() => setApplySuccessMessage(null), 5000);
      })
      .catch((err) => {
        const msg = err.response?.data?.message || err.message || 'Failed to update listing.';
        setApplyError(msg);
      })
      .finally(() => {
        setApplyLoading(false);
      });
  };

  const handleGenerateTitle = () => {
    if (fixContext.attributeKey !== 'title') return;

    setGenerateTitleError(null);
    setGenerateTitleLoading(true);

    const payload = {
      asin: fixContext.asin,
      attribute: 'title',
      title: fixForm.title || fixContext.title || ''
    };

    axiosInstance.post('/api/ai/ranking-content', payload)
      .then((res) => {
        const data = res.data?.data || {};
        const titles = Array.isArray(data.titles) ? data.titles : [];
        if (titles.length > 0) {
          setTitleSuggestions(titles);
          setFixForm(prev => ({ ...prev, title: titles[0] }));
          setGenerateTitleError(null);
        }
      })
      .catch((err) => {
        setGenerateTitleError(err.response?.data?.message || err.message || 'AI title suggestions failed.');
      })
      .finally(() => setGenerateTitleLoading(false));
  };

  const handleGenerateDescription = () => {
    if (fixContext.attributeKey !== 'description') return;
    setGenerateTitleError(null);
    setGenerateTitleLoading(true);
    axiosInstance.post('/api/ai/ranking-content', {
      asin: fixContext.asin,
      attribute: 'description',
      description: fixForm.description || ''
    })
      .then((res) => {
        const data = res.data?.data || {};
        if (data.description) {
          setFixForm(prev => ({ ...prev, description: data.description }));
          setGenerateTitleError(null);
        }
      })
      .catch((err) => {
        setGenerateTitleError(err.response?.data?.message || err.message || 'AI description suggestion failed.');
      })
      .finally(() => setGenerateTitleLoading(false));
  };

  const handleGenerateBulletPoints = () => {
    if (fixContext.attributeKey !== 'bulletpoints') return;
    setGenerateTitleError(null);
    setGenerateTitleLoading(true);
    const bulletsForApi = Array.isArray(fixForm.bulletpoints) ? fixForm.bulletpoints : [fixForm.bulletpoints || ''];
    axiosInstance.post('/api/ai/ranking-content', {
      asin: fixContext.asin,
      attribute: 'bulletpoints',
      bulletpoints: bulletsForApi
    })
      .then((res) => {
        const data = res.data?.data || {};
        if (data.bulletpoints) {
          const arr = Array.isArray(data.bulletpoints) ? data.bulletpoints : [String(data.bulletpoints)];
          setFixForm(prev => ({ ...prev, bulletpoints: arr.length ? arr : [''] }));
          setGenerateTitleError(null);
        }
      })
      .catch((err) => {
        setGenerateTitleError(err.response?.data?.message || err.message || 'AI bullet points suggestion failed.');
      })
      .finally(() => setGenerateTitleLoading(false));
  };

  const handleGenerateBackendKeywords = () => {
    if (fixContext.attributeKey !== 'backend') return;
    setGenerateTitleError(null);
    setGenerateTitleLoading(true);
    axiosInstance.post('/api/ai/ranking-content', {
      asin: fixContext.asin,
      attribute: 'generic_keyword',
      backendKeywords: fixForm.backendKeywords || ''
    })
      .then((res) => {
        const data = res.data?.data || {};
        if (data.keywords !== undefined) {
          setFixForm(prev => ({ ...prev, backendKeywords: data.keywords }));
          setGenerateTitleError(null);
        }
      })
      .catch((err) => {
        setGenerateTitleError(err.response?.data?.message || err.message || 'AI backend keywords suggestion failed.');
      })
      .finally(() => setGenerateTitleLoading(false));
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6 }}
      className="mb-2"
    >
      <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b border-dashed border-[#3A4352]">
          <div className="flex items-center gap-3">
            <TrendingUp className="w-5 h-5 text-[#F2686C] flex-shrink-0" />
            <div>
              <h2 className="m-0 mb-1 text-[1.0563rem] leading-tight font-bold text-[#F8FAFC]">Ranking Optimization</h2>
              <p className="m-0 text-[0.7719rem] text-[#6F7887]">Optimization opportunities for better search rankings</p>
            </div>
          </div>
        </div>
        
        <div className="w-full px-4 pt-3 pb-2">
          <table className="bb-table w-full table-fixed">
            <thead>
              <tr>
                <th className="text-left w-48">ASIN/SKU</th>
                <th className="text-left w-1/5">Product Title</th>
                <th className="text-left w-2/5">Issue Details</th>
                <th className="text-left w-1/3">Solution</th>
              </tr>
            </thead>
            <tbody>
              {flattenedData.map((row, idx) => (
                <tr 
                  key={idx} 
                  role="button"
                  tabIndex={0}
                  onClick={() => row.asin && navigate(`/seller-central-checker/${row.asin}`)}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && row.asin) { e.preventDefault(); navigate(`/seller-central-checker/${row.asin}`); } }}
                  className="cursor-pointer transition-colors"
                >
                  <td className="align-top w-48">
                    <div className="min-w-0 rounded-lg border border-dashed border-[#3A4352] p-2 text-[0.7813rem] text-[#9AA4B2]">
                      <div className="break-words" title={row.asin}><b className="font-semibold text-[#D5DAE1]">ASIN:</b> <span className="text-[#E5484D]">{row.asin}</span></div>
                      {row.sku && (
                        <div className="mt-1 break-words" title={row.sku}><b className="font-semibold text-[#D5DAE1]">SKU:</b> <span className="text-[#E5484D]">{row.sku}</span></div>
                      )}
                    </div>
                  </td>
                  <td className="align-top">
                    <span className="block font-bold text-[#F8FAFC] text-[0.875rem] leading-snug break-words">{row.title}</span>
                  </td>
                  <td className="align-top">
                    <div className="space-y-1.5">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold border bg-[rgba(229,72,77,0.14)] text-[#F2686C] border-[rgba(229,72,77,0.35)]">
                        {row.issueHeading}
                      </span>
                      <p className="m-0 text-[0.875rem] text-[#D5DAE1] leading-relaxed break-words">
                        <FormattedMessage message={row.message} />
                      </p>
                    </div>
                  </td>
                  <td className="align-top">
                    <p className="m-0 text-[0.875rem] text-[#12B76A] bg-[rgba(18,183,106,0.10)] px-3 py-2 rounded-lg border border-[rgba(18,183,106,0.35)] leading-relaxed break-words">
                      {row.solution}
                    </p>
                    {row.isFixed ? (
                      <span className="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[0.75rem] font-semibold bg-[rgba(18,183,106,0.14)] text-[#12B76A] border border-[rgba(18,183,106,0.35)]">
                        <CheckCircle className="w-3 h-3" />
                        Applied
                      </span>
                    ) : (
                      <button
                        className="mt-2 inline-flex items-center px-3 py-1.5 rounded-lg text-[0.8125rem] font-semibold bg-[#E5484D] text-white hover:bg-[#DC3E42] transition-colors"
                        onClick={(e) => {
                          e.stopPropagation();
                          openFixModal(row);
                        }}
                      >
                        Fix it
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {loading && <IssuesTableRowsSkeleton rows={5} />}
            </tbody>
          </table>
        </div>
        
        {hasMore && (
          <div className="px-5 py-3 border-t border-dashed border-[#3A4352] flex flex-wrap items-center justify-between gap-3">
            <span className="text-[0.875rem] font-semibold text-[#D5DAE1]">{`Showing Rows 1 to ${(data?.length || 0).toLocaleString()} of ${(pagination?.total || 0).toLocaleString()}`}</span>
            <button
              className="bb-btn-gray px-4 py-1.5 text-[0.8125rem] disabled:opacity-50 flex items-center justify-center gap-2"
              onClick={onLoadMore}
              disabled={loading}
            >
              {loading ? 'Loading...' : `Load More (${pagination?.total - data?.length || 0} remaining)`}
            </button>
          </div>
        )}
      </div>

      {/* Fix It Modal for Ranking issues */}
      <AnimatePresence>
        {isFixModalOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className="bg-[#151922] border border-[#2E3542] rounded-[0.6906rem] w-full max-w-lg mx-2 p-5 shadow-xl"
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
            >
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="m-0 text-[1.0563rem] leading-tight font-bold text-[#F8FAFC]">Fix Ranking Issues</h2>
                  <p className="text-xs text-gray-400 mt-0.5">
                    ASIN: <span className="font-mono">{fixContext.asin}</span>
                    {fixContext.sku && (
                      <>
                        {' · '}
                        SKU: <span className="font-mono">{fixContext.sku}</span>
                      </>
                    )}
                  </p>
                </div>
                <button
                  className="text-gray-400 hover:text-gray-200 text-xs"
                  onClick={closeFixModal}
                >
                  Close
                </button>
              </div>

              <form className="space-y-3" onSubmit={handleFixSubmit}>
                {fixContext.attributeKey === 'title' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1">
                      New Title
                    </label>
                    <input
                      type="text"
                      className="w-full px-2 py-1.5 rounded border border-[#2E3542] bg-[#151922] text-xs text-gray-100 focus:outline-none focus:border-[#E5484D] focus:ring-1 focus:ring-[#E5484D]"
                      placeholder="Enter optimized product title"
                      value={fixForm.title}
                      onChange={(e) => setFixForm(prev => ({ ...prev, title: e.target.value }))}
                    />
                    {titleSuggestions.length > 0 && (
                      <div className="mt-2 space-y-1">
                        <p className="text-[0.6875rem] text-gray-400">AI suggestions:</p>
                        <div className="flex flex-col gap-1">
                          {titleSuggestions.map((t, idx) => (
                            <button
                              key={idx}
                              type="button"
                              className="w-full text-left text-[0.6875rem] px-2 py-1 rounded border border-[#2E3542] bg-[#151922] hover:border-[#E5484D] hover:bg-[#1B202A] text-gray-100"
                              onClick={() => {
                                setFixForm(prev => ({ ...prev, title: t }));
                                setTitleSuggestions([]);
                              }}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {generateTitleError && (
                      <p className="mt-2 text-xs text-amber-400" role="alert">
                        {generateTitleError}
                      </p>
                    )}
                  </div>
                )}

                {fixContext.attributeKey === 'description' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1">
                      New Description
                    </label>
                    <textarea
                      rows={4}
                      className="w-full px-2 py-1.5 rounded border border-[#2E3542] bg-[#151922] text-xs text-gray-100 focus:outline-none focus:border-[#E5484D] focus:ring-1 focus:ring-[#E5484D] resize-y"
                      placeholder="Enter optimized product description"
                      value={fixForm.description}
                      onChange={(e) => setFixForm(prev => ({ ...prev, description: e.target.value }))}
                    />
                    {generateTitleError && (
                      <p className="mt-2 text-xs text-amber-400" role="alert">
                        {generateTitleError}
                      </p>
                    )}
                  </div>
                )}

                {fixContext.attributeKey === 'bulletpoints' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1">
                      New Bullet Points
                    </label>
                    <div className="space-y-2">
                      {(Array.isArray(fixForm.bulletpoints) ? fixForm.bulletpoints : [fixForm.bulletpoints || '']).map((bullet, idx) => (
                        <div key={idx} className="flex gap-1.5 items-start">
                          <span className="text-gray-500 text-xs mt-2 shrink-0">{idx + 1}.</span>
                          <textarea
                            rows={2}
                            className="flex-1 px-2 py-1.5 rounded border border-[#2E3542] bg-[#151922] text-xs text-gray-100 focus:outline-none focus:border-[#E5484D] focus:ring-1 focus:ring-[#E5484D] resize-y min-h-[60px]"
                            placeholder={`Bullet point ${idx + 1}`}
                            value={bullet}
                            onChange={(e) => setFixForm(prev => ({
                              ...prev,
                              bulletpoints: (prev.bulletpoints || ['']).map((b, i) => i === idx ? e.target.value : b)
                            }))}
                          />
                        </div>
                      ))}
                      <button
                        type="button"
                        className="text-xs text-[#F2686C] hover:text-[#E5484D] font-medium"
                        onClick={() => setFixForm(prev => ({
                          ...prev,
                          bulletpoints: [...(Array.isArray(prev.bulletpoints) ? prev.bulletpoints : [prev.bulletpoints || '']), '']
                        }))}
                      >
                        + Add more
                      </button>
                    </div>
                    {generateTitleError && (
                      <p className="mt-2 text-xs text-amber-400" role="alert">
                        {generateTitleError}
                      </p>
                    )}
                  </div>
                )}

                {fixContext.attributeKey === 'backend' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1">
                      Backend Keywords
                    </label>
                    <textarea
                      rows={4}
                      className="w-full px-2 py-1.5 rounded border border-[#2E3542] bg-[#151922] text-xs text-gray-100 focus:outline-none focus:border-[#E5484D] focus:ring-1 focus:ring-[#E5484D] resize-y"
                      placeholder="Enter backend search keywords (comma or newline separated)"
                      value={fixForm.backendKeywords ?? ''}
                      onChange={(e) => setFixForm(prev => ({ ...prev, backendKeywords: e.target.value }))}
                    />
                    {generateTitleError && (
                      <p className="mt-2 text-xs text-amber-400" role="alert">
                        {generateTitleError}
                      </p>
                    )}
                  </div>
                )}

                {applyError && (
                  <p className="text-xs text-amber-400" role="alert">
                    {applyError}
                  </p>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    className="bb-btn-gray px-3.5 py-1.5 text-[0.8125rem]"
                    onClick={closeFixModal}
                    disabled={applyLoading}
                  >
                    Cancel
                  </button>
                  {(fixContext.attributeKey === 'title' || fixContext.attributeKey === 'description' || fixContext.attributeKey === 'bulletpoints' || fixContext.attributeKey === 'backend') && (
                    <button
                      type="button"
                      className="bb-btn-gray px-3.5 py-1.5 text-[0.8125rem]"
                      onClick={
                        fixContext.attributeKey === 'title'
                          ? handleGenerateTitle
                          : fixContext.attributeKey === 'description'
                            ? handleGenerateDescription
                            : fixContext.attributeKey === 'backend'
                              ? handleGenerateBackendKeywords
                              : handleGenerateBulletPoints
                      }
                      disabled={generateTitleLoading || applyLoading}
                    >
                      {generateTitleLoading ? 'Generating…' : 'Generate'}
                    </button>
                  )}
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 text-[0.8125rem] font-semibold rounded-lg bg-[#E5484D] text-white hover:bg-[#DC3E42] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={applyLoading}
                  >
                    {applyLoading ? 'Applying…' : 'Apply changes'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Apply success notification popup */}
      <AnimatePresence>
        {applySuccessMessage && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="fixed top-4 right-4 z-[60] p-3 rounded-lg shadow-lg max-w-sm border border-[rgba(18,183,106,0.35)] bg-[#151922]"
          >
            <div className="flex items-center gap-2">
              <CheckCircle className="w-5 h-5 shrink-0 text-green-400" />
              <p className="text-sm text-gray-100">
                {applySuccessMessage}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

const ConversionTableSection = ({ data, buyBoxData, pagination, loading, onLoadMore }) => {
  const navigate = useNavigate();

  const productInfoMap = useMemo(() => buildProductInfoMap(data), [data]);

  const flattenData = useMemo(() => {
    const getFormattedErrors = (item) => {
      const sections = [
        ['Images', item.imageResultErrorData],
        ['Videos', item.videoResultErrorData],
        ['Rating', item.productStarRatingResultErrorData],
        ['Buy Box', item.productsWithOutBuyboxErrorData],
        ['A Plus', item.aplusErrorData],
        ['Brand Story', item.brandStoryErrorData]
      ];

      return sections
        .filter(([_, value]) => value)
        .map(([label, errorObj]) => ({
          heading: label,
          subheading: errorObj.type || 'Issue',
          message: errorObj.Message,
          solution: errorObj.HowToSolve
        }));
    };

    const conversionErrors = (data || []).flatMap((item) => {
      const sku = item.sku || '';

      return getFormattedErrors(item).map((err) => ({
        asin: item.asin,
        sku: sku,
        title: item.Title || 'N/A',
        issueHeading: `${err.heading} | ${err.subheading}`,
        message: err.message,
        solution: err.solution
      }));
    });

    const buyboxErrors = [];
    if (Array.isArray(buyBoxData)) {
      buyBoxData.forEach((item) => {
        // Backend now pre-filters and paginates buybox issues, so we just need to format them
        // Support both old format (childAsin/parentAsin) and new format (asin directly)
        const asin = item.asin || item.childAsin || item.parentAsin;
        if (!asin) return;
        
        // Backend already filters for buyBoxPercentage === 0 || < 50, but check anyway for safety
        const buyBoxPct = item.buyBoxPercentage;
        if (buyBoxPct !== 0 && buyBoxPct >= 50) return;
        
        const productDetails = productInfoMap.get(asin);
        const productTitle = item.Title || productDetails?.Title || productDetails?.name || 'N/A';
        const sku = item.sku || productDetails?.sku || '';

        let issueHeading, message, solution;
        if (buyBoxPct === 0) {
          issueHeading = 'Buy Box | No Buy Box';
          message = `This product has 0% Buy Box ownership. With ${item.pageViews || 0} page views and ${item.sessions || 0} sessions, you're losing potential sales to competitors who own the Buy Box.`;
          solution = 'Review your pricing strategy and ensure it\'s competitive. Check for pricing errors, verify your seller metrics, and consider using repricing tools.';
        } else {
          issueHeading = 'Buy Box | Low Buy Box Percentage';
          message = `This product has only ${buyBoxPct.toFixed(1)}% Buy Box ownership. A significant portion of potential sales are going to competitors.`;
          solution = 'Improve your Buy Box percentage by optimizing pricing, maintaining competitive shipping, and improving seller metrics.';
        }

        buyboxErrors.push({ asin, sku, title: productTitle, issueHeading, message, solution });
      });
    }

    const filteredConversionErrors = conversionErrors.filter(
      err => !err.issueHeading.includes('Buy Box')
    );

    return [...filteredConversionErrors, ...buyboxErrors];
  }, [data, buyBoxData, productInfoMap]);

  const hasMore = pagination?.hasMore ?? false;

  return (
    <motion.div 
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.1 }}
      className="mb-2"
    >
      <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b border-dashed border-[#3A4352]">
          <div className="flex items-center gap-3">
            <LineChart className="w-5 h-5 text-[#F2686C] flex-shrink-0" />
            <div>
              <h2 className="m-0 mb-1 text-[1.0563rem] leading-tight font-bold text-[#F8FAFC]">Conversion Optimization</h2>
              <p className="m-0 text-[0.7719rem] text-[#6F7887]">Enhance product appeal and customer conversion rates</p>
            </div>
          </div>
        </div>
        
        <div className="w-full px-4 pt-3 pb-2">
          <table className="bb-table w-full table-fixed">
            <thead>
              <tr>
                <th className="text-left w-48">ASIN/SKU</th>
                <th className="text-left w-1/5">Product Title</th>
                <th className="text-left w-2/5">Issue Details</th>
                <th className="text-left w-1/3">Solution</th>
              </tr>
            </thead>
            <tbody>
              {flattenData.map((row, idx) => (
                <tr 
                  key={idx} 
                  role="button"
                  tabIndex={0}
                  onClick={() => row.asin && navigate(`/seller-central-checker/${row.asin}`)}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && row.asin) { e.preventDefault(); navigate(`/seller-central-checker/${row.asin}`); } }}
                  className="cursor-pointer transition-colors"
                >
                  <td className="align-top w-48">
                    <div className="min-w-0 rounded-lg border border-dashed border-[#3A4352] p-2 text-[0.7813rem] text-[#9AA4B2]">
                      <div className="break-words" title={row.asin}><b className="font-semibold text-[#D5DAE1]">ASIN:</b> <span className="text-[#E5484D]">{row.asin}</span></div>
                      {row.sku && (
                        <div className="mt-1 break-words" title={row.sku}><b className="font-semibold text-[#D5DAE1]">SKU:</b> <span className="text-[#E5484D]">{row.sku}</span></div>
                      )}
                    </div>
                  </td>
                  <td className="align-top">
                    <span className="block font-bold text-[#F8FAFC] text-[0.875rem] leading-snug break-words">{row.title}</span>
                  </td>
                  <td className="align-top">
                    <div className="space-y-1.5">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold border bg-[rgba(46,144,250,0.14)] text-[#2E90FA] border-[rgba(46,144,250,0.35)]">
                        {row.issueHeading}
                      </span>
                      <p className="m-0 text-[0.875rem] text-[#D5DAE1] leading-relaxed break-words">
                        <FormattedMessage message={row.message} />
                      </p>
                    </div>
                  </td>
                  <td className="align-top">
                    <p className="m-0 text-[0.875rem] text-[#12B76A] bg-[rgba(18,183,106,0.10)] px-3 py-2 rounded-lg border border-[rgba(18,183,106,0.35)] leading-relaxed break-words">{row.solution}</p>
                  </td>
                </tr>
              ))}
              {loading && <IssuesTableRowsSkeleton rows={5} />}
            </tbody>
          </table>
        </div>
        
        {hasMore && (
          <div className="px-5 py-3 border-t border-dashed border-[#3A4352] flex flex-wrap items-center justify-between gap-3">
            <span className="text-[0.875rem] font-semibold text-[#D5DAE1]">{`Showing Rows 1 to ${(data?.length || 0).toLocaleString()} of ${(pagination?.total || 0).toLocaleString()}`}</span>
            <button
              className="bb-btn-gray px-4 py-1.5 text-[0.8125rem] disabled:opacity-50 flex items-center justify-center gap-2"
              onClick={onLoadMore}
              disabled={loading}
            >
              {loading ? 'Loading...' : `Load More (${pagination?.total - data?.length || 0} remaining)`}
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
};

const InventoryTableSection = ({ data, pagination, loading, onLoadMore }) => {
  const navigate = useNavigate();

  const flattenedData = useMemo(() => {
    const extractInventoryErrors = (item) => {
      const errorRows = [];
      const defaultSku = item.sku || '';

      if (item.inventoryPlanningErrorData) {
        const planning = item.inventoryPlanningErrorData;
        if (planning.longTermStorageFees?.status === "Error") {
          errorRows.push({
            asin: item.asin,
            sku: defaultSku,
            title: item.Title || 'N/A',
            issueHeading: 'Inventory Planning | Long-Term Storage Fees',
            message: planning.longTermStorageFees.Message,
            solution: planning.longTermStorageFees.HowToSolve
          });
        }
        if (planning.unfulfillable?.status === "Error") {
          errorRows.push({
            asin: item.asin,
            sku: defaultSku,
            title: item.Title || 'N/A',
            issueHeading: 'Inventory Planning | Unfulfillable Inventory',
            message: planning.unfulfillable.Message,
            solution: planning.unfulfillable.HowToSolve
          });
        }
      }

      if (item.strandedInventoryErrorData) {
        errorRows.push({
          asin: item.asin,
          sku: defaultSku,
          title: item.Title || 'N/A',
          issueHeading: 'Stranded Inventory | Product Not Listed',
          message: item.strandedInventoryErrorData.Message,
          solution: item.strandedInventoryErrorData.HowToSolve
        });
      }

      if (item.inboundNonComplianceErrorData) {
        errorRows.push({
          asin: item.asin,
          sku: defaultSku,
          title: item.Title || 'N/A',
          issueHeading: 'Inbound Non-Compliance | Shipment Issue',
          message: item.inboundNonComplianceErrorData.Message,
          solution: item.inboundNonComplianceErrorData.HowToSolve
        });
      }

      if (item.replenishmentErrorData) {
        if (Array.isArray(item.replenishmentErrorData)) {
          item.replenishmentErrorData.forEach(error => {
            const sku = error.sku || defaultSku;
            errorRows.push({
              asin: item.asin,
              sku: sku,
              title: item.Title || 'N/A',
              issueHeading: `Replenishment | Low Inventory Risk`,
              message: error.Message,
              solution: error.HowToSolve,
              recommendedReplenishmentQty: error.recommendedReplenishmentQty || error.data || null
            });
          });
        } else {
          const sku = item.replenishmentErrorData.sku || defaultSku;
          errorRows.push({
            asin: item.asin,
            sku: sku,
            title: item.Title || 'N/A',
            issueHeading: `Replenishment | Low Inventory Risk`,
            message: item.replenishmentErrorData.Message,
            solution: item.replenishmentErrorData.HowToSolve,
            recommendedReplenishmentQty: item.replenishmentErrorData.recommendedReplenishmentQty || item.replenishmentErrorData.data || null
          });
        }
      }

      return errorRows;
    };

    return (data || []).flatMap(extractInventoryErrors);
  }, [data]);

  const hasMore = pagination?.hasMore ?? false;

  return (
    <motion.div 
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.2 }}
      className="mb-2"
    >
      <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b border-dashed border-[#3A4352]">
          <div className="flex items-center gap-3">
            <Box className="w-5 h-5 text-[#F2686C] flex-shrink-0" />
            <div>
              <h2 className="m-0 mb-1 text-[1.0563rem] leading-tight font-bold text-[#F8FAFC]">Inventory Management</h2>
              <p className="m-0 text-[0.7719rem] text-[#6F7887]">Manage inventory levels and warehouse operations</p>
            </div>
          </div>
        </div>
        
        <div className="w-full px-4 pt-3 pb-2">
          <table className="bb-table w-full table-fixed">
            <thead>
              <tr>
                <th className="text-left w-48">ASIN/SKU</th>
                <th className="text-left w-1/5">Product Title</th>
                <th className="text-left w-2/5">Issue Details</th>
                <th className="text-left w-1/3">Solution</th>
              </tr>
            </thead>
            <tbody>
              {flattenedData.map((row, idx) => (
                <tr 
                  key={idx} 
                  role="button"
                  tabIndex={0}
                  onClick={() => row.asin && navigate(`/seller-central-checker/${row.asin}`)}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && row.asin) { e.preventDefault(); navigate(`/seller-central-checker/${row.asin}`); } }}
                  className="cursor-pointer transition-colors"
                >
                  <td className="align-top w-48">
                    <div className="min-w-0 rounded-lg border border-dashed border-[#3A4352] p-2 text-[0.7813rem] text-[#9AA4B2]">
                      <div className="break-words" title={row.asin}><b className="font-semibold text-[#D5DAE1]">ASIN:</b> <span className="text-[#E5484D]">{row.asin}</span></div>
                      {row.sku && (
                        <div className="mt-1 break-words" title={row.sku}><b className="font-semibold text-[#D5DAE1]">SKU:</b> <span className="text-[#E5484D]">{row.sku}</span></div>
                      )}
                    </div>
                  </td>
                  <td className="align-top">
                    <span className="block font-bold text-[#F8FAFC] text-[0.875rem] leading-snug break-words">{row.title}</span>
                  </td>
                  <td className="align-top">
                    <div className="space-y-1.5">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold border bg-[rgba(245,165,36,0.14)] text-[#F5A524] border-[rgba(245,165,36,0.35)]">
                        {row.issueHeading}
                      </span>
                      <p className="m-0 text-[0.875rem] text-[#D5DAE1] leading-relaxed break-words">
                        <FormattedMessage message={row.message} />
                        {row.recommendedReplenishmentQty !== null && row.recommendedReplenishmentQty !== undefined && row.recommendedReplenishmentQty > 0 && (
                          <>
                            <br />
                            <strong className="text-[#F8FAFC] mt-1 block">Recommended Restock Quantity: {row.recommendedReplenishmentQty} units</strong>
                          </>
                        )}
                      </p>
                    </div>
                  </td>
                  <td className="align-top">
                    <p className="m-0 text-[0.875rem] text-[#12B76A] bg-[rgba(18,183,106,0.10)] px-3 py-2 rounded-lg border border-[rgba(18,183,106,0.35)] leading-relaxed break-words">{row.solution}</p>
                  </td>
                </tr>
              ))}
              {loading && <IssuesTableRowsSkeleton rows={5} />}
            </tbody>
          </table>
        </div>
        
        {hasMore && (
          <div className="px-5 py-3 border-t border-dashed border-[#3A4352] flex flex-wrap items-center justify-between gap-3">
            <span className="text-[0.875rem] font-semibold text-[#D5DAE1]">{`Showing Rows 1 to ${(data?.length || 0).toLocaleString()} of ${(pagination?.total || 0).toLocaleString()}`}</span>
            <button
              className="bb-btn-gray px-4 py-1.5 text-[0.8125rem] disabled:opacity-50 flex items-center justify-center gap-2"
              onClick={onLoadMore}
              disabled={loading}
            >
              {loading ? 'Loading...' : `Load More (${pagination?.total - data?.length || 0} remaining)`}
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
};

const OptimizationDashboard = () => {
  const dispatch = useDispatch();
  const [searchParams] = useSearchParams();
  const filterParam = searchParams.get('filter');
  
  // Get paginated state from Redux
  const summary = useSelector((state) => state.pageData?.issuesPaginated?.summary);
  const ranking = useSelector((state) => state.pageData?.issuesPaginated?.ranking);
  const conversion = useSelector((state) => state.pageData?.issuesPaginated?.conversion);
  const inventory = useSelector((state) => state.pageData?.issuesPaginated?.inventory);
  
  const getInitialFilter = () => {
    if (!filterParam) return "All";
    const filterMap = {
      'Ranking': 'Ranking',
      'Conversion': 'Conversion',
      'Inventory': 'Inventory',
    };
    return filterMap[filterParam] || "All";
  };
  
  const [issuesSelectedOption, setIssuesSelectedOption] = useState(getInitialFilter());
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false);
  const categoryDropdownRef = useRef(null);
  
  // Track which categories have been fetched to prevent re-fetching
  const fetchedCategoriesRef = useRef({ ranking: false, conversion: false, inventory: false });

  // Fetch summary on mount
  useEffect(() => {
    dispatch(fetchIssuesSummary());
  }, [dispatch]);

  // Fetch category-specific data when filter changes or on mount
  useEffect(() => {
    if (issuesSelectedOption === 'All' || issuesSelectedOption === 'Ranking') {
      if (!fetchedCategoriesRef.current.ranking) {
        fetchedCategoriesRef.current.ranking = true;
        dispatch(fetchRankingIssues({ page: 1, limit: 10 }));
      }
    }
    if (issuesSelectedOption === 'All' || issuesSelectedOption === 'Conversion') {
      if (!fetchedCategoriesRef.current.conversion) {
        fetchedCategoriesRef.current.conversion = true;
        dispatch(fetchConversionIssues({ page: 1, limit: 10 }));
      }
    }
    if (issuesSelectedOption === 'All' || issuesSelectedOption === 'Inventory') {
      if (!fetchedCategoriesRef.current.inventory) {
        fetchedCategoriesRef.current.inventory = true;
        dispatch(fetchInventoryIssues({ page: 1, limit: 10 }));
      }
    }
  }, [dispatch, issuesSelectedOption]);

  useEffect(() => {
    if (filterParam) {
      const filterMap = {
        'Ranking': 'Ranking',
        'Conversion': 'Conversion',
        'Inventory': 'Inventory',
      };
      const newFilter = filterMap[filterParam] || "All";
      setIssuesSelectedOption(newFilter);
    }
  }, [filterParam]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (categoryDropdownRef.current && !categoryDropdownRef.current.contains(event.target)) {
        setShowCategoryDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Load more handlers
  const handleLoadMoreRanking = useCallback(() => {
    const nextPage = (ranking.pagination?.page || 1) + 1;
    dispatch(fetchRankingIssues({ page: nextPage, limit: 10, append: true }));
  }, [dispatch, ranking.pagination?.page]);

  const handleLoadMoreConversion = useCallback(() => {
    const nextPage = (conversion.pagination?.page || 1) + 1;
    dispatch(fetchConversionIssues({ page: nextPage, limit: 10, append: true }));
  }, [dispatch, conversion.pagination?.page]);

  const handleLoadMoreInventory = useCallback(() => {
    const nextPage = (inventory.pagination?.page || 1) + 1;
    dispatch(fetchInventoryIssues({ page: nextPage, limit: 10, append: true }));
  }, [dispatch, inventory.pagination?.page]);

  // Get counts from summary
  const rankingIssues = summary.data?.totalRankingErrors || 0;
  const conversionIssues = summary.data?.totalConversionErrors || 0;
  const inventoryIssues = summary.data?.totalInventoryErrors || 0;
  const totalIssues = rankingIssues + conversionIssues + inventoryIssues;
  
  const isInitialLoading = summary.loading && !summary.data;

  if (isInitialLoading) {
    return <IssuesCategoryPageSkeleton />;
  }

  return (
    <div className="min-h-screen bg-[#0E1116]">
      {/* Header Section */}
      <div className="bg-[#151922] border border-[#2E3542] rounded-[0.6906rem] mb-3">
        <div className="px-5 py-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
            <div className="relative z-10">
              <div className="flex items-center gap-2 mb-1">
                <Layers className="w-5 h-5 text-[#F2686C]" />
                <h1 data-keep-title className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC]">
                  Category Issues
                </h1>
              </div>
              <p className="m-0 text-[0.7719rem] text-[#6F7887]">Detailed breakdown of issues by category</p>
              {totalIssues > 0 && (
                <div className="flex items-center gap-1 mt-1.5 text-[0.8125rem] text-[#F5A524]">
                  <AlertTriangle className="w-3 h-3" />
                  <span>Action required</span>
                </div>
              )}
            </div>
            
            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-[1.3rem] leading-none font-bold text-[#F5A524] mb-1">
                  {totalIssues}
                </div>
                <div className="text-[0.875rem] text-[#D5DAE1] font-semibold">Total Issues</div>
                <div className="text-[0.8125rem] text-[#6F7887] mt-0.5">(Ranking + Conversion + Inventory)</div>
              </div>
              <div className="w-12 h-12 rounded-lg flex items-center justify-center border border-[rgba(229,72,77,0.35)] bg-[rgba(229,72,77,0.12)]">
                <Layers className="w-6 h-6 text-[#F2686C]" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="px-2 py-2">
        {/* Filter Section */}
        <div className="mb-2">
          <div className="bg-[#1B202A] rounded-lg border border-dashed border-[#3A4352] p-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h3 className="m-0 mb-0.5 text-[0.8938rem] font-bold text-[#F8FAFC]">Filter Issues</h3>
                <p className="m-0 text-[0.875rem] text-[#6F7887]">Choose a category to view specific issues</p>
              </div>
              
              <div className="relative" ref={categoryDropdownRef}>
                <button
                  className="bb-btn-gray flex items-center justify-between gap-2 px-3.5 py-2 text-[0.8125rem] min-w-[160px]"
                  onClick={() => setShowCategoryDropdown(!showCategoryDropdown)}
                >
                  <div className="flex items-center gap-1.5">
                    <Filter className="w-3.5 h-3.5" />
                    <span>{issuesSelectedOption}</span>
                  </div>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${showCategoryDropdown ? 'rotate-180' : ''}`} />
                </button>
                
                <AnimatePresence>
                  {showCategoryDropdown && (
                    <motion.div
                      initial={{ opacity: 0, y: -10, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -10, scale: 0.95 }}
                      transition={{ duration: 0.2 }}
                      className="absolute top-full right-0 mt-1.5 w-56 bg-[#1B202A] border border-[#2E3542] rounded-xl shadow-xl z-50 overflow-hidden"
                    >
                      <div className="py-1">
                        <div className="px-3 py-2 text-[0.8125rem] font-semibold text-[#9AA4B2] bg-[#151922] border-b border-[#2E3542]">
                          Issue Categories
                        </div>
                        {["All", "Ranking", "Conversion", "Inventory"].map((option) => (
                          <button
                            key={option}
                            className={`w-full text-left px-3 py-2 text-[0.8125rem] hover:bg-[#242A35] transition-colors ${
                              issuesSelectedOption === option 
                                ? 'bg-[rgba(229,72,77,0.12)] text-[#F2686C] font-semibold' 
                                : 'text-[#D5DAE1] hover:text-[#F8FAFC]'
                            }`}
                            onClick={() => {
                              setIssuesSelectedOption(option);
                              setShowCategoryDropdown(false);
                            }}
                          >
                            {option}
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>

        {/* Tables based on selection */}
        <div className="space-y-2">
          {issuesSelectedOption === "All" ? (
            <>
              {(rankingIssues > 0 || ranking.data?.length > 0) && (
                <RankingTableSection 
                  data={ranking.data} 
                  pagination={ranking.pagination}
                  loading={ranking.loading}
                  onLoadMore={handleLoadMoreRanking}
                />
              )}
              {(conversionIssues > 0 || conversion.data?.length > 0) && (
                <ConversionTableSection 
                  data={conversion.data} 
                  buyBoxData={conversion.buyBoxData}
                  pagination={conversion.pagination}
                  loading={conversion.loading}
                  onLoadMore={handleLoadMoreConversion}
                />
              )}
              {(inventoryIssues > 0 || inventory.data?.length > 0) && (
                <InventoryTableSection 
                  data={inventory.data}
                  pagination={inventory.pagination}
                  loading={inventory.loading}
                  onLoadMore={handleLoadMoreInventory}
                />
              )}
              {totalIssues === 0 && !isInitialLoading && (
                <motion.div 
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="bg-[#151922] rounded-[0.6906rem] border border-dashed border-[#3A4352] p-8 text-center"
                >
                  <div className="w-16 h-16 bg-[rgba(18,183,106,0.14)] rounded-full flex items-center justify-center mb-4 mx-auto border border-[rgba(18,183,106,0.35)]">
                    <Activity className="w-8 h-8 text-[#12B76A]" />
                  </div>
                  <h3 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC] mb-1">No Issues Found</h3>
                  <p className="m-0 text-[0.7719rem] text-[#6F7887]">Your products are performing excellently across all categories!</p>
                </motion.div>
              )}
            </>
          ) : issuesSelectedOption === "Ranking" ? (
            rankingIssues > 0 || ranking.data?.length > 0 ? (
              <RankingTableSection 
                data={ranking.data} 
                pagination={ranking.pagination}
                loading={ranking.loading}
                onLoadMore={handleLoadMoreRanking}
              />
            ) : (
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-[#151922] rounded-[0.6906rem] border border-dashed border-[#3A4352] p-8 text-center"
              >
                <div className="w-16 h-16 bg-[rgba(18,183,106,0.14)] rounded-full flex items-center justify-center mb-4 mx-auto border border-[rgba(18,183,106,0.35)]">
                  <TrendingUp className="w-8 h-8 text-[#12B76A]" />
                </div>
                <h3 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC] mb-1">No Ranking Issues</h3>
                <p className="m-0 text-[0.7719rem] text-[#6F7887]">Your products have optimal ranking performance!</p>
              </motion.div>
            )
          ) : issuesSelectedOption === "Conversion" ? (
            conversionIssues > 0 || conversion.data?.length > 0 ? (
              <ConversionTableSection 
                data={conversion.data} 
                buyBoxData={conversion.buyBoxData}
                pagination={conversion.pagination}
                loading={conversion.loading}
                onLoadMore={handleLoadMoreConversion}
              />
            ) : (
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-[#151922] rounded-[0.6906rem] border border-dashed border-[#3A4352] p-8 text-center"
              >
                <div className="w-16 h-16 bg-[rgba(18,183,106,0.14)] rounded-full flex items-center justify-center mb-4 mx-auto border border-[rgba(18,183,106,0.35)]">
                  <LineChart className="w-8 h-8 text-[#12B76A]" />
                </div>
                <h3 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC] mb-1">No Conversion Issues</h3>
                <p className="m-0 text-[0.7719rem] text-[#6F7887]">Your products have excellent conversion optimization!</p>
              </motion.div>
            )
          ) : issuesSelectedOption === "Inventory" ? (
            inventoryIssues > 0 || inventory.data?.length > 0 ? (
              <InventoryTableSection 
                data={inventory.data}
                pagination={inventory.pagination}
                loading={inventory.loading}
                onLoadMore={handleLoadMoreInventory}
              />
            ) : (
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-[#151922] rounded-[0.6906rem] border border-dashed border-[#3A4352] p-8 text-center"
              >
                <div className="w-16 h-16 bg-[rgba(18,183,106,0.14)] rounded-full flex items-center justify-center mb-4 mx-auto border border-[rgba(18,183,106,0.35)]">
                  <Box className="w-8 h-8 text-[#12B76A]" />
                </div>
                <h3 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC] mb-1">No Inventory Issues</h3>
                <p className="m-0 text-[0.7719rem] text-[#6F7887]">Your inventory management is performing perfectly!</p>
              </motion.div>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default OptimizationDashboard;
