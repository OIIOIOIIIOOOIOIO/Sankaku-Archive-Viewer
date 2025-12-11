const express = require('express');
const router = express.Router();
const axios = require('../services/http-client');
const config = require('../config');
const { getFromCache, setToCache, generateCacheKey } = require('../services/cache');

// Get post details by ID
router.get('/posts/:id', async (req, res) => {
    const postId = req.params.id;
    
    if (!postId) {
        return res.status(400).json({ error: 'Post ID required' });
    }
    
    const cacheKey = generateCacheKey('post', postId);
    
    // Try cache first
    const cachedData = await getFromCache(cacheKey);
    if (cachedData) {
        console.log('Cache HIT for post:', postId);
        return res.json(cachedData);
    }
    
    console.log('Cache MISS for post:', postId);
    
    try {
        // Try different API endpoints based on ID format
        let response;
        let postData;
        
        // Log the post ID for debugging
        console.log('Fetching post with ID:', postId, 'Type:', typeof postId);
        
        // Always try v1 API first as it works with both numeric and alphanumeric IDs
        try {
            response = await axios.get(`${config.api.baseUrl}/posts/${postId}`, {
                headers: {
                    'User-Agent': config.headers.userAgent,
                    'Accept': 'application/json'
                },
                timeout: config.api.timeout
            });
            postData = response.data;
        } catch (err) {
            // If v1 fails and it's alphanumeric, try v2 endpoints
            if (/[a-zA-Z]/.test(postId)) {
                try {
                    // Try v2 posts endpoint
                    response = await axios.get(`${config.api.baseUrl}/v2/posts/${postId}`, {
                        headers: {
                            'User-Agent': config.headers.userAgent,
                            'Accept': 'application/json'
                        },
                        timeout: config.api.timeout
                    });
                    postData = response.data;
                } catch (err2) {
                    console.error('Both v1 and v2 endpoints failed for post:', postId);
                    throw err2;
                }
            } else {
                throw err;
            }
        }
        
        // Process image URLs
        if (postData) {
            // Replace CDN URLs with local proxy
            const processedData = JSON.parse(JSON.stringify(postData)
                .replace(/https:\/\/v\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/s\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/is\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/cs\.sankakucomplex\.com/g, '/media'));
            
            // Cache for 1 hour
            await setToCache(cacheKey, processedData, 3600);
            
            res.json(processedData);
        } else {
            res.status(404).json({ error: 'Post not found' });
        }
        
    } catch (error) {
        console.error('Post fetch error:', error.message);
        res.status(error.response?.status || 500).json({
            error: 'Failed to fetch post',
            message: error.message
        });
    }
});

// Get recommended posts
router.get('/recommended', async (req, res) => {
    const postId = req.query.id;
    const limit = req.query.limit || '12';
    
    if (!postId) {
        return res.status(400).json({ error: 'Post ID required' });
    }
    
    const cacheKey = generateCacheKey('recommended', postId, limit);
    
    // Try cache first
    const cachedData = await getFromCache(cacheKey);
    if (cachedData) {
        console.log('Cache HIT for recommended posts:', postId);
        return res.json(cachedData);
    }
    
    console.log('Cache MISS for recommended posts:', postId);
    
    try {
        // Try to fetch recommended posts using tags
        const url = new URL(`${config.api.baseUrl}/v2/posts`);
        url.searchParams.set('lang', 'en');
        url.searchParams.set('page', '1');
        url.searchParams.set('limit', limit);
        url.searchParams.set('tags', `recommended_for_post:${postId}`);
        
        console.log('Fetching recommended posts from:', url.toString());
        
        const response = await axios.get(url.toString(), {
            headers: {
                'User-Agent': config.headers.userAgent,
                'Accept': 'application/json'
            },
            timeout: config.api.timeout
        });
        
        console.log('Response status:', response.status);
        console.log('Response data type:', typeof response.data);
        console.log('Response data sample:', JSON.stringify(response.data).substring(0, 500));
        
        let posts = response.data;
        
        // Handle different response formats
        if (posts && posts.data) {
            posts = posts.data;
        }
        
        if (!Array.isArray(posts)) {
            posts = [];
        }
        
        console.log('Number of recommended posts found:', posts.length);
        
        // Process image URLs
        const processedPosts = posts.map(post => {
            const processed = JSON.parse(JSON.stringify(post)
                .replace(/https:\/\/v\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/s\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/is\.sankakucomplex\.com/g, '/media')
                .replace(/https:\/\/cs\.sankakucomplex\.com/g, '/media'));
            return processed;
        });
        
        // Cache for 30 minutes
        await setToCache(cacheKey, processedPosts, 1800);
        
        res.json(processedPosts);
        
    } catch (error) {
        console.error('Recommended posts fetch error:', error.message);
        
        // Return empty array on error instead of failing
        res.json([]);
    }
});

module.exports = router;