let customTestTransport = null;

export function setEmailTransportForTest(transportFn) {
    customTestTransport = transportFn;
}

/**
 * Pluggable transactional email service.
 * - Uses Resend REST API when RESEND_API_KEY is configured.
 * - Falls back to console logging in local development when no API key is set yet.
 */
async function sendEmail({ to, subject, html, text }) {
    if (customTestTransport) {
        return customTestTransport({ to, subject, html, text });
    }

    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM || 'PaySplit <onboarding@resend.dev>';

    if (!apiKey) {
        if (process.env.NODE_ENV !== 'test') {
            console.log(`[email:dev] To: ${to} | Subject: ${subject}\n${text}`);
        }
        return { delivered: false, provider: 'console' };
    }

    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from, to: [to], subject, html, text }),
    });

    if (!response.ok) {
        const body = await response.text().catch(() => '');
        console.error(`Resend email delivery failed (${response.status}):`, body);
        throw new Error(`Email provider error (${response.status})`);
    }

    const data = await response.json();
    return { delivered: true, provider: 'resend', providerMessageId: data.id };
}

export async function sendVerificationCodeEmail({ to, firstName, code, expiresMinutes }) {
    const subject = 'Verify your PaySplit email address';
    const text = `Hi ${firstName},\n\nYour PaySplit email verification code is: ${code}\n\nThis code expires in ${expiresMinutes} minutes. If you did not create a PaySplit account, you can safely ignore this email.`;
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
            <h2>Welcome to PaySplit, ${firstName}</h2>
            <p>Use the verification code below to confirm your email address:</p>
            <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; margin: 24px 0;">${code}</p>
            <p>This code expires in ${expiresMinutes} minutes.</p>
            <p style="color: #666; font-size: 12px;">If you did not create a PaySplit account, you can safely ignore this email.</p>
        </div>
    `;

    return sendEmail({ to, subject, html, text });
}

export async function sendPasswordResetEmail({ to, firstName, code, expiresMinutes }) {
    const subject = 'Reset your PaySplit password';
    const text = `Hi ${firstName},\n\nYour PaySplit password reset code is: ${code}\n\nThis code expires in ${expiresMinutes} minutes. If you did not request a password reset, please ignore this email.`;
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
            <h2>Password Reset Request</h2>
            <p>Hi ${firstName}, use the code below to reset your PaySplit password:</p>
            <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; margin: 24px 0;">${code}</p>
            <p>This code expires in ${expiresMinutes} minutes.</p>
            <p style="color: #666; font-size: 12px;">If you did not request a password reset, you can safely ignore this email.</p>
        </div>
    `;

    return sendEmail({ to, subject, html, text });
}
