const express = require('express');
const router = express.Router();
const axios = require('../services/http-client');
const config = require('../config');
const { getCacheStats } = require('../services/cache');

router.get('/test-api', async (req, res) => {
    try {
        const testUrl = `${config.api.baseUrl}/v2/posts/keyset`;
        console.log('Testing direct API call to:', testUrl);
        
        const response = await axios.get(testUrl);
        
        res.json({
            status: 'success',
            data: response.data,
            headers: response.headers
        });
    } catch (error) {
        console.error('Test API Error:', error.message);
        if (error.response) {
            console.error('Response:', error.response.status, error.response.data);
        }
        res.json({
            status: 'error',
            message: error.message,
            response: error.response?.data,
            code: error.code
        });
    }
});

router.get('/cache-stats', async (req, res) => {
    try {
        const stats = await getCacheStats();
        res.json(stats);
    } catch (error) {
        res.status(500).json({
            error: 'Cache stats error',
            message: error.message
        });
    }
});

router.use('/proxy', async (req, res) => {
    const url = req.url.substring(1);
    if (url.includes('sankakucomplex.com')) {
        const path = url.split('.com/')[1] || '';
        res.redirect(`/media/${path}`);
    } else {
        res.status(400).send('Invalid proxy URL');
    }
});

module.exports = router;