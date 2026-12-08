import 'dotenv/config';
import bcrypt from 'bcryptjs';
import pool from '../config/db.js';

const email = (process.argv[2] || process.env.ADMIN_EMAIL || 'admin@paysplit.app').trim().toLowerCase();
const password = process.argv[3] || process.env.ADMIN_PASSWORD || 'AdminPass123!';
const firstName = process.argv[4] || 'PaySplit';
const lastName = process.argv[5] || 'Admin';

try {
    const passwordHash = await bcrypt.hash(password, 12);
    const { rows: existing } = await pool.query(
        'SELECT id, email, role FROM users WHERE email = $1 LIMIT 1',
        [email]
    );

    if (existing[0]) {
        await pool.query(
            `
            UPDATE users
            SET role = 'admin', email_verified = TRUE, is_active = TRUE, updated_at = NOW()
            WHERE id = $1
            `,
            [existing[0].id]
        );
        console.log(`Promoted existing user ${email} to verified admin.`);
    } else {
        await pool.query(
            `
            INSERT INTO users (
                first_name,
                last_name,
                email,
                password_hash,
                country,
                phone_number,
                role,
                email_verified,
                kyc_status,
                is_active
            )
            VALUES ($1, $2, $3, $4, 'NG', '+2348000000000', 'admin', TRUE, 'approved', TRUE)
            `,
            [firstName, lastName, email, passwordHash]
        );
        console.log(`Created admin user ${email}.`);
    }
} catch (err) {
    console.error('Failed to seed admin user:', err.message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
