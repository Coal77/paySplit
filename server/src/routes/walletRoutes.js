import { Router } from 'express';
import {
    requireAuth,
    requireEmailVerified,
    requireKycApproved,
} from '../middleware/auth.js';
import {
    createWalletSchema,
    updateWalletSchema,
    moveWalletToSalarySchema,
    WALLET_CATEGORIES,
} from '../validators/financeValidators.js';
import {
    listWallets,
    createWallet,
    getWalletDetail,
    updateWallet,
    archiveWallet,
    moveWalletToSalary,
} from '../services/walletService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const wallets = await listWallets(req.user.id);

    res.status(200).json({
        status: 'success',
        data: {
            wallets,
            categories: WALLET_CATEGORIES,
        },
    });
});

router.post('/', async (req, res) => {
    const data = createWalletSchema.parse(req.body);
    const wallet = await createWallet({
        userId: req.user.id,
        actorRole: req.user.role,
        name: data.name,
        category: data.category,
        targetAmountKobo: data.targetAmountKobo,
        description: data.description,
        accentColor: data.accentColor,
        ipAddress: req.ip,
    });

    res.status(201).json({
        status: 'success',
        message: 'Wallet created successfully.',
        data: { wallet },
    });
});

router.get('/:id', async (req, res) => {
    const wallet = await getWalletDetail(req.user.id, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { wallet },
    });
});

router.patch('/:id', async (req, res) => {
    const updates = updateWalletSchema.parse(req.body);
    const wallet = await updateWallet({
        userId: req.user.id,
        actorRole: req.user.role,
        walletId: req.params.id,
        updates,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Wallet updated successfully.',
        data: { wallet },
    });
});

router.post('/:id/move-to-salary', requireKycApproved, async (req, res) => {
    const data = moveWalletToSalarySchema.parse(req.body || {});
    const headerKey = req.get('Idempotency-Key')?.trim() || null;
    const result = await moveWalletToSalary({
        userId: req.user.id,
        actorRole: req.user.role,
        walletId: req.params.id,
        amountKobo: data.amountKobo,
        idempotencyKey: data.idempotencyKey || headerKey,
        ipAddress: req.ip,
    });

    res.status(result.created ? 201 : 200).json({
        status: 'success',
        message: result.created
            ? 'Funds moved from wallet back to your salary account.'
            : 'Transfer request was already processed.',
        data: result,
    });
});

router.delete('/:id', async (req, res) => {
    await archiveWallet({
        userId: req.user.id,
        actorRole: req.user.role,
        walletId: req.params.id,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Wallet removed successfully.',
    });
});

export default router;
