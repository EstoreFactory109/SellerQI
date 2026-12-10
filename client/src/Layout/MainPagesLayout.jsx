import { Link, Outlet, useLocation } from 'react-router-dom'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import TopNav from '../Components/Navigation/TopNav'
import LeftNavSection from '../Components/Navigation/LeftNavSection'
import LeftNavSectionForTablet from '../Components/Navigation/LeftNavSectionForTablet'
import TrialBanner from '../Components/TrialBanner/TrialBanner'
import ExportTray from '../Components/Exports/ExportTray.jsx'
import ErrorBoundary from '../Components/ErrorBoundary/ErrorBoundary'
import QMatePanel from '../Components/QMate/QMatePanel.jsx'
import { QMateContext } from '../contexts/QMateContext.js'
import { COLORS } from '../Components/Shared/index.js'

const MainPagesLayout = () => {
  const location = useLocation()
  const scrollContainerRef = useRef(null)
  const [showArrivalFlash, setShowArrivalFlash] = useState(false)
  const [qmatePanelOpen, setQmatePanelOpen] = useState(false)
  // A question a page asked us to open QMate with (see QMateContext). Cleared on
  // close so reopening the drawer manually doesn't re-ask the last question.
  const [qmateQuestion, setQmateQuestion] = useState(null)
  const onQMatePage = location.pathname.includes('qmate')
  // Remount the page when its marketplace changes. Switching resets the marketplace-scoped
  // Redux slices (store.js), but pages fetch on mount, so an already-mounted page would sit
  // on empty state. The old switcher got the same effect from a full page reload.
  const selectedMarketplace = useSelector((s) => s.marketplace?.selected)
  const marketplaceKey = selectedMarketplace ? `${selectedMarketplace.country}:${selectedMarketplace.region}` : 'none'

  /**
   * Height opt-ins, because the wrapper around <Outlet/> is auto-height by default and
   * nothing inside it can resolve a percentage height against that.
   *
   * ownsItsScrolling — the page manages its own scroll panes and must be exactly the
   * viewport, never taller. QMate already needed this; the Messages inbox is the same
   * shape, with a list and a conversation that scroll independently and a composer
   * pinned to the bottom.
   *
   * fillsViewport — the page scrolls normally but must COVER the viewport, so an empty
   * or short state does not leave its background stopping halfway down the screen.
   *
   * Both are route-scoped rather than applied to every page, because turning the shared
   * wrapper into a flex column would change the box model for every page under this
   * layout to fix two.
   *
   * fillsViewport matches the ESF client group by PREFIX rather than naming each route.
   * Every page in that group is built to the same shape — a full-bleed tinted background
   * with a centred 1170px column — so every one of them showed the same halfway-down
   * background when it had little or no data, and listing them one at a time just meant
   * coming back for the next one. `/esf/estore-factory/zoho-projects` is not caught by
   * this: it renders under EsfLayout, where this component never mounts.
   */
  const ownsItsScrolling = onQMatePage || location.pathname.includes('estore-factory/messages')
  const fillsViewport = ownsItsScrolling
    || location.pathname.includes('estore-factory/')
    || location.pathname.includes('client-dashboard')

  // Given to every page below via context so a single row can ask about itself.
  const qmateValue = useMemo(() => ({
    askQMate: (question) => {
      setQmateQuestion(typeof question === 'string' && question.trim() ? question.trim() : null)
      setQmatePanelOpen(true)
    }
  }), [])

  const closeQMate = () => {
    setQmatePanelOpen(false)
    setQmateQuestion(null)
  }

  // Reset scroll position when route changes
  useEffect(() => {
    const resetScroll = () => {
      // Reset the scroll container - this is the main scrollable area
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0
      }
      // Also reset window scroll
      window.scrollTo({ top: 0, behavior: 'instant' })
      
      // Also try to reset any nested scrollable containers that might have scrolled.
      // Skips the sidebars (data-preserve-scroll): they are the thing that was just
      // clicked, and snapping them back to the top made the menu jump on every click.
      const nestedScrollContainers = document.querySelectorAll('[class*="overflow-y-auto"], [class*="overflow-auto"]')
      nestedScrollContainers.forEach(container => {
        // Only reset containers that are actually scrolled and not the main container
        if (
          container !== scrollContainerRef.current &&
          container.scrollTop > 0 &&
          !container.closest('[data-preserve-scroll]')
        ) {
          container.scrollTop = 0
        }
      })
    }

    // Reset immediately when route changes
    resetScroll()
    
    // Use requestAnimationFrame to ensure DOM is ready, then reset multiple times
    // This handles cases where content might render after the initial reset
    requestAnimationFrame(() => {
      resetScroll()
      // Multiple timeouts to catch different render phases
      setTimeout(resetScroll, 0)
      setTimeout(resetScroll, 10)
      setTimeout(resetScroll, 50)
      setTimeout(resetScroll, 100)
      // Additional delayed reset to catch any late-rendering content or animations
      setTimeout(resetScroll, 200)
      setTimeout(resetScroll, 300)
    })
  }, [location.pathname])

  // Brief highlight flash at the top of the page when arriving via a side-panel search result
  // that has no specific in-page target to scroll to (see NavSearch.jsx / searchablePages.js -
  // entries with their own `highlight` key scroll to and pulse a specific element instead).
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('searchArrival') !== '1') return
    setShowArrivalFlash(true)
    params.delete('searchArrival')
    const newSearch = params.toString()
    window.history.replaceState(null, '', `${location.pathname}${newSearch ? `?${newSearch}` : ''}`)
    const timer = setTimeout(() => setShowArrivalFlash(false), 1200)
    return () => clearTimeout(timer)
  }, [location.pathname, location.search])

  return (
    <div className='flex min-h-screen w-full overflow-x-hidden bg-[#0E1116]'>
        <LeftNavSection  />
        <LeftNavSectionForTablet/>
        <section className='relative flex-1 min-w-0 h-[100vh] flex flex-col overflow-x-hidden'>
            <TopNav/>
            <TrialBanner/>
            {/* Large exports being built in the background / ready to download; fixed-position, survives page changes */}
            <ExportTray/>
            <div
              ref={scrollContainerRef}
              className={`relative flex-1 min-h-0 overflow-x-hidden scrollbar-hide ${ownsItsScrolling ? 'overflow-hidden flex flex-col' : 'overflow-y-auto'}`}
              style={{ overscrollBehaviorY: 'auto', overscrollBehaviorX: 'contain', scrollBehavior: 'smooth' }}
            >
                {showArrivalFlash && (
                    <div className="pointer-events-none absolute inset-x-0 top-0 h-28 z-20 bg-gradient-to-b from-blue-500/25 via-blue-500/10 to-transparent animate-pulse" />
                )}
                <div
                  // Each page slides in from the right (Bid Bison's fadeInLeftAllPage); the key restarts it per page.
                  key={location.pathname}
                  className={`fadeInLeftAllPage bb-page ${
                    ownsItsScrolling
                      ? 'flex-1 min-h-0 flex flex-col lg:pt-0 pt-[8vh] pb-0'
                      : fillsViewport
                        ? 'min-h-full flex flex-col lg:pt-0 pt-[8vh] pb-0'
                        : 'lg:pt-0 pt-[8vh] pb-0'
                  }`}
                >
                    <ErrorBoundary resetKey={location.pathname} title="Page Error" message="Something went wrong loading this page. Try navigating again or refreshing.">
                        <QMateContext.Provider value={qmateValue}>
                            <Fragment key={marketplaceKey}>
                                <Outlet/>
                            </Fragment>
                        </QMateContext.Provider>
                    </ErrorBoundary>
                    {/* Page footer. Pages that run their own scroll panes (QMate, Messages) have none. */}
                    {!ownsItsScrolling && (
                        <footer className="bb-footer mt-auto">
                            <div>
                                Copyright &copy; <span className="font-extrabold" style={{ color: 'var(--color-primary)' }}>SellerQI</span> {new Date().getFullYear()}. All rights reserved.
                            </div>
                            <div className="flex items-center gap-4">
                                <Link to="/seller-central-checker/settings?tab=support">Support</Link>
                            </div>
                        </footer>
                    )}
                </div>
            </div>
        </section>

        {/* Floating "Ask QMate" - available on every page under this layout except the
            QMate chat page itself (where it would be redundant). Opens a slide-in chat
            drawer in place, rather than navigating away to the full QMate page. */}
        {!onQMatePage && (
            <div className="fixed z-50 group" style={{ right: 26, bottom: 26 }}>
                {/* Hover/focus description so sellers know what this button is */}
                <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full right-0 mb-3 w-[252px] rounded-xl p-3 text-xs leading-[16.2px] shadow-2xl opacity-0 translate-y-1 transition-all duration-150 group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0"
                    style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, color: COLORS.textSecondary }}
                >
                    <div className="font-semibold mb-1" style={{ color: COLORS.textPrimary }}>QMate — your AI Copilot</div>
                    Ask it anything about your Amazon account — sales, profit, ads, inventory, issues — and it answers from your own data.
                </div>
                <button
                    type="button"
                    onClick={() => setQmatePanelOpen(true)}
                    aria-label="Ask QMate, your AI Copilot. Ask anything about your Amazon account."
                    className="flex items-center gap-2 rounded-full shadow-2xl transition-colors"
                    style={{
                        padding: '9px 14.4px 9px 9.9px',
                        border: '1px solid rgba(229, 72, 77,.45)',
                        background: COLORS.surface,
                        color: COLORS.textPrimary,
                    }}
                >
                    <span
                        className="w-[19.8px] h-[19.8px] rounded-md flex items-center justify-center text-xs font-bold"
                        style={{ background: COLORS.accent, color: '#fff' }}
                    >
                        Q
                    </span>
                    <span style={{ fontSize: '0.8125rem', fontWeight: 600 }}>Ask QMate</span>
                </button>
            </div>
        )}

        <QMatePanel isOpen={qmatePanelOpen} onClose={closeQMate} initialQuestion={qmateQuestion} />
    </div>
  )
}

export default MainPagesLayout