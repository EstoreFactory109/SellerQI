import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  CheckCircle, 
  XCircle, 
  ChevronDown, 
  ChevronUp,
  AlertCircle,
  BarChart3,
  FileText,
  Tag
} from 'lucide-react';

export default function AnalysisReport({ analysisResults }) {
  const [expandedSections, setExpandedSections] = useState({});

  const toggleSection = (section) => {
    setExpandedSections(prev => ({
      ...prev,
      [section]: !prev[section]
    }));
  };

  // Helper function to check if a section has errors
  const hasSectionErrors = (sectionData) => {
    if (!sectionData) return false;
    const checks = ['charLim', 'RestictedWords', 'checkSpecialCharacters', 'dublicateWords', 'wordRepetition', 'capitalization'];
    return checks.some(check => sectionData[check]?.status === 'Error');
  };

  // Check which sections have errors
  const titleHasErrors = hasSectionErrors(analysisResults?.ranking?.TitleResult);
  const bulletsHasErrors = hasSectionErrors(analysisResults?.ranking?.BulletPoints);
  const descriptionHasErrors = hasSectionErrors(analysisResults?.ranking?.Description);
  const backendKeywordsHasErrors = hasSectionErrors(analysisResults?.backendKeywords);

  if (!analysisResults) return null;

  return (
    <motion.div
      id="analysis-results"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      style={{ marginTop: '9px', background: '#151922', borderRadius: '5.4px', border: '1px solid #2E3542', padding: '10.8px' }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3 pb-3 border-b" style={{ borderColor: '#2E3542' }}>
        <div>
          <div className="flex items-center gap-2 mb-1">
            {analysisResults.totalErrors === 0 ? (
              <CheckCircle className="w-4 h-4" style={{ color: '#F2686C' }} />
            ) : (
              <AlertCircle className="w-4 h-4" style={{ color: '#F2686C' }} />
            )}
            <h2 className="text-sm font-bold uppercase tracking-wide" style={{ color: '#F8FAFC' }}>
              Analysis Report
            </h2>
          </div>
          <p className="text-[0.6875rem] ml-6" style={{ color: '#9AA4B2' }}>
            {analysisResults.totalErrors === 0 
              ? '🎉 Excellent! Your product listing is fully optimized with no errors.' 
              : `⚠️ Found ${analysisResults.totalErrors} error(s) that need your attention.`}
          </p>
        </div>
        <div className="px-3 py-1 rounded-lg font-bold text-xs" style={{
          background: analysisResults.totalErrors === 0 
            ? 'rgba(242, 104, 108, 0.2)' 
            : 'rgba(242, 104, 108, 0.2)',
          color: analysisResults.totalErrors === 0 ? '#F2686C' : '#F2686C',
          border: `1px solid ${analysisResults.totalErrors === 0 ? 'rgba(242, 104, 108, 0.3)' : 'rgba(242, 104, 108, 0.3)'}`
        }}>
          {analysisResults.totalErrors === 0 ? '✓ All Good' : `✗ ${analysisResults.totalErrors} Error(s)`}
        </div>
      </div>

      {/* Title Results */}
      {analysisResults.ranking?.TitleResult && (
        <div className="mb-2 rounded-lg p-1" style={{ 
          border: `1px solid ${titleHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`, 
          background: titleHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#1B202A'
        }}>
          <button
            onClick={() => toggleSection('title')}
            className="w-full flex items-center justify-between p-2 rounded-lg transition-all duration-300"
            style={{ 
              background: titleHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922',
              border: `1px solid ${titleHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`
            }}
            onMouseEnter={(e) => e.currentTarget.style.background = titleHasErrors ? 'rgba(242, 104, 108, 0.15)' : '#1B202A'}
            onMouseLeave={(e) => e.currentTarget.style.background = titleHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922'}
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4" style={{ color: titleHasErrors ? '#F2686C' : '#F2686C' }} />
              <div>
                <h3 className="text-xs font-bold" style={{ color: '#F8FAFC' }}>Product Title</h3>
                {titleHasErrors && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.625rem] font-bold mt-0.5" style={{ background: 'rgba(242, 104, 108, 0.2)', color: '#F2686C' }}>
                    <XCircle className="w-2.5 h-2.5" />
                    Has Errors
                  </span>
                )}
              </div>
            </div>
            {expandedSections.title ? (
              <ChevronUp className="w-3.5 h-3.5 transition-transform" style={{ color: titleHasErrors ? '#F2686C' : '#9AA4B2' }} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 transition-transform" style={{ color: titleHasErrors ? '#F2686C' : '#9AA4B2' }} />
            )}
          </button>
          {expandedSections.title && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-2 space-y-2 pl-1"
            >
              {['charLim', 'RestictedWords', 'checkSpecialCharacters', 'wordRepetition', 'capitalization', 'spelledOutNumbers'].map((check) => {
                const checkResult = analysisResults.ranking.TitleResult[check];
                if (!checkResult) return null;
                // spelledOutNumbers reports a Warning (best practice, not a hard rule)
                const isError = checkResult.status !== 'Success';
                return (
                  <motion.div
                    key={check}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="p-2 rounded-lg"
                    style={{ 
                      background: isError ? 'rgba(242, 104, 108, 0.1)' : 'rgba(242, 104, 108, 0.1)',
                      border: `1px solid ${isError ? 'rgba(242, 104, 108, 0.3)' : 'rgba(242, 104, 108, 0.3)'}`
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {isError ? (
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      ) : (
                        <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      )}
                      <div className="flex-1">
                        <h4 className="font-bold mb-1 text-xs" style={{ color: '#F8FAFC' }}>
                          {check === 'charLim' && 'Character Limit'}
                          {check === 'RestictedWords' && 'Restricted Words'}
                          {check === 'checkSpecialCharacters' && 'Special Characters'}
                          {check === 'wordRepetition' && 'Word Repetition'}
                          {check === 'capitalization' && 'Capitalization'}
                          {check === 'spelledOutNumbers' && 'Number Formatting'}
                        </h4>
                        <p className="text-[0.6875rem] mb-2 leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.Message}</p>
                        {checkResult.HowTOSolve && (
                          <div className="mt-2 pt-2 rounded-lg p-2" style={{ background: '#1B202A', borderTop: '1px solid #2E3542' }}>
                            <p className="text-[0.6875rem] font-semibold mb-1" style={{ color: '#F8FAFC' }}>💡 How to Fix:</p>
                            <p className="text-[0.6875rem] leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.HowTOSolve}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </div>
      )}

      {/* Bullet Points Results */}
      {analysisResults.ranking?.BulletPoints && (
        <div className="mb-2 rounded-lg p-1" style={{ 
          border: `1px solid ${bulletsHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`, 
          background: bulletsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#1B202A'
        }}>
          <button
            onClick={() => toggleSection('bullets')}
            className="w-full flex items-center justify-between p-2 rounded-lg transition-all duration-300"
            style={{ 
              background: bulletsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922',
              border: `1px solid ${bulletsHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`
            }}
            onMouseEnter={(e) => e.currentTarget.style.background = bulletsHasErrors ? 'rgba(242, 104, 108, 0.15)' : '#1B202A'}
            onMouseLeave={(e) => e.currentTarget.style.background = bulletsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922'}
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4" style={{ color: bulletsHasErrors ? '#F2686C' : '#F2686C' }} />
              <div>
                <h3 className="text-xs font-bold" style={{ color: '#F8FAFC' }}>Bullet Points</h3>
                {bulletsHasErrors && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.625rem] font-bold mt-0.5" style={{ background: 'rgba(242, 104, 108, 0.2)', color: '#F2686C' }}>
                    <XCircle className="w-2.5 h-2.5" />
                    Has Errors
                  </span>
                )}
              </div>
            </div>
            {expandedSections.bullets ? (
              <ChevronUp className="w-3.5 h-3.5 transition-transform" style={{ color: bulletsHasErrors ? '#F2686C' : '#9AA4B2' }} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 transition-transform" style={{ color: bulletsHasErrors ? '#F2686C' : '#9AA4B2' }} />
            )}
          </button>
          {expandedSections.bullets && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-2 space-y-2 pl-1"
            >
              {['charLim', 'RestictedWords', 'checkSpecialCharacters'].map((check) => {
                const checkResult = analysisResults.ranking.BulletPoints[check];
                if (!checkResult) return null;
                const isError = checkResult.status === 'Error';
                return (
                  <motion.div
                    key={check}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="p-2 rounded-lg"
                    style={{ 
                      background: isError ? 'rgba(242, 104, 108, 0.1)' : 'rgba(242, 104, 108, 0.1)',
                      border: `1px solid ${isError ? 'rgba(242, 104, 108, 0.3)' : 'rgba(242, 104, 108, 0.3)'}`
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {isError ? (
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      ) : (
                        <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      )}
                      <div className="flex-1">
                        <h4 className="font-bold mb-1 text-xs" style={{ color: '#F8FAFC' }}>
                          {check === 'charLim' && 'Character Limit'}
                          {check === 'RestictedWords' && 'Restricted Words'}
                          {check === 'checkSpecialCharacters' && 'Special Characters'}
                        </h4>
                        <p className="text-[0.6875rem] mb-2 leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.Message}</p>
                        {checkResult.HowTOSolve && (
                          <div className="mt-2 pt-2 rounded-lg p-2" style={{ background: '#1B202A', borderTop: '1px solid #2E3542' }}>
                            <p className="text-[0.6875rem] font-semibold mb-1" style={{ color: '#F8FAFC' }}>💡 How to Fix:</p>
                            <p className="text-[0.6875rem] leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.HowTOSolve}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </div>
      )}

      {/* Description Results */}
      {analysisResults.ranking?.Description && (
        <div className="mb-2 rounded-lg p-1" style={{ 
          border: `1px solid ${descriptionHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`, 
          background: descriptionHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#1B202A'
        }}>
          <button
            onClick={() => toggleSection('description')}
            className="w-full flex items-center justify-between p-2 rounded-lg transition-all duration-300"
            style={{ 
              background: descriptionHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922',
              border: `1px solid ${descriptionHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`
            }}
            onMouseEnter={(e) => e.currentTarget.style.background = descriptionHasErrors ? 'rgba(242, 104, 108, 0.15)' : '#1B202A'}
            onMouseLeave={(e) => e.currentTarget.style.background = descriptionHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922'}
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4" style={{ color: descriptionHasErrors ? '#F2686C' : '#F2686C' }} />
              <div>
                <h3 className="text-xs font-bold" style={{ color: '#F8FAFC' }}>Product Description</h3>
                {descriptionHasErrors && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.625rem] font-bold mt-0.5" style={{ background: 'rgba(242, 104, 108, 0.2)', color: '#F2686C' }}>
                    <XCircle className="w-2.5 h-2.5" />
                    Has Errors
                  </span>
                )}
              </div>
            </div>
            {expandedSections.description ? (
              <ChevronUp className="w-3.5 h-3.5 transition-transform" style={{ color: descriptionHasErrors ? '#F2686C' : '#9AA4B2' }} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 transition-transform" style={{ color: descriptionHasErrors ? '#F2686C' : '#9AA4B2' }} />
            )}
          </button>
          {expandedSections.description && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-2 space-y-2 pl-1"
            >
              {['charLim', 'RestictedWords', 'checkSpecialCharacters'].map((check) => {
                const checkResult = analysisResults.ranking.Description[check];
                if (!checkResult) return null;
                const isError = checkResult.status === 'Error';
                return (
                  <motion.div
                    key={check}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="p-2 rounded-lg"
                    style={{ 
                      background: isError ? 'rgba(242, 104, 108, 0.1)' : 'rgba(242, 104, 108, 0.1)',
                      border: `1px solid ${isError ? 'rgba(242, 104, 108, 0.3)' : 'rgba(242, 104, 108, 0.3)'}`
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {isError ? (
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      ) : (
                        <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      )}
                      <div className="flex-1">
                        <h4 className="font-bold mb-1 text-xs" style={{ color: '#F8FAFC' }}>
                          {check === 'charLim' && 'Character Limit'}
                          {check === 'RestictedWords' && 'Restricted Words'}
                          {check === 'checkSpecialCharacters' && 'Special Characters'}
                          {checkResult.PointNumber && (
                            <span className="font-normal" style={{ color: '#9AA4B2' }}> (Paragraph {checkResult.PointNumber})</span>
                          )}
                        </h4>
                        <p className="text-[0.6875rem] mb-2 leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.Message}</p>
                        {checkResult.HowTOSolve && (
                          <div className="mt-2 pt-2 rounded-lg p-2" style={{ background: '#1B202A', borderTop: '1px solid #2E3542' }}>
                            <p className="text-[0.6875rem] font-semibold mb-1" style={{ color: '#F8FAFC' }}>💡 How to Fix:</p>
                            <p className="text-[0.6875rem] leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.HowTOSolve}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </div>
      )}

      {/* Backend Keywords Results */}
      {analysisResults.backendKeywords && (
        <div className="mb-2 rounded-lg p-1" style={{ 
          border: `1px solid ${backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`, 
          background: backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#1B202A'
        }}>
          <button
            onClick={() => toggleSection('backendKeywords')}
            className="w-full flex items-center justify-between p-2 rounded-lg transition-all duration-300"
            style={{ 
              background: backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922',
              border: `1px solid ${backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.3)' : '#2E3542'}`
            }}
            onMouseEnter={(e) => e.currentTarget.style.background = backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.15)' : '#1B202A'}
            onMouseLeave={(e) => e.currentTarget.style.background = backendKeywordsHasErrors ? 'rgba(242, 104, 108, 0.1)' : '#151922'}
          >
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4" style={{ color: backendKeywordsHasErrors ? '#F2686C' : '#F2686C' }} />
              <div>
                <h3 className="text-xs font-bold" style={{ color: '#F8FAFC' }}>Backend Keywords</h3>
                {backendKeywordsHasErrors && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.625rem] font-bold mt-0.5" style={{ background: 'rgba(242, 104, 108, 0.2)', color: '#F2686C' }}>
                    <XCircle className="w-2.5 h-2.5" />
                    Has Errors
                  </span>
                )}
              </div>
            </div>
            {expandedSections.backendKeywords ? (
              <ChevronUp className="w-3.5 h-3.5 transition-transform" style={{ color: backendKeywordsHasErrors ? '#F2686C' : '#9AA4B2' }} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 transition-transform" style={{ color: backendKeywordsHasErrors ? '#F2686C' : '#9AA4B2' }} />
            )}
          </button>
          {expandedSections.backendKeywords && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-2 space-y-2 pl-1"
            >
              {['charLim', 'dublicateWords'].map((check) => {
                const checkResult = analysisResults.backendKeywords[check];
                if (!checkResult) return null;
                const isError = checkResult.status === 'Error';
                return (
                  <motion.div
                    key={check}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="p-2 rounded-lg"
                    style={{ 
                      background: isError ? 'rgba(242, 104, 108, 0.1)' : 'rgba(242, 104, 108, 0.1)',
                      border: `1px solid ${isError ? 'rgba(242, 104, 108, 0.3)' : 'rgba(242, 104, 108, 0.3)'}`
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {isError ? (
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      ) : (
                        <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                      )}
                      <div className="flex-1">
                        <h4 className="font-bold mb-1 text-xs" style={{ color: '#F8FAFC' }}>
                          {check === 'charLim' && 'Character Limit'}
                          {check === 'dublicateWords' && 'Duplicate Words'}
                        </h4>
                        <p className="text-[0.6875rem] mb-2 leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.Message}</p>
                        {checkResult.HowTOSolve && (
                          <div className="mt-2 pt-2 rounded-lg p-2" style={{ background: '#1B202A', borderTop: '1px solid #2E3542' }}>
                            <p className="text-[0.6875rem] font-semibold mb-1" style={{ color: '#F8FAFC' }}>💡 How to Fix:</p>
                            <p className="text-[0.6875rem] leading-relaxed" style={{ color: '#9AA4B2' }}>{checkResult.HowTOSolve}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </div>
      )}
    </motion.div>
  );
}
