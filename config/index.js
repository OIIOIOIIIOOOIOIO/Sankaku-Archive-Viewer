module.exports = {
    redis: {
        url: process.env.REDIS_URL || 'redis://localhost:6379/0'
    },
    cache: {
        ttl: {
            apiDefault: parseInt(process.env.CACHE_TTL_API_DEFAULT) || 3600,
            apiPosts: parseInt(process.env.CACHE_TTL_API_POSTS) || 1800,
            apiTags: parseInt(process.env.CACHE_TTL_API_TAGS) || 7200,
            media: parseInt(process.env.CACHE_TTL_MEDIA) || 86400,
            static: parseInt(process.env.CACHE_TTL_STATIC) || 604800
        }
    },
    api: {
        baseUrl: process.env.SANKAKU_API_BASE_URL || 'https://sankakuapi.com',
        domains: {
            v: process.env.SANKAKU_V_DOMAIN || 'https://v.sankakucomplex.com',
            s: process.env.SANKAKU_S_DOMAIN || 'https://s.sankakucomplex.com',
            is: process.env.SANKAKU_IS_DOMAIN || 'https://is.sankakucomplex.com',
            cs: process.env.SANKAKU_CS_DOMAIN || 'https://cs.sankakucomplex.com'
        },
        timeout: parseInt(process.env.API_TIMEOUT) || 30000,
        mediaTimeout: parseInt(process.env.MEDIA_TIMEOUT) || 15000
    },
    headers: {
        userAgent: process.env.USER_AGENT || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        referer: process.env.REFERER || 'https://beta.sankakucomplex.com/',
        serverName: process.env.SERVER_NAME || 'nginx/1.18.0',
        serverPoweredBy: process.env.SERVER_POWERED_BY || 'Express'
    },
    server: {
        port: process.env.PORT || 3000
    },
    proxy: {
        url: process.env.PROXY_URL || null
    }
};