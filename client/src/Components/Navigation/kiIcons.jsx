import React from 'react';

// Bid Bison draws its sidebar with the Keenicons outline font (`<i class="ki-outline ki-…">`), so the
// SellerQI sidebar does too. Each export is a component with the same call shape as a lucide icon
// (className / style), so the nav rows take either.
const makeIcon = (name) => {
    const KiIcon = ({ className = '', style }) => (
        <i aria-hidden="true" className={`ki-outline ki-${name} bb-ki ${className}`} style={style} />
    );
    KiIcon.displayName = `Ki(${name})`;
    return KiIcon;
};

export const KiDashboard = makeIcon('element-11');
export const KiProducts = makeIcon('cube-2');
export const KiTasks = makeIcon('notepad-edit');
export const KiProfit = makeIcon('dollar');
export const KiReimbursement = makeIcon('wallet');
export const KiIssues = makeIcon('shield-cross');
export const KiReview = makeIcon('star');
export const KiOrders = makeIcon('delivery');
export const KiShipments = makeIcon('delivery-3');
export const KiHistory = makeIcon('time');
export const KiTeam = makeIcon('people');
export const KiMember = makeIcon('profile-user');
export const KiSettings = makeIcon('gear');
export const KiGear = makeIcon('setting-2');
export const KiCalendar = makeIcon('calendar');
export const KiSearch = makeIcon('magnifier');
export const KiCollapse = makeIcon('left-square');
export const KiExpand = makeIcon('right-square');
export const KiUser = makeIcon('user');
export const KiKey = makeIcon('key');
