import { Router } from 'express';
import { requireAuth, requireEmailVerified } from '../middleware/auth.js';
import { getCustomerDashboard } from '../services/dashboardService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const dashboard = await getCustomerDashboard(req.user, {
        period: req.query.period,
        from: req.query.from,
        to: req.query.to,
    });

    res.status(200).json({
        status: 'success',
        data: dashboard,
    });
});

export default router;
