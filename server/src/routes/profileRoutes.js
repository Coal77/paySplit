import { Router } from 'express';
import {
    updateProfileSchema,
    updateSalaryDaySchema,
    changePasswordSchema,
} from '../validators/authValidators.js';
import {
    updateProfile,
    updateExpectedSalaryDay,
    changePassword,
} from '../services/authService.js';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.patch('/', async (req, res) => {
    const data = updateProfileSchema.parse(req.body);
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
        message: 'Profile updated successfully.',
        data: { user },
    });
});

router.patch('/salary-day', async (req, res) => {
    const data = updateSalaryDaySchema.parse(req.body);
    const user = await updateExpectedSalaryDay({
        userId: req.user.id,
        expectedSalaryDay: data.expectedSalaryDay,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Expected salary date updated.',
        data: { user },
    });
});

router.post('/change-password', async (req, res) => {
    const data = changePasswordSchema.parse(req.body);
    await changePassword({
        userId: req.user.id,
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Password changed successfully.',
    });
});

export default router;
