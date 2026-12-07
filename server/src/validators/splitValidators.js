import { z } from 'zod';

const uuidSchema = z.string().uuid('Must be a valid UUID.');

const positiveKoboSchema = z
    .number({ invalid_type_error: 'Amount must be a number in kobo.' })
    .int('Amount must be a whole number in kobo.')
    .positive('Amount must be greater than zero.')
    .max(10_000_000_000_000, 'Amount exceeds maximum supported limit.');

const percentageSchema = z
    .number({ invalid_type_error: 'Percentage must be a number.' })
    .positive('Percentage must be greater than 0.')
    .max(100, 'Percentage cannot exceed 100.')
    .refine(
        (val) => Math.abs(Math.round(val * 100) - val * 100) < 1e-6,
        'Percentage may have at most 2 decimal places.'
    );

const prioritySchema = z
    .number({ invalid_type_error: 'Priority must be a whole number between 1 and 10.' })
    .int('Priority must be a whole number between 1 and 10.')
    .min(1, 'Priority must be between 1 (highest) and 10 (lowest).')
    .max(10, 'Priority must be between 1 (highest) and 10 (lowest).');

export const createSplitRuleSchema = z
    .object({
        name: z
            .string({ required_error: 'Rule name is required.' })
            .trim()
            .min(1, 'Rule name is required.')
            .max(120, 'Rule name must be at most 120 characters.'),
        destinationType: z.enum(['wallet', 'beneficiary'], {
            errorMap: () => ({ message: 'Destination type must be "wallet" or "beneficiary".' }),
        }),
        destinationId: uuidSchema,
        ruleType: z.enum(['fixed', 'percentage'], {
            errorMap: () => ({ message: 'Rule type must be "fixed" or "percentage".' }),
        }),
        fixedAmountKobo: positiveKoboSchema.nullable().optional(),
        percentage: percentageSchema.nullable().optional(),
        priority: prioritySchema.default(1),
        status: z.enum(['draft', 'active']).optional(),
    })
    .superRefine((data, ctx) => {
        if (data.ruleType === 'fixed') {
            if (data.fixedAmountKobo === null || data.fixedAmountKobo === undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['fixedAmountKobo'],
                    message: 'Fixed amount in kobo is required when rule type is "fixed".',
                });
            }
            if (data.percentage !== null && data.percentage !== undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['percentage'],
                    message: 'Percentage must not be set when rule type is "fixed".',
                });
            }
        } else if (data.ruleType === 'percentage') {
            if (data.percentage === null || data.percentage === undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['percentage'],
                    message: 'Percentage is required when rule type is "percentage".',
                });
            }
            if (data.fixedAmountKobo !== null && data.fixedAmountKobo !== undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['fixedAmountKobo'],
                    message: 'Fixed amount must not be set when rule type is "percentage".',
                });
            }
        }
    });

export const updateSplitRuleSchema = z
    .object({
        name: z
            .string()
            .trim()
            .min(1, 'Rule name cannot be empty.')
            .max(120, 'Rule name must be at most 120 characters.')
            .optional(),
        ruleType: z.enum(['fixed', 'percentage']).optional(),
        fixedAmountKobo: positiveKoboSchema.nullable().optional(),
        percentage: percentageSchema.nullable().optional(),
        priority: prioritySchema.optional(),
        status: z.enum(['draft', 'active', 'paused']).optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
        message: 'Provide at least one field to update.',
    });

export const runManualSplitSchema = z.object({
    idempotencyKey: z
        .string()
        .trim()
        .min(6, 'Idempotency key must be at least 6 characters.')
        .max(120, 'Idempotency key is too long.')
        .optional(),
});
