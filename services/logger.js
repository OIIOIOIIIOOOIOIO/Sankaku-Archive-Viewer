const winston = require('winston');
const path = require('path');
const fs = require('fs');

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// Define log format
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.splat(),
  winston.format.json(),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    let log = `${timestamp} [${level.toUpperCase()}]: ${message}`;
    if (Object.keys(meta).length > 0) {
      log += ` ${JSON.stringify(meta)}`;
    }
    return log;
  })
);

// Create logger instance
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  defaultMeta: { service: 'sankaku-archive-v2' },
  transports: [
    // Console transport with colors
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          let log = `${timestamp} [${level}]: ${message}`;
          if (Object.keys(meta).length > 0 && level === 'error') {
            log += ` ${JSON.stringify(meta, null, 2)}`;
          }
          return log;
        })
      )
    }),

    // File transport for errors
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      maxsize: 5242880, // 5MB
      maxFiles: 5,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      )
    }),

    // File transport for all logs
    new winston.transports.File({
      filename: path.join(logsDir, 'combined.log'),
      maxsize: 10485760, // 10MB
      maxFiles: 10,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      )
    }),

    // Separate file for performance logs
    new winston.transports.File({
      filename: path.join(logsDir, 'performance.log'),
      level: 'info',
      maxsize: 5242880, // 5MB
      maxFiles: 5,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json(),
        winston.format.printf((info) => {
          if (info.performance) {
            return JSON.stringify({
              timestamp: info.timestamp,
              ...info.performance
            });
          }
          return null;
        })
      )
    })
  ],

  // Handle uncaught exceptions and rejections
  exceptionHandlers: [
    new winston.transports.File({
      filename: path.join(logsDir, 'exceptions.log'),
      maxsize: 5242880,
      maxFiles: 5
    })
  ],

  rejectionHandlers: [
    new winston.transports.File({
      filename: path.join(logsDir, 'rejections.log'),
      maxsize: 5242880,
      maxFiles: 5
    })
  ]
});

// Create specialized loggers
class Logger {
  constructor() {
    this.winston = logger;
    this.requestLogger = this.createRequestLogger();
    this.performanceLogger = this.createPerformanceLogger();
  }

  // Main logging methods
  info(message, meta = {}) {
    logger.info(message, meta);
  }

  error(message, error = null, meta = {}) {
    const errorMeta = error ? {
      error: {
        message: error.message,
        stack: error.stack,
        code: error.code,
        ...meta
      }
    } : meta;

    logger.error(message, errorMeta);
  }

  warn(message, meta = {}) {
    logger.warn(message, meta);
  }

  debug(message, meta = {}) {
    logger.debug(message, meta);
  }

  // Request logging
  createRequestLogger() {
    return (req, res, next) => {
      const start = Date.now();
      const requestId = this.generateRequestId();

      // Attach request ID to request object
      req.requestId = requestId;

      // Log request
      this.info('Incoming request', {
        requestId,
        method: req.method,
        url: req.url,
        ip: req.ip,
        userAgent: req.get('user-agent')
      });

      // Log response
      res.on('finish', () => {
        const duration = Date.now() - start;
        const level = res.statusCode >= 400 ? 'error' : 'info';

        logger[level]('Request completed', {
          requestId,
          method: req.method,
          url: req.url,
          statusCode: res.statusCode,
          duration: `${duration}ms`,
          contentLength: res.get('content-length')
        });

        // Log slow requests
        if (duration > 3000) {
          this.warn('Slow request detected', {
            requestId,
            url: req.url,
            duration: `${duration}ms`
          });
        }
      });

      next();
    };
  }

  // Performance logging
  createPerformanceLogger() {
    const metrics = {
      requests: new Map(),
      cacheHits: 0,
      cacheMisses: 0,
      apiCalls: 0,
      errors: 0
    };

    // Reset metrics every hour
    setInterval(() => {
      const summary = this.getPerformanceSummary(metrics);
      this.info('Hourly performance summary', { performance: summary });

      // Reset counters
      metrics.requests.clear();
      metrics.cacheHits = 0;
      metrics.cacheMisses = 0;
      metrics.apiCalls = 0;
      metrics.errors = 0;
    }, 3600000);

    return {
      logRequest: (endpoint, duration) => {
        if (!metrics.requests.has(endpoint)) {
          metrics.requests.set(endpoint, { count: 0, totalDuration: 0 });
        }
        const endpointMetrics = metrics.requests.get(endpoint);
        endpointMetrics.count++;
        endpointMetrics.totalDuration += duration;
      },

      logCacheHit: () => metrics.cacheHits++,
      logCacheMiss: () => metrics.cacheMisses++,
      logApiCall: () => metrics.apiCalls++,
      logError: () => metrics.errors++,

      getMetrics: () => this.getPerformanceSummary(metrics)
    };
  }

  getPerformanceSummary(metrics) {
    const endpointStats = {};
    metrics.requests.forEach((stats, endpoint) => {
      endpointStats[endpoint] = {
        requests: stats.count,
        avgDuration: stats.count > 0 ?
          Math.round(stats.totalDuration / stats.count) : 0
      };
    });

    return {
      timestamp: new Date().toISOString(),
      totalRequests: Array.from(metrics.requests.values())
        .reduce((sum, stats) => sum + stats.count, 0),
      cacheHitRate: metrics.cacheHits + metrics.cacheMisses > 0 ?
        ((metrics.cacheHits / (metrics.cacheHits + metrics.cacheMisses)) * 100).toFixed(2) : 0,
      cacheHits: metrics.cacheHits,
      cacheMisses: metrics.cacheMisses,
      apiCalls: metrics.apiCalls,
      errors: metrics.errors,
      endpoints: endpointStats
    };
  }

  // API logging helpers
  logApiRequest(url, method = 'GET', meta = {}) {
    this.debug(`API Request: ${method} ${url}`, {
      type: 'api_request',
      ...meta
    });
    this.performanceLogger.logApiCall();
  }

  logApiResponse(url, statusCode, duration, meta = {}) {
    const level = statusCode >= 400 ? 'error' : 'debug';
    logger[level](`API Response: ${url}`, {
      type: 'api_response',
      statusCode,
      duration: `${duration}ms`,
      ...meta
    });
  }

  logCacheOperation(operation, key, result, meta = {}) {
    this.debug(`Cache ${operation}: ${key}`, {
      type: 'cache_operation',
      operation,
      result,
      ...meta
    });

    if (operation === 'get') {
      if (result === 'hit') {
        this.performanceLogger.logCacheHit();
      } else {
        this.performanceLogger.logCacheMiss();
      }
    }
  }

  // Error logging helpers
  logError(context, error, meta = {}) {
    this.error(`Error in ${context}`, error, {
      context,
      ...meta
    });
    this.performanceLogger.logError();
  }

  logSecurityEvent(event, details = {}) {
    this.warn(`Security event: ${event}`, {
      type: 'security',
      event,
      ...details
    });
  }

  // Utility methods
  generateRequestId() {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  startTimer() {
    return Date.now();
  }

  endTimer(start) {
    return Date.now() - start;
  }

  // Stream logger for long-running operations
  createStreamLogger(operation, requestId) {
    const start = Date.now();
    let bytesTransferred = 0;

    return {
      logProgress: (bytes) => {
        bytesTransferred += bytes;
        this.debug(`Stream progress: ${operation}`, {
          requestId,
          bytesTransferred,
          duration: `${Date.now() - start}ms`
        });
      },

      logComplete: (success = true) => {
        const duration = Date.now() - start;
        const level = success ? 'info' : 'error';

        logger[level](`Stream ${success ? 'completed' : 'failed'}: ${operation}`, {
          requestId,
          bytesTransferred,
          duration: `${duration}ms`,
          throughput: bytesTransferred > 0 ?
            `${(bytesTransferred / (duration / 1000) / 1024).toFixed(2)} KB/s` : '0 KB/s'
        });
      }
    };
  }

  // Express error handler
  errorHandler() {
    return (err, req, res, next) => {
      this.logError('Express middleware', err, {
        requestId: req.requestId,
        url: req.url,
        method: req.method
      });

      res.status(err.status || 500).json({
        error: process.env.NODE_ENV === 'production' ?
          'Internal server error' : err.message,
        requestId: req.requestId
      });
    };
  }
}

// Export singleton instance
module.exports = new Logger();