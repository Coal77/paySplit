import { z } from 'zod';

const passwordSchema = z
    .string()
    .min(8, 'Password must be at least 8 characters long.')
    .max(128, 'Password must be at most 128 characters long.')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter.')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter.')
    .regex(/[0-9]/, 'Password must contain at least one number.');

const emailSchema = z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address.')
    .max(255, 'Email address is too long.');

const otpCodeSchema = z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be a 6-digit number.');

export const registerSchema = z
    .object({
        firstName: z.string().trim().min(1, 'First name is required.').max(100),
        lastName: z.string().trim().min(1, 'Last name is required.').max(100),
        email: emailSchema,
        password: passwordSchema,
        confirmPassword: z.string().min(1, 'Confirm password is required.'),
    })
    .refine((data) => data.password === data.confirmPassword, {
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
    });

export const verifyEmailSchema = z.object({
    email: emailSchema,
    code: otpCodeSchema,
});

export const resendVerificationSchema = z.object({
    email: emailSchema,
});

export const loginSchema = z.object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required.'),
});

export const forgotPasswordSchema = z.object({
    email: emailSchema,
});

export const resetPasswordSchema = z
    .object({
        email: emailSchema,
        code: otpCodeSchema,
        newPassword: passwordSchema,
        confirmPassword: z.string().min(1, 'Confirm password is required.'),
    })
    .refine((data) => data.newPassword === data.confirmPassword, {
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
    });

export const updateProfileSchema = z.object({
    firstName: z.string().trim().min(1, 'First name cannot be empty.').max(100).optional(),
    lastName: z.string().trim().min(1, 'Last name cannot be empty.').max(100).optional(),
    country: z.string().trim().toUpperCase().length(2, 'Country must be a 2-letter ISO code.').optional(),
    phoneNumber: z.string().trim().min(7, 'Phone number is too short.').max(30).optional(),
});

export const updateSalaryDaySchema = z.object({
    expectedSalaryDay: z
        .number({ invalid_type_error: 'Expected salary day must be a number.' })
        .int('Expected salary day must be a whole number.')
        .min(1, 'Expected salary day must be between 1 and 31.')
        .max(31, 'Expected salary day must be between 1 and 31.'),
});

export const changePasswordSchema = z
    .object({
        currentPassword: z.string().min(1, 'Current password is required.'),
        newPassword: passwordSchema,
        confirmPassword: z.string().min(1, 'Confirm password is required.'),
    })
    .refine((data) => data.newPassword === data.confirmPassword, {
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
    });
