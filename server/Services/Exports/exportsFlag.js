/**
 * exportsFlag.js
 *
 * Large exports are ON by default. Set EXPORTS_ENABLED=false in .env to switch the whole feature off
 * (the API refuses to start one, the list comes back empty so the app keeps its direct browser
 * download, and the integration worker does not start the export queue worker).
 */
const exportsEnabled = () => String(process.env.EXPORTS_ENABLED || '').toLowerCase() !== 'false';

module.exports = { exportsEnabled };
