// Standalone search index for the side-panel nav search. Deliberately independent from the
// NavLink lists in LeftNavSection.jsx / LeftNavSectionForTablet.jsx - excludes admin-only
// destinations (user-logging, admin-* settings tabs), the Growth Team pages (only some accounts have
// them), the Plans & Billing tab (kept out of the menu on purpose) and the disabled
// ecommerce-calendar page.
//
// It finds more than pages: tabs, sections and settings people look for by what they DO ("sellable
// products", "shipment discrepancy", "export report", "invite a member"). Each entry opens the page,
// and where the page can open on a given tab (`?tab=`, `?status=`) it opens straight on it.
//
//   label     what the result is called
//   hint      small grey line beside it: where it lives ("Your Products tab")
//   path      where it goes; a `?tab=` / `?status=` goes straight to that tab or view
//   keywords  other words someone might type (synonyms, what the thing is about)
//   lockable  true when a locked (trial-ended) account sees the padlock on it
export const SEARCHABLE_PAGES = [
    // ── Pages ──────────────────────────────────────────────────────────────────────────────
    { label: 'Dashboard', hint: 'Page', path: '/seller-central-checker/dashboard', keywords: ['home', 'overview', 'summary', 'export report', 'download report', 'csv', 'excel', 'marketplaces', 'all marketplaces', 'what to fix first', 'money amazon owes you', 'where your money goes', 'sales and profit', 'performance', 'ads'], lockable: true },
    { label: 'Your Products', hint: 'Page', path: '/seller-central-checker/your-products', keywords: ['inventory', 'catalog', 'products', 'listings', 'asin', 'sku', 'export products'], lockable: true },
    { label: 'Account Issues', hint: 'Page', path: '/seller-central-checker/issues?tab=account', keywords: ['problems', 'errors', 'issues', 'account health', 'policy', 'violations', 'suspension'], lockable: true },
    { label: 'Profitability', hint: 'Page', path: '/seller-central-checker/profitibility-dashboard', keywords: ['profit', 'margin', 'finance', 'table', 'profitability table', 'reports', 'fees', 'cost of goods', 'product costs', 'enter costs'], lockable: true },
    { label: 'Reimbursement', hint: 'Page', path: '/seller-central-checker/reimbursement-dashboard', keywords: ['refund', 'fba', 'reimbursement', 'claims', 'money owed', 'file a claim'], lockable: true },
    { label: 'Review Requests', hint: 'Page', path: '/seller-central-checker/review-request', keywords: ['reviews', 'orders', 'recent orders', 'request a review', 'send review request', 'ratings', 'feedback'], lockable: true },
    { label: 'Orders to Ship', hint: 'Page', path: '/seller-central-checker/fbm-orders', keywords: ['fbm', 'merchant fulfilled', 'fulfil orders', 'shipping', 'unshipped', 'late shipment', 'handling time'], lockable: true },
    { label: 'Shipments to Amazon', hint: 'Page', path: '/seller-central-checker/shipments', keywords: ['inbound', 'fba shipments', 'send to amazon', 'received', 'shipment status'], lockable: true },
    { label: 'Tasks', hint: 'Page', path: '/seller-central-checker/tasks', keywords: ['todo', 'checklist', 'tasks', 'open tasks', 'pending tasks', 'actions', 'fix it', 'to do', 'what to fix'], lockable: true },
    { label: 'Accounts History', hint: 'Page', path: '/seller-central-checker/account-history', keywords: ['history', 'log', 'accounts history', 'past scores', 'changes over time'], lockable: true },

    // ── Your Products tabs ─────────────────────────────────────────────────────────────────
    { label: 'Top Products to Fix', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=topProductsToFix', keywords: ['fix', 'worst products', 'biggest impact', 'profit impact', 'start here', 'priority products'], lockable: true },
    { label: 'Sellable listings', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=active', keywords: ['sellable', 'sellable products', 'active listings', 'active products', 'live listings', 'buyable', 'for sale', 'in stock', 'all products'], lockable: true },
    { label: 'Optimization', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=optimization', keywords: ['optimize', 'grow', 'growth opportunities', 'conversion', 'sessions', 'page views', 'traffic', 'listing quality', 'improve listings'], lockable: true },
    { label: 'Without A+', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=withoutAPlus', keywords: ['a plus', 'a+ content', 'aplus', 'enhanced brand content', 'ebc', 'no a+', 'brand story'], lockable: true },
    { label: 'Not Targeted to Ads', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=notTargetedInAds', keywords: ['not advertised', 'no ads', 'untargeted', 'sponsored products', 'ppc', 'advertising', 'not in campaigns'], lockable: true },
    { label: 'Non-sellable listings', hint: 'Your Products tab', path: '/seller-central-checker/your-products?tab=nonSellable', keywords: ['non sellable', 'unsellable', 'inactive', 'incomplete', 'suppressed', 'out of stock', 'stranded', 'cannot sell', 'not buyable', 'zero availability'], lockable: true },

    // ── Issues ─────────────────────────────────────────────────────────────────────────────
    { label: 'Product Issues', hint: 'Issues page', path: '/seller-central-checker/issues?tab=category', keywords: ['issues', 'listing issues', 'product problems', 'errors', 'by category', 'titles', 'images', 'bullet points', 'description'], lockable: true },
    { label: 'Issues by Product', hint: 'Issues page', path: '/seller-central-checker/issues-by-product', keywords: ['issues', 'per product', 'by asin', 'product by product', 'problems by product'], lockable: true },

    // ── Tasks views ────────────────────────────────────────────────────────────────────────
    { label: 'Completed tasks', hint: 'Tasks view', path: '/seller-central-checker/tasks?status=completed', keywords: ['done', 'finished', 'resolved', 'closed tasks', 'completed'], lockable: true },
    { label: 'All tasks', hint: 'Tasks view', path: '/seller-central-checker/tasks?status=all', keywords: ['every task', 'open and done', 'task history'], lockable: true },

    // ── Reimbursement sections ─────────────────────────────────────────────────────────────
    { label: 'Shipment Discrepancy', hint: 'Reimbursement', path: '/seller-central-checker/reimbursement-dashboard', keywords: ['short shipment', 'units missing', 'received less', 'inbound discrepancy', 'shipment claim', 'shipped vs received'], lockable: true },
    { label: 'Lost and Damaged Inventory', hint: 'Reimbursement', path: '/seller-central-checker/reimbursement-dashboard', keywords: ['lost inventory', 'damaged inventory', 'lost units', 'damaged units', 'disposed inventory', 'warehouse damage', 'missing inventory'], lockable: true },
    { label: 'Refunds Not Returned', hint: 'Reimbursement', path: '/seller-central-checker/reimbursement-dashboard', keywords: ['customer refunds', 'returns', 'not returned', 'refund claims', 'return window'], lockable: true },

    // ── Dashboard features ─────────────────────────────────────────────────────────────────
    { label: 'Export report', hint: 'Dashboard', path: '/seller-central-checker/dashboard', keywords: ['download', 'csv', 'excel', 'export', 'report', 'download report', 'save report'], lockable: true },
    { label: 'Product costs', hint: 'Dashboard', path: '/seller-central-checker/dashboard', keywords: ['cogs', 'cost of goods', 'enter costs', 'upload costs', 'cost per unit', 'product cost', 'purchase price'], lockable: true },
    { label: 'Money Amazon owes you', hint: 'Dashboard', path: '/seller-central-checker/dashboard', keywords: ['owed', 'expected reimbursement', 'claim amount', 'money owed'], lockable: true },

    // ── Settings, team and help ────────────────────────────────────────────────────────────
    { label: 'User Profile', hint: 'Settings', path: '/seller-central-checker/settings?tab=profile', keywords: ['account', 'profile', 'settings', 'name', 'email', 'phone', 'profile photo', 'profile picture', 'avatar', 'change photo'], lockable: false },
    { label: 'Account Integration', hint: 'Settings', path: '/seller-central-checker/settings?tab=account-integration', keywords: ['connect', 'amazon', 'sp-api', 'ads', 'integration', 'connect amazon', 'amazon ads', 'reconnect', 'link account', 'authorize', 'refresh token', 'whatsapp'], lockable: false },
    { label: 'Add Member', hint: 'Settings', path: '/seller-central-checker/settings?tab=members', keywords: ['team', 'members', 'invite', 'add user', 'teammate', 'colleague', 'access', 'permissions', 'page access', 'staff'], lockable: false },
    { label: 'Support', hint: 'Settings', path: '/seller-central-checker/settings?tab=support', keywords: ['help', 'contact', 'ticket', 'support', 'chat', 'send a message', 'report a problem', 'bug', 'question'], lockable: false },
    { label: 'Book a Call', hint: 'Help', path: '/seller-central-checker/consultation', keywords: ['demo', 'onboarding', 'consultation', 'book a call', 'schedule', 'call', 'talk to someone', 'need help', 'meeting'], lockable: false },
];
