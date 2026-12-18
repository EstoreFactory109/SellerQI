import React from 'react';
import Chart from 'react-apexcharts';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { TrendingUp, TrendingDown, Activity } from 'lucide-react';
import { filterHistoryByRange, rangeBounds } from '../../utils/historyRange.js';
import { comparable, countingChangeIndexIn } from '../../utils/accountHistory.js';

const IssuesLineChart = () => {
  // Read from PageDataSlice (new) with fallback to legacy HistorySlice
  const pageDataHistory = useSelector(state => state.pageData?.accountHistory?.data?.accountHistory);
  const legacyHistoryInfo = useSelector(state => state.History?.HistoryInfo);
  const allInfo = pageDataHistory || legacyHistoryInfo;
  // Follows the date range chosen in the top bar (Nov 9 – Dec 8, say), not just the last few snapshots.
  const startDate = useSelector(state => state.Dashboard?.DashBoardInfo?.startDate);
  const endDate = useSelector(state => state.Dashboard?.DashBoardInfo?.endDate);
  const info = filterHistoryByRange(allInfo, startDate, endDate);
  const bounds = rangeBounds(startDate, endDate);

  // Handle empty or invalid data
  if (!info || !Array.isArray(info) || info.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.4 }}
        className="text-center py-8"
      >
        <div className="flex flex-col items-center gap-4">
          <Activity className="w-8 h-8" style={{ color: '#F2686C' }} />
          <div className="space-y-2">
            <h4 className="text-lg font-semibold text-gray-900">No Historical Data</h4>
            <p className="text-sm text-gray-600 max-w-md">
              {Array.isArray(allInfo) && allInfo.length > 0 ? 'No snapshots were taken in the selected date range. Pick another range in the top bar.' : 'No historical data found. Data will appear here once your account analysis runs.'}
            </p>
          </div>
        </div>
      </motion.div>
    );
  }

  // Every snapshot in the range, oldest to newest
  const chartData = [...info].sort((a, b) => new Date(a.Date) - new Date(b.Date));

  const fmtDate = (t) => new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const categories = chartData.map(item => fmtDate(item.Date));
  const seriesData = chartData.map(item => item.TotalNumberOfIssues);
  const points = chartData.map(item => ({ x: new Date(item.Date).getTime(), y: item.TotalNumberOfIssues }));

  // Where the issue total started counting open tasks: the weeks either side are not comparable.
  // Found on the whole history, so it is marked even when it is the first snapshot in the chosen range.
  const changeAt = countingChangeIndexIn(chartData, allInfo);
  const options = {
    chart: {
      type: 'line',
      toolbar: { show: false },
      background: 'transparent',
      fontFamily: 'Inter, Helvetica, sans-serif',
      animations: {
        enabled: true,
        easing: 'easeinout',
        speed: 800,
        animateGradually: {
          enabled: true,
          delay: 150
        },
        dynamicAnimation: {
          enabled: true,
          speed: 350
        }
      }
    },
    colors: ['#E5484D'],
    stroke: {
      curve: 'smooth',
      width: 3,
      lineCap: 'round'
    },
    fill: {
      type: 'gradient',
      gradient: {
        shade: 'light',
        type: 'vertical',
        shadeIntensity: 0.5,
        gradientToColors: ['#F2686C'],
        inverseColors: false,
        opacityFrom: 0.1,
        opacityTo: 0.05,
        stops: [0, 100]
      }
    },
    markers: {
      size: 6,
      colors: ['#ffffff'],
      strokeColors: '#E5484D',
      strokeWidth: 3,
      hover: {
        size: 8,
        sizeOffset: 2
      },
      discrete: [{
        seriesIndex: 0,
        dataPointIndex: seriesData.length - 1,
        fillColor: '#E5484D',
        strokeColor: '#ffffff',
        size: 8,
        shape: 'circle'
      }]
    },
    grid: {
      show: true,
      borderColor: '#2E3542',
      strokeDashArray: 3,
      position: 'back',
      xaxis: {
        lines: {
          show: false
        }
      },
      yaxis: {
        lines: {
          show: true
        }
      },
      padding: {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0
      }
    },
    annotations: changeAt >= 0 ? {
      xaxis: [{
        // The axis is a time axis: a "08 Dec" label string draws nothing, the snapshot's time does.
        x: points[changeAt].x,
        borderColor: '#f59e0b',
        strokeDashArray: 4,
        label: {
          text: 'New way of counting',
          orientation: 'horizontal',
          style: { background: '#f59e0b', color: '#111827', fontSize: '11px' }
        }
      }]
    } : {},
    tooltip: {
      enabled: true,
      custom: function({ series, seriesIndex, dataPointIndex, w }) {
        const issues = series[seriesIndex][dataPointIndex];
        const date = categories[dataPointIndex];
        const previous = dataPointIndex > 0 ? series[seriesIndex][dataPointIndex - 1] : issues;
        const diff = issues - previous;
        const sign = diff > 0 ? '+' : diff < 0 ? '' : '±';
        const trendColor = diff > 0 ? '#F04438' : diff < 0 ? '#12B76A' : '#6F7887';
        
        return `
          <div style="
            padding: 7.2px; 
            background: #1B202A; 
            border: 1px solid #2E3542;
            border-radius: 7.2px; 
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.3);
            font-family: Inter, sans-serif;
            color: #F8FAFC;
          ">
            <div style="font-size: 0.75rem; color: #9AA4B2; margin-bottom: 4px;">${date}</div>
            <div style="font-size: 0.875rem; font-weight: 600; color: #F8FAFC; margin-bottom: 4px;">
              ${issues} Issues
            </div>
            ${dataPointIndex === changeAt ? `
              <div style="font-size: 0.75rem; color: #F5A524; font-weight: 500; max-width: 220px; white-space: normal;">
                Counts every open task from here. Earlier weeks used an older count, so they are not comparable.
              </div>
            ` : dataPointIndex > 0 && comparable(chartData[dataPointIndex], chartData[dataPointIndex - 1]) ? `
              <div style="font-size: 0.75rem; color: ${trendColor}; font-weight: 500;">
                ${sign}${Math.abs(diff)} from previous
              </div>
            ` : ''}
          </div>
        `;
      }
    },
    xaxis: {
      // A real time axis spanning the chosen range, so a few snapshots sit where they belong in it
      type: 'datetime',
      ...(bounds ? { min: bounds.start, max: bounds.end + 24 * 60 * 60 * 1000 - 1 } : {}),
      tooltip: { enabled: false },
      labels: {
        datetimeUTC: false,
        format: 'dd MMM',
        rotate: -45,
        style: {
          colors: '#9AA4B2',
          fontSize: '0.75rem',
          fontWeight: '500'
        }
      },
      axisBorder: {
        show: false
      },
      axisTicks: {
        show: false
      }
    },
    yaxis: {
      title: {
        text: 'Number of Issues',
        style: {
          color: '#9AA4B2',
          fontSize: '0.75rem',
          fontWeight: '600'
        }
      },
      min: 0,
      labels: {
        style: {
          colors: '#9AA4B2',
          fontSize: '0.75rem',
          fontWeight: '500'
        },
        formatter: function(value) {
          return Math.floor(value);
        }
      }
    },
    dataLabels: {
      enabled: false
    }
  };

  const series = [
    {
      name: 'Issues Count',
      data: points
    }
  ];

  return (
    <div>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
        className="relative"
      >
        {/* Enhanced Chart */}
        <div className="relative">
          <Chart 
            options={options} 
            series={series} 
            type="area" 
            height={320}
          />
          
          {/* Gradient overlay for modern effect */}
          <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-white/10 to-transparent rounded-lg"></div>
        </div>
      </motion.div>
    </div>
  );
};

export default IssuesLineChart;
