import { Router } from 'express';
import {
    requireAuth,
    requireEmailVerified,
    requireKycApproved,
} from '../middleware/auth.js';
import {
    createSplitRuleSchema,
    updateSplitRuleSchema,
} from '../validators/splitValidators.js';
import {
    listSplitRules,
    getSplitRuleDetail,
    createSplitRule,
    updateSplitRule,
    transitionSplitRuleStatus,
    deleteSplitRule,
} from '../services/splitRuleService.js';

const router = Router();

router.use(requireAuth, requireEmailVerified);

router.get('/', async (req, res) => {
    const result = await listSplitRules(req.user, { status: req.query.status });

    res.status(200).json({
        status: 'success',
        data: result,
    });
});

router.post('/', async (req, res) => {
    const data = createSplitRuleSchema.parse(req.body || {});
    const rule = await createSplitRule({
        user: req.user,
        data,
        ipAddress: req.ip,
    });

    res.status(201).json({
        status: 'success',
        message:
            rule.status === 'active'
                ? 'Split rule created and activated.'
                : 'Split rule saved as draft.',
        data: { rule },
    });
});

router.get('/:id', async (req, res) => {
    const rule = await getSplitRuleDetail(req.user, req.params.id);

    res.status(200).json({
        status: 'success',
        data: { rule },
    });
});

router.patch('/:id', async (req, res) => {
    const updates = updateSplitRuleSchema.parse(req.body || {});
    const rule = await updateSplitRule({
        user: req.user,
        ruleId: req.params.id,
        updates,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Split rule updated successfully.',
        data: { rule },
    });
});

router.post('/:id/activate', requireKycApproved, async (req, res) => {
    const rule = await transitionSplitRuleStatus({
        user: req.user,
        ruleId: req.params.id,
        targetStatus: 'active',
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Split rule activated.',
        data: { rule },
    });
});

router.post('/:id/pause', async (req, res) => {
    const rule = await transitionSplitRuleStatus({
        user: req.user,
        ruleId: req.params.id,
        targetStatus: 'paused',
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Split rule paused.',
        data: { rule },
    });
});

router.post('/:id/resume', requireKycApproved, async (req, res) => {
    const rule = await transitionSplitRuleStatus({
        user: req.user,
        ruleId: req.params.id,
        targetStatus: 'active',
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Split rule resumed.',
        data: { rule },
    });
});

router.delete('/:id', async (req, res) => {
    await deleteSplitRule({
        user: req.user,
        ruleId: req.params.id,
        ipAddress: req.ip,
    });

    res.status(200).json({
        status: 'success',
        message: 'Split rule deleted successfully.',
    });
});

export default router;
