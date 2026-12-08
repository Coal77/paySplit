import { z } from 'zod';

export const initiateAdminSalaryPayInSchema = z.object({
    userId: z.string().uuid('Must be a valid user UUID.'),
    amountKobo: z
        .number({ invalid_type_error: 'Salary amount must be a whole number in kobo.' })
        .int('Salary amount must be a whole number in kobo.')
        .positive('Salary amount must be greater than zero.')
        .max(10_000_000_000_000, 'Salary amount exceeds maximum supported limit.'),
    note: z.string().trim().max(255, 'Note is too long.').optional(),
    idempotencyKey: z
        .string()
        .trim()
        .min(6, 'Idempotency key must be at least 6 characters.')
        .max(100, 'Idempotency key is too long.')
        .optional(),
});

export const adminReviewKycSchema = z
    .object({
        decision: z.enum(['approve', 'reject'], {
            errorMap: () => ({ message: 'Decision must be "approve" or "reject".' }),
        }),
        reason: z.string().trim().max(500, 'Reason is too long.').optional(),
    })
    .superRefine((data, ctx) => {
        if (data.decision === 'reject' && (!data.reason || data.reason.length < 3)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['reason'],
                message: 'A rejection reason (at least 3 characters) is required when rejecting KYC.',
            });
        }
    });
