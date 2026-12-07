import { z } from 'zod';
import { stripBase64DataUri } from '../services/dojahService.js';

export const NIGERIA_ID_TYPES = ['bvn', 'nin'];
export const INTERNATIONAL_ID_TYPES = ['passport', 'national_id', 'drivers_license'];
export const ALL_ID_TYPES = [...NIGERIA_ID_TYPES, ...INTERNATIONAL_ID_TYPES];

const MAX_LIVENESS_IMAGE_BASE64_CHARS = 5_600_000; // ~4MB decoded binary image

const nigeriaIdentitySchema = z.object({
    idType: z
        .string({ required_error: 'ID type is required.' })
        .trim()
        .toLowerCase()
        .refine((val) => NIGERIA_ID_TYPES.includes(val), {
            message: 'For Nigeria verification, ID type must be either "bvn" or "nin".',
        }),
    idNumber: z
        .string({ required_error: 'ID number is required.' })
        .trim()
        .regex(/^\d{11}$/, 'BVN or NIN must be exactly 11 digits.'),
});

const isoDateSchema = z
    .string({ required_error: 'Date of birth is required for international verification.' })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be in YYYY-MM-DD format.')
    .refine((val) => {
        const parsed = new Date(`${val}T00:00:00.000Z`);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== val) {
            return false;
        }
        const now = new Date();
        const minAgeDate = new Date(
            Date.UTC(now.getUTCFullYear() - 18, now.getUTCMonth(), now.getUTCDate())
        );
        const earliestDate = new Date(Date.UTC(1900, 0, 1));
        return parsed <= minAgeDate && parsed >= earliestDate;
    }, 'You must provide a valid date of birth (18 years or older).');

const internationalIdentitySchema = z.object({
    idType: z
        .string({ required_error: 'ID type is required.' })
        .trim()
        .toLowerCase()
        .refine((val) => INTERNATIONAL_ID_TYPES.includes(val), {
            message: `International ID type must be one of: ${INTERNATIONAL_ID_TYPES.join(', ')}.`,
        }),
    idNumber: z
        .string({ required_error: 'Document number is required.' })
        .trim()
        .min(5, 'Document number must be at least 5 characters.')
        .max(30, 'Document number must be at most 30 characters.')
        .regex(
            /^[A-Za-z0-9-]+$/,
            'Document number may only contain letters, numbers, and hyphens.'
        )
        .transform((val) => val.toUpperCase()),
    dateOfBirth: isoDateSchema,
    address: z
        .string({ required_error: 'Residential address is required for international verification.' })
        .trim()
        .min(5, 'Residential address must be at least 5 characters.')
        .max(255, 'Residential address must be at most 255 characters.'),
});

export function parseIdentitySubmission(country, body) {
    const normalizedCountry = String(country || '').trim().toUpperCase();
    const schema =
        normalizedCountry === 'NG' ? nigeriaIdentitySchema : internationalIdentitySchema;

    return schema.parse(body || {});
}

export const submitLivenessSchema = z.object({
    image: z
        .string({ required_error: 'A base64 selfie image is required for liveness verification.' })
        .trim()
        .min(1, 'A base64 selfie image is required for liveness verification.')
        .refine(
            (val) => {
                if (val.startsWith('data:')) {
                    return /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(val);
                }
                return true;
            },
            {
                message:
                    'Image data URI must be a base64-encoded JPEG, PNG, or WEBP image.',
            }
        )
        .refine(
            (val) => {
                const raw = stripBase64DataUri(val);
                return raw.length >= 32 && raw.length <= MAX_LIVENESS_IMAGE_BASE64_CHARS;
            },
            {
                message:
                    'Selfie image is either too small or exceeds the 4MB maximum size limit.',
            }
        )
        .refine(
            (val) => {
                const raw = stripBase64DataUri(val).replace(/\s+/g, '');
                return /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && raw.length % 4 === 0;
            },
            {
                message: 'Selfie image must be valid base64 data.',
            }
        ),
});
