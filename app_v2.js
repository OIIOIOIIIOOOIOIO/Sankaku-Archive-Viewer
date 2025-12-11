require('dotenv').config();

const express = require('express');
const path = require('path');
const compression = require('compression');
const cors = require('cors');
const app = express();

// Import enhanced services
const config = require('./config');
const AdvancedCacheService = require('./services/advanced-cache');
const PerformanceOptimizer = require('./services/performance');
const SecurityMiddleware = require('./middleware/security');
const logger = require('./services/logger');

// Import original services (fallback)
const { connectRedis, client: redisClient } = require('./services/cache');

// Import middleware
const { globalCacheHeaders, staticFileOptions } = require('./middleware');

// Import routes
const pagesRouter = require('./routes/pages');
const controlRouter = require('./routes/control');
const apiRouter = require('./routes/api');
const mediaRouter = require('./routes/media');
const testRouter = require('./routes/test');
const postApiRouter = require('./routes/post-api');

// Initialize enhanced services
let advancedCache;
let performanceOptimizer;
let securityMiddleware;
let monitoringService;

async function initializeServices() {
  try {
    // Initialize advanced cache
    advancedCache = new AdvancedCacheService({
      redis: {
        url: process.env.REDIS_URL || config.redis.url,
        ...config.redis
      },
      disk: {
        enabled: process.env.DISK_CACHE_ENABLED !== 'false',
        path: process.env.DISK_CACHE_PATH || './cache/media',
        maxSize: parseInt(process.env.DISK_CACHE_MAX_SIZE || 10737418240), // 10GB
      },
      memory: {
        maxItems: parseInt(process.env.MEMORY_CACHE_MAX_ITEMS || 1000),
        ttl: parseInt(process.env.MEMORY_CACHE_TTL || 300),
      }
    });

    // Initialize performance optimizer
    performanceOptimizer = new PerformanceOptimizer({
      connectionPool: {
        maxSockets: parseInt(process.env.MAX_SOCKETS || 100),
        maxFreeSockets: parseInt(process.env.MAX_FREE_SOCKETS || 20),
      },
      retry: {
        retries: parseInt(process.env.RETRY_COUNT || 3),
      },
      prefetch: {
        enabled: process.env.PREFETCH_ENABLED !== 'false',
        maxConcurrent: parseInt(process.env.PREFETCH_MAX_CONCURRENT || 5),
      }
    });

    // Initialize security middleware
    securityMiddleware = new SecurityMiddleware({
      rateLimit: {
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW || 60000),
        max: parseInt(process.env.RATE_LIMIT_MAX || 100),
      },
      trustedProxies: process.env.TRUSTED_PROXIES ?
        process.env.TRUSTED_PROXIES.split(',') : [],
      enableCsrf: process.env.ENABLE_CSRF !== 'false',
    });

    // Fallback to original Redis if advanced cache fails
    await connectRedis();

    logger.info('All services initialized successfully');
  } catch (error) {
    logger.error('Service initialization failed', error);

    // Fallback to basic services
    await connectRedis();
    logger.warn('Using fallback services');
  }
}

// Initialize services before starting
initializeServices().then(() => {
  // Make services available globally
  app.locals.cache = advancedCache || { client: redisClient };
  app.locals.performanceOptimizer = performanceOptimizer;
  app.locals.logger = logger;

  // Setup view engine
  app.set('view engine', 'pug');
  app.set('views', path.join(__dirname, 'views'));

  // ===== ENHANCED MIDDLEWARE STACK =====

  // 1. Request logging
  app.use(logger.requestLogger);

  // 2. Security headers
  if (securityMiddleware) {
    app.use(securityMiddleware.securityHeaders());
  }

  // 3. Compression
  app.use(compression({
    filter: (req, res) => {
      // Compress everything except streams
      if (req.headers['accept-encoding'] && !req.headers['accept-encoding'].includes('gzip')) {
        return false;
      }
      return compression.filter(req, res);
    },
    level: 6,
  }));

  // 4. CORS
  app.use(cors({
    origin: process.env.CORS_ORIGIN || '*',
    credentials: true,
    maxAge: 86400, // 24 hours
  }));

  // 5. Body parsing
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // 6. Security middleware
  if (securityMiddleware) {
    app.use(securityMiddleware.ipAccessControl());
    app.use(securityMiddleware.securityMonitoring());
    app.use(securityMiddleware.validateInput());
    app.use(securityMiddleware.requestSizeLimit());
  }

  // 7. Static files with enhanced caching
  const enhancedStaticOptions = {
    ...staticFileOptions,
    maxAge: process.env.STATIC_CACHE_MAX_AGE || '7d',
    etag: true,
    lastModified: true,
    setHeaders: (res, path, stat) => {
      // Set cache headers based on file type
      if (path.endsWith('.js') || path.endsWith('.css')) {
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable'); // 7 days
      } else if (path.endsWith('.jpg') || path.endsWith('.png') || path.endsWith('.gif')) {
        res.setHeader('Cache-Control', 'public, max-age=2592000'); // 30 days
      }
    }
  };
  app.use(express.static(path.join(__dirname, 'public'), enhancedStaticOptions));

  // 8. Global cache headers
  app.use(globalCacheHeaders);

  // 9. Monitoring metrics tracking
  const monitoringModule = require('./routes/monitoring');
  const { router: monitoringRouter, monitoring } = monitoringModule(
    app,
    app.locals.cache,
    performanceOptimizer,
    securityMiddleware
  );
  monitoringService = monitoring;
  app.use(monitoringService.trackMetrics());

  // ===== ROUTES WITH RATE LIMITING =====

  // Monitoring endpoints (no rate limiting)
  app.use('/monitoring', monitoringRouter);

  // Page routes with general rate limiting
  if (securityMiddleware) {
    app.use('/', securityMiddleware.generalRateLimit());
    app.use('/', securityMiddleware.speedLimiter());
  }
  app.use('/', pagesRouter);

  // Control panel with stricter rate limiting
  if (securityMiddleware) {
    app.use('/control', securityMiddleware.apiRateLimit());
  }
  app.use('/control', controlRouter);

  // Test routes (development only)
  if (process.env.NODE_ENV !== 'production') {
    app.use('/', testRouter);
  }

  // API routes with API rate limiting
  if (securityMiddleware) {
    app.use('/api', securityMiddleware.apiRateLimit());
  }

  // API request logging middleware
  app.use('/api', (req, res, next) => {
    logger.logApiRequest(req.url, req.method, {
      query: req.query,
      ip: req.ip,
    });
    next();
  });

  app.use('/api', postApiRouter);
  app.use('/api', apiRouter);

  // Media routes with media rate limiting
  if (securityMiddleware) {
    app.use('/media', securityMiddleware.mediaRateLimit());
  }
  app.use('/media', mediaRouter);

  // ===== ERROR HANDLING =====

  // 404 handler
  app.use((req, res, next) => {
    logger.warn('404 Not Found', {
      url: req.url,
      method: req.method,
      ip: req.ip,
    });

    res.status(404).json({
      error: 'Not Found',
      path: req.url,
      timestamp: new Date().toISOString(),
    });
  });

  // Global error handler
  app.use(logger.errorHandler());

  // ===== SERVER STARTUP =====

  const server = app.listen(config.server.port, () => {
    const startupMessage = `
╔════════════════════════════════════════════════════════════╗
║                   Sankaku Viewer V2                       ║
║                    ENHANCED EDITION                       ║
╠════════════════════════════════════════════════════════════╣
║ Server Status: ONLINE                                      ║
║ Port: ${config.server.port.toString().padEnd(53)}║
║ Environment: ${(process.env.NODE_ENV || 'development').padEnd(46)}║
║                                                            ║
║ Enhanced Features:                                         ║
║ ✓ Advanced Multi-tier Caching (Memory/Redis/Disk)         ║
║ ✓ Performance Optimization (Connection Pooling)           ║
║ ✓ Comprehensive Security (Rate Limiting, CSRF)            ║
║ ✓ Professional Logging (Winston)                          ║
║ ✓ Health Monitoring (/monitoring/health)                  ║
║ ✓ Metrics Collection (/monitoring/metrics)                ║
║ ✓ Request Retry & Circuit Breaker                         ║
║ ✓ Intelligent Prefetching                                 ║
╠════════════════════════════════════════════════════════════╣
║ URLs:                                                      ║
║ Main: http://localhost:${config.server.port.toString().padEnd(36)}║
║ Health: http://localhost:${config.server.port}/monitoring/health        ║
║ Metrics: http://localhost:${config.server.port}/monitoring/metrics      ║
╚════════════════════════════════════════════════════════════╝
    `;

    console.log(startupMessage);
    logger.info('Server started successfully', {
      port: config.server.port,
      environment: process.env.NODE_ENV || 'development',
      features: {
        advancedCache: !!advancedCache,
        performanceOptimizer: !!performanceOptimizer,
        security: !!securityMiddleware,
        monitoring: !!monitoringService,
      }
    });
  });

  // ===== GRACEFUL SHUTDOWN =====

  const gracefulShutdown = async (signal) => {
    logger.info(`Received ${signal}, starting graceful shutdown...`);

    // Stop accepting new connections
    server.close(async () => {
      logger.info('HTTP server closed');

      try {
        // Cleanup services
        if (advancedCache) {
          await advancedCache.disconnect();
          logger.info('Cache service disconnected');
        }

        if (performanceOptimizer) {
          await performanceOptimizer.cleanup();
          logger.info('Performance optimizer cleaned up');
        }

        // Close Redis connection
        if (redisClient) {
          await redisClient.quit();
          logger.info('Redis connection closed');
        }

        logger.info('Graceful shutdown completed');
        process.exit(0);
      } catch (error) {
        logger.error('Error during shutdown', error);
        process.exit(1);
      }
    });

    // Force shutdown after 30 seconds
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 30000);
  };

  // Handle shutdown signals
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  // Handle uncaught errors
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception', error);
    gracefulShutdown('uncaughtException');
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection', reason, {
      promise: promise.toString(),
    });
  });

}).catch(error => {
  console.error('Failed to initialize services:', error);
  process.exit(1);
});