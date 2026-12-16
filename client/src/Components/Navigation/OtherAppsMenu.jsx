import { useEffect, useRef, useState } from 'react';
import { LayoutGrid, ChevronRight } from 'lucide-react';
import bidBisonIcon from '../../assets/Logo/bidbison-icon.png';
import refunzoIcon from '../../assets/Logo/refunzo-icon.png';
import { isEsfLoginEnabled, esfServicesUrl } from '../../utils/esfSession.js';

/**
 * The other eStore Factory tools, named as on the services page. Every link goes to the services page, which opens
 * the tool (or offers it) with the one eStore Factory login, in the same tab. Without VITE_ESF_URL: the tools' own sites.
 */
const otherApps = () => {
    const esf = isEsfLoginEnabled();
    return [
        { name: 'Amazon Ads Automation Tool', href: esf ? esfServicesUrl() : 'https://bidbison.com/', logo: bidBisonIcon },
        { name: 'Amazon FBA Refunds Tool', href: esf ? esfServicesUrl() : 'https://www.refunzo.com/', logo: refunzoIcon },
    ];
};

/** A grid button beside the profile picture in the top bar. It opens a small window headed "Our other tools". */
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
                aria-label="Our other tools"
                aria-haspopup="true"
                aria-expanded={open}
                title="Our other tools"
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors duration-200 cursor-pointer ${open ? 'bg-[rgba(255,255,255,0.08)]' : 'hover:bg-[rgba(255,255,255,0.06)]'}`}
            >
                <LayoutGrid className="w-4 h-4 text-[#9AA4B2]" />
            </button>

            {open && (
                <div
                    role="menu"
                    aria-label="Our other tools"
                    className="absolute right-0 top-12 z-[999] w-[16.5rem] overflow-hidden rounded-[10px] border border-[#2E3542] bg-[#1B202A] shadow-xl"
                >
                    <div className="px-4 py-3 border-b border-[#2E3542] bg-[#151922] text-[0.8125rem] font-bold text-[#F8FAFC]">
                        Our other tools
                    </div>
                    <div className="p-2 flex flex-col gap-1">
                        {otherApps().map((app) => (
                            <a
                                key={app.name}
                                href={app.href}
                                role="menuitem"
                                onClick={() => setOpen(false)}
                                className="group flex items-center gap-3 rounded-lg px-2.5 py-2 text-[#F8FAFC] no-underline transition-colors hover:bg-[rgba(255,255,255,0.06)]"
                            >
                                <span className="flex h-10 w-10 flex-none items-center justify-center rounded-lg bg-white p-1.5">
                                    <img src={app.logo} alt="" className="h-full w-full object-contain" />
                                </span>
                                <span className="flex-1 text-[0.875rem] font-semibold">{app.name}</span>
                                <ChevronRight className="h-3.5 w-3.5 text-[#6F7887] group-hover:text-[#9AA4B2]" />
                            </a>
                        ))}
                    </div>
                    {isEsfLoginEnabled() && (
                        <a
                            href={esfServicesUrl()}
                            onClick={() => setOpen(false)}
                            className="block border-t border-[#2E3542] px-4 py-2.5 text-center text-[0.8125rem] font-semibold text-[#9AA4B2] no-underline transition-colors hover:bg-[rgba(255,255,255,0.04)] hover:text-[#F8FAFC]"
                        >
                            See all tools
                        </a>
                    )}
                </div>
            )}
        </div>
    );
};

export default OtherAppsMenu;
