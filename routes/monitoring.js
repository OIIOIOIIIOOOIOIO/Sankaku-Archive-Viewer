const express = require('express');
const router = express.Router();
const os = require('os');
const fs = require('fs').promises;
const path = require('path');
const logger = require('../services/logger');

class MonitoringService {
  constructor(app, cache, performanceOptimizer, securityMiddleware) {
    this.app = app;
    this.cache = cache;
    this.performanceOptimizer = performanceOptimizer;
    this.securityMiddleware = securityMiddleware;
    this.startTime = Date.now();
    this.healthChecks = new Map();
    this.metrics = {
      requests: 0,
      errors: 0,
      latency: [],
      statusCodes: {},
    };

    this.registerHealthChecks();
    this.setupRoutes();
  }

  registerHealthChecks() {
    // Redis/Cache health check
    this.healthChecks.set('cache', async () => {
      try {
        if (this.cache && this.cache.healthCheck) {
          return await this.cache.healthCheck();
        }
        // Fallback for old cache service
        await this.cache.client.ping();
        return { status: 'healthy', latency: '< 1ms' };
      } catch (error) {
        return { status: 'unhealthy', error: error.message };
      }
    });

    // Disk space check
    this.healthChecks.set('disk', async () => {
      try {
        const stats = await this.checkDiskSpace();
        const freePercentage = (stats.free / stats.total * 100).toFixed(2);

        if (freePercentage < 10) {
          return {
            status: 'critical',
            freeSpace: stats.freeFormatted,
            freePercentage: `${freePercentage}%`,
            message: 'Low disk space'
          };
        }

        if (freePercentage < 20) {
          return {
            status: 'warning',
            freeSpace: stats.freeFormatted,
            freePercentage: `${freePercentage}%`,
            message: 'Disk space running low'
          };
        }

        return {
          status: 'healthy',
          freeSpace: stats.freeFormatted,
          freePercentage: `${freePercentage}%`
        };
      } catch (error) {
        return { status: 'unknown', error: error.message };
      }
    });

    // Memory check
    this.healthChecks.set('memory', async () => {
      const used = process.memoryUsage();
      const total = os.totalmem();
      const free = os.freemem();
      const usagePercentage = ((total - free) / total * 100).toFixed(2);

      return {
        status: usagePercentage > 90 ? 'critical' : usagePercentage > 70 ? 'warning' : 'healthy',
        process: {
          rss: this.formatBytes(used.rss),
          heapTotal: this.formatBytes(used.heapTotal),
          heapUsed: this.formatBytes(used.heapUsed),
          external: this.formatBytes(used.external),
        },
        system: {
          total: this.formatBytes(total),
          free: this.formatBytes(free),
          usagePercentage: `${usagePercentage}%`
        }
      };
    });

    // CPU check
    this.healthChecks.set('cpu', async () => {
      const cpuUsage = process.cpuUsage();
      const cpus = os.cpus();
      const loadAvg = os.loadavg();

      return {
        status: loadAvg[0] > cpus.length * 0.8 ? 'warning' : 'healthy',
        cores: cpus.length,
        loadAverage: {
          '1min': loadAvg[0].toFixed(2),
          '5min': loadAvg[1].toFixed(2),
          '15min': loadAvg[2].toFixed(2),
        },
        process: {
          user: `${(cpuUsage.user / 1000000).toFixed(2)}s`,
          system: `${(cpuUsage.system / 1000000).toFixed(2)}s`,
        }
      };
    });

    // Network connectivity check
    this.healthChecks.set('network', async () => {
      try {
        if (this.performanceOptimizer) {
          const client = this.performanceOptimizer.getClient('fast');
          const start = Date.now();

          // Test connection to Sankaku API
          await client.head('https://capi-v2.sankakucomplex.com/posts', {
            timeout: 5000
          });

          const latency = Date.now() - start;

          return {
            status: 'healthy',
            latency: `${latency}ms`,
            target: 'Sankaku API'
          };
        }
        return { status: 'unknown', message: 'Performance optimizer not available' };
      } catch (error) {
        return {
          status: 'unhealthy',
          error: error.message,
          target: 'Sankaku API'
        };
      }
    });
  }

  setupRoutes() {
    // Health check endpoint (for container orchestration)
    router.get('/health', async (req, res) => {
      try {
        const checks = {};
        let overallStatus = 'healthy';

        // Run all health checks in parallel
        const checkPromises = Array.from(this.healthChecks.entries()).map(async ([name, check]) => {
          const result = await check();
          checks[name] = result;

          if (result.status === 'critical' || result.status === 'unhealthy') {
            overallStatus = 'unhealthy';
          } else if (result.status === 'warning' && overallStatus === 'healthy') {
            overallStatus = 'degraded';
          }
        });

        await Promise.all(checkPromises);

        const statusCode = overallStatus === 'healthy' ? 200 :
                           overallStatus === 'degraded' ? 206 : 503;

        res.status(statusCode).json({
          status: overallStatus,
          timestamp: new Date().toISOString(),
          uptime: this.getUptime(),
          checks
        });
      } catch (error) {
        logger.error('Health check failed', error);
        res.status(503).json({
          status: 'error',
          error: error.message
        });
      }
    });

    // Liveness probe (simple check if service is alive)
    router.get('/live', (req, res) => {
      res.status(200).json({ status: 'alive', timestamp: new Date().toISOString() });
    });

    // Readiness probe (check if service is ready to accept traffic)
    router.get('/ready', async (req, res) => {
      try {
        // Check critical dependencies
        const cacheHealth = await this.healthChecks.get('cache')();

        if (cacheHealth.status === 'unhealthy') {
          return res.status(503).json({
            ready: false,
            reason: 'Cache unavailable',
            details: cacheHealth
          });
        }

        res.status(200).json({
          ready: true,
          timestamp: new Date().toISOString()
        });
      } catch (error) {
        res.status(503).json({
          ready: false,
          error: error.message
        });
      }
    });

    // Detailed metrics endpoint
    router.get('/metrics', async (req, res) => {
      try {
        const metrics = await this.collectMetrics();
        res.json(metrics);
      } catch (error) {
        logger.error('Metrics collection failed', error);
        res.status(500).json({ error: 'Failed to collect metrics' });
      }
    });

    // Prometheus-compatible metrics endpoint
    router.get('/metrics/prometheus', async (req, res) => {
      try {
        const metrics = await this.collectPrometheusMetrics();
        res.set('Content-Type', 'text/plain; version=0.0.4');
        res.send(metrics);
      } catch (error) {
        logger.error('Prometheus metrics collection failed', error);
        res.status(500).send('# Error collecting metrics');
      }
    });

    // Performance statistics
    router.get('/stats', async (req, res) => {
      try {
        const stats = {
          server: {
            uptime: this.getUptime(),
            nodeVersion: process.version,
            platform: process.platform,
            arch: process.arch,
            pid: process.pid,
            hostname: os.hostname(),
          },
          performance: this.performanceOptimizer ?
            this.performanceOptimizer.getMetrics() : {},
          cache: this.cache && this.cache.getStats ?
            this.cache.getStats() : {},
          security: this.securityMiddleware ?
            this.securityMiddleware.getStats() : {},
          logging: logger.performanceLogger ?
            logger.performanceLogger.getMetrics() : {},
        };

        res.json(stats);
      } catch (error) {
        logger.error('Stats collection failed', error);
        res.status(500).json({ error: 'Failed to collect statistics' });
      }
    });

    // Debug information (only in development)
    router.get('/debug', async (req, res) => {
      if (process.env.NODE_ENV === 'production') {
        return res.status(403).json({ error: 'Debug endpoint disabled in production' });
      }

      try {
        const debug = {
          environment: {
            nodeEnv: process.env.NODE_ENV || 'development',
            port: process.env.PORT || 3000,
            redisUrl: process.env.REDIS_URL ? 'configured' : 'not configured',
          },
          routes: this.getRegisteredRoutes(),
          middleware: this.getMiddlewareStack(),
          memory: process.memoryUsage(),
          connections: await this.getActiveConnections(),
        };

        res.json(debug);
      } catch (error) {
        logger.error('Debug info collection failed', error);
        res.status(500).json({ error: 'Failed to collect debug information' });
      }
    });

    // Configuration dump (sanitized)
    router.get('/config', (req, res) => {
      if (process.env.NODE_ENV === 'production') {
        return res.status(403).json({ error: 'Config endpoint disabled in production' });
      }

      const config = this.getSanitizedConfig();
      res.json(config);
    });

    // Force garbage collection (requires --expose-gc flag)
    router.post('/gc', (req, res) => {
      if (process.env.NODE_ENV === 'production') {
        return res.status(403).json({ error: 'GC endpoint disabled in production' });
      }

      if (global.gc) {
        const before = process.memoryUsage();
        global.gc();
        const after = process.memoryUsage();

        res.json({
          message: 'Garbage collection executed',
          before: {
            heapUsed: this.formatBytes(before.heapUsed),
            heapTotal: this.formatBytes(before.heapTotal),
          },
          after: {
            heapUsed: this.formatBytes(after.heapUsed),
            heapTotal: this.formatBytes(after.heapTotal),
          },
          freed: this.formatBytes(before.heapUsed - after.heapUsed),
        });
      } else {
        res.status(501).json({
          error: 'Garbage collection not exposed. Run with --expose-gc flag'
        });
      }
    });
  }

  async collectMetrics() {
    const [cacheStats, performanceStats, securityStats] = await Promise.all([
      this.cache && this.cache.getStats ? this.cache.getStats() : {},
      this.performanceOptimizer ? this.performanceOptimizer.getMetrics() : {},
      this.securityMiddleware ? this.securityMiddleware.getStats() : {},
    ]);

    return {
      timestamp: new Date().toISOString(),
      uptime: this.getUptime(),
      process: {
        memory: process.memoryUsage(),
        cpu: process.cpuUsage(),
        pid: process.pid,
        version: process.version,
      },
      system: {
        loadAverage: os.loadavg(),
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        cpus: os.cpus().length,
      },
      application: {
        cache: cacheStats,
        performance: performanceStats,
        security: securityStats,
        requests: this.metrics.requests,
        errors: this.metrics.errors,
        averageLatency: this.calculateAverageLatency(),
        statusCodes: this.metrics.statusCodes,
      }
    };
  }

  async collectPrometheusMetrics() {
    const metrics = await this.collectMetrics();
    const uptime = (Date.now() - this.startTime) / 1000;

    let output = '';

    // Process metrics
    output += `# HELP process_uptime_seconds Process uptime in seconds\n`;
    output += `# TYPE process_uptime_seconds gauge\n`;
    output += `process_uptime_seconds ${uptime}\n\n`;

    output += `# HELP process_memory_heap_used_bytes Process heap memory used\n`;
    output += `# TYPE process_memory_heap_used_bytes gauge\n`;
    output += `process_memory_heap_used_bytes ${metrics.process.memory.heapUsed}\n\n`;

    // Application metrics
    output += `# HELP app_requests_total Total number of requests\n`;
    output += `# TYPE app_requests_total counter\n`;
    output += `app_requests_total ${metrics.application.requests}\n\n`;

    output += `# HELP app_errors_total Total number of errors\n`;
    output += `# TYPE app_errors_total counter\n`;
    output += `app_errors_total ${metrics.application.errors}\n\n`;

    // Cache metrics
    if (metrics.application.cache) {
      output += `# HELP cache_hits_total Total cache hits\n`;
      output += `# TYPE cache_hits_total counter\n`;
      output += `cache_hits_total ${metrics.application.cache.totalHits || 0}\n\n`;

      output += `# HELP cache_misses_total Total cache misses\n`;
      output += `# TYPE cache_misses_total counter\n`;
      output += `cache_misses_total ${metrics.application.cache.misses || 0}\n\n`;
    }

    // Status codes
    output += `# HELP http_requests_by_status HTTP requests by status code\n`;
    output += `# TYPE http_requests_by_status counter\n`;
    Object.entries(metrics.application.statusCodes).forEach(([code, count]) => {
      output += `http_requests_by_status{code="${code}"} ${count}\n`;
    });

    return output;
  }

  async checkDiskSpace() {
    // Platform-specific disk space check
    if (process.platform === 'win32') {
      // Windows - use WMIC
      const { exec } = require('child_process');
      const { promisify } = require('util');
      const execAsync = promisify(exec);

      try {
        const { stdout } = await execAsync('wmic logicaldisk get size,freespace,caption');
        const lines = stdout.trim().split('\n').slice(1);

        let totalSpace = 0;
        let freeSpace = 0;

        lines.forEach(line => {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 3) {
            const free = parseInt(parts[1] || 0);
            const size = parseInt(parts[2] || 0);
            if (!isNaN(free) && !isNaN(size)) {
              freeSpace += free;
              totalSpace += size;
            }
          }
        });

        return {
          total: totalSpace,
          free: freeSpace,
          used: totalSpace - freeSpace,
          totalFormatted: this.formatBytes(totalSpace),
          freeFormatted: this.formatBytes(freeSpace),
          usedFormatted: this.formatBytes(totalSpace - freeSpace),
        };
      } catch (error) {
        // Fallback to basic info
        return {
          total: 0,
          free: 0,
          used: 0,
          totalFormatted: 'unknown',
          freeFormatted: 'unknown',
          usedFormatted: 'unknown',
        };
      }
    } else {
      // Unix-like systems
      const stats = await fs.statfs('/');
      const total = stats.blocks * stats.bsize;
      const free = stats.bavail * stats.bsize;

      return {
        total,
        free,
        used: total - free,
        totalFormatted: this.formatBytes(total),
        freeFormatted: this.formatBytes(free),
        usedFormatted: this.formatBytes(total - free),
      };
    }
  }

  getRegisteredRoutes() {
    const routes = [];

    this.app._router.stack.forEach(middleware => {
      if (middleware.route) {
        routes.push({
          path: middleware.route.path,
          methods: Object.keys(middleware.route.methods),
        });
      } else if (middleware.name === 'router' && middleware.regexp) {
        const routerPath = middleware.regexp.source.replace(/[\\^$]/g, '').replace(/\\/g, '');
        routes.push({
          path: routerPath,
          type: 'router',
        });
      }
    });

    return routes;
  }

  getMiddlewareStack() {
    return this.app._router.stack
      .filter(layer => !layer.route)
      .map(layer => ({
        name: layer.name || 'anonymous',
        path: layer.regexp ? layer.regexp.source : 'all',
      }));
  }

  async getActiveConnections() {
    // This would need actual tracking of connections
    // Placeholder implementation
    return {
      http: 'not tracked',
      websocket: 0,
      redis: this.cache && this.cache.client ? 'connected' : 'disconnected',
    };
  }

  getSanitizedConfig() {
    const config = {};

    // Add non-sensitive configuration
    config.server = {
      port: process.env.PORT || 3000,
      environment: process.env.NODE_ENV || 'development',
      logLevel: process.env.LOG_LEVEL || 'info',
    };

    config.cache = {
      enabled: !!process.env.REDIS_URL,
      ttl: {
        api: process.env.CACHE_TTL_API || 300,
        media: process.env.CACHE_TTL_MEDIA || 3600,
      }
    };

    return config;
  }

  getUptime() {
    const uptime = Date.now() - this.startTime;
    const days = Math.floor(uptime / 86400000);
    const hours = Math.floor((uptime % 86400000) / 3600000);
    const minutes = Math.floor((uptime % 3600000) / 60000);
    const seconds = Math.floor((uptime % 60000) / 1000);

    return {
      milliseconds: uptime,
      formatted: `${days}d ${hours}h ${minutes}m ${seconds}s`,
      days,
      hours,
      minutes,
      seconds,
    };
  }

  calculateAverageLatency() {
    if (this.metrics.latency.length === 0) return 0;

    const sum = this.metrics.latency.reduce((a, b) => a + b, 0);
    const avg = sum / this.metrics.latency.length;

    // Keep only last 100 measurements
    if (this.metrics.latency.length > 100) {
      this.metrics.latency = this.metrics.latency.slice(-100);
    }

    return Math.round(avg);
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  // Middleware to track metrics
  trackMetrics() {
    return (req, res, next) => {
      const start = Date.now();
      this.metrics.requests++;

      res.on('finish', () => {
        const duration = Date.now() - start;
        this.metrics.latency.push(duration);

        const statusCode = res.statusCode.toString();
        this.metrics.statusCodes[statusCode] = (this.metrics.statusCodes[statusCode] || 0) + 1;

        if (res.statusCode >= 400) {
          this.metrics.errors++;
        }
      });

      next();
    };
  }
}

module.exports = (app, cache, performanceOptimizer, securityMiddleware) => {
  const monitoring = new MonitoringService(app, cache, performanceOptimizer, securityMiddleware);

  // Return both the router and the monitoring instance
  return {
    router,
    monitoring,
  };
};