import React from 'react';
import esfLogo from '../../assets/Logo/esf-logo-white.svg';
import { COLORS } from '../Shared/index.js';

// "Powered by [eStore Factory logo]": the small credit line under the SellerQI logo, using the
// white eStore Factory logo (assets/Logo/esf-logo-white.svg) straight on the dark card.
const PoweredByEsf = ({ className = '' }) => (
    <div className={`flex items-center justify-center gap-1.5 ${className}`}>
        <span className="text-[0.625rem] font-medium whitespace-nowrap" style={{ color: COLORS.textMuted }}>Powered by</span>
        <img src={esfLogo} alt="eStore Factory" className="h-[0.8rem] w-auto" />
    </div>
);

export default PoweredByEsf;
