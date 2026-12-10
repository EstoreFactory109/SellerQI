import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  CheckCircle,
  Clock,
  RefreshCw,
  Database,
  ChevronDown,
  ChevronRight,
  Timer,
  AlertTriangle,
  Info,
  ArrowLeft,
  User,
  Eye,
  EyeOff,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { StatCard as SharedStatCard, TabPills } from '../../Components/Shared/index.js';
import './bbConsole.css';

const AdminUserLogDetails = () => {
  const { userId } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [userInfo, setUserInfo] = useState(null);

  // Data states
  const [sessions, setSessions] = useState([]);
  const [stats, setStats] = useState(null);
  const [errorLogs, setErrorLogs] = useState([]);
  const [selectedSession, setSelectedSession] = useState(null);
  const [sessionDetails, setSessionDetails] = useState(null);

  // Filters
  const [activeTab, setActiveTab] = useState('overview');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [expandedErrors, setExpandedErrors] = useState(new Set());

  // Calculate stats from sessions
  const calculateOverallStats = (sessionsData) => {
    if (!sessionsData || !Array.isArray(sessionsData) || sessionsData.length === 0) {
      return {
        totalSessions: 0,
        successfulSessions: 0,
        failedSessions: 0,
        partialSessions: 0,
        successRate: 0,
        avgDuration: 0,
        avgDurationFormatted: 'N/A',
        totalErrors: 0
      };
    }

    let successfulSessions = 0;
    let failedSessions = 0;
    let partialSessions = 0;
    let totalDuration = 0;
    let totalErrors = 0;
    let sessionsWithDuration = 0;
    let totalFunctionSuccessRate = 0;
    let sessionsWithFunctionData = 0;

    sessionsData.forEach((session) => {
      switch (session.sessionStatus) {
        case 'completed':
          successfulSessions++;
          break;
        case 'failed':
          failedSessions++;
          break;
        case 'partial':
          partialSessions++;
          break;
      }

      if (session.sessionStartTime && session.sessionEndTime) {
        const duration = new Date(session.sessionEndTime) - new Date(session.sessionStartTime);
        if (duration > 0) {
          totalDuration += duration;
          sessionsWithDuration++;
        }
      }

      if (session.overallSummary?.failedFunctions) {
        totalErrors += session.overallSummary.failedFunctions;
      }

      if (session.overallSummary?.successRate !== undefined && session.overallSummary?.successRate !== null) {
        totalFunctionSuccessRate += session.overallSummary.successRate;
        sessionsWithFunctionData++;
      } else if (session.overallSummary?.totalFunctions > 0) {
        const sessionSuccessRate = Math.round((session.overallSummary.successfulFunctions / session.overallSummary.totalFunctions) * 100);
        totalFunctionSuccessRate += sessionSuccessRate;
        sessionsWithFunctionData++;
      }
    });

    const totalSessions = sessionsData.length;
    let successRate = 0;
    if (sessionsWithFunctionData > 0) {
      successRate = Math.round(totalFunctionSuccessRate / sessionsWithFunctionData);
    } else if (totalSessions > 0) {
      successRate = Math.round((successfulSessions / totalSessions) * 100);
    }

    const avgDuration = sessionsWithDuration > 0 ? Math.round(totalDuration / sessionsWithDuration) : 0;

    const formatDuration = (milliseconds) => {
      if (!milliseconds) return 'N/A';
      const seconds = Math.floor(milliseconds / 1000);
      const minutes = Math.floor(seconds / 60);
      const hours = Math.floor(minutes / 60);

      if (hours > 0) return `${hours}h ${minutes % 60}m`;
      if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
      return `${seconds}s`;
    };

    return {
      totalSessions,
      successfulSessions,
      failedSessions,
      partialSessions,
      successRate,
      avgDuration,
      avgDurationFormatted: formatDuration(avgDuration),
      totalErrors
    };
  };

  const calculateSessionSuccessRate = (session) => {
    if (!session) return 0;
    if (session.overallSummary?.successRate !== undefined && session.overallSummary?.successRate !== null) {
      return session.overallSummary.successRate;
    }
    if (!session.overallSummary) return 0;
    const { successfulFunctions = 0, totalFunctions = 0 } = session.overallSummary;
    if (totalFunctions === 0) return 0;
    return Math.round((successfulFunctions / totalFunctions) * 100);
  };

  // Fetch data
  useEffect(() => {
    fetchData();
  }, [activeTab, userId]);

  const fetchData = async () => {
    setLoading(true);
    setError(null);

    try {
      if (activeTab === 'overview' || activeTab === 'sessions') {
        const sessionsRes = await axiosInstance.get(`/app/auth/admin/user-logs/${userId}/sessions?limit=50`);
        const sessionsData = sessionsRes?.data?.data?.sessions || [];
        setSessions(sessionsData);
        setUserInfo(sessionsRes?.data?.data?.userInfo || null);
        const calculatedStats = calculateOverallStats(sessionsData);
        setStats(calculatedStats);
      }

      if (activeTab === 'overview' || activeTab === 'errors') {
        const errorRes = await axiosInstance.get(`/app/auth/admin/user-logs/${userId}/errors?limit=100`);
        setErrorLogs(errorRes?.data?.data?.errorLogs || []);
      }
    } catch (err) {
      console.error('Error fetching logging data:', err);
      setError('Failed to fetch logging data. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const fetchSessionDetails = async (sessionId) => {
    setLoading(true);
    try {
      const response = await axiosInstance.get(`/app/auth/admin/user-logs/${userId}/session/${sessionId}`);
      setSessionDetails(response.data.data);
      setSelectedSession(sessionId);
    } catch (err) {
      console.error('Error fetching session details:', err);
      setError('Failed to fetch session details.');
    } finally {
      setLoading(false);
    }
  };

  const formatDuration = (milliseconds) => {
    if (!milliseconds) return 'N/A';
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  };

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    const day = String(date.getUTCDate()).padStart(2, '0');
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const year = date.getUTCFullYear();
    const hours = String(date.getUTCHours()).padStart(2, '0');
    const minutes = String(date.getUTCMinutes()).padStart(2, '0');
    const seconds = String(date.getUTCSeconds()).padStart(2, '0');
    return `${day}/${month}/${year}, ${hours}:${minutes}:${seconds} UTC`;
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'completed': return { color: '#12B76A', background: 'rgba(18, 183, 106, 0.2)', border: 'rgba(18, 183, 106, 0.3)' };
      case 'failed': return { color: '#F2686C', background: 'rgba(229, 72, 77, 0.2)', border: 'rgba(229, 72, 77, 0.3)' };
      case 'partial': return { color: '#FDB022', background: 'rgba(253, 176, 34, 0.2)', border: 'rgba(253, 176, 34, 0.3)' };
      case 'in_progress': return { color: '#F2686C', background: 'rgba(242, 104, 108, 0.2)', border: 'rgba(242, 104, 108, 0.3)' };
      default: return { color: '#9AA4B2', background: 'rgba(154, 164, 178, 0.2)', border: 'rgba(154, 164, 178, 0.3)' };
    }
  };

  const getLogTypeIcon = (logType) => {
    switch (logType) {
      case 'error': return <AlertCircle className="w-4 h-4 text-red-500" />;
      case 'success': return <CheckCircle className="w-4 h-4 text-green-500" />;
      case 'warning': return <AlertTriangle className="w-4 h-4 text-yellow-500" />;
      case 'info': return <Info className="w-4 h-4 text-blue-500" />;
      default: return <Info className="w-4 h-4 text-gray-500" />;
    }
  };

  const toggleErrorExpansion = (errorIndex) => {
    const newExpanded = new Set(expandedErrors);
    if (newExpanded.has(errorIndex)) {
      newExpanded.delete(errorIndex);
    } else {
      newExpanded.add(errorIndex);
    }
    setExpandedErrors(newExpanded);
  };

  const filteredSessions = sessions.filter(session => {
    const matchesSearch = session.sessionId?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      session.region?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      session.country?.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === 'all' || session.sessionStatus === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const StatCard = ({ title, value, subtitle, icon, color = "blue" }) => (
    <SharedStatCard
      label={title}
      value={value}
      icon={icon}
      tone={color === 'green' ? 'good' : color === 'red' ? 'bad' : 'neutral'}
      footer={<span className="text-xs truncate" style={{ color: '#6F7887' }}>{subtitle}</span>}
    />
  );

  if (loading && !stats && !sessions.length) {
    return (
      <div className="min-h-[360px] flex items-center justify-center" style={{ background: '#0E1116' }}>
        <div className="text-center">
          <div className="bb-spinner mx-auto mb-3" />
          <p className="text-[0.875rem]" style={{ color: '#9AA4B2' }}>Loading user logs...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="bb-con p-4 md:p-6" style={{ background: '#0E1116', fontFamily: 'Inter, Helvetica, sans-serif' }}>
      <div style={{ maxWidth: '1260px', margin: '0 auto' }}>
        {/* Header with Back Button */}
        <div className="flex items-center gap-4 mb-4">
          <button
            onClick={() => navigate('/manage-accounts/logs/user')}
            className="bb-btn-gray flex items-center gap-2 px-3 py-2 text-sm"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Users
          </button>

          {userInfo && (
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#E5484D] flex items-center justify-center">
                <User className="w-5 h-5 text-white" />
              </div>
              <div>
                <p className="text-[0.875rem] font-bold text-gray-50 m-0">{userInfo.firstName} {userInfo.lastName}</p>
                <p className="text-[0.8125rem] m-0" style={{ color: '#9AA4B2' }}>{userInfo.email}</p>
              </div>
            </div>
          )}
        </div>

        {/* Main Header */}
        <div className="bb-con-card" style={{ padding: '12.6px 16.2px', marginBottom: '14.4px' }}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5" style={{ color: '#F2686C' }} />
              <div>
                <h1 className="text-[1.0563rem] font-bold m-0" style={{ color: '#F8FAFC' }}>User Activity Logs</h1>
              </div>
            </div>

            <button
              onClick={fetchData}
              className="bb-btn-primary"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          {/* Tab Navigation */}
          <div className="mt-4 pt-4" style={{ borderTop: '1px dashed #3A4352' }}>
            <TabPills
              ariaLabel="User log sections"
              value={activeTab}
              onChange={setActiveTab}
              tabs={[
                { key: 'overview', label: 'Overview' },
                { key: 'sessions', label: 'Sessions' },
                { key: 'errors', label: 'Error Logs' },
              ]}
            />
          </div>
        </div>

        {/* Error Display */}
        {error && (
          <div className="bb-alert mb-4">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4" style={{ color: '#F2686C' }} />
              <p className="text-[0.875rem] m-0" style={{ color: '#F2686C' }}>{error}</p>
            </div>
          </div>
        )}

        {/* Content */}
        <div>
          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* Statistics Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                <StatCard
                  title="Total Sessions"
                  value={stats?.totalSessions || 0}
                  subtitle="All time"
                  icon={Database}
                  color="blue"
                />
                <StatCard
                  title="Success Rate"
                  value={`${stats?.successRate || 0}%`}
                  subtitle={`${stats?.successfulSessions || 0} successful`}
                  icon={CheckCircle}
                  color="green"
                />
                <StatCard
                  title="Avg Duration"
                  value={stats?.avgDurationFormatted || 'N/A'}
                  subtitle="Per session"
                  icon={Timer}
                  color="purple"
                />
                <StatCard
                  title="Total Errors"
                  value={stats?.totalErrors || 0}
                  subtitle={`${stats?.failedSessions || 0} failed sessions`}
                  icon={AlertCircle}
                  color="red"
                />
              </div>

              {/* Recent Sessions */}
              <div className="bb-con-card">
                <div className="px-5 pt-4 pb-3" style={{ borderBottom: '1px dashed #3A4352' }}>
                  <h3 className="bb-con-title !mb-0">Recent Sessions</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        <th className="text-left">Session</th>
                        <th className="text-left">Status</th>
                        <th className="text-left">Duration</th>
                        <th className="text-left">Success Rate</th>
                        <th className="text-left">Started</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessions && sessions.length > 0 ? (
                        sessions.slice(0, 5).map((session, index) => (
                          <tr key={index} className="cursor-pointer"
                            onClick={() => fetchSessionDetails(session.sessionId)}>
                            <td className="whitespace-nowrap">
                              <div className="text-[0.875rem] font-bold" style={{ color: '#F8FAFC' }}>
                                {session.sessionId?.split('_').slice(-2).join('_') || 'Unknown'}
                              </div>
                              <div className="text-[0.625rem]" style={{ color: '#9AA4B2' }}>
                                {session.region || 'N/A'} • {session.country || 'N/A'}
                              </div>
                            </td>
                            <td className="whitespace-nowrap">
                              {(() => {
                                const statusStyle = getStatusColor(session.sessionStatus);
                                return (
                                  <span className="bb-badge" style={{ color: statusStyle.color, background: statusStyle.background }}>
                                    {session.sessionStatus || 'unknown'}
                                  </span>
                                );
                              })()}
                            </td>
                            <td className="whitespace-nowrap" style={{ color: '#F8FAFC' }}>
                              {formatDuration(session.sessionEndTime ? new Date(session.sessionEndTime) - new Date(session.sessionStartTime) : null)}
                            </td>
                            <td className="whitespace-nowrap" style={{ color: '#F8FAFC' }}>
                              {calculateSessionSuccessRate(session)}%
                            </td>
                            <td className="whitespace-nowrap" style={{ color: '#9AA4B2' }}>
                              {formatDate(session.sessionStartTime)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan="5" className="px-4 py-6 text-center">
                            <div className="flex flex-col items-center">
                              <Database className="w-6 h-6 mb-2" style={{ color: '#6F7887' }} />
                              <p className="text-xs" style={{ color: '#9AA4B2' }}>No sessions found</p>
                              <p className="text-[0.625rem]" style={{ color: '#6F7887' }}>Sessions will appear here after the user runs data analysis</p>
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recent Errors */}
              <div className="bb-con-card">
                <div className="px-5 pt-4 pb-3" style={{ borderBottom: '1px dashed #3A4352' }}>
                  <h3 className="bb-con-title !mb-0">Recent Errors</h3>
                </div>
                <div className="divide-y divide-dashed divide-[#3A4352]">
                  {errorLogs && errorLogs.length > 0 ? (
                    errorLogs.slice(0, 5).map((error, index) => (
                      <div key={index} className="px-5 py-4">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <p className="text-[0.875rem] font-bold" style={{ color: '#F8FAFC' }}>{error.functionName || 'Unknown Function'}</p>
                              <span className="text-[0.75rem]" style={{ color: '#9AA4B2' }}>{formatDate(error.timestamp)}</span>
                            </div>
                            <p className="text-[0.8125rem] mb-1.5" style={{ color: '#9AA4B2' }}>{error.message || 'No error message'}</p>
                            <div className="flex flex-wrap items-center gap-3 text-[0.75rem]" style={{ color: '#6F7887' }}>
                              <span>Session: {error.sessionId?.split('_').slice(-2).join('_') || 'Unknown'}</span>
                              <span>Region: {error.contextData?.region || 'N/A'}</span>
                              <span>Country: {error.contextData?.country || 'N/A'}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="p-6 text-center">
                      <div className="flex flex-col items-center">
                        <AlertCircle className="w-6 h-6 mb-2" style={{ color: '#6F7887' }} />
                        <p className="text-xs" style={{ color: '#9AA4B2' }}>No error logs found</p>
                        <p className="text-[0.625rem]" style={{ color: '#6F7887' }}>Error logs will appear here when system errors occur</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Sessions Tab */}
          {activeTab === 'sessions' && (
            <div className="space-y-4">
              {/* Filters */}
              <div className="bb-con-card p-4">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex-1">
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Search by session ID, region, or country..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="pl-3 pr-3 h-10 w-full text-[0.875rem]"
                      />
                    </div>
                  </div>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-3 h-10 text-[0.875rem]"
                  >
                    <option value="all" style={{ background: '#1B202A' }}>All Status</option>
                    <option value="completed" style={{ background: '#1B202A' }}>Completed</option>
                    <option value="failed" style={{ background: '#1B202A' }}>Failed</option>
                    <option value="partial" style={{ background: '#1B202A' }}>Partial</option>
                    <option value="in_progress" style={{ background: '#1B202A' }}>In Progress</option>
                  </select>
                </div>
              </div>

              {/* Sessions List */}
              <div className="bb-con-card">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        <th className="text-left">Session Details</th>
                        <th className="text-left">Status</th>
                        <th className="text-left">Performance</th>
                        <th className="text-left">Duration</th>
                        <th className="text-left">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredSessions.map((session, index) => (
                        <tr key={index}>
                          <td className="whitespace-nowrap">
                            <div>
                              <div className="text-[0.875rem] font-bold" style={{ color: '#F8FAFC' }}>
                                {session.sessionId?.split('_').slice(-2).join('_')}
                              </div>
                              <div className="text-[0.625rem]" style={{ color: '#9AA4B2' }}>
                                {session.region} • {session.country}
                              </div>
                              <div className="text-[0.625rem] mt-0.5" style={{ color: '#6F7887' }}>
                                {formatDate(session.sessionStartTime)}
                              </div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap">
                            {(() => {
                              const statusStyle = getStatusColor(session.sessionStatus);
                              return (
                                <span className="bb-badge" style={{ color: statusStyle.color, background: statusStyle.background }}>
                                  {session.sessionStatus}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="whitespace-nowrap">
                            <div className="text-[0.875rem]" style={{ color: '#F8FAFC' }}>
                              {calculateSessionSuccessRate(session)}% success
                            </div>
                            <div className="text-[0.625rem]" style={{ color: '#9AA4B2' }}>
                              {session.overallSummary?.successfulFunctions || 0}/{session.overallSummary?.totalFunctions || 0} functions
                            </div>
                          </td>
                          <td className="whitespace-nowrap" style={{ color: '#F8FAFC' }}>
                            {formatDuration(session.sessionEndTime ? new Date(session.sessionEndTime) - new Date(session.sessionStartTime) : null)}
                          </td>
                          <td className="whitespace-nowrap font-medium">
                            <button
                              onClick={() => fetchSessionDetails(session.sessionId)}
                              className="flex items-center gap-1 transition-colors"
                              style={{ color: '#F2686C' }}
                              onMouseEnter={(e) => e.target.style.color = '#E5484D'}
                              onMouseLeave={(e) => e.target.style.color = '#F2686C'}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              View Details
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Session Details Modal */}
              {selectedSession && sessionDetails && (
                <div
                  className="fixed inset-0 flex items-center justify-center p-4 z-50"
                  style={{ background: 'rgba(0, 0, 0, 0.7)' }}
                  onClick={() => setSelectedSession(null)}
                >
                  <div
                    className="rounded-lg max-w-4xl w-full max-h-[80vh] overflow-y-auto"
                    style={{ background: '#151922', border: '1px solid #2E3542' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-5 pt-4 pb-3" style={{ borderBottom: '1px dashed #3A4352' }}>
                      <div className="flex items-center justify-between">
                        <h3 className="bb-con-title !mb-0">Session Details</h3>
                        <button
                          onClick={() => setSelectedSession(null)}
                          style={{ color: '#9AA4B2' }}
                          onMouseEnter={(e) => e.target.style.color = '#F8FAFC'}
                          onMouseLeave={(e) => e.target.style.color = '#9AA4B2'}
                        >
                          <EyeOff className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="p-3">
                      {/* Session Summary */}
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-4">
                        <div className="text-center p-2 rounded-lg" style={{ background: 'rgba(229, 72, 77, 0.2)', border: '1px solid rgba(229, 72, 77, 0.3)' }}>
                          <div className="text-base font-bold" style={{ color: '#F2686C' }}>{sessionDetails.overallSummary?.totalFunctions || 0}</div>
                          <div className="text-[0.625rem]" style={{ color: '#F2686C' }}>Total Functions</div>
                        </div>
                        <div className="text-center p-2 rounded-lg" style={{ background: 'rgba(18, 183, 106, 0.2)', border: '1px solid rgba(18, 183, 106, 0.3)' }}>
                          <div className="text-base font-bold" style={{ color: '#12B76A' }}>{sessionDetails.overallSummary?.successfulFunctions || 0}</div>
                          <div className="text-[0.625rem]" style={{ color: '#12B76A' }}>Successful</div>
                        </div>
                        <div className="text-center p-2 rounded-lg" style={{ background: 'rgba(229, 72, 77, 0.2)', border: '1px solid rgba(229, 72, 77, 0.3)' }}>
                          <div className="text-base font-bold" style={{ color: '#F2686C' }}>{sessionDetails.overallSummary?.failedFunctions || 0}</div>
                          <div className="text-[0.625rem]" style={{ color: '#F2686C' }}>Failed</div>
                        </div>
                        <div className="text-center p-2 rounded-lg" style={{ background: 'rgba(253, 176, 34, 0.2)', border: '1px solid rgba(253, 176, 34, 0.3)' }}>
                          <div className="text-base font-bold" style={{ color: '#FDB022' }}>{calculateSessionSuccessRate(sessionDetails)}%</div>
                          <div className="text-[0.625rem]" style={{ color: '#FDB022' }}>Success Rate</div>
                        </div>
                        <div className="text-center p-2 rounded-lg" style={{ background: 'rgba(196, 131, 204, 0.2)', border: '1px solid rgba(196, 131, 204, 0.3)' }}>
                          <div className="text-base font-bold" style={{ color: '#c483cc' }}>{sessionDetails.sessionDurationFormatted}</div>
                          <div className="text-[0.625rem]" style={{ color: '#c483cc' }}>Duration</div>
                        </div>
                      </div>

                      {/* Logs */}
                      <div className="space-y-4">
                        <h4 className="bb-con-title !text-[0.8938rem]">Function Logs</h4>
                        <div className="space-y-1.5 max-h-96 overflow-y-auto">
                          {sessionDetails.logs?.map((log, index) => (
                            <div key={index} className="flex items-start gap-2 p-2 rounded-lg" style={{ background: '#1B202A', border: '1px solid #2E3542' }}>
                              {getLogTypeIcon(log.logType)}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-1">
                                  <span className="text-[0.6875rem] font-medium" style={{ color: '#F8FAFC' }}>{log.functionName}</span>
                                  {(() => {
                                    const statusStyle = getStatusColor(log.status);
                                    return (
                                      <span className="bb-badge !text-[0.6875rem] !py-0.5" style={{ color: statusStyle.color, background: statusStyle.background }}>
                                        {log.status}
                                      </span>
                                    );
                                  })()}
                                </div>
                                <p className="text-[0.6875rem]" style={{ color: '#9AA4B2' }}>{log.message}</p>
                                <div className="flex flex-wrap items-center gap-3 text-[0.75rem] mt-1" style={{ color: '#6F7887' }}>
                                  <span>{formatDate(log.timestamp)}</span>
                                  {log.executionTime?.duration && (
                                    <span>Duration: {formatDuration(log.executionTime.duration)}</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Errors Tab */}
          {activeTab === 'errors' && (
            <div className="space-y-4">
              <div className="bb-con-card">
                <div className="px-5 pt-4 pb-3" style={{ borderBottom: '1px dashed #3A4352' }}>
                  <h3 className="bb-con-title !mb-0">Error Logs</h3>
                </div>

                <div className="divide-y divide-dashed divide-[#3A4352]">
                  {errorLogs.length > 0 ? (
                    errorLogs.map((error, index) => (
                      <div key={index} className="px-5 py-4">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" style={{ color: '#F2686C' }} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between mb-1.5">
                              <div className="flex items-center gap-2">
                                <p className="text-[0.875rem] font-bold" style={{ color: '#F8FAFC' }}>{error.functionName}</p>
                                <span className="text-[0.75rem]" style={{ color: '#9AA4B2' }}>{formatDate(error.timestamp)}</span>
                              </div>
                              <button
                                onClick={() => toggleErrorExpansion(index)}
                                className="flex items-center gap-1 text-[0.625rem] transition-colors"
                                style={{ color: '#F2686C' }}
                                onMouseEnter={(e) => e.target.style.color = '#E5484D'}
                                onMouseLeave={(e) => e.target.style.color = '#F2686C'}
                              >
                                {expandedErrors.has(index) ? (
                                  <>
                                    <ChevronDown className="w-3 h-3" />
                                    Less
                                  </>
                                ) : (
                                  <>
                                    <ChevronRight className="w-3 h-3" />
                                    More
                                  </>
                                )}
                              </button>
                            </div>

                            <p className="text-[0.8125rem] mb-1.5" style={{ color: '#9AA4B2' }}>{error.message}</p>

                            <div className="flex flex-wrap items-center gap-3 text-[0.75rem] mb-1.5" style={{ color: '#6F7887' }}>
                              <span>Session: {error.sessionId?.split('_').slice(-2).join('_')}</span>
                              <span>Region: {error.contextData?.region}</span>
                              <span>Country: {error.contextData?.country}</span>
                            </div>

                            {expandedErrors.has(index) && (
                              <div
                                className="mt-2 p-2 rounded-lg"
                                style={{ background: '#1B202A', border: '1px solid #2E3542' }}
                              >
                                {error.errorDetails && (
                                  <div className="space-y-1.5">
                                    {error.errorDetails.errorMessage && (
                                      <div>
                                        <span className="text-[0.625rem] font-medium" style={{ color: '#F8FAFC' }}>Error Message:</span>
                                        <p className="text-[0.625rem] mt-0.5" style={{ color: '#9AA4B2' }}>{error.errorDetails.errorMessage}</p>
                                      </div>
                                    )}

                                    {error.errorDetails.httpStatus && (
                                      <div>
                                        <span className="text-[0.625rem] font-medium" style={{ color: '#F8FAFC' }}>HTTP Status:</span>
                                        <p className="text-[0.625rem] mt-0.5" style={{ color: '#9AA4B2' }}>{error.errorDetails.httpStatus}</p>
                                      </div>
                                    )}

                                    {error.errorDetails.stackTrace && (
                                      <div>
                                        <span className="text-[0.625rem] font-medium" style={{ color: '#F8FAFC' }}>Stack Trace:</span>
                                        <pre className="text-[0.625rem] mt-0.5 whitespace-pre-wrap p-2 rounded border max-h-32 overflow-y-auto" style={{ background: '#151922', borderColor: '#2E3542', color: '#9AA4B2' }}>
                                          {error.errorDetails.stackTrace}
                                        </pre>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="p-6 text-center">
                      <div className="flex flex-col items-center">
                        <AlertCircle className="w-6 h-6 mb-2" style={{ color: '#6F7887' }} />
                        <p className="text-xs" style={{ color: '#9AA4B2' }}>No error logs found</p>
                        <p className="text-[0.625rem]" style={{ color: '#6F7887' }}>Error logs will appear here when system errors occur</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdminUserLogDetails;
