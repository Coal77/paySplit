import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

function shouldUseSsl() {
    if (process.env.DB_SSL === 'true') return true;
    if (process.env.DB_SSL === 'false') return false;
    if (process.env.DATABASE_URL) {
        const url = process.env.DATABASE_URL.toLowerCase();
        return !url.includes('localhost') && !url.includes('127.0.0.1');
    }
    return false;
}

const sslConfig = shouldUseSsl() ? { rejectUnauthorized: false } : false;

const poolConfig = process.env.DATABASE_URL
    ? {
          connectionString: process.env.DATABASE_URL,
          ssl: sslConfig,
      }
    : {
          host: process.env.DB_HOST,
          port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
          database: process.env.DB_NAME,
          user: process.env.DB_USER,
          password: process.env.DB_PASSWORD,
          ssl: sslConfig,
      };

const pool = new Pool(poolConfig);

pool.on('connect', () => {
    if (process.env.NODE_ENV !== 'test') {
        console.log('Connected to PostgreSQL');
    }
});

pool.on('error', (err) => {
    console.error('Unexpected PostgreSQL pool error:', err);
});

export default pool;
