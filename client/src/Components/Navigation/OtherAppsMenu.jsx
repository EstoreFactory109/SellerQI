import React, { useEffect, useRef, useState } from 'react';
import { LayoutGrid, ExternalLink } from 'lucide-react';
import bidBisonIcon from '../../assets/Logo/bidbison-icon.png';
import refunzoIcon from '../../assets/Logo/refunzo-icon.png';

// The sister products. Each opens in a new tab: signing in there is its own login.
const OTHER_APPS = [
    { name: 'Bid Bison', href: 'https://members.bidbison.com/', logo: bidBisonIcon },
    { name: 'Refunzo', href: 'https://members.refunzo.com/app/', logo: refunzoIcon },
];

/**
 * A grid button beside the profile picture in the top bar. It opens a small window headed
 * "Our other apps" with Bid Bison and Refunzo (logo and name).
 */
const OtherAppsMenu = () => {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <div className="relative" ref={wrapRef}>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-label="Our other apps"
                aria-haspopup="true"
                aria-expanded={open}
                title="Our other apps"
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors duration-200 cursor-pointer ${open ? 'bg-[rgba(255,255,255,0.08)]' : 'hover:bg-[rgba(255,255,255,0.06)]'}`}
            >
                <LayoutGrid className="w-4 h-4 text-[#9AA4B2]" />
            </button>

            {open && (
                <div
                    role="menu"
                    aria-label="Our other apps"
                    className="absolute right-0 top-12 z-[999] w-[16.5rem] overflow-hidden rounded-[10px] border border-[#2E3542] bg-[#1B202A] shadow-xl"
                >
                    <div className="px-4 py-3 border-b border-[#2E3542] bg-[#151922] text-[0.8125rem] font-bold text-[#F8FAFC]">
                        Our other apps
                    </div>
                    <div className="p-2 flex flex-col gap-1">
                        {OTHER_APPS.map((app) => (
                            <a
                                key={app.name}
                                href={app.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                role="menuitem"
                                onClick={() => setOpen(false)}
                                className="group flex items-center gap-3 rounded-lg px-2.5 py-2 text-[#F8FAFC] no-underline transition-colors hover:bg-[rgba(255,255,255,0.06)]"
                            >
                                <span className="flex h-10 w-10 flex-none items-center justify-center rounded-lg bg-white p-1.5">
                                    <img src={app.logo} alt="" className="h-full w-full object-contain" />
                                </span>
                                <span className="flex-1 text-[0.875rem] font-semibold">{app.name}</span>
                                <ExternalLink className="h-3.5 w-3.5 text-[#6F7887] group-hover:text-[#9AA4B2]" />
                            </a>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

export default OtherAppsMenu;
