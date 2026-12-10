let customTestTransport = null;

export function setEmailTransportForTest(transportFn) {
    customTestTransport = transportFn;
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatKoboToNaira(amountKobo) {
    const naira = Number(amountKobo || 0) / 100;
    return `NGN ${naira.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

export function maskAccountNumber(accountNumber) {
    const clean = String(accountNumber || '').trim();
    if (clean.length <= 4) {
        return '****';
    }
    return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

function wrapEmailLayout(title, bodyHtml) {
    return `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #111827; line-height: 1.5;">
            <div style="padding: 20px 0; border-bottom: 1px solid #e5e7eb;">
                <strong style="font-size: 18px; color: #0f766e;">PaySplit</strong>
            </div>
            <div style="padding: 24px 0;">
                <h2 style="margin: 0 0 16px; font-size: 20px;">${escapeHtml(title)}</h2>
                ${bodyHtml}
            </div>
            <div style="padding-top: 16px; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280;">
                <p style="margin: 0;">This is an automated message from PaySplit. Do not share verification codes or passwords with anyone.</p>
            </div>
        </div>
    `.trim();
}

export function parseEmailFrom(rawFrom) {
    const fallbackName = 'PaySplit';
    const cleaned = String(rawFrom || '').trim();
    const angleMatch = cleaned.match(/^(.*?)\s*<([^<>]+)>$/);

    if (angleMatch) {
        const name = angleMatch[1].trim().replace(/^["']|["']$/g, '') || fallbackName;
        const email = angleMatch[2].trim();
        return { name, email };
    }

    return { name: fallbackName, email: cleaned };
}

/**
 * Pluggable transactional email sender.
 * - Uses Brevo Transactional Email REST API when BREVO_API_KEY is configured.
 * - Uses Resend REST API when RESEND_API_KEY is configured.
 * - Falls back to console logging in local development when no API key is set yet.
 */
export async function sendEmail({ to, subject, html, text }) {
    if (customTestTransport) {
        return customTestTransport({ to, subject, html, text });
    }

    const brevoApiKey = String(process.env.BREVO_API_KEY || '').trim();
    const resendApiKey = String(process.env.RESEND_API_KEY || '').trim();
    const from = String(process.env.EMAIL_FROM || 'PaySplit <onboarding@resend.dev>').trim();

    if (brevoApiKey) {
        const sender = parseEmailFrom(from);
        const response = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
                'api-key': brevoApiKey,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({
                sender,
                to: [{ email: to }],
                subject,
                htmlContent: html,
                textContent: text,
            }),
        });

        if (!response.ok) {
            const body = await response.text().catch(() => '');
            console.error(`Brevo email delivery failed (${response.status}):`, body);
            throw new Error(`Email provider error (${response.status}): ${body}`);
        }

        const data = await response.json().catch(() => ({}));
        return {
            delivered: true,
            provider: 'brevo',
            providerMessageId: data.messageId || null,
        };
    }

    if (!resendApiKey) {
        if (process.env.NODE_ENV !== 'test') {
            console.log(`[email:dev] To: ${to} | Subject: ${subject}\n${text}`);
        }
        return { delivered: false, provider: 'console' };
    }

    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from, to: [to], subject, html, text }),
    });

    if (!response.ok) {
        const body = await response.text().catch(() => '');
        const isSandboxDomainRestriction =
            response.status === 403 &&
            /only send testing emails|verify a domain/i.test(body);

        if (isSandboxDomainRestriction) {
            if (process.env.NODE_ENV !== 'test') {
                console.warn(
                    `[email:resend-sandbox] Resend test-domain restriction for ${to}. Logging email locally:\nSubject: ${subject}\n${text}`
                );
            }
            return {
                delivered: false,
                provider: 'resend_sandbox_fallback',
                sandboxRestricted: true,
            };
        }

        console.error(`Resend email delivery failed (${response.status}):`, body);
        throw new Error(`Email provider error (${response.status}): ${body}`);
    }

    const data = await response.json();
    return { delivered: true, provider: 'resend', providerMessageId: data.id };
}

export async function sendVerificationCodeEmail({ to, firstName, code, expiresMinutes }) {
    const safeName = escapeHtml(firstName);
    const subject = 'Verify your PaySplit email address';
    const text = `Hi ${firstName},\n\nYour PaySplit email verification code is: ${code}\n\nThis code expires in ${expiresMinutes} minutes. If you did not create a PaySplit account, you can safely ignore this email.`;
    const html = wrapEmailLayout(
        `Welcome to PaySplit, ${firstName}`,
        `
            <p>Hi ${safeName},</p>
            <p>Use the verification code below to confirm your email address:</p>
            <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; margin: 24px 0; color: #0f766e;">${escapeHtml(code)}</p>
            <p>This code expires in ${escapeHtml(expiresMinutes)} minutes.</p>
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendPasswordResetEmail({ to, firstName, code, expiresMinutes }) {
    const safeName = escapeHtml(firstName);
    const subject = 'Reset your PaySplit password';
    const text = `Hi ${firstName},\n\nYour PaySplit password reset code is: ${code}\n\nThis code expires in ${expiresMinutes} minutes. If you did not request a password reset, please ignore this email.`;
    const html = wrapEmailLayout(
        'Password Reset Request',
        `
            <p>Hi ${safeName},</p>
            <p>Use the code below to reset your PaySplit password:</p>
            <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; margin: 24px 0; color: #0f766e;">${escapeHtml(code)}</p>
            <p>This code expires in ${escapeHtml(expiresMinutes)} minutes.</p>
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendKycResultEmail({ to, firstName, status, nextStep }) {
    const safeName = escapeHtml(firstName);
    const statusLabel = String(status || '').replace(/_/g, ' ').toUpperCase();
    const subject = `PaySplit Verification Update: ${statusLabel}`;
    const text = `Hi ${firstName},\n\nYour identity verification status is now: ${statusLabel}.\n${nextStep ? `\nNext step: ${nextStep}\n` : ''}`;
    const html = wrapEmailLayout(
        'Identity Verification Update',
        `
            <p>Hi ${safeName},</p>
            <p>Your PaySplit KYC verification status has been updated to <strong>${escapeHtml(statusLabel)}</strong>.</p>
            ${nextStep ? `<p><strong>Next step:</strong> ${escapeHtml(nextStep)}</p>` : ''}
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendSalaryReceivedEmail({ to, firstName, amountKobo, reference, accountNumber }) {
    const formattedAmount = formatKoboToNaira(amountKobo);
    const masked = maskAccountNumber(accountNumber);
    const subject = `Salary Received: ${formattedAmount}`;
    const text = `Hi ${firstName},\n\nWe received ${formattedAmount} into your PaySplit salary account (${masked}).\nReference: ${reference}\n\nYour active split rules will be evaluated automatically.`;
    const html = wrapEmailLayout(
        'Salary Payment Received',
        `
            <p>Hi ${escapeHtml(firstName)},</p>
            <p>We confirmed an incoming salary payment of <strong>${escapeHtml(formattedAmount)}</strong> into your salary account (${escapeHtml(masked)}).</p>
            <p><strong>Reference:</strong> ${escapeHtml(reference)}</p>
            <p>Your active split rules will be evaluated in priority order.</p>
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendDisbursementReceiptEmail({
    to,
    firstName,
    destinationLabel,
    destinationType,
    amountKobo,
    reference,
    maskedAccount,
}) {
    const formattedAmount = formatKoboToNaira(amountKobo);
    const subject = `Disbursement Receipt: ${formattedAmount} to ${destinationLabel}`;
    const accountLine = maskedAccount ? `\nAccount: ${maskAccountNumber(maskedAccount)}` : '';
    const text = `Hi ${firstName},\n\nYour salary disbursement succeeded.\nDestination: ${destinationLabel} (${destinationType})${accountLine}\nAmount: ${formattedAmount}\nReference: ${reference}`;
    const html = wrapEmailLayout(
        'Disbursement Receipt',
        `
            <p>Hi ${escapeHtml(firstName)},</p>
            <p>Your disbursement has been completed successfully.</p>
            <ul>
                <li><strong>Destination:</strong> ${escapeHtml(destinationLabel)} (${escapeHtml(destinationType)})</li>
                ${maskedAccount ? `<li><strong>Account:</strong> ${escapeHtml(maskAccountNumber(maskedAccount))}</li>` : ''}
                <li><strong>Amount:</strong> ${escapeHtml(formattedAmount)}</li>
                <li><strong>Reference:</strong> ${escapeHtml(reference)}</li>
            </ul>
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendFailedTransferAlertEmail({
    to,
    firstName,
    destinationLabel,
    amountKobo,
    reference,
    reason,
}) {
    const formattedAmount = formatKoboToNaira(amountKobo);
    const subject = `Transfer Failed: ${formattedAmount} to ${destinationLabel}`;
    const text = `Hi ${firstName},\n\nA scheduled beneficiary transfer could not be completed.\nDestination: ${destinationLabel}\nAmount: ${formattedAmount}\nReference: ${reference}\nReason: ${reason || 'Provider declined transfer'}\n\nOpen PaySplit to review the transaction details.`;
    const html = wrapEmailLayout(
        'Beneficiary Transfer Failed',
        `
            <p>Hi ${escapeHtml(firstName)},</p>
            <p>A beneficiary transfer of <strong>${escapeHtml(formattedAmount)}</strong> to <strong>${escapeHtml(destinationLabel)}</strong> could not be completed.</p>
            <p><strong>Reference:</strong> ${escapeHtml(reference)}</p>
            <p><strong>Details:</strong> ${escapeHtml(reason || 'Provider declined transfer')}</p>
            <p>Open your PaySplit dashboard to inspect the transaction status.</p>
        `
    );

    return sendEmail({ to, subject, html, text });
}

export async function sendMonthlySplitSummaryEmail({
    to,
    firstName,
    baseAmountKobo,
    allocatedWalletsKobo,
    allocatedBeneficiariesKobo,
    remainingKobo,
    status,
    skippedCount = 0,
}) {
    const subject = `Your PaySplit Summary (${String(status).replace(/_/g, ' ')})`;
    const text = [
        `Hi ${firstName},`,
        '',
        `Here is your salary split summary:`,
        `Salary Processed: ${formatKoboToNaira(baseAmountKobo)}`,
        `Allocated to Wallets: ${formatKoboToNaira(allocatedWalletsKobo)}`,
        `Transferred to Beneficiaries: ${formatKoboToNaira(allocatedBeneficiariesKobo)}`,
        `Remaining in Salary Account: ${formatKoboToNaira(remainingKobo)}`,
        `Skipped Rules: ${skippedCount}`,
        `Overall Status: ${status}`,
    ].join('\n');

    const html = wrapEmailLayout(
        'Salary Split Summary',
        `
            <p>Hi ${escapeHtml(firstName)},</p>
            <p>Your salary split run finished with status <strong>${escapeHtml(String(status).replace(/_/g, ' '))}</strong>.</p>
            <ul>
                <li><strong>Salary Processed:</strong> ${escapeHtml(formatKoboToNaira(baseAmountKobo))}</li>
                <li><strong>Allocated to Wallets:</strong> ${escapeHtml(formatKoboToNaira(allocatedWalletsKobo))}</li>
                <li><strong>Transferred to Beneficiaries:</strong> ${escapeHtml(formatKoboToNaira(allocatedBeneficiariesKobo))}</li>
                <li><strong>Remaining in Salary Account:</strong> ${escapeHtml(formatKoboToNaira(remainingKobo))}</li>
                <li><strong>Skipped Rules:</strong> ${escapeHtml(skippedCount)}</li>
            </ul>
        `
    );

    return sendEmail({ to, subject, html, text });
}
