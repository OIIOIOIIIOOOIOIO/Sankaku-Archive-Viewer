const config = require('../config');

const getContentTypeFromUrl = (url) => {
    const extension = url.split('.').pop().split('?')[0].toLowerCase();
    const mimeTypes = {
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'png': 'image/png',
        'gif': 'image/gif',
        'webp': 'image/webp',
        'avif': 'image/avif',
        'bmp': 'image/bmp',
        'svg': 'image/svg+xml',
        'ico': 'image/x-icon',
        'mp4': 'video/mp4',
        'webm': 'video/webm',
        'mov': 'video/quicktime',
        'avi': 'video/x-msvideo'
    };
    return mimeTypes[extension] || null;
};

const hideOriginHeaders = (headers) => {
    const cleanHeaders = { ...headers };
    
    delete cleanHeaders['x-powered-by'];
    delete cleanHeaders['server'];
    delete cleanHeaders['x-frame-options'];
    delete cleanHeaders['x-content-type-options'];
    delete cleanHeaders['x-xss-protection'];
    delete cleanHeaders['strict-transport-security'];
    delete cleanHeaders['content-security-policy'];
    delete cleanHeaders['referrer-policy'];
    delete cleanHeaders['permissions-policy'];
    delete cleanHeaders['x-sankaku'];
    delete cleanHeaders['cf-ray'];
    delete cleanHeaders['cf-cache-status'];
    
    cleanHeaders['server'] = config.headers.serverName;
    cleanHeaders['x-powered-by'] = config.headers.serverPoweredBy;
    
    return cleanHeaders;
};

module.exports = {
    getContentTypeFromUrl,
    hideOriginHeaders
};