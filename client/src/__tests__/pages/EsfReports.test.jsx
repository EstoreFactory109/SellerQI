/**
 * Estore Factory > Reports.
 *
 * jsdom has no layout engine, so this cannot check that the thumbnail LOOKS
 * right. What it can pin is the behaviour that broke or would break silently:
 *
 *  - a report with no data must not be clickable, and must show its reason
 *  - selecting a card must move it into the panel
 *  - the pager must fetch the next page and must not fetch past the end
 *  - a failed page fetch must leave the rows already on screen alone
 *  - the document preview must render the report's own title and bullets
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

import Reports from '../../Pages/ESF/EstoreFactory/Reports.jsx';
import axiosInstance from '../../config/axios.config.js';

vi.mock('../../config/axios.config.js', () => ({
    default: { get: vi.fn() },
}));

// jsdom ships no ResizeObserver, and the document thumbnail measures itself
// with one. Without this the panel throws on mount.
beforeEach(() => {
    window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});

// Restore spies even when a test fails partway, so one broken test cannot take
// the rest of the file down with it.
afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe').forEach((frame) => frame.remove());
});

const makeRows = (count, prefix = 'SKU') =>
    Array.from({ length: count }, (_, i) => ({ sku: `${prefix}-${i + 1}`, available: i, alert: '' }));

const AVAILABLE_REPORT = {
    key: 'inventory-restock',
    name: 'Inventory Restock',
    cadence: 'BI-WEEKLY',
    format: 'xlsx',
    available: true,
    date: 'Fetched 25 Apr 2026',
    generatedAt: '2026-04-25T00:00:00.000Z',
    tone: 'watch',
    insight: '3 SKUs urgent, 12 need restock',
    pageSize: 10,
    summary: {
        headline: '40 SKUs tracked across this marketplace',
        stats: [{ label: 'SKUs tracked', value: 40 }, { label: 'Urgent', value: 3, tone: 'watch' }],
        columns: [{ key: 'sku', label: 'SKU' }, { key: 'available', label: 'Available', format: 'number' }],
        rows: makeRows(10),
        totalRows: 40,
    },
    highlights: [
        { text: '3 SKUs flagged urgent by Amazon and 1 already out of stock.', tone: 'watch' },
        { text: '[Purchase orders raised this cycle]', tone: 'fill' },
    ],
    caveats: [],
};

const UNAVAILABLE_REPORT = {
    key: 'fba-aged-inventory',
    name: 'FBA Aged Inventory',
    cadence: 'MONTHLY',
    format: 'xlsx',
    available: false,
    reason: 'No FBA inventory in this marketplace, so there is nothing ageing.',
    insight: '',
    tone: 'neutral',
};

const payload = (reports = [AVAILABLE_REPORT, UNAVAILABLE_REPORT]) => ({
    data: {
        data: {
            marketplace: { country: 'US', region: 'NA' },
            reports,
            featuredKey: reports.find((r) => r.available)?.key || null,
            counts: { total: reports.length, available: reports.filter((r) => r.available).length },
        },
    },
});

const renderPage = () => {
    const store = configureStore({
        reducer: { currency: (state = { currency: '$' }) => state },
    });
    return render(
        <Provider store={store}>
            <MemoryRouter><Reports /></MemoryRouter>
        </Provider>
    );
};

describe('ESF Reports page', () => {
    it('shows the featured report in the panel once loaded', async () => {
        axiosInstance.get.mockResolvedValue(payload());
        renderPage();

        await waitFor(() => {
            expect(screen.getAllByText('Inventory Restock').length).toBeGreaterThan(0);
        });
        // In the panel, and again as the table's subtitle inside the document.
        expect(screen.getAllByText('40 SKUs tracked across this marketplace').length).toBeGreaterThan(0);
    });

    it('renders the document preview with the report title and its bullets', async () => {
        axiosInstance.get.mockResolvedValue(payload());
        renderPage();

        await waitFor(() => expect(screen.getByText('report preview · scroll to read')).toBeInTheDocument());
        // The document's own sections, not the app chrome.
        expect(screen.getByText('Executive Summary')).toBeInTheDocument();
        expect(screen.getByText('Performance Highlights')).toBeInTheDocument();
        // The manager's unfillable placeholder is never shown to a client.
        expect(screen.queryByText('Actions Taken This Cycle')).toBeNull();
        expect(screen.queryByText(/Purchase orders raised this cycle/)).toBeNull();
    });

    it('states the reason on a report with no data and does not make it clickable', async () => {
        axiosInstance.get.mockResolvedValue(payload());
        renderPage();

        await waitFor(() => {
            expect(screen.getByText('No FBA inventory in this marketplace, so there is nothing ageing.')).toBeInTheDocument();
        });
        expect(screen.getByText('Waiting on data')).toBeInTheDocument();

        // The unavailable card must not be a button, so it cannot be selected.
        const buttons = screen.getAllByRole('button');
        expect(buttons.some((b) => within(b).queryByText('FBA Aged Inventory'))).toBe(false);
    });

    it('fetches the next page and leaves the first page untouched going back', async () => {
        axiosInstance.get.mockImplementation((url) => {
            if (url.includes('/rows')) {
                return Promise.resolve({
                    data: { data: { rows: makeRows(10, 'PAGE2'), page: 2, pageSize: 10, totalRows: 40, totalPages: 4 } },
                });
            }
            return Promise.resolve(payload());
        });
        renderPage();

        // The row count line belongs to the pager alone, so it is the unambiguous
        // signal that the paged table has rendered — SKU-1 also appears in the
        // document preview beside it.
        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());

        await userEvent.click(screen.getByRole('button', { name: 'Next page' }));

        await waitFor(() => expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page'));
        expect(screen.getByText('PAGE2-1')).toBeInTheDocument();

        // Going back to page 1 uses the rows that came with the card — no refetch.
        const callsBefore = axiosInstance.get.mock.calls.length;
        await userEvent.click(screen.getByRole('button', { name: 'Previous page' }));
        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());
        expect(axiosInstance.get.mock.calls.length).toBe(callsBefore);
    });

    it('keeps the visible rows when a page fetch fails', async () => {
        axiosInstance.get.mockImplementation((url) => {
            if (url.includes('/rows')) return Promise.reject(new Error('network'));
            return Promise.resolve(payload());
        });
        renderPage();

        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());
        await userEvent.click(screen.getByRole('button', { name: 'Next page' }));

        await waitFor(() => expect(screen.getByText('Could not load that page.')).toBeInTheDocument());
        // The table did not empty itself over a failed fetch. (SKU-1 shows in both
        // the document preview and the table, hence getAllByText.)
        expect(screen.getAllByText('SKU-1').length).toBeGreaterThan(0);
        expect(screen.getByText('SKU-10')).toBeInTheDocument();
    });

    it('does not offer a pager when everything fits on one page', async () => {
        const small = {
            ...AVAILABLE_REPORT,
            summary: { ...AVAILABLE_REPORT.summary, rows: makeRows(3), totalRows: 3 },
        };
        axiosInstance.get.mockResolvedValue(payload([small]));
        renderPage();

        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 3 of 3')).toBeInTheDocument());
        expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Previous page' })).not.toBeInTheDocument();
    });

    it('explains an empty table rather than rendering nothing', async () => {
        const empty = {
            ...AVAILABLE_REPORT,
            key: 'buybox',
            name: 'Weekly Buybox Report',
            summary: {
                ...AVAILABLE_REPORT.summary,
                rows: [],
                totalRows: 0,
                emptyMessage: 'Every tracked ASIN currently holds the Buy Box. Nothing to action.',
            },
        };
        axiosInstance.get.mockResolvedValue(payload([empty]));
        renderPage();

        await waitFor(() => {
            expect(screen.getAllByText(/Every tracked ASIN currently holds the Buy Box/).length).toBeGreaterThan(0);
        });
    });

    it('opts its scroll regions back into a visible scrollbar', async () => {
        // index.css hides scrollbars on EVERY element via `*`, so a panel that
        // scrolls inside a fixed height shows no affordance unless it opts back
        // in with `esf-scroll`. Without this the content just looks cut off.
        axiosInstance.get.mockResolvedValue(payload());
        const { container } = renderPage();

        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());

        // The table body on the right, and the document tile on the left — the
        // tile takes the light variant because it sits on a white page.
        expect(container.querySelectorAll('.esf-scroll').length).toBeGreaterThanOrEqual(2);
        expect(container.querySelector('.esf-scroll--light')).not.toBeNull();
    });

    it('offers download on a report with data and disables it on one without', async () => {
        axiosInstance.get.mockResolvedValue(payload());
        renderPage();

        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());

        expect(screen.getByLabelText('Download Inventory Restock as PDF')).toBeEnabled();
        // Nothing to produce for a report with no data — it would save a blank page.
        expect(screen.getByLabelText('Download FBA Aged Inventory as PDF')).toBeDisabled();
    });

    it('renders the document off-screen and sends it to the printer', async () => {
        const print = vi.fn();
        // The real iframe is appended so jsdom gives it a real contentWindow and
        // document.write works; only print() is stubbed, since jsdom has none.
        // Narrow on purpose: intercepting every appendChild also intercepts the
        // one testing-library uses to mount, which breaks the render entirely.
        const realAppend = document.body.appendChild.bind(document.body);
        vi.spyOn(document.body, 'appendChild').mockImplementation((node) => {
            const appended = realAppend(node);
            if (node.tagName === 'IFRAME' && node.contentWindow) {
                node.contentWindow.print = print;
            }
            return appended;
        });

        axiosInstance.get.mockResolvedValue(payload());
        renderPage();
        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 40')).toBeInTheDocument());

        await userEvent.click(screen.getByLabelText('Download Inventory Restock as PDF'));

        await waitFor(() => expect(print).toHaveBeenCalled());

        const frame = document.querySelector('iframe');
        const printed = frame.contentWindow.document;
        // What gets printed is the report itself, with its colours preserved and
        // the dialog's default filename naming the report and marketplace.
        expect(printed.body.textContent).toContain('Inventory Restock');
        expect(printed.title).toBe('Inventory Restock - US - Fetched 25 Apr 2026');
        expect(printed.head.innerHTML).toContain('print-color-adjust:exact');
    });

    it('says so when no report has data at all', async () => {
        axiosInstance.get.mockResolvedValue(payload([UNAVAILABLE_REPORT]));
        renderPage();

        await waitFor(() => expect(screen.getByText('No report has data yet')).toBeInTheDocument());
    });

    it('degrades to an error state when the reports call fails', async () => {
        axiosInstance.get.mockRejectedValue(new Error('boom'));
        renderPage();

        await waitFor(() => expect(screen.getByText('Reports are unavailable right now')).toBeInTheDocument());
    });
});

/*
 * Account-wide: a client with several marketplaces sees every one of them,
 * the same whichever marketplace the app has selected — each in its own
 * currency, and each table paged against its own marketplace.
 */
describe('ESF Reports page, account with several marketplaces', () => {
    const section = (marketplace, value, rows = 10, total = 10) => ({
        marketplace,
        available: true,
        date: 'September 2026',
        tableTitle: 'Restock plan',
        pageSize: 10,
        summary: {
            headline: `${marketplace.country} headline`,
            stats: [{ label: 'Reorder value', value, format: 'currency' }],
            columns: [{ key: 'sku', label: 'SKU' }],
            rows: makeRows(rows, `${marketplace.country}-SKU`),
            totalRows: total,
        },
    });
    const US = { country: 'US', region: 'NA', currency: '$' };
    const IN = { country: 'IN', region: 'EU', currency: '₹' };
    const MULTI = {
        ...AVAILABLE_REPORT,
        multi: true,
        marketplace: US,
        isPrimary: true,
        overview: { stats: [{ label: 'SKUs tracked · All marketplaces', value: 55 }], takeaway: 'Lead line.' },
        comparison: {
            title: 'All Marketplaces',
            columns: [{ key: 'market', label: 'Market' }, { key: 'c0', label: 'Reorder value', align: 'right' }],
            rows: [{ market: 'US', c0: '$1,200' }, { market: 'IN', c0: '₹9,488' }],
        },
        sections: [section(US, 1200), section(IN, 9488, 10, 30)],
    };

    it('shows every marketplace, each in its own currency, whatever the app has selected', async () => {
        // The store says '$' — the selected marketplace — and IN must still read ₹.
        axiosInstance.get.mockResolvedValue(payload([MULTI]));
        renderPage();

        await waitFor(() => expect(screen.getAllByText('Amazon IN').length).toBeGreaterThan(0));
        expect(screen.getByText(/All 2 marketplaces · led by Amazon US/)).toBeInTheDocument();
        expect(screen.getAllByText('₹9,488').length).toBeGreaterThan(0);
        expect(screen.getAllByText('SKUs tracked · All marketplaces').length).toBeGreaterThan(0);
    });

    it("pages a marketplace's table against that marketplace, not the selected one", async () => {
        axiosInstance.get.mockImplementation(async (url) => (url.endsWith('/rows')
            ? { data: { data: { rows: makeRows(10, 'IN-PAGE2'), page: 2, totalRows: 30 } } }
            : payload([MULTI])));
        renderPage();

        await waitFor(() => expect(screen.getByText('Showing Rows 1 to 10 of 30')).toBeInTheDocument());
        const pager = screen.getByText('Showing Rows 1 to 10 of 30').closest('[data-testid="table-pagination"]');
        await userEvent.click(within(pager).getByRole('button', { name: /next page/i }));

        await waitFor(() => expect(axiosInstance.get).toHaveBeenCalledWith(
            '/api/pagewise/esf/reports/inventory-restock/rows',
            { params: { page: 2, limit: 10, country: 'IN', region: 'EU' } }
        ));
    });
});
