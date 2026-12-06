import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeNextExpectedSalaryDate } from '../src/utils/dates.js';
import { validateAndNormalizePhone } from '../src/utils/phone.js';
import {
    generateNumericCode,
    hashToken,
    verifyTokenHash,
} from '../src/utils/tokens.js';

describe('computeNextExpectedSalaryDate (PRD FR-08)', () => {
    it('returns current month when expected day is still ahead', () => {
        const now = new Date('2026-03-10T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(25, now), '2026-03-25');
    });

    it('returns today when expected day matches today', () => {
        const now = new Date('2026-03-25T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(25, now), '2026-03-25');
    });

    it('advances to next month when expected day has passed', () => {
        const now = new Date('2026-03-26T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(25, now), '2026-04-25');
    });

    it('clamps day 31 to Feb 28 in a non-leap year', () => {
        const now = new Date('2026-02-10T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(31, now), '2026-02-28');
    });

    it('clamps day 31 to Feb 29 in a leap year', () => {
        const now = new Date('2028-02-10T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(31, now), '2028-02-29');
    });

    it('clamps day 31 to April 30 when advancing from March 31+', () => {
        const now = new Date('2026-04-01T12:00:00Z');
        assert.equal(computeNextExpectedSalaryDate(31, now), '2026-04-30');
    });
});

describe('validateAndNormalizePhone (PRD FR-03)', () => {
    it('normalizes local Nigerian mobile numbers to E.164', () => {
        assert.equal(validateAndNormalizePhone('NG', '0803 123 4567'), '+2348031234567');
        assert.equal(validateAndNormalizePhone('ng', '09123456789'), '+2349123456789');
    });

    it('accepts international Nigerian numbers', () => {
        assert.equal(validateAndNormalizePhone('NG', '+2348091112222'), '+2348091112222');
        assert.equal(validateAndNormalizePhone('NG', '2347011112222'), '+2347011112222');
    });

    it('rejects invalid Nigerian mobile numbers', () => {
        assert.throws(() => validateAndNormalizePhone('NG', '05012345678'), {
            code: 'INVALID_PHONE',
        });
        assert.throws(() => validateAndNormalizePhone('NG', '12345'), {
            code: 'INVALID_PHONE',
        });
    });

    it('validates international E.164 numbers', () => {
        assert.equal(validateAndNormalizePhone('GB', '+44 7911 123456'), '+447911123456');
        assert.throws(() => validateAndNormalizePhone('GB', '07911123456'), {
            code: 'INVALID_PHONE',
        });
    });
});

describe('token utilities', () => {
    it('generates 6-digit numeric codes and verifies hashes safely', () => {
        const code = generateNumericCode(6);
        assert.match(code, /^\d{6}$/);

        const hash = hashToken(code);
        assert.equal(verifyTokenHash(code, hash), true);
        assert.equal(verifyTokenHash('000000', hash), code === '000000');
    });
});
