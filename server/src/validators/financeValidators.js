import { z } from 'zod';

export const WALLET_CATEGORIES = [
    'Savings',
    'Emergency',
    'Rent',
    'Bills',
    'Education',
    'Travel',
    'Investment',
    'Other',
];

export const BENEFICIARY_CATEGORIES = [
    'Family',
    'Personal',
    'Rent',
    'Utilities',
    'Education',
    'Bills',
    'Other',
];

function createCategorySchema(allowedValues, label) {
    const lookup = new Map(allowedValues.map((v) => [v.toLowerCase(), v]));
    return z
        .string()
        .trim()
        .min(1, `${label} category is required.`)
        .transform((val) => lookup.get(val.toLowerCase()) || val)
        .refine((val) => allowedValues.includes(val), {
            message: `${label} category must be one of: ${allowedValues.join(', ')}.`,
        });
}

const positiveKoboSchema = z
    .number({ invalid_type_error: 'Amount must be a number in kobo.' })
    .int('Amount must be a whole number in kobo.')
    .positive('Amount must be greater than zero.')
    .max(10_000_000_000_000, 'Amount exceeds maximum supported limit.');

const optionalNullableString = (maxLen, label) =>
    z
        .union([z.string().trim().max(maxLen, `${label} is too long.`), z.null()])
        .optional()
        .transform((val) => (val === '' ? null : val));

export const createWalletSchema = z.object({
    name: z
        .string()
        .trim()
        .min(1, 'Wallet name is required.')
        .max(100, 'Wallet name must be at most 100 characters.'),
    category: createCategorySchema(WALLET_CATEGORIES, 'Wallet'),
    targetAmountKobo: z.union([positiveKoboSchema, z.null()]).optional(),
    description: optionalNullableString(500, 'Description'),
    accentColor: optionalNullableString(30, 'Accent color'),
});

export const updateWalletSchema = z
    .object({
        name: z
            .string()
            .trim()
            .min(1, 'Wallet name cannot be empty.')
            .max(100, 'Wallet name must be at most 100 characters.')
            .optional(),
        category: createCategorySchema(WALLET_CATEGORIES, 'Wallet').optional(),
        targetAmountKobo: z.union([positiveKoboSchema, z.null()]).optional(),
        description: optionalNullableString(500, 'Description'),
        accentColor: optionalNullableString(30, 'Accent color'),
    })
    .refine((data) => Object.keys(data).length > 0, {
        message: 'Provide at least one field to update.',
    });

export const moveWalletToSalarySchema = z.object({
    amountKobo: positiveKoboSchema,
    idempotencyKey: z
        .string()
        .trim()
        .min(6, 'Idempotency key must be at least 6 characters.')
        .max(120, 'Idempotency key is too long.')
        .optional(),
});

const bankCodeSchema = z
    .string()
    .trim()
    .min(2, 'Bank code is required.')
    .max(20, 'Bank code is invalid.');

const accountNumberSchema = z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Account number must be a valid 10-digit NUBAN number.');

export const resolveBankAccountSchema = z.object({
    bankCode: bankCodeSchema,
    accountNumber: accountNumberSchema,
});

export const createBeneficiarySchema = z.object({
    name: z
        .string()
        .trim()
        .min(1, 'Beneficiary name is required.')
        .max(150, 'Beneficiary name must be at most 150 characters.'),
    category: createCategorySchema(BENEFICIARY_CATEGORIES, 'Beneficiary'),
    bankCode: bankCodeSchema,
    bankName: z.string().trim().min(1).max(100).optional(),
    accountNumber: accountNumberSchema,
    accountName: z.string().trim().min(1).max(150).optional(),
    narration: optionalNullableString(255, 'Narration'),
});

export const updateBeneficiarySchema = z
    .object({
        name: z
            .string()
            .trim()
            .min(1, 'Beneficiary name cannot be empty.')
            .max(150, 'Beneficiary name must be at most 150 characters.')
            .optional(),
        category: createCategorySchema(BENEFICIARY_CATEGORIES, 'Beneficiary').optional(),
        bankCode: bankCodeSchema.optional(),
        bankName: z.string().trim().min(1).max(100).optional(),
        accountNumber: accountNumberSchema.optional(),
        accountName: z.string().trim().min(1).max(150).optional(),
        narration: optionalNullableString(255, 'Narration'),
    })
    .refine((data) => Object.keys(data).length > 0, {
        message: 'Provide at least one field to update.',
    });
