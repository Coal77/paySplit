import { Router } from 'express';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import {
    createBeneficiarySchema,
    updateBeneficiarySchema,
    BENEFICIARY_CATEGORIES,
} from '../validators/financeValidators.js';
import {
    listBeneficiaries,
    createBeneficiary,
    getBeneficiaryDetail,
    updateBeneficiary,
    archiveBeneficiary,
} from '../services/beneficiaryService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const beneficiaries = await listBeneficiaries(req.user.id);

    res.status(200).json({
        status: 'success',
        data: {
            beneficiaries,
            categories: BENEFICIARY_CATEGORIES,
        },
    });
});

router.post('/', async (req, res) => {
    const data = createBeneficiarySchema.parse(req.body);
    const beneficiary = await createBeneficiary({
        userId: req.user.id,
        actorRole: req.user.role,
        name: data.name,
        category: data.category,
        bankCode: data.bankCode,
        bankName: data.bankName,
        accountNumber: data.accountNumber,
        accountName: data.accountName,
        narration: data.narration,
        ipAddress: req.ip,
    });

    res.status(201).json({
        status: 'success',
        message: 'Beneficiary saved successfully.',
        data: { beneficiary },
    });
});

router.get('/:id', async (req, res) => {
    const beneficiary = await getBeneficiaryDetail(req.user.id, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { beneficiary },
    });
});

router.patch('/:id', async (req, res) => {
    const updates = updateBeneficiarySchema.parse(req.body);
    const beneficiary = await updateBeneficiary({
        userId: req.user.id,
        actorRole: req.user.role,
        beneficiaryId: req.params.id,
        updates,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Beneficiary updated successfully.',
        data: { beneficiary },
    });
});

router.delete('/:id', async (req, res) => {
    await archiveBeneficiary({
        userId: req.user.id,
        actorRole: req.user.role,
        beneficiaryId: req.params.id,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Beneficiary removed successfully.',
    });
});

export default router;
