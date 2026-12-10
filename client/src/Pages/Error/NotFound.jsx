import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, SearchX } from 'lucide-react';

/**
 * "This address is not a page": shown inside the app layout (sidebar stays) instead of an empty
 * product page, with a way back to the Dashboard.
 */
const NotFound = ({ dashboardPath = '/seller-central-checker/dashboard' }) => {
  const { pathname } = useLocation();
  return (
    <div className="flex items-center justify-center min-h-[60vh] bg-[#0E1116]">
      <div className="text-center p-6 max-w-md">
        <SearchX className="w-10 h-10 mx-auto mb-3 text-[#F2686C]" aria-hidden="true" />
        <h1 className="text-lg font-semibold text-[#F8FAFC] mb-1">Page not found</h1>
        <p className="text-sm text-[#9AA4B2] mb-1">We could not find a page at</p>
        <p className="font-mono text-xs text-[#D5DAE1] bg-[#1B202A] border border-[#2E3542] rounded px-2 py-1 mb-4 break-all">{pathname}</p>
        <Link
          to={dashboardPath}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E5484D] hover:bg-[#DC3E42] text-white text-sm font-semibold"
        >
          <Home className="w-4 h-4" />
          Go to the Dashboard
        </Link>
      </div>
    </div>
  );
};

export default NotFound;
