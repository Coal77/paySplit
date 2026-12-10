import 'dotenv/config';
import app from './app.js';
import pool from './config/db.js';

const PORT = Number(process.env.PORT || 5000);

const server = app.listen(PORT, () => {
    console.log(`PaySplit server running on port ${PORT}`);
});

async function shutdown(signal) {
    console.log(`Received ${signal}. Shutting down PaySplit server gracefully...`);
    server.close(async () => {
        try {
            await pool.end();
        } finally {
            process.exit(0);
        }
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
