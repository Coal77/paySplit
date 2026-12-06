import { AppError } from './AppError.js';

/**
 * Validates and normalizes phone numbers according to the selected country (PRD FR-03).
 * Returns E.164 format (e.g. +2348031234567).
 */
export function validateAndNormalizePhone(countryCode, rawPhone) {
    const country = String(countryCode || '').trim().toUpperCase();
    const cleaned = String(rawPhone || '').replace(/[\s\-()]/g, '');

    if (!/^[A-Z]{2}$/.test(country)) {
        throw new AppError(400, 'INVALID_COUNTRY', 'Country must be a valid 2-letter ISO code (e.g. NG).');
    }

    if (country === 'NG') {
        // Local Nigerian mobile: 070/080/081/090/091 + 8 digits (11 digits total)
        if (/^0[789][01]\d{8}$/.test(cleaned)) {
            return `+234${cleaned.slice(1)}`;
        }
        // International Nigerian mobile: +234 or 234 + [789][01] + 8 digits
        if (/^\+?234[789][01]\d{8}$/.test(cleaned)) {
            const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
            return `+${digits}`;
        }
        throw new AppError(
            400,
            'INVALID_PHONE',
            'Enter a valid Nigerian phone number (e.g. 08031234567 or +2348031234567).'
        );
    }

    // International E.164 validation (+ followed by 8 to 15 digits)
    if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) {
        throw new AppError(
            400,
            'INVALID_PHONE',
            'Enter a valid phone number in international E.164 format (e.g. +447911123456).'
        );
    }

    return cleaned;
}
