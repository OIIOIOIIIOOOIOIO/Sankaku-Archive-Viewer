require('dotenv').config();

const express = require('express');
const path = require('path');
const app = express();

// Import configuration and services
const config = require('./config');
const { connectRedis } = require('./services/cache');
const { globalCacheHeaders, staticFileOptions } = require('./middleware');

// Import routes
const pagesRouter = require('./routes/pages');
const controlRouter = require('./routes/control');
const apiRouter = require('./routes/api');
const mediaRouter = require('./routes/media');
const testRouter = require('./routes/test');
const postApiRouter = require('./routes/post-api');

connectRedis();

app.set('view engine', 'pug');
app.set('views', path.join(__dirname, 'views'));

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), staticFileOptions));

app.use((req, res, next) => {
    console.log('Incoming request:', req.method, req.url);
    next();
});

app.use(globalCacheHeaders);


app.use('/', pagesRouter);
app.use('/control', controlRouter);
app.use('/', testRouter);

app.use('/api', (req, res, next) => {
    console.log('API Request:', req.method, req.url);
    next();
});
app.use('/api', postApiRouter);
app.use('/api', apiRouter);

app.use('/media', mediaRouter);

app.listen(config.server.port, () => {
    console.log(`Server is running at http://localhost:${config.server.port}`);
    console.log(`Full proxy enabled - all requests are anonymized`);
});