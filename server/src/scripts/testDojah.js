import 'dotenv/config';
import {
    lookupNigeriaBvn,
    lookupNigeriaNin,
    checkFaceLiveness,
} from '../services/dojahService.js';

if (!process.env.DOJAH_APP_ID?.trim() || !process.env.DOJAH_SECRET_KEY?.trim()) {
    console.error(
        'DOJAH_APP_ID and DOJAH_SECRET_KEY must both be set in server/.env before running this probe.'
    );
    process.exit(1);
}

const baseUrl = process.env.DOJAH_BASE_URL || 'https://sandbox.dojah.io';
if (!baseUrl.includes('sandbox')) {
    console.error(
        `Warning: DOJAH_BASE_URL (${baseUrl}) does not look like Dojah Sandbox. Refusing to run probe.`
    );
    process.exit(1);
}

// Tiny valid 1x1 PNG base64 string for probing the sandbox liveness endpoint
const SAMPLE_BASE64_IMAGE =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

console.log(`Probing Dojah Sandbox (${baseUrl})...\n`);

// 1. BVN Full Lookup (Dojah official sandbox test BVN: 22222222222)
try {
    const bvn = await lookupNigeriaBvn('22222222222');
    console.log(
        `[PASS] GET /api/v1/kyc/bvn/full -> ${bvn.firstName} ${bvn.lastName} (keys: ${Object.keys(bvn.rawEntity).join(', ')})`
    );
} catch (err) {
    console.log(`[WARN] GET /api/v1/kyc/bvn/full -> ${err.code}: ${err.message}`, err.details || '');
}

// 2. NIN Lookup (Dojah official sandbox test NIN: 70123456789)
try {
    const nin = await lookupNigeriaNin('70123456789');
    console.log(
        `[PASS] GET /api/v1/kyc/nin -> ${nin.firstName} ${nin.lastName} (keys: ${Object.keys(nin.rawEntity).join(', ')})`
    );
} catch (err) {
    console.log(`[WARN] GET /api/v1/kyc/nin -> ${err.code}: ${err.message}`, err.details || '');
}

// 3. Liveness Check (POST /api/v1/ml/liveness)
try {
    const live = await checkFaceLiveness(SAMPLE_BASE64_IMAGE);
    console.log(
        `[PASS] POST /api/v1/ml/liveness -> passed=${live.passed}, prob=${live.livenessProbability}, entity=${JSON.stringify(live.rawEntity)}`
    );
} catch (err) {
    console.log(`[WARN] POST /api/v1/ml/liveness -> ${err.code}: ${err.message}`, err.details || '');
}

console.log('\nDojah sandbox probe finished.');
