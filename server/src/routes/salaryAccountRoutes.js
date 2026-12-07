import { Router } from 'express';
import {
    requireAuth,
    requireEmailVerified,
    requireKycApproved,
} from '../middleware/auth.js';
import {
    getSalaryAccountForUser,
    provisionSalaryAccount,
} from '../services/salaryAccountService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const result = await getSalaryAccountForUser(req.user);

    res.status(200).json({
        status: 'success',
        data: result,
    });
});

router.post('/provision', requireKycApproved, async (req, res) => {
    const { created, salaryAccount } = await provisionSalaryAccount({
        user: req.user,
        ipAddress: req.ip,
    });

    res.status(created ? 201 : 200).json({
        status: 'success',
        message: created
            ? 'Dedicated salary collection account provisioned successfully.'
            : 'Salary collection account is already provisioned.',
        data: { salaryAccount },
    });
});

export default router;
