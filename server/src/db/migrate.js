import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pool from '../config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

// Arbitrary constant key for PostgreSQL session-level advisory lock so two
// concurrent deployments cannot run migrations simultaneously.
const MIGRATION_LOCK_KEY = 42081739;

// Initial migrations that may have been applied manually before this runner existed.
const LEGACY_BASELINE_TABLES = [
    { filename: '001_initial_schema.sql', table: 'users' },
    { filename: '002_create_wallets.sql', table: 'wallets' },
    { filename: '003_create_beneficiaries.sql', table: 'beneficiaries' },
    { filename: '004_create_salary_accounts.sql', table: 'salary_accounts' },
];

function stripOuterTransaction(sql) {
    const trimmed = sql.trim();
    const hasOuterBegin = /^BEGIN\s*;/i.test(trimmed);
    const hasOuterCommit = /COMMIT\s*;$/i.test(trimmed);

    if (hasOuterBegin && hasOuterCommit) {
        return trimmed
            .replace(/^BEGIN\s*;/i, '')
            .replace(/COMMIT\s*;$/i, '')
            .trim();
    }
    return trimmed;
}

async function baselineLegacyMigrations(client) {
    const { rows: countRows } = await client.query(
        'SELECT COUNT(*)::int AS count FROM schema_migrations'
    );
    if (countRows[0].count > 0) {
        return;
    }

    const { rows: existingTables } = await client.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
    `);
    const tableSet = new Set(existingTables.map((row) => row.table_name));

    for (const item of LEGACY_BASELINE_TABLES) {
        if (tableSet.has(item.table)) {
            await client.query(
                'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
                [item.filename]
            );
            console.log(`[baseline] ${item.filename} (table "${item.table}" already exists)`);
        }
    }
}

async function runMigrations() {
    const client = await pool.connect();

    try {
        await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);

        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                filename VARCHAR(255) PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

        await baselineLegacyMigrations(client);

        const { rows: appliedRows } = await client.query(
            'SELECT filename FROM schema_migrations'
        );
        const appliedSet = new Set(appliedRows.map((row) => row.filename));

        const entries = await fs.readdir(MIGRATIONS_DIR);
        const sqlFiles = entries
            .filter((name) => name.endsWith('.sql'))
            .sort((a, b) => a.localeCompare(b));

        let appliedCount = 0;

        for (const filename of sqlFiles) {
            if (appliedSet.has(filename)) {
                continue;
            }

            const filePath = path.join(MIGRATIONS_DIR, filename);
            const rawSql = await fs.readFile(filePath, 'utf8');
            const sql = stripOuterTransaction(rawSql);

            await client.query('BEGIN');
            try {
                await client.query(sql);
                await client.query(
                    'INSERT INTO schema_migrations (filename) VALUES ($1)',
                    [filename]
                );
                await client.query('COMMIT');
                appliedCount += 1;
                console.log(`[applied]  ${filename}`);
            } catch (err) {
                await client.query('ROLLBACK');
                console.error(`[failed]   ${filename}: ${err.message}`);
                throw err;
            }
        }

        if (appliedCount === 0) {
            console.log('Database is up to date. No new migrations to apply.');
        } else {
            console.log(`Successfully applied ${appliedCount} migration(s).`);
        }
    } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
        client.release();
        await pool.end();
    }
}

runMigrations().catch((err) => {
    console.error('Migration runner failed:', err);
    process.exit(1);
});
