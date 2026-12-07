import { Router } from 'express';
import {
    requireAuth,
    requireEmailVerified,
    requireKycApproved,
} from '../middleware/auth.js';
import { AppError } from '../utils/AppError.js';
import { runManualSplitSchema } from '../validators/splitValidators.js';
import {
    previewManualSplit,
    executeSplit,
    listSplitExecutions,
    getSplitExecutionDetail,
    reconcileTransfer,
    retryFailedTransfer,
} from '../services/splitExecutionService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/preview', async (req, res) => {
    let simulatedAmountKobo = null;
    if (req.query.amountKobo !== undefined && req.query.amountKobo !== '') {
        const parsed = Number(req.query.amountKobo);
        if (!Number.isSafeInteger(parsed) || parsed <= 0) {
            throw new AppError(
                400,
                'VALIDATION_ERROR',
                'Query parameter amountKobo must be a positive whole number in kobo.'
            );
        }
        simulatedAmountKobo = parsed;
    }

    const preview = await previewManualSplit(req.user, { simulatedAmountKobo });

    res.status(200).json({
        status: 'success',
        data: preview,
    });
});

router.post('/run', requireKycApproved, async (req, res) => {
    const data = runManualSplitSchema.parse(req.body || {});
    const headerKey = req.get('Idempotency-Key')?.trim() || null;

    const { created, execution } = await executeSplit({
        user: req.user,
        triggerType: 'manual',
        idempotencyKey: data.idempotencyKey || headerKey,
        ipAddress: req.ip,
    });

    res.status(created ? 201 : 200).json({
        status: 'success',
        message: created
            ? `Manual split executed with status "${execution.status}".`
            : 'This manual split request was already processed.',
        data: { execution },
    });
});

router.get('/', async (req, res) => {
    const result = await listSplitExecutions(req.user.id, {
        status: req.query.status ? String(req.query.status) : null,
        triggerType: req.query.triggerType ? String(req.query.triggerType) : null,
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data: result,
    });
});

router.get('/:id', async (req, res) => {
    const execution = await getSplitExecutionDetail(req.user.id, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { execution },
    });
});

router.post('/transfers/:transferId/reconcile', requireKycApproved, async (req, res) => {
    const result = await reconcileTransfer({
        user: req.user,
        transferId: req.params.transferId,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: result.reconciled
            ? `Transfer reconciled with status "${result.transfer.status}".`
            : `Transfer is already in terminal status "${result.transfer.status}".`,
        data: result,
    });
});

router.post('/transfers/:transferId/retry', requireKycApproved, async (req, res) => {
    const result = await retryFailedTransfer({
        user: req.user,
        transferId: req.params.transferId,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: `Transfer retry completed with status "${result.transfer.status}".`,
        data: result,
    });
});

export default router;
