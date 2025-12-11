const express = require('express');
const router = express.Router();
const axios = require('../services/http-client');
const config = require('../config');
const { getFromCache, setToCache, generateCacheKey } = require('../services/cache');
const { hideOriginHeaders } = require('../utils');

router.use('/', async (req, res) => {
    const apiPath = req.url;
    const actualUrl = `${config.api.baseUrl}${apiPath}`;
    
    const cacheKey = generateCacheKey('api', apiPath, JSON.stringify(req.query));
    
    console.log('API Proxy:', actualUrl);
    
    const cachedData = await getFromCache(cacheKey);
    if (cachedData) {
        console.log('Cache HIT for:', cacheKey);
        console.log('Cached response data:', JSON.stringify(cachedData.data).substring(0, 500) + '...');
        const cleanHeaders = hideOriginHeaders(cachedData.headers || {});
        Object.keys(cleanHeaders).forEach(key => {
            res.set(key, cleanHeaders[key]);
        });
        return res.json(cachedData.data);
    }
    
    console.log('Cache MISS for:', cacheKey);
    
    try {
        console.log('Making request to:', actualUrl);
        const response = await axios.get(actualUrl, {
            headers: {
                'User-Agent': config.headers.userAgent,
                'Accept': 'application/json',
                'Accept-Language': 'en-US,en;q=0.9',
                'Cache-Control': 'no-cache',
                'Pragma': 'no-cache'
            }
        });
        console.log('Raw response type:', typeof response.data);
        console.log('Raw response sample:', JSON.stringify(response.data).substring(0, 600) + '...');
        
        // Check if IDs are already numeric from API
        if (response.data && response.data.data && response.data.data[0]) {
            console.log('First post ID from API:', response.data.data[0].id, 'Type:', typeof response.data.data[0].id);
        }
        
        const cleanHeaders = hideOriginHeaders(response.headers);
        Object.keys(cleanHeaders).forEach(key => {
            res.set(key, cleanHeaders[key]);
        });
        
        let responseData = response.data;
        if (typeof responseData === 'object') {
            responseData = JSON.stringify(responseData)
                .replace(/https:\/\/v\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/s\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/is\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/cs\.sankakucomplex\.com/g, '/media');
            responseData = JSON.parse(responseData);
        }

        console.log('API response data:', JSON.stringify(responseData).substring(0, 500) + '...');
        
        const dataToCache = {
            data: responseData,
            headers: response.headers,
            timestamp: Date.now()
        };
        
        let cacheTTL = config.cache.ttl.apiDefault;
        if (apiPath.includes('/posts/keyset')) {
            cacheTTL = config.cache.ttl.apiPosts;
        } else if (apiPath.includes('/tags/')) {
            cacheTTL = config.cache.ttl.apiTags;
        }
        
        setToCache(cacheKey, dataToCache, cacheTTL);
        
        res.json(responseData);
        
    } catch (error) {
        console.error('API proxy error:', error.message);
        if (error.response) {
            console.error('Response status:', error.response.status);
            console.error('Response data:', error.response.data);
            console.error('Response headers:', error.response.headers);
        }
        
        if (error.response?.status === 403 || error.response?.status === 500) {
            console.log('Retrying with minimal headers...');
            try {
                const retryResponse = await axios({
                    method: req.method,
                    url: actualUrl,
                    headers: {
                        'User-Agent': config.headers.userAgent,
                        'Accept': '*/*',
                        'Accept-Encoding': 'gzip, deflate, br',
                        'Connection': 'keep-alive'
                    },
                    params: req.query,
                    data: req.body,
                    responseType: 'json',
                    timeout: config.api.timeout
                });
                
                const cleanHeaders = hideOriginHeaders(retryResponse.headers);
                Object.keys(cleanHeaders).forEach(key => {
                    res.set(key, cleanHeaders[key]);
                });
                
                let responseData = retryResponse.data;
                if (typeof responseData === 'object') {
                    responseData = JSON.stringify(responseData)
                        .replace(/https:\/\/v\.sankakucomplex\.com/g, '/media')
                        .replace(/https:\/\/s\.sankakucomplex\.com/g, '/media')
                        .replace(/https:\/\/is\.sankakucomplex\.com/g, '/media')
                        .replace(/https:\/\/cs\.sankakucomplex\.com/g, '/media');
                    responseData = JSON.parse(responseData);
                }
                
                return res.json(responseData);
                
            } catch (retryError) {
                console.error('Retry failed:', retryError.message);
            }
        }
        
        res.status(error.response?.status || 500).json({
            error: 'Proxy error',
            message: error.message,
            details: error.response?.data
        });
    }
});

module.exports = router;