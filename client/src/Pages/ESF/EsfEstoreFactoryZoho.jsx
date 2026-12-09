import React from 'react';
import EsfZohoIntegration from '../../Components/ESF/EsfZohoIntegration.jsx';

/**
 * "Estore Factory" section > Zoho Projects.
 *
 * A top-level page (not a Settings tab) for internal eStore Factory tools —
 * distinct from client-facing pages and from the staff member's own account
 * settings. The page title comes from PAGE_TITLES in EsfLayout, matching how
 * EsfClients/EsfUsers work, so no local heading is rendered here.
 */
const EsfEstoreFactoryZoho = () => (
  <div className="relative min-h-full w-full overflow-hidden bg-[#0E1116] p-4 md:p-6">
    <div className="relative max-w-[1600px] w-full">
      <EsfZohoIntegration />
    </div>
  </div>
);

export default EsfEstoreFactoryZoho;
