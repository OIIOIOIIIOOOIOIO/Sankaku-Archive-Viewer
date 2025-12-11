const express = require('express');
const router = express.Router();
const axios = require('../services/http-client');
const config = require('../config');
const { getCachedBuffer, setCachedBuffer, generateCacheKey } = require('../services/cache');
const { getContentTypeFromUrl } = require('../utils');

const handleVideoStreaming = async (actualUrl, req, res, contentType) => {
    const range = req.headers.range;
    
    if (range) {
        console.log('Streaming video with range:', range);
        
        const headResponse = await axios.head(actualUrl, {
            headers: {
                'User-Agent': config.headers.userAgent,
                'Referer': config.headers.referer
            }
        });
        
        const videoSize = parseInt(headResponse.headers['content-length'] || '0');
        
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : videoSize - 1;
        const chunkSize = end - start + 1;
        
        console.log(`Streaming bytes ${start}-${end} of ${videoSize}`);
        
        const streamResponse = await axios.get(actualUrl, {
            responseType: 'stream',
            headers: {
                'User-Agent': config.headers.userAgent,
                'Referer': config.headers.referer,
                'Range': `bytes=${start}-${end}`
            }
        });
        
        res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${videoSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunkSize,
            'Content-Type': contentType,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': `public, max-age=${config.cache.ttl.media}`,
            'Server': config.headers.serverName
        });
        
        streamResponse.data.pipe(res);
        
    } else {
        const response = await axios.head(actualUrl, {
            headers: {
                'User-Agent': config.headers.userAgent,
                'Referer': config.headers.referer
            }
        });
        
        const videoSize = parseInt(response.headers['content-length'] || '0');
        
        const streamResponse = await axios.get(actualUrl, {
            responseType: 'stream',
            headers: {
                'User-Agent': config.headers.userAgent,
                'Referer': config.headers.referer
            }
        });
        
        res.writeHead(200, {
            'Content-Length': videoSize,
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': `public, max-age=${config.cache.ttl.media}`,
            'Server': config.headers.serverName
        });
        
        streamResponse.data.pipe(res);
    }
};

const handleImageRequest = async (actualUrl, mediaCacheKey, contentType, res) => {
    const cachedBuffer = await getCachedBuffer(mediaCacheKey);
    if (cachedBuffer) {
        res.set({
            'Content-Type': contentType || 'application/octet-stream',
            'Content-Length': cachedBuffer.length,
            'Cache-Control': `public, max-age=${config.cache.ttl.media}`,
            'Access-Control-Allow-Origin': '*',
            'Server': config.headers.serverName
        });
        return res.send(cachedBuffer);
    }
    
    const response = await axios.get(actualUrl, {
        responseType: 'arraybuffer',
        timeout: config.api.mediaTimeout,
        headers: {
            'User-Agent': config.headers.userAgent,
            'Referer': config.headers.referer,
            'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        }
    });
    
    let responseContentType = response.headers['content-type'];
    if (!responseContentType || responseContentType === 'application/octet-stream') {
        responseContentType = contentType || 'application/octet-stream';
    }
    
    const responseBuffer = Buffer.from(response.data);
    
    setCachedBuffer(mediaCacheKey, responseBuffer, config.cache.ttl.media);
    
    res.set({
        'Content-Type': responseContentType,
        'Content-Length': responseBuffer.length,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
        'Server': 'nginx/1.18.0'
    });
    
    res.send(responseBuffer);
};

router.use('/', async (req, res) => {
    try {
        const urlPath = req.url.substring(1);
        
        let actualUrl;
        if (urlPath.includes('data/preview') || urlPath.includes('data/sample')) {
            actualUrl = `${config.api.domains.v}/${urlPath}`;
        } else if (urlPath.startsWith('data/')) {
            actualUrl = `${config.api.domains.s}/${urlPath}`;
        } else {
            actualUrl = `${config.api.domains.is}/${urlPath}`;
        }
        
        const mediaCacheKey = generateCacheKey('media', urlPath);
        
        const contentType = getContentTypeFromUrl(actualUrl);
        const isVideo = contentType && contentType.startsWith('video/');
        
        if (isVideo) {
            await handleVideoStreaming(actualUrl, req, res, contentType);
        } else {
            await handleImageRequest(actualUrl, mediaCacheKey, contentType, res);
        }
        
    } catch (error) {
        console.error('Media proxy error:', error.message);
        res.status(error.response?.status || 500).send('Media proxy error');
    }
});

module.exports = router;