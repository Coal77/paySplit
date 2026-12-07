import { Router } from 'express';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import { kycRateLimiter } from '../middleware/rateLimiters.js';
import { submitLivenessSchema } from '../validators/kycValidators.js';
import {
    getKycStatusForUser,
    submitIdentityVerification,
    submitLivenessCheck,
} from '../services/kycService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/status', async (req, res) => {
    const data = await getKycStatusForUser(req.user);

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.post('/identity', kycRateLimiter, async (req, res) => {
    const data = await submitIdentityVerification({
        user: req.user,
        body: req.body,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Identity verified. Proceed to the liveness check to complete KYC.',
        data,
    });
});

router.post('/liveness', kycRateLimiter, async (req, res) => {
    const { image } = submitLivenessSchema.parse(req.body || {});
    const data = await submitLivenessCheck({
        user: req.user,
        image,
        ipAddress: req.ip,
    });

    const message =
        data.kycStatus === 'approved'
            ? 'Identity and liveness verification approved. Financial actions are now unlocked.'
            : 'Liveness check passed. Your international verification is pending review.';

    res.status(200).json({
        status: 'success',
        message,
        data,
    });
});

export default router;
