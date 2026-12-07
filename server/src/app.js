import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pool from './config/db.js';
import authRoutes from './routes/authRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import salaryAccountRoutes from './routes/salaryAccountRoutes.js';
import walletRoutes from './routes/walletRoutes.js';
import bankRoutes from './routes/bankRoutes.js';
import beneficiaryRoutes from './routes/beneficiaryRoutes.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';

const app = express();

app.use(helmet());
app.use(
    cors({
        origin: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map((o) => o.trim()) : '*',
    })
);
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (req, res) => {
    try {
        const result = await pool.query('SELECT NOW()');

        res.status(200).json({
            status: 'success',
            message: 'PaySplit API is running',
            databaseTime: result.rows[0].now,
        });
    } catch (error) {
        console.error('Database connection failed:', error);

        res.status(500).json({
            status: 'error',
            message: 'Database connection failed',
        });
    }
});

app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/salary-account', salaryAccountRoutes);
app.use('/api/wallets', walletRoutes);
app.use('/api/banks', bankRoutes);
app.use('/api/beneficiaries', beneficiaryRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
