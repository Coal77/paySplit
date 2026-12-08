import { Router } from 'express';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import {
    listTransactionsForUser,
    getTransactionDetailForUser,
    getTransactionReceiptForUser,
    generateAccountStatementForUser,
} from '../services/transactionService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const result = await listTransactionsForUser(req.user.id, {
        txType: req.query.txType,
        status: req.query.status,
        walletId: req.query.walletId,
        beneficiaryId: req.query.beneficiaryId,
        from: req.query.from,
        to: req.query.to,
        search: req.query.search,
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data: result,
    });
});

router.get('/statement', async (req, res) => {
    const statement = await generateAccountStatementForUser(req.user, {
        format: req.query.format || 'csv',
        txType: req.query.txType,
        status: req.query.status,
        walletId: req.query.walletId,
        beneficiaryId: req.query.beneficiaryId,
        from: req.query.from,
        to: req.query.to,
        search: req.query.search,
    });

    res.setHeader('Content-Type', statement.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${statement.filename}"`);

    if (statement.format === 'pdf') {
        return res.status(200).send(statement.buffer);
    }

    return res.status(200).send(statement.body);
});

router.get('/:id', async (req, res) => {
    const transaction = await getTransactionDetailForUser(req.user.id, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { transaction },
    });
});

router.get('/:id/receipt', async (req, res) => {
    const result = await getTransactionReceiptForUser(req.user.id, req.params.id, {
        format: req.query.format || 'json',
    });

    if (result.format === 'pdf') {
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
        return res.status(200).send(result.buffer);
    }

    return res.status(200).json({
        status: 'success',
        data: { receipt: result.receipt },
    });
});

export default router;
