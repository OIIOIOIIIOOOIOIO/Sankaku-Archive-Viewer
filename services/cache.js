const redis = require('redis');
const config = require('../config');

const redisClient = redis.createClient({
    url: config.redis.url
});

redisClient.on('error', (err) => {
    console.error('Redis connection error:', err);
});

redisClient.on('connect', () => {
    console.log('Connected to Dragonfly cache server');
});

const connectRedis = async () => {
    try {
        await redisClient.connect();
    } catch (error) {
        console.error('Failed to connect to Redis:', error);
    }
};

const getFromCache = async (key) => {
    try {
        const data = await redisClient.get(key);
        return data ? JSON.parse(data) : null;
    } catch (error) {
        console.error('Cache get error:', error);
        return null;
    }
};

const setToCache = async (key, data, ttlSeconds = 3600) => {
    try {
        await redisClient.setEx(key, ttlSeconds, JSON.stringify(data));
        console.log(`Cached data with key: ${key} (TTL: ${ttlSeconds}s)`);
    } catch (error) {
        console.error('Cache set error:', error);
    }
};

const getCachedBuffer = async (key) => {
    try {
        const data = await redisClient.get(key);
        return data ? Buffer.from(data, 'base64') : null;
    } catch (error) {
        console.error('Cache buffer get error:', error);
        return null;
    }
};

const setCachedBuffer = async (key, buffer, ttlSeconds = null) => {
    try {
        const ttl = ttlSeconds || config.cache.ttl.media;
        await redisClient.setEx(key, ttl, buffer.toString('base64'));
    } catch (error) {
        console.error('Cache buffer set error:', error);
    }
};

const generateCacheKey = (prefix, ...parts) => {
    return `${prefix}:${parts.join(':')}`;
};

const clearCacheByPattern = async (pattern) => {
    try {
        const keys = await redisClient.keys(pattern);
        if (keys.length > 0) {
            return await redisClient.del(keys);
        }
        return 0;
    } catch (error) {
        console.error('Clear cache error:', error);
        throw error;
    }
};

const getCacheStats = async () => {
    try {
        const info = await redisClient.info('memory');
        const keys = await redisClient.keys('*');
        const apiKeys = keys.filter(key => key.startsWith('api:'));
        const mediaKeys = keys.filter(key => key.startsWith('media:'));
        
        return {
            total_keys: keys.length,
            api_cache_keys: apiKeys.length,
            media_cache_keys: mediaKeys.length,
            memory_info: info,
            cache_server: 'Dragonfly Redis',
            status: 'connected'
        };
    } catch (error) {
        throw error;
    }
};

const testConnection = async () => {
    try {
        await redisClient.ping();
        return true;
    } catch (error) {
        return false;
    }
};

module.exports = {
    redisClient,
    connectRedis,
    getFromCache,
    setToCache,
    getCachedBuffer,
    setCachedBuffer,
    generateCacheKey,
    clearCacheByPattern,
    getCacheStats,
    testConnection
};