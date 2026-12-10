import React, { useState, useCallback, memo } from 'react';
import { Calendar, ChevronRight, ChevronDown, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { COLORS } from '../../Components/Shared/index.js';

// One colour per kind of event: Bid Bison red for holidays, info blue for sports, success green for "other".
const TYPE_COLORS = {
  holiday: '#E5484D',
  sports: '#2E90FA',
  awareness: '#C483CC',
  other: '#12B76A',
};
const typeColor = (type) => TYPE_COLORS[type] || '#6F7887';

const LEGEND = [
  { type: 'holiday', label: 'Holiday' },
  { type: 'sports', label: 'Sports' },
  { type: 'awareness', label: 'Awareness' },
  { type: 'other', label: 'Other' },
];

// Bid Bison's raised dashed box.
const DASHED_BOX = { border: '1px dashed #3A4352', borderRadius: 7.2, background: COLORS.surfaceElevated };

const Legend = ({ dot = 'w-3 h-3' }) => (
  <div className="flex flex-wrap justify-center items-center gap-6">
    {LEGEND.map(({ type, label }) => (
      <div key={type} className="flex items-center gap-2">
        <div className={`${dot} rounded-full`} style={{ background: TYPE_COLORS[type] }}></div>
        <span className="text-[0.875rem] font-medium text-[#D5DAE1]">{label}</span>
      </div>
    ))}
  </div>
);

// Move HolidayItem outside to prevent recreation on every render
const HolidayItem = memo(({ holiday, idx, isAdditional = false, monthKey }) => (
  <motion.div 
    key={`${monthKey}-${holiday.day}-${holiday.name}`} 
    initial={{ opacity: 0, x: isAdditional ? -20 : -10, height: isAdditional ? 0 : 'auto' }}
    animate={{ opacity: 1, x: 0, height: 'auto' }}
    exit={{ opacity: 0, x: -20, height: 0 }}
    transition={{ 
      duration: 0.4, 
      delay: isAdditional ? idx * 0.08 : idx * 0.05,
      ease: "easeOut"
    }}
    className="flex items-start gap-3 text-[0.875rem] group hover:bg-[#1B202A] p-2 rounded-lg transition-colors duration-200 overflow-hidden"
  >
    <span
      className="w-7 h-7 rounded-lg flex items-center justify-center text-white text-[0.75rem] font-bold flex-shrink-0 mt-0.5 shadow-sm"
      style={{ background: typeColor(holiday.type) }}
    >
      {holiday.day}
    </span>
    <span className="flex-1 pt-1 text-[#D5DAE1] group-hover:text-[#F8FAFC] transition-colors duration-200">
      {holiday.name}
      {holiday.flag && <span className="ml-2">{holiday.flag}</span>}
    </span>
  </motion.div>
));

HolidayItem.displayName = 'HolidayItem';

// Monthly Calendar Modal Component
const MonthlyCalendarModal = memo(({ isOpen, onClose, month, monthKey, data }) => {
  // Create calendar grid for the month
  const createCalendarGrid = () => {
    const daysInMonth = new Date(2025, getMonthNumber(month), 0).getDate();
    const firstDayOfMonth = new Date(2025, getMonthNumber(month) - 1, 1).getDay();
    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    
    // Create array of calendar days
    const calendarDays = [];
    
    // Add empty cells for days before the first day of the month
    for (let i = 0; i < firstDayOfMonth; i++) {
      calendarDays.push({ day: '', isEmpty: true });
    }
    
    // Add days of the month
    for (let day = 1; day <= daysInMonth; day++) {
      const holiday = data.holidays.find(h => h.day === day);
      calendarDays.push({ 
        day, 
        isEmpty: false, 
        holiday,
        isWeekend: [0, 6].includes(new Date(2025, getMonthNumber(month) - 1, day).getDay())
      });
    }
    
    return { calendarDays, daysOfWeek };
  };

  const getMonthNumber = (monthName) => {
    const months = {
      'January': 1, 'February': 2, 'March': 3, 'April': 4, 'May': 5, 'June': 6,
      'July': 7, 'August': 8, 'September': 9, 'October': 10, 'November': 11, 'December': 12
    };
    return months[monthName] || 1;
  };

  const { calendarDays, daysOfWeek } = createCalendarGrid();

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-black bg-opacity-60 z-50 flex items-center justify-center p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] shadow-2xl w-[900px] max-w-full max-h-full overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-5 flex items-start justify-between gap-4" style={{ borderBottom: '1px dashed #3A4352' }}>
              <div>
                <h2 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC]">{month} 2025 Ecommerce Holidays</h2>
                {data.theme && (
                  <p className="m-0 mt-1 text-[0.875rem] text-[#9AA4B2]">{data.theme}</p>
                )}
              </div>
              <button
                onClick={onClose}
                aria-label="Close"
                className="p-2 text-[#9AA4B2] hover:text-[#F8FAFC] hover:bg-[#242A35] rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Calendar Content */}
            <div className="p-6">
              {/* Calendar Grid */}
              <div className="bg-[#151922] rounded-lg border border-[#2E3542] overflow-hidden">
                {/* Days of Week Header */}
                <div className="grid grid-cols-7 bg-[#1B202A] text-[#F8FAFC]">
                  {daysOfWeek.map(day => (
                    <div key={day} className="px-4 py-3 text-center text-[0.875rem] font-semibold">
                      {day.slice(0, 3)}
                    </div>
                  ))}
                </div>

                {/* Calendar Days */}
                <div className="grid grid-cols-7">
                  {calendarDays.map((dayData, index) => (
                    <div
                      key={index}
                      className={`border-t border-r border-[#2E3542] p-2 min-h-[72px] transition-colors ${
                        dayData.isEmpty ? 'bg-[#1B202A]' : dayData.isWeekend ? 'bg-[#E5484D]/10' : 'bg-[#151922] hover:bg-[#1B202A]'
                      }`}
                    >
                      {!dayData.isEmpty && (
                        <>
                          <div className={`text-[0.875rem] font-medium mb-1 ${
                            dayData.isWeekend ? 'text-[#F2686C]' : 'text-[#F8FAFC]'
                          }`}>
                            {dayData.day}
                          </div>
                          {dayData.holiday && (
                            <div className="space-y-1">
                              <div className="flex items-start gap-1">
                                <div className="w-2 h-2 rounded-full mt-1.5 flex-shrink-0" style={{ background: typeColor(dayData.holiday.type) }}></div>
                                <div className="text-[0.7813rem] text-[#D5DAE1] leading-tight">
                                  {dayData.holiday.name}
                                  {dayData.holiday.flag && <span className="ml-1">{dayData.holiday.flag}</span>}
                                </div>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Legend */}
              <div className="mt-6 p-4" style={DASHED_BOX}>
                <h3 className="m-0 text-[1rem] font-bold text-[#F8FAFC] mb-3 text-center">Event Types</h3>
                <Legend />
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});

MonthlyCalendarModal.displayName = 'MonthlyCalendarModal';

// Move MonthCard outside to prevent recreation on every render
const MonthCard = memo(({ month, monthKey, data, index, isExpanded, onToggleExpansion }) => {
  const hasMoreHolidays = data.holidays.length > 5;
  const initialHolidays = data.holidays.slice(0, 5);
  const additionalHolidays = data.holidays.slice(5);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleMonthClick = useCallback(() => {
    setIsModalOpen(true);
  }, []);

  return (
    <>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: index * 0.06 }}
        className="bg-[#151922] rounded-[0.6906rem] overflow-hidden transition-colors duration-200 hover:border-[#3A4352] border border-[#2E3542] flex flex-col h-full"
      >
        <div className="px-5 py-4" style={{ borderBottom: '1px dashed #3A4352' }}>
          <h3 className="m-0 font-bold text-[1.0563rem] leading-tight text-[#F8FAFC]">{month}</h3>
        </div>
        <div className="p-5 flex-1 flex flex-col">
          {data.theme && (
            <div className="mb-4 px-3 py-2.5" style={{ ...DASHED_BOX, background: 'rgba(229, 72, 77, 0.08)' }}>
              <p className="m-0 text-[0.875rem] font-semibold text-[#F2686C] text-center">
                {data.theme}
              </p>
            </div>
          )}
          <div className="space-y-1 mb-5 flex-1">
            {/* Initial 5 holidays - always visible */}
            {initialHolidays.map((holiday, idx) => (
              <HolidayItem 
                key={`initial-${monthKey}-${idx}`} 
                holiday={holiday} 
                idx={idx} 
                monthKey={monthKey}
              />
            ))}
            
            {/* Additional holidays - animated expand/collapse */}
            <AnimatePresence>
              {isExpanded && hasMoreHolidays && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ 
                    duration: 0.5,
                    ease: "easeInOut"
                  }}
                  className="overflow-hidden"
                >
                  <div className="space-y-1 pt-2" style={{ borderTop: '1px dashed #3A4352' }}>
                    {additionalHolidays.map((holiday, idx) => (
                      <HolidayItem 
                        key={`additional-${monthKey}-${idx}`} 
                        holiday={holiday} 
                        idx={idx} 
                        isAdditional={true}
                        monthKey={monthKey}
                      />
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            
            {hasMoreHolidays && (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-center pt-2"
              >
                <button
                  onClick={() => onToggleExpansion(monthKey)}
                  className="flex items-center justify-center gap-2 mx-auto px-4 py-2 text-[0.875rem] font-semibold text-[#F2686C] hover:bg-[#E5484D]/10 rounded-lg transition-colors duration-200"
                >
                  <span>{isExpanded ? 'Show Less' : `+${data.holidays.length - 5} more holidays`}</span>
                  <motion.div
                    animate={{ rotate: isExpanded ? 180 : 0 }}
                    transition={{ duration: 0.4, ease: "easeInOut" }}
                  >
                    <ChevronDown className="w-4 h-4" />
                  </motion.div>
                </button>
              </motion.div>
            )}
          </div>
          <div className="mt-auto pt-4">
            <button
              onClick={handleMonthClick}
              className="w-full bg-[#E5484D] hover:bg-[#DC3E42] text-white text-[0.875rem] font-semibold py-2.5 px-4 rounded-lg transition-colors duration-200 flex items-center justify-center gap-2"
            >
              <span>View Calendar</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </motion.div>

      {/* Monthly Calendar Modal */}
      <MonthlyCalendarModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        month={month}
        monthKey={monthKey}
        data={data}
      />
    </>
  );
});

MonthCard.displayName = 'MonthCard';

const EcommerceHolidaysCalendar = () => {
  const [expandedMonths, setExpandedMonths] = useState({});

  const holidayData = {
    january: {
      theme: null,
      holidays: [
        { day: 1, name: "New Year's Day", type: "holiday" },
        { day: 11, name: "Human Trafficking Awareness Day", type: "awareness" },
        { day: 13, name: "National Sticker Day", type: "other" },
        { day: 15, name: "National Hat Day", type: "other" },
        { day: 20, name: "Martin Luther King Jr. Day", type: "holiday", flag: "🇺🇸" },
        { day: 21, name: "National Cheesy Socks Day", type: "other" },
        { day: 26, name: "Get to Know Your Customers Day", type: "other" },
        { day: 26, name: "Australia Day", type: "holiday", flag: "🇦🇺" },
        { day: 29, name: "Chinese New Year", type: "holiday", flag: "🇨🇳" }
      ]
    },
    february: {
      theme: "Black History Month",
      holidays: [
        { day: 2, name: "Groundhog Day", type: "holiday", flag: "🇺🇸" },
        { day: 4, name: "World Cancer Day", type: "awareness" },
        { day: 4, name: "Safer internet day", type: "awareness" },
        { day: 9, name: "Super Bowl Sunday", type: "sports", flag: "🇺🇸" },
        { day: 14, name: "Valentine's Day", type: "holiday" },
        { day: 19, name: "Presidents' Day", type: "holiday", flag: "🇺🇸" },
        { day: 25, name: "World Spay Day", type: "awareness" }
      ]
    },
    march: {
      theme: "Women's History Month",
      holidays: [
        { day: 6, name: "National Dress Day", type: "other" },
        { day: 8, name: "International Women's Day", type: "awareness" },
        { day: 14, name: "Holi Festival", type: "holiday", flag: "🇮🇳" },
        { day: 17, name: "St. Patrick's Day", type: "holiday", flag: "🇺🇸 🇮🇪 🇨🇦 🍀" },
        { day: 19, name: "Holy Saturday", type: "holiday" },
        { day: 20, name: "First day of Spring", type: "other" },
        { day: 30, name: "Easter Sunday", type: "holiday" },
        { day: 30, name: "Mother's Day", type: "holiday", flag: "🇬🇧" }
      ]
    },
    april: {
      theme: null,
      holidays: [
        { day: 1, name: "April Fools' Day", type: "holiday" },
        { day: 10, name: "National Sibling Day", type: "other" },
        { day: 11, name: "National Pet Day", type: "other" },
        { day: 11, name: "Coachella Festival", type: "other" },
        { day: 17, name: "Get to Know Your Customers Day", type: "other" },
        { day: 18, name: "Coachella Festival", type: "other" },
        { day: 20, name: "Easter Sunday", type: "holiday" },
        { day: 22, name: "Earth Day", type: "awareness" },
        { day: 23, name: "World Book Day", type: "awareness" },
        { day: 29, name: "International Dance Day", type: "awareness" },
        { day: 30, name: "Honesty Day", type: "awareness" }
      ]
    },
    may: {
      theme: "Mental Health Awareness Month",
      holidays: [
        { day: 3, name: "Space Day", type: "other" },
        { day: 5, name: "Cinco de Mayo", type: "holiday" },
        { day: 11, name: "Mothers' Day", type: "holiday", flag: "🇺🇸 🇨🇦 🇦🇺 🇳🇿" },
        { day: 16, name: "National Love a Tree Day", type: "other" },
        { day: 19, name: "Victoria Day", type: "holiday", flag: "🇨🇦" },
        { day: 26, name: "Memorial Day", type: "holiday", flag: "🇺🇸" },
        { day: 28, name: "National Flip Flop Day", type: "other" }
      ]
    },
    june: {
      theme: "Pride Month",
      holidays: [
        { day: 5, name: "World Environment Day", type: "awareness" },
        { day: 6, name: "National Doughnut Day", type: "other", flag: "🇺🇸" },
        { day: 14, name: "American Flag Day", type: "holiday", flag: "🇺🇸" },
        { day: 15, name: "Father's Day", type: "holiday", flag: "🇺🇸 🇬🇧 🇨🇦" },
        { day: 21, name: "First Day of Summer", type: "other" },
        { day: 21, name: "International Yoga Day", type: "awareness" }
      ]
    },
    july: {
      theme: null,
      holidays: [
        { day: 1, name: "Canada Day", type: "holiday", flag: "🇨🇦" },
        { day: 4, name: "Independence Day", type: "holiday", flag: "🇺🇸" },
        { day: 5, name: "National Bikini Day", type: "other", flag: "🇺🇸" },
        { day: 17, name: "World Emoji Day", type: "other" },
        { day: 17, name: "Get to Know Your Customers Day", type: "other" },
        { day: 30, name: "International Day of Friendship", type: "awareness" }
      ]
    },
    august: {
      theme: "Back-to-school season",
      holidays: [
        { day: 3, name: "American Family Day", type: "other" },
        { day: 9, name: "National Book Lovers Day", type: "other" },
        { day: 7, name: "National Nonprofit Day", type: "awareness", flag: "🇬🇧" },
        { day: 19, name: "World Photography Day", type: "awareness" }
      ]
    },
    september: {
      theme: "National Hispanic Heritage Month",
      holidays: [
        { day: 1, name: "Labor Day", type: "holiday", flag: "🇺🇸 🇨🇦" },
        { day: 7, name: "Father's Day", type: "holiday", flag: "🇦🇺" },
        { day: 20, name: "Oktoberfest (Sept 20–Oct 5)", type: "other", flag: "🇩🇪 🍺" },
        { day: 21, name: "International Day of Peace", type: "awareness" },
        { day: 22, name: "First Day of Fall", type: "other" }
      ]
    },
    october: {
      theme: null,
      holidays: [
        { day: 5, name: "World Teachers' Day", type: "awareness" },
        { day: 10, name: "World Mental Health Day", type: "awareness" },
        { day: 14, name: "Thanksgiving", type: "holiday", flag: "🇨🇦" },
        { day: 16, name: "Boss's Day", type: "other" },
        { day: 17, name: "Get to Know Your Customers Day", type: "other" },
        { day: 20, name: "Diwali", type: "holiday", flag: "🇮🇳" },
        { day: 31, name: "Halloween", type: "holiday" }
      ]
    },
    november: {
      theme: "National Native American Heritage Month",
      holidays: [
        { day: 1, name: "World Vegan Day", type: "awareness" },
        { day: 11, name: "Remembrance Day", type: "holiday", flag: "🇺🇸" },
        { day: 11, name: "Single's Day", type: "holiday", flag: "🇨🇳" },
        { day: 27, name: "Thanksgiving", type: "holiday" },
        { day: 28, name: "Black Friday", type: "holiday", flag: "🇺🇸" }
      ]
    },
    december: {
      theme: null,
      holidays: [
        { day: 1, name: "Cyber Monday", type: "holiday" },
        { day: 4, name: "National Sock Day", type: "other" },
        { day: 8, name: "Green Monday", type: "other" },
        { day: 14, name: "Hanukkah (Oct 14–Oct 22)", type: "holiday" },
        { day: 14, name: "National Free Shipping Day", type: "other" },
        { day: 24, name: "Christmas Eve", type: "holiday" },
        { day: 25, name: "Christmas Day", type: "holiday" },
        { day: 26, name: "Boxing Day", type: "holiday", flag: "🇬🇧 🇨🇦" },
        { day: 26, name: "Kwanzaa (Dec 26–Jan 1)", type: "other" },
        { day: 31, name: "New Year's Eve", type: "holiday" }
      ]
    }
  };

  // Memoize the toggle function to prevent unnecessary re-renders
  const toggleMonthExpansion = useCallback((monthKey) => {
    setExpandedMonths(prev => ({
      ...prev,
      [monthKey]: !prev[monthKey]
    }));
  }, []);

  const months = [
    { month: "January", monthKey: "january", data: holidayData.january, index: 0 },
    { month: "February", monthKey: "february", data: holidayData.february, index: 1 },
    { month: "March", monthKey: "march", data: holidayData.march, index: 2 },
    { month: "April", monthKey: "april", data: holidayData.april, index: 3 },
    { month: "May", monthKey: "may", data: holidayData.may, index: 4 },
    { month: "June", monthKey: "june", data: holidayData.june, index: 5 },
    { month: "July", monthKey: "july", data: holidayData.july, index: 6 },
    { month: "August", monthKey: "august", data: holidayData.august, index: 7 },
    { month: "September", monthKey: "september", data: holidayData.september, index: 8 },
    { month: "October", monthKey: "october", data: holidayData.october, index: 9 },
    { month: "November", monthKey: "november", data: holidayData.november, index: 10 },
    { month: "December", monthKey: "december", data: holidayData.december, index: 11 }
  ];

  return (
    <div className="min-h-screen bg-[#0E1116] p-2 md:p-3 font-sans overflow-x-hidden">
      <div style={{ maxWidth: '1400px', margin: '0 auto' }}>
        {/* Header Section */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-2 mb-4">
          <div>
            <h1 className="m-0 mb-1 text-2xl leading-8 font-semibold tracking-[-0.02em] text-[#F8FAFC]">Ecommerce Calendar</h1>
            <p className="m-0 text-[0.875rem] text-[#9AA4B2]">Plan your marketing campaigns around key ecommerce holidays and events</p>
          </div>
          <div className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-[0.8125rem] font-semibold flex-shrink-0" style={{ background: 'rgba(18, 183, 106, 0.14)', color: '#12B76A' }}>
            <Calendar className="w-3.5 h-3.5" />
            2025 Calendar
          </div>
        </div>

        {/* Calendar Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5 mb-6">
          {months.map(({ month, monthKey, data, index }) => (
            <MonthCard
              key={monthKey}
              month={month}
              monthKey={monthKey}
              data={data}
              index={index}
              isExpanded={expandedMonths[monthKey] || false}
              onToggleExpansion={toggleMonthExpansion}
            />
          ))}
        </div>

        {/* Legend */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.6 }}
          className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-5 mb-6"
        >
          <h3 className="m-0 text-[1.0563rem] font-bold text-[#F8FAFC] mb-4 text-center">Event Types</h3>
          <Legend dot="w-3.5 h-3.5" />
        </motion.div>
      </div>
    </div>
  );
};

export default EcommerceHolidaysCalendar;
