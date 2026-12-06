/**
 * Computes the next expected monthly salary date (YYYY-MM-DD) per PRD FR-08.
 * If dayOfMonth does not exist in a month (e.g. 31 in February), it clamps
 * to the last calendar day of that month.
 */
export function computeNextExpectedSalaryDate(dayOfMonth, now = new Date()) {
    if (!dayOfMonth || dayOfMonth < 1 || dayOfMonth > 31) {
        return null;
    }

    const year = now.getUTCFullYear();
    const month = now.getUTCMonth(); // 0-indexed
    const today = now.getUTCDate();

    const clampDay = (y, m, targetDay) => {
        const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        return Math.min(targetDay, daysInMonth);
    };

    const currentMonthTargetDay = clampDay(year, month, dayOfMonth);

    let resultYear = year;
    let resultMonth = month;
    let resultDay = currentMonthTargetDay;

    if (today > currentMonthTargetDay) {
        const nextMonthDate = new Date(Date.UTC(year, month + 1, 1));
        resultYear = nextMonthDate.getUTCFullYear();
        resultMonth = nextMonthDate.getUTCMonth();
        resultDay = clampDay(resultYear, resultMonth, dayOfMonth);
    }

    const yyyy = String(resultYear).padStart(4, '0');
    const mm = String(resultMonth + 1).padStart(2, '0');
    const dd = String(resultDay).padStart(2, '0');

    return `${yyyy}-${mm}-${dd}`;
}
