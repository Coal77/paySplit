import { Router } from 'express';
import { AppError } from '../utils/AppError.js';
import { verifyPaystackWebhookSignature } from '../services/paystackService.js';
import { handlePaystackWebhookEvent } from '../services/splitExecutionService.js';

const router = Router();

router.post('/paystack', async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));

    const signature = req.get('x-paystack-signature');
    if (!verifyPaystackWebhookSignature(rawBody, signature)) {
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid Paystack webhook signature.');
    }

    let event;
    try {
        event = JSON.parse(rawBody.toString('utf8'));
    } catch {
        throw new AppError(400, 'INVALID_JSON', 'Webhook body contains invalid JSON.');
    }

    const result = await handlePaystackWebhookEvent(event);

    res.status(200).json({
        status: 'success',
        data: result,
    });
});

export default router;
