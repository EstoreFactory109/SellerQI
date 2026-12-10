import React from 'react';
import ActivityOverview from '../../Components/Activity/ActivityOverview.jsx';
import '../Admin/bbConsole.css';
import { useEsfUser } from '../../contexts/EsfUserContext.js';
import { canViewClientActivity } from '../../utils/esfActivityAccess.js';

/** ESF portal → Client activity (owner and admins; the server enforces it too). */
const EsfActivity = () => {
  const esfUser = useEsfUser();
  if (!canViewClientActivity(esfUser)) {
    return (
      <div className="bb-con-card m-4 md:m-6 p-8 text-center text-[0.875rem] text-gray-400">
        Only the portal owner and admins can see client activity.
      </div>
    );
  }
  return (
    <ActivityOverview
      overviewUrl="/app/esf/activity"
      timelineUrlFor={(clientId) => `/app/esf/activity/clients/${clientId}`}
      subjectLabel="clients"
    />
  );
};

export default EsfActivity;
