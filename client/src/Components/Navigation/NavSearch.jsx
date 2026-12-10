import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Lock } from 'lucide-react';
import { SEARCHABLE_PAGES } from './searchablePages.js';

const MAX_RESULTS = 8;

const VARIANT_CLASSES = {
    dark: {
        wrapper: 'relative w-full px-3 pb-3',
        inputWrapper: 'relative',
        input: 'w-full pl-8 pr-3 py-1.5 rounded-lg text-sm bg-[#1B202A] border border-[#2E3542] text-gray-100 placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors',
        icon: 'absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500 cursor-pointer',
        dropdown: 'absolute left-3 right-3 top-full mt-1 bg-[#1B202A] border border-[#2E3542] rounded-2xl shadow-lg z-50 max-h-72 overflow-y-auto',
        row: 'flex items-center justify-between gap-2 px-3 py-2 text-sm text-gray-200 hover:bg-[#2E3542] cursor-pointer transition-colors',
        empty: 'px-3 py-2 text-sm text-gray-500',
        lock: 'w-3.5 h-3.5 text-amber-500 shrink-0',
        hint: 'text-xs text-gray-500',
    },
    light: {
        wrapper: 'relative w-full px-4 pb-3',
        inputWrapper: 'relative',
        input: 'w-full pl-8 pr-3 py-1.5 rounded-lg text-sm bg-white border border-gray-200 text-gray-700 placeholder-gray-400 focus:outline-none focus:border-blue-500 transition-colors',
        icon: 'absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 cursor-pointer',
        dropdown: 'absolute left-4 right-4 top-full mt-1 bg-white border border-gray-200 rounded-2xl shadow-lg z-50 max-h-72 overflow-y-auto',
        row: 'flex items-center justify-between gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-blue-50 cursor-pointer transition-colors',
        empty: 'px-3 py-2 text-sm text-gray-400',
        lock: 'w-3 h-3 text-amber-500 shrink-0',
        hint: 'text-xs text-gray-400',
    },
};

const levenshtein = (a, b) => {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = new Array(n + 1);
    for (let j = 0; j <= n; j++) dp[j] = j;
    for (let i = 1; i <= m; i++) {
        let prev = dp[0];
        dp[0] = i;
        for (let j = 1; j <= n; j++) {
            const temp = dp[j];
            dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
            prev = temp;
        }
    }
    return dp[n];
};

// How many typos to tolerate for a query word of this length. Short words (<=3 chars, e.g.
// abbreviations like "ppc") require an exact match - fuzzy tolerance on them produces noise.
const maxEditDistance = (len) => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 8 ? 2 : 3);

// 0 = exact substring match, 1..maxDist = fuzzy/typo match, -1 = no match within tolerance.
const wordScoreInText = (word, text) => {
    if (text.includes(word)) return 0;
    const maxDist = maxEditDistance(word.length);
    let best = Infinity;
    for (let start = 0; start < text.length; start++) {
        for (let len = Math.max(1, word.length - maxDist); len <= word.length + maxDist; len++) {
            if (start + len > text.length) break;
            const dist = levenshtein(word, text.slice(start, start + len));
            if (dist < best) best = dist;
        }
    }
    return best <= maxDist ? best : -1;
};

// Every word in the query must match somewhere in the label or keywords (substring or typo-
// tolerant fuzzy match) for the entry to qualify. Each keyword is scored on its own, so a typo
// tolerance can't stitch two unrelated keywords together now that entries carry many keywords.
// Label matches are weighted above keyword-only matches so the entry's own name wins ties, and a
// query that is a whole label or keyword ("sellable products") beats one that matches word by word.
const bestScore = (word, texts) => {
    let best = -1;
    for (const text of texts) {
        const sc = wordScoreInText(word, text);
        if (sc !== -1 && (best === -1 || sc < best)) best = sc;
    }
    return best;
};

// Returns null when the entry does not match. (A real score can be 0 or negative: the phrase bonus
// below can take a perfect match under zero, so -1 can't be used as the "no match" marker.)
const entryScore = (entry, queryWords) => {
    const label = entry.label.toLowerCase();
    const keywords = entry.keywords.map((k) => k.toLowerCase());
    let total = 0;
    for (const word of queryWords) {
        const labelScore = wordScoreInText(word, label);
        const keywordScore = bestScore(word, keywords);
        if (labelScore === -1 && keywordScore === -1) return null;
        const best = labelScore === -1 ? keywordScore + 0.5
            : keywordScore === -1 ? labelScore
                : Math.min(labelScore, keywordScore + 0.5);
        total += best;
    }
    const phrase = queryWords.join(' ');
    if (queryWords.length > 1 && (label.includes(phrase) || keywords.some((k) => k.includes(phrase)))) total -= 1;
    return total;
};

export const getMatches = (query) => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return SEARCHABLE_PAGES
        .map((entry, index) => ({ entry, index, score: entryScore(entry, words) }))
        .filter((m) => m.score !== null)
        .sort((x, y) => (x.score - y.score) || (x.index - y.index))
        .slice(0, MAX_RESULTS)
        .map((m) => m.entry);
};

const NavSearch = ({ variant = 'dark', isPremiumLocked = false, onNavigate }) => {
    const [query, setQuery] = useState('');
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const navigate = useNavigate();
    const containerRef = useRef(null);

    const classes = VARIANT_CLASSES[variant] || VARIANT_CLASSES.dark;

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedQuery(query);
            if (query.trim()) setIsOpen(true);
        }, 300);
        return () => clearTimeout(timer);
    }, [query]);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (containerRef.current && !containerRef.current.contains(e.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const matches = getMatches(debouncedQuery);

    const goToEntry = (entry) => {
        if (!entry) return;
        const separator = entry.path.includes('?') ? '&' : '?';
        // Entries with a specific in-page target (e.g. Cancel Subscription) are handled by that
        // page's own scroll+highlight effect via `highlight=<key>`. Everything else gets a
        // generic "you've arrived" flash from MainPagesLayout via `searchArrival=1` - kept on a
        // separate param so the two mechanisms never both fire for the same navigation.
        const marker = entry.highlight ? `highlight=${entry.highlight}` : 'searchArrival=1';
        const destination = `${entry.path}${separator}${marker}`;
        navigate(destination);
        setQuery('');
        setDebouncedQuery('');
        setIsOpen(false);
        onNavigate?.();
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter') {
            // Use what is typed right now, not the debounced copy, so typing and pressing Enter
            // straight away still opens the best match.
            goToEntry(getMatches(query)[0]);
        } else if (e.key === 'Escape') {
            setIsOpen(false);
        }
    };

    return (
        <div className={classes.wrapper} ref={containerRef}>
            <div className={classes.inputWrapper}>
                <Search
                    className={classes.icon}
                    onClick={() => goToEntry(getMatches(query)[0])}
                />
                <input
                    type="text"
                    value={query}
                    placeholder="Search pages, tabs, settings..."
                    onChange={(e) => setQuery(e.target.value)}
                    onFocus={() => query.trim() && setIsOpen(true)}
                    onKeyDown={handleKeyDown}
                    className={classes.input}
                />
            </div>

            {isOpen && debouncedQuery.trim() && (
                <div className={classes.dropdown}>
                    {matches.length === 0 ? (
                        <div className={classes.empty}>Nothing matches that. Try another word.</div>
                    ) : (
                        matches.map((entry) => (
                            <div
                                key={`${entry.label}|${entry.path}`}
                                className={classes.row}
                                onClick={() => goToEntry(entry)}
                            >
                                <span className="min-w-0 flex-1 truncate">
                                    {entry.label}
                                    {entry.hint && <span className={classes.hint}> · {entry.hint}</span>}
                                </span>
                                {entry.lockable && isPremiumLocked && <Lock className={classes.lock} />}
                            </div>
                        ))
                    )}
                </div>
            )}
        </div>
    );
};

export default NavSearch;
