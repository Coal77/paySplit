import 'dotenv/config';
import {
    listBanks,
    resolveBankAccount,
    createOrGetCustomer,
    assignDedicatedVirtualAccount,
    createTransferRecipient,
} from '../services/paystackService.js';

if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
    console.error('PAYSTACK_SECRET_KEY is not set in server/.env. Add your sk_test_... key first.');
    process.exit(1);
}

if (!process.env.PAYSTACK_SECRET_KEY.trim().startsWith('sk_test_')) {
    console.error('Warning: PAYSTACK_SECRET_KEY does not start with sk_test_. Refusing to run sandbox probe.');
    process.exit(1);
}

console.log('Probing Paystack Test Sandbox endpoints...\n');

// 1. List Banks
let banks = [];
try {
    banks = await listBanks({ country: 'nigeria', forceRefresh: true });
    console.log(`[PASS] GET /bank -> ${banks.length} Nigerian banks returned (sample: ${banks[0]?.name} [${banks[0]?.code}])`);
} catch (err) {
    console.error(`[FAIL] GET /bank -> ${err.code}: ${err.message}`);
    process.exit(1);
}

// 2. Resolve Test Bank Account (Paystack Test Bank 001 resolves any 10-digit number in Test Mode)
try {
    const resolved = await resolveBankAccount({ accountNumber: '0001234567', bankCode: '001' });
    console.log(`[PASS] GET /bank/resolve -> ${resolved.accountName} (${resolved.accountNumber})`);
} catch (err) {
    console.log(`[WARN] GET /bank/resolve -> ${err.code}: ${err.message}`);
}

// 3. Create Transfer Recipient (Paystack official test Zenith Bank account: 1000000001 / 057)
try {
    const recipient = await createTransferRecipient({
        name: 'PaySplit Sandbox Probe',
        accountNumber: '1000000001',
        bankCode: '057',
        description: 'PaySplit sandbox probe recipient',
    });
    console.log(`[PASS] POST /transferrecipient -> ${recipient.recipientCode} (${recipient.bankName || '057'})`);
} catch (err) {
    console.log(`[WARN] POST /transferrecipient -> ${err.code}: ${err.message}`);
}

// 4. Create Customer + Dedicated Virtual Account (test-bank)
try {
    const customer = await createOrGetCustomer({
        email: 'paysplit.probe@example.com',
        firstName: 'PaySplit',
        lastName: 'Probe',
        phone: '+2348012345678',
    });
    console.log(`[PASS] POST /customer -> ${customer.customerCode}`);

    try {
        const dva = await assignDedicatedVirtualAccount({
            customerCode: customer.customerCode,
            preferredBank: process.env.PAYSTACK_DVA_BANK || 'test-bank',
        });
        console.log(
            `[PASS] POST /dedicated_account -> ${dva.bankName} | ${dva.accountNumber} | ${dva.accountName} (ref: ${dva.providerAccountReference})`
        );
    } catch (dvaErr) {
        console.log(`[INFO] POST /dedicated_account -> ${dvaErr.code}: ${dvaErr.message}`);
    }
} catch (err) {
    console.error(`[FAIL] POST /customer -> ${err.code}: ${err.message}`);
}

console.log('\nPaystack sandbox probe finished.');
