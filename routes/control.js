const express = require('express');
const router = express.Router();
const { clearCacheByPattern, getCacheStats, testConnection } = require('../services/cache');

router.post('/clear-cache', async (req, res) => {
    try {
        const { type } = req.body;
        let pattern;
        let cleared = 0;
        
        switch (type) {
            case 'all':
                pattern = '*';
                break;
            case 'api':
                pattern = 'api:*';
                break;
            case 'media':
                pattern = 'media:*';
                break;
            case 'tags':
                pattern = 'tags:*';
                break;
            default:
                return res.status(400).json({ success: false, error: 'Invalid cache type' });
        }
        
        cleared = await clearCacheByPattern(pattern);
        
        console.log(`Cleared ${cleared} keys from ${type} cache`);
        
        res.json({
            success: true,
            cleared: cleared,
            message: `${type} cache cleared successfully`
        });
        
    } catch (error) {
        console.error('Clear cache error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to clear cache',
            message: error.message
        });
    }
});

router.get('/test-redis', async (req, res) => {
    try {
        const connected = await testConnection();
        
        if (connected) {
            res.json({
                connected: true,
                message: 'Redis connection successful'
            });
        } else {
            res.status(500).json({
                connected: false,
                error: 'Redis connection failed'
            });
        }
    } catch (error) {
        console.error('Redis test error:', error);
        res.status(500).json({
            connected: false,
            error: 'Redis connection failed',
            message: error.message
        });
    }
});

router.get('/server-info', async (req, res) => {
    try {
        const uptime = process.uptime();
        const hours = Math.floor(uptime / 3600);
        const minutes = Math.floor((uptime % 3600) / 60);
        
        res.json({
            uptime: `${hours}h ${minutes}m`,
            nodeVersion: process.version,
            platform: process.platform,
            memory: {
                used: Math.round(process.memoryUsage().rss / 1024 / 1024) + ' MB',
                heap: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + ' MB'
            }
        });
    } catch (error) {
        console.error('Server info error:', error);
        res.status(500).json({
            error: 'Failed to get server info',
            message: error.message
        });
    }
});

module.exports = router;