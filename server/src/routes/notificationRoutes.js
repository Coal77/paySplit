import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import {
    getNotificationPreferences,
    updateNotificationPreferences,
    listInAppNotifications,
    markNotificationRead,
    markAllNotificationsRead,
} from '../services/notificationService.js';

const router = Router();

const updatePreferencesSchema = z.object({
    emailSalaryReceived: z.boolean().optional(),
    emailDisbursementReceipt: z.boolean().optional(),
    emailFailedTransfer: z.boolean().optional(),
    emailMonthlySummary: z.boolean().optional(),
    inAppEnabled: z.boolean().optional(),
});

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const unreadOnly = req.query.unreadOnly === 'true';
    const limit = req.query.limit ? Number(req.query.limit) : 30;
    const data = await listInAppNotifications(req.user.id, { limit, unreadOnly });

    res.status(200).json({
        status: 'success',
        data,
    });
});

router.patch('/read-all', async (req, res) => {
    const data = await markAllNotificationsRead(req.user.id);

    res.status(200).json({
        status: 'success',
        message: 'All notifications marked as read.',
        data,
    });
});

router.patch('/:id/read', async (req, res) => {
    const notification = await markNotificationRead(req.user.id, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { notification },
    });
});

router.get('/preferences', async (req, res) => {
    const preferences = await getNotificationPreferences(req.user.id);

    res.status(200).json({
        status: 'success',
        data: {
            preferences,
            mandatoryNotices: [
                'Email verification & password reset',
                'Identity verification (KYC) status updates',
                'Security and compliance notices',
            ],
        },
    });
});

router.patch('/preferences', async (req, res) => {
    const data = updatePreferencesSchema.parse(req.body);
    const preferences = await updateNotificationPreferences(req.user.id, data);

    res.status(200).json({
        status: 'success',
        message: 'Notification preferences updated.',
        data: { preferences },
    });
});

export default router;
