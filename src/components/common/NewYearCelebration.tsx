import { useEffect, useMemo, useState } from 'react';
import { nextNewYearDate } from '@/hooks/useNewYearCountdown';

// Year-end backdrop: dark, a star field, one small constellation and light snow.
// It is pointer-events-none, sits under the title bar and overlays, and carries no
// copy, so it can never block a control. :root[data-anim='off'] stops the motion.
const STAR_COUNT = 50;
const SNOW_COUNT = 18;
const WINDOW_BEFORE_DAYS = 31; // year-end season: December onwards
const WINDOW_AFTER_DAYS = 3;

type Dot = { left: number; top: number; size: number; delay: number; duration: number; opacity: number };

function makeDots(count: number): Dot[] {
    return Array.from({ length: count }, () => ({
        left: Math.random() * 100,
        top: Math.random() * 100,
        size: 1 + Math.random() * 1.4,
        delay: Math.random() * 9,
        duration: 5 + Math.random() * 8,
        opacity: 0.3 + Math.random() * 0.55,
    }));
}

const CONSTELLATION: [number, number][] = [
    [12, 96], [46, 64], [74, 74], [96, 40], [136, 26], [120, 70],
];

export default function NewYearCelebration() {
    const [preview, setPreview] = useState(false);
    const stars = useMemo(() => makeDots(STAR_COUNT), []);
    const snow = useMemo(() => makeDots(SNOW_COUNT), []);

    // Title bar countdown can preview the effect for 10 seconds.
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onPreview = () => {
            setPreview(true);
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => setPreview(false), 10000);
        };
        window.addEventListener('CHANOK_NEW_YEAR_PREVIEW', onPreview);
        return () => {
            window.removeEventListener('CHANOK_NEW_YEAR_PREVIEW', onPreview);
            if (timer) clearTimeout(timer);
        };
    }, []);

    const now = new Date();
    const daysUntilNewYear = (nextNewYearDate().getTime() - now.getTime()) / 86400000;
    const daysSinceNewYear = (now.getTime() - new Date(now.getFullYear(), 0, 1).getTime()) / 86400000;
    const active = preview || daysUntilNewYear <= WINDOW_BEFORE_DAYS || daysSinceNewYear <= WINDOW_AFTER_DAYS;
    if (!active) return null;

    return (
        <div aria-hidden className="pointer-events-none fixed inset-0 z-[1] overflow-hidden select-none">
            {stars.map((dot, index) => (
                <span
                    key={`star-${index}`}
                    className="ny-star absolute rounded-full bg-white"
                    style={{
                        left: `${dot.left}%`,
                        top: `${dot.top}%`,
                        width: dot.size,
                        height: dot.size,
                        opacity: dot.opacity,
                        animationDelay: `${dot.delay}s`,
                        animationDuration: `${dot.duration}s`,
                    }}
                />
            ))}

            <svg
                className="ny-constellation absolute right-[6%] top-[14%] text-white"
                width="170"
                height="120"
                viewBox="0 0 170 120"
                fill="none"
                style={{ opacity: 0.32 }}
            >
                <path d="M12 96 L46 64 L74 74 L96 40 L136 26" stroke="currentColor" strokeWidth="0.6" />
                <path d="M96 40 L120 70" stroke="currentColor" strokeWidth="0.6" strokeOpacity="0.7" />
                {CONSTELLATION.map(([cx, cy], index) => (
                    <circle
                        key={`constellation-${index}`}
                        cx={cx}
                        cy={cy}
                        r={index === 4 ? 2.2 : 1.5}
                        fill="currentColor"
                        className="ny-star"
                        style={{ animationDelay: `${index * 0.6}s` }}
                    />
                ))}
            </svg>

            {snow.map((dot, index) => (
                <span
                    key={`snow-${index}`}
                    className="ny-snow absolute rounded-full bg-white"
                    style={{
                        left: `${dot.left}%`,
                        width: dot.size + 1,
                        height: dot.size + 1,
                        opacity: 0.2 + dot.opacity * 0.35,
                        animationDelay: `${dot.delay}s`,
                        animationDuration: `${dot.duration + 8}s`,
                    }}
                />
            ))}
        </div>
    );
}
