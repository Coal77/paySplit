import 'dotenv/config';
import { sendVerificationCodeEmail } from '../services/emailService.js';

const recipient = process.argv[2];

if (!recipient) {
    console.error('Usage: npm run test:email -- your.email@example.com');
    process.exit(1);
}

if (!process.env.RESEND_API_KEY) {
    console.error('RESEND_API_KEY is not set in server/.env. Add it first, then retry.');
    process.exit(1);
}

try {
    const result = await sendVerificationCodeEmail({
        to: recipient,
        firstName: 'PaySplit Developer',
        code: '123456',
        expiresMinutes: 15,
    });
    console.log('Test email sent successfully via Resend:', result);
} catch (error) {
    console.error('Failed to send test email:', error.message);
    process.exit(1);
}
