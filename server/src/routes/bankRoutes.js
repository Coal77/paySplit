import { Router } from 'express';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import { resolveBankAccountSchema } from '../validators/financeValidators.js';
import {
    getSupportedBanks,
    lookupBankAccount,
} from '../services/beneficiaryService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const banks = await getSupportedBanks({ search });

    res.status(200).json({
        status: 'success',
        data: { banks },
    });
});

router.post('/resolve', async (req, res) => {
    const { bankCode, accountNumber } = resolveBankAccountSchema.parse(req.body);
    const account = await lookupBankAccount({ bankCode, accountNumber });

    res.status(200).json({
        status: 'success',
        message: 'Bank account verified successfully.',
        data: { account },
    });
});

export default router;
