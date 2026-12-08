import { Router } from 'express';
import {
    registerSchema,
    verifyEmailSchema,
    resendVerificationSchema,
    loginSchema,
    forgotPasswordSchema,
    resetPasswordSchema,
} from '../validators/authValidators.js';
import {
    registerUser,
    verifyEmailCode,
    resendVerificationCode,
    loginUser,
    requestPasswordReset,
    resetPassword,
} from '../services/authService.js';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import { authRateLimiter, otpResendRateLimiter } from '../middleware/rateLimiters.js';

const router = Router();

router.post('/register', authRateLimiter, async (req, res) => {
    const data = registerSchema.parse(req.body);
    const result = await registerUser({
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        password: data.password,
        ipAddress: req.ip,
    });

    res.status(201).json({
        status: 'success',
        message: 'Account created. Please check your email for your 6-digit verification code.',
        data: result,
    });
});

router.post('/verify-email', authRateLimiter, async (req, res) => {
    const data = verifyEmailSchema.parse(req.body);
    const result = await verifyEmailCode({
        email: data.email,
        code: data.code,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: result.alreadyVerified
            ? 'Email address is already verified.'
            : 'Email verified successfully.',
        data: {
            token: result.token,
            user: result.user,
        },
    });
});

router.post('/resend-verification', otpResendRateLimiter, async (req, res) => {
    const data = resendVerificationSchema.parse(req.body);
    const result = await resendVerificationCode({ email: data.email });

    res.status(200).json({
        status: 'success',
        message: 'If an unverified account exists for that email, a new verification code has been sent.',
        ...(result.sandboxVerificationCode
            ? { data: { sandboxVerificationCode: result.sandboxVerificationCode } }
            : {}),
    });
});

router.post('/login', authRateLimiter, async (req, res) => {
    const data = loginSchema.parse(req.body);
    const result = await loginUser({
        email: data.email,
        password: data.password,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Signed in successfully.',
        data: result,
    });
});

router.post('/forgot-password', otpResendRateLimiter, async (req, res) => {
    const data = forgotPasswordSchema.parse(req.body);
    const result = await requestPasswordReset({
        email: data.email,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'If an account exists for that email, a password reset code has been sent.',
        ...(result.sandboxResetCode
            ? { data: { sandboxResetCode: result.sandboxResetCode } }
            : {}),
    });
});

router.post('/reset-password', authRateLimiter, async (req, res) => {
    const data = resetPasswordSchema.parse(req.body);
    await resetPassword({
        email: data.email,
        code: data.code,
        newPassword: data.newPassword,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Password has been reset successfully. You can now sign in.',
    });
});

router.get('/me', requireAuth, requireEmailVerified, async (req, res) => {
    res.status(200).json({
        status: 'success',
        data: {
            user: req.user,
        },
    });
});

export default router;
