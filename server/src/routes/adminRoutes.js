import { Router } from 'express';
import {
    requireAuth,
    requireEmailVerified,
    requireAdmin,
} from '../middleware/auth.js';
import {
    updateProfileSchema,
    changePasswordSchema,
} from '../validators/authValidators.js';
import {
    initiateAdminSalaryPayInSchema,
    adminReviewKycSchema,
} from '../validators/adminValidators.js';
import { updateProfile, changePassword } from '../services/authService.js';
import {
    getAdminOverview,
    listAdminUsers,
    getAdminUserDetail,
    reviewUserKyc,
    listAdminSalaryTransactions,
    getAdminSalaryTransactionDetail,
    initiateAdminSalaryPayIn,
    listAuditLogs,
} from '../services/adminService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified, requireAdmin);

router.get('/overview', async (req, res) => {
    const data = await getAdminOverview();

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.get('/users', async (req, res) => {
    const data = await listAdminUsers({
        search: req.query.search,
        kycStatus: req.query.kycStatus,
        eligibleOnly: req.query.eligibleOnly === 'true',
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.get('/users/:id', async (req, res) => {
    const data = await getAdminUserDetail(req.params.id);

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.patch('/users/:id/kyc', async (req, res) => {
    const payload = adminReviewKycSchema.parse(req.body || {});
    const result = await reviewUserKyc({
        adminUser: req.user,
        targetUserId: req.params.id,
        decision: payload.decision,
        reason: payload.reason,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: `User KYC status updated to "${result.kycStatus}".`,
        data: result,
    });
});

router.get('/salary-transactions', async (req, res) => {
    const data = await listAdminSalaryTransactions({
        userId: req.query.userId,
        status: req.query.status,
        source: req.query.source,
        search: req.query.search,
        from: req.query.from,
        to: req.query.to,
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.get('/salary-transactions/:id', async (req, res) => {
    const data = await getAdminSalaryTransactionDetail(req.params.id);

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.get('/salary-payins', async (req, res) => {
    const data = await listAdminSalaryTransactions({
        userId: req.query.userId,
        status: req.query.status,
        source: 'admin_test',
        search: req.query.search,
        from: req.query.from,
        to: req.query.to,
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data: {
            payins: data.salaryTransactions,
            pagination: data.pagination,
        },
    });
});

router.post('/salary-payins', async (req, res) => {
    const payload = initiateAdminSalaryPayInSchema.parse(req.body || {});
    const headerKey = req.get('Idempotency-Key')?.trim() || null;

    const result = await initiateAdminSalaryPayIn({
        adminUser: req.user,
        targetUserId: payload.userId,
        amountKobo: payload.amountKobo,
        note: payload.note,
        idempotencyKey: payload.idempotencyKey || headerKey,
        ipAddress: req.ip,
    });

    res.status(result.created ? 201 : 200).json({
        status: 'success',
        message: result.created
            ? 'Sandbox salary pay-in confirmed and processed.'
            : 'This salary pay-in request was already processed.',
        data: result,
    });
});

router.get('/audit-logs', async (req, res) => {
    const data = await listAuditLogs({
        action: req.query.action,
        limit: req.query.limit,
        offset: req.query.offset,
    });

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.get('/profile', async (req, res) => {
    res.status(200).json({
        status: 'success',
        data: { user: req.user },
    });
});

router.patch('/profile', async (req, res) => {
    const data = updateProfileSchema.parse(req.body || {});
    const user = await updateProfile({
        userId: req.user.id,
        firstName: data.firstName,
        lastName: data.lastName,
        country: data.country,
        phoneNumber: data.phoneNumber,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Admin profile updated successfully.',
        data: { user },
    });
});

router.post('/change-password', async (req, res) => {
    const data = changePasswordSchema.parse(req.body || {});
    await changePassword({
        userId: req.user.id,
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Admin password changed successfully.',
    });
});

export default router;
