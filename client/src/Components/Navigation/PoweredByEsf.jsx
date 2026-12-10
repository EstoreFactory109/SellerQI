import React from 'react';
import esfLogo from '../../assets/Logo/esf-logo.png';
import { COLORS } from '../Shared/index.js';

// "Powered by [eStore Factory logo]": the small credit line under the SellerQI logo. The logo's
// blue lettering does not read on the dark card, so it sits on a small white chip (the same
// treatment the Fix it pages use for it).
const PoweredByEsf = ({ className = '' }) => (
    <div className={`flex items-center justify-center gap-1.5 ${className}`}>
        <span className="text-[0.625rem] font-medium whitespace-nowrap" style={{ color: COLORS.textMuted }}>Powered by</span>
        <span className="flex items-center rounded-[5px] bg-white px-1.5 py-[3px]">
            <img src={esfLogo} alt="eStore Factory" className="h-[0.7rem] w-auto" />
        </span>
    </div>
);

export default PoweredByEsf;
