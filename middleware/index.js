const config = require('../config');

const globalCacheHeaders = (req, res, next) => {
    res.set({
        'X-Cache-Server': 'Dragonfly',
        'X-Powered-By': 'Express + Redis Cache'
    });
    
    if (req.path.startsWith('/api/')) {
        res.set('Cache-Control', 'public, max-age=1800');
    } else if (req.path.startsWith('/media/')) {
        res.set('Cache-Control', 'public, max-age=86400, immutable');
    } else if (req.path.endsWith('.js') || req.path.endsWith('.css')) {
        res.set('Cache-Control', 'public, max-age=604800');
    }
    
    next();
};

const staticFileOptions = {
    maxAge: config.cache.ttl.static * 1000,
    etag: true,
    lastModified: true
};

module.exports = {
    globalCacheHeaders,
    staticFileOptions
};