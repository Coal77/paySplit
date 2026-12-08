import PDFDocument from 'pdfkit';
import { formatKoboToNaira } from '../services/emailService.js';

function sanitizeCsvCell(value) {
    let str = String(value ?? '');
    // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
    if (/^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function formatDateIso(dateInput) {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return String(dateInput);
    return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function formatTxTypeLabel(txType) {
    const labels = {
        salary_inflow: 'Salary Received',
        wallet_allocation: 'Wallet Allocation',
        beneficiary_transfer: 'Beneficiary Transfer',
        wallet_to_salary: 'Wallet to Salary Account',
        reversal: 'Reversal',
        fee: 'Fee',
    };
    return labels[txType] || String(txType || '');
}

/**
 * Generates an RFC 4180 CSV account statement with reconciled summary totals.
 */
export function buildStatementCsv({ user, salaryAccount, period, totals, transactions }) {
    const lines = [];

    lines.push(['PaySplit Account Statement'].map(sanitizeCsvCell).join(','));
    lines.push(['Account Holder', `${user.firstName} ${user.lastName}`].map(sanitizeCsvCell).join(','));
    lines.push(['Email', user.email].map(sanitizeCsvCell).join(','));
    if (salaryAccount) {
        lines.push(
            ['Salary Collection Account', `${salaryAccount.bankName} (${salaryAccount.accountNumber})`]
                .map(sanitizeCsvCell)
                .join(',')
        );
    }
    lines.push(
        ['Period', `${period.from || 'Beginning'} to ${period.to || 'Present'}`]
            .map(sanitizeCsvCell)
            .join(',')
    );
    lines.push(['Generated At', formatDateIso(new Date())].map(sanitizeCsvCell).join(','));
    lines.push('');

    // Reconciled Summary Section
    lines.push(['Summary Metric', 'Amount (NGN)'].map(sanitizeCsvCell).join(','));
    lines.push(['Total Salary Received', formatKoboToNaira(totals.totalSalaryReceivedKobo)].map(sanitizeCsvCell).join(','));
    lines.push(['Total Wallet Allocations', formatKoboToNaira(totals.totalWalletAllocationsKobo)].map(sanitizeCsvCell).join(','));
    lines.push(['Total Beneficiary Transfers', formatKoboToNaira(totals.totalBeneficiaryTransfersKobo)].map(sanitizeCsvCell).join(','));
    lines.push(['Total Wallet to Salary Returns', formatKoboToNaira(totals.totalWalletToSalaryKobo)].map(sanitizeCsvCell).join(','));
    lines.push(['Total Reversals', formatKoboToNaira(totals.totalReversalsKobo)].map(sanitizeCsvCell).join(','));
    lines.push(['Total Transactions', String(totals.transactionCount)].map(sanitizeCsvCell).join(','));
    lines.push('');

    // Line-item Table
    const headers = [
        'Date (UTC)',
        'Reference',
        'Type',
        'Status',
        'Source',
        'Destination',
        'Amount (NGN)',
        'Amount (Kobo)',
        'Fee (Kobo)',
        'Description',
    ];
    lines.push(headers.map(sanitizeCsvCell).join(','));

    for (const tx of transactions) {
        lines.push(
            [
                formatDateIso(tx.createdAt),
                tx.reference,
                formatTxTypeLabel(tx.txType),
                tx.status,
                tx.source,
                tx.destination,
                formatKoboToNaira(tx.amountKobo),
                String(tx.amountKobo),
                String(tx.feeKobo || 0),
                tx.description,
            ]
                .map(sanitizeCsvCell)
                .join(',')
        );
    }

    return lines.join('\r\n');
}

function collectPdfBuffer(doc) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        doc.end();
    });
}

/**
 * Generates a branded PDF receipt for a single completed transaction (PRD FR-23).
 */
export async function buildTransactionReceiptPdf(receipt) {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });

    doc.fontSize(22).fillColor('#0f766e').text('PaySplit', { align: 'left' });
    doc.fontSize(11).fillColor('#6b7280').text('Official Transaction Receipt');
    doc.moveDown(0.5);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e5e7eb').stroke();
    doc.moveDown(1);

    doc.fontSize(24).fillColor('#111827').text(formatKoboToNaira(receipt.amountKobo));
    doc.fontSize(11)
        .fillColor('#0f766e')
        .text(`${formatTxTypeLabel(receipt.txType)} • ${String(receipt.status).toUpperCase()}`);
    doc.moveDown(1.2);

    const rows = [
        ['Transaction Reference', receipt.reference],
        ['Date & Time', formatDateIso(receipt.createdAt)],
        ['Status', String(receipt.status).toUpperCase()],
        ['Transaction Type', formatTxTypeLabel(receipt.txType)],
        ['Source', receipt.source],
        ['Destination', receipt.destination],
        ...(receipt.maskedAccountNumber
            ? [['Destination Account', receipt.maskedAccountNumber]]
            : []),
        ['Amount', formatKoboToNaira(receipt.amountKobo)],
        ['Fee', formatKoboToNaira(receipt.feeKobo || 0)],
        ['Currency', receipt.currency || 'NGN'],
        ...(receipt.providerReference
            ? [['Provider Reference', receipt.providerReference]]
            : []),
        ['Description', receipt.description],
    ];

    for (const [label, value] of rows) {
        const startY = doc.y;
        doc.fontSize(10).fillColor('#6b7280').text(label, 50, startY, { width: 170 });
        doc.fontSize(10).fillColor('#111827').text(String(value ?? '—'), 225, startY, { width: 320 });
        doc.moveDown(0.6);
    }

    doc.moveDown(1.5);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e5e7eb').stroke();
    doc.moveDown(0.8);
    doc.fontSize(9)
        .fillColor('#6b7280')
        .text(
            `Generated by PaySplit on ${formatDateIso(new Date())}. This receipt reflects the authoritative double-entry ledger record.`
        );

    return collectPdfBuffer(doc);
}

/**
 * Generates a multi-page PDF account statement with reconciled totals (PRD FR-22, FR-23).
 */
export async function buildStatementPdf({ user, salaryAccount, period, totals, transactions }) {
    const doc = new PDFDocument({ size: 'A4', margin: 45 });

    // Header
    doc.fontSize(20).fillColor('#0f766e').text('PaySplit Account Statement');
    doc.fontSize(10)
        .fillColor('#4b5563')
        .text(`Account Holder: ${user.firstName} ${user.lastName} (${user.email})`);
    if (salaryAccount) {
        doc.text(
            `Salary Collection Account: ${salaryAccount.bankName} • ${salaryAccount.accountNumber}`
        );
    }
    doc.text(
        `Statement Period: ${period.from || 'Beginning'} to ${period.to || 'Present'} | Generated: ${formatDateIso(new Date())}`
    );
    doc.moveDown(0.8);
    doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor('#d1d5db').stroke();
    doc.moveDown(0.8);

    // Summary Box
    doc.fontSize(12).fillColor('#111827').text('Reconciled Summary', { underline: true });
    doc.moveDown(0.4);
    const summaryPairs = [
        ['Salary Received (Completed)', formatKoboToNaira(totals.totalSalaryReceivedKobo)],
        ['Allocated to Wallets', formatKoboToNaira(totals.totalWalletAllocationsKobo)],
        ['Transferred to Beneficiaries', formatKoboToNaira(totals.totalBeneficiaryTransfersKobo)],
        ['Moved from Wallets to Salary', formatKoboToNaira(totals.totalWalletToSalaryKobo)],
        ['Reversals', formatKoboToNaira(totals.totalReversalsKobo)],
        ['Total Transactions in Period', String(totals.transactionCount)],
    ];
    for (const [k, v] of summaryPairs) {
        const y = doc.y;
        doc.fontSize(9.5).fillColor('#4b5563').text(k, 45, y, { width: 220 });
        doc.fontSize(9.5).fillColor('#111827').text(v, 270, y, { width: 270 });
        doc.moveDown(0.35);
    }

    doc.moveDown(0.8);
    doc.fontSize(12).fillColor('#111827').text('Transactions', { underline: true });
    doc.moveDown(0.5);

    if (transactions.length === 0) {
        doc.fontSize(10).fillColor('#6b7280').text('No transactions recorded during this period.');
    } else {
        for (const tx of transactions) {
            if (doc.y > 735) {
                doc.addPage();
            }
            const y = doc.y;
            doc.fontSize(9)
                .fillColor('#111827')
                .text(
                    `${formatDateIso(tx.createdAt).slice(0, 16)}  |  ${tx.reference}  |  ${formatTxTypeLabel(tx.txType)}  |  ${String(tx.status).toUpperCase()}`,
                    45,
                    y,
                    { width: 375 }
                );
            doc.fontSize(9)
                .fillColor('#0f766e')
                .text(formatKoboToNaira(tx.amountKobo), 425, y, { width: 125, align: 'right' });

            doc.fontSize(8.5)
                .fillColor('#4b5563')
                .text(`${tx.source} -> ${tx.destination}  (${tx.description})`, 45, doc.y + 1, {
                    width: 505,
                });
            doc.moveDown(0.45);
            doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor('#f3f4f6').stroke();
            doc.moveDown(0.35);
        }
    }

    return collectPdfBuffer(doc);
}
