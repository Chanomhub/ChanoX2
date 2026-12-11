import { useState, useEffect, useCallback, useMemo } from 'react';

export interface TimeLeft {
    days: number;
    hours: number;
    minutes: number;
    seconds: number;
}

// Local midnight of the next January 1st. Rolls forward past a New Year that
// has already happened, so the countdown and the event never go stale.
export function nextNewYearDate(): Date {
    const now = new Date();
    const thisYear = new Date(now.getFullYear(), 0, 1, 0, 0, 0);
    return thisYear.getTime() > now.getTime() ? thisYear : new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0);
}

export function useNewYearCountdown() {
    const [timeLeft, setTimeLeft] = useState<TimeLeft | null>(null);
    const [isNewYear, setIsNewYear] = useState(false);

    // Stable per mount: a new Date each render re-creates calculateTimeLeft and
    // the countdown effect would re-run forever ("Maximum update depth exceeded").
    const newYearDate = useMemo(nextNewYearDate, []);

    const calculateTimeLeft = useCallback(() => {
        const now = new Date();
        const difference = newYearDate.getTime() - now.getTime();

        if (difference <= 0) {
            setIsNewYear(true);
            return null;
        }

        return {
            days: Math.floor(difference / (1000 * 60 * 60 * 24)),
            hours: Math.floor((difference / (1000 * 60 * 60)) % 24),
            minutes: Math.floor((difference / 1000 / 60) % 60),
            seconds: Math.floor((difference / 1000) % 60)
        };
    }, [newYearDate]);

    useEffect(() => {
        // Initial calculation
        setTimeLeft(calculateTimeLeft());

        const timer = setInterval(() => {
            const newTimeLeft = calculateTimeLeft();
            setTimeLeft(newTimeLeft);
        }, 1000);

        return () => clearInterval(timer);
    }, [calculateTimeLeft]);

    return { timeLeft, isNewYear, newYearDate };
}

export const triggerNewYearPreview = () => {
    window.dispatchEvent(new Event('CHANOK_NEW_YEAR_PREVIEW'));
};
