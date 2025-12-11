const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { HttpProxyAgent } = require('http-proxy-agent');
const config = require('../config');

let httpAgent = null;
let httpsAgent = null;

if (config.proxy.url) {
    console.log('Proxy configured:', config.proxy.url.replace(/:[^:@]+@/, ':****@'));
    httpAgent = new HttpProxyAgent(config.proxy.url);
    httpsAgent = new HttpsProxyAgent(config.proxy.url);
}

const httpClient = axios.create({
    ...(config.proxy.url && {
        httpAgent,
        httpsAgent,
        proxy: false
    })
});

module.exports = httpClient;
