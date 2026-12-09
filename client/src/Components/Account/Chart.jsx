import React from 'react';
import Chart from 'react-apexcharts';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { Activity } from 'lucide-react';
import { comparable, countingChangeIndex } from '../../utils/accountHistory.js';

const IssuesLineChart = () => {
  // Read from PageDataSlice (new) with fallback to legacy HistorySlice
  const pageDataHistory = useSelector(state => state.pageData?.accountHistory?.data?.accountHistory);
  const legacyHistoryInfo = useSelector(state => state.History?.HistoryInfo);
  const info = pageDataHistory || legacyHistoryInfo;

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
          <Activity className="w-8 h-8" style={{ color: '#60a5fa' }} />
          <div className="space-y-2">
            <h4 className="text-lg font-semibold text-gray-900">No Historical Data</h4>
            <p className="text-sm text-gray-600 max-w-md">
              No historical data found. Data will appear here once your account analysis runs.
            </p>
          </div>
        </div>
      </motion.div>
    );
  }

  // Get the most recent 10 records (same logic as table)
  const reversedInfo = [...info].reverse();
  const recentData = reversedInfo.slice(0, 10);
  // Reverse again to show chronological order in chart (oldest to newest)
  const chartData = [...recentData].reverse();

  const categories = chartData.map(item => 
    new Date(item.Date).toLocaleDateString('en-GB', { 
      day: '2-digit', 
      month: 'short' 
    })
  );
  const seriesData = chartData.map(item => item.TotalNumberOfIssues);

  // Where the issue total started counting open tasks: the weeks either side are not comparable.
  const changeAt = countingChangeIndex(chartData);
  const options = {
    chart: {
      type: 'line',
      toolbar: { show: false },
      background: 'transparent',
      fontFamily: 'Inter, system-ui, sans-serif',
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
    colors: ['#3b82f6'], // Blue color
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
        gradientToColors: ['#60a5fa'],
        inverseColors: false,
        opacityFrom: 0.1,
        opacityTo: 0.05,
        stops: [0, 100]
      }
    },
    markers: {
      size: 6,
      colors: ['#ffffff'],
      strokeColors: '#3b82f6',
      strokeWidth: 3,
      hover: {
        size: 8,
        sizeOffset: 2
      },
      discrete: [{
        seriesIndex: 0,
        dataPointIndex: seriesData.length - 1,
        fillColor: '#3b82f6',
        strokeColor: '#ffffff',
        size: 8,
        shape: 'circle'
      }]
    },
    grid: {
      show: true,
      borderColor: '#30363d',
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
    annotations: changeAt > 0 ? {
      xaxis: [{
        x: categories[changeAt],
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
        const trendColor = diff > 0 ? '#ef4444' : diff < 0 ? '#10b981' : '#6b7280';
        
        return `
          <div style="
            padding: 8px; 
            background: #21262d; 
            border: 1px solid #30363d;
            border-radius: 6px; 
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.3);
            font-family: Inter, sans-serif;
            color: #F3F4F6;
          ">
            <div style="font-size: 12px; color: #9ca3af; margin-bottom: 4px;">${date}</div>
            <div style="font-size: 14px; font-weight: 600; color: #f3f4f6; margin-bottom: 4px;">
              ${issues} Issues
            </div>
            ${dataPointIndex === changeAt ? `
              <div style="font-size: 12px; color: #f59e0b; font-weight: 500; max-width: 220px; white-space: normal;">
                Counts every open task from here. Earlier weeks used an older count, so they are not comparable.
              </div>
            ` : dataPointIndex > 0 && comparable(chartData[dataPointIndex], chartData[dataPointIndex - 1]) ? `
              <div style="font-size: 12px; color: ${trendColor}; font-weight: 500;">
                ${sign}${Math.abs(diff)} from previous
              </div>
            ` : ''}
          </div>
        `;
      }
    },
    xaxis: {
      categories,
      labels: {
        rotate: -45,
        style: {
          colors: '#9ca3af',
          fontSize: '12px',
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
          color: '#9ca3af',
          fontSize: '12px',
          fontWeight: '600'
        }
      },
      min: 0,
      labels: {
        style: {
          colors: '#9ca3af',
          fontSize: '12px',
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
      data: seriesData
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
