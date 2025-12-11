const rateLimit = require('express-rate-limit');
const slowDown = require('express-slow-down');
const helmet = require('helmet');
const validator = require('validator');
const crypto = require('crypto');
const logger = require('../services/logger');

class SecurityMiddleware {
  constructor(config = {}) {
    this.config = {
      rateLimit: {
        windowMs: config.rateLimit?.windowMs || 60000, // 1 minute
        max: config.rateLimit?.max || 100, // 100 requests per window
        message: 'Too many requests, please try again later.',
        standardHeaders: true,
        legacyHeaders: false,
      },
      slowDown: {
        windowMs: config.slowDown?.windowMs || 60000, // 1 minute
        delayAfter: config.slowDown?.delayAfter || 50, // Start slowing after 50 requests
        delayMs: config.slowDown?.delayMs || 500, // Add 500ms delay per request
        maxDelayMs: config.slowDown?.maxDelayMs || 20000, // Max 20 second delay
      },
      apiRateLimit: {
        windowMs: config.apiRateLimit?.windowMs || 60000, // 1 minute
        max: config.apiRateLimit?.max || 60, // Stricter for API
      },
      mediaRateLimit: {
        windowMs: config.mediaRateLimit?.windowMs || 60000, // 1 minute
        max: config.mediaRateLimit?.max || 200, // More lenient for media
      },
      trustedProxies: config.trustedProxies || [],
      blacklist: new Set(config.blacklist || []),
      whitelist: new Set(config.whitelist || []),
      maxRequestSize: config.maxRequestSize || '50mb',
      enableCsrf: config.enableCsrf !== false,
    };

    this.requestCounts = new Map();
    this.suspiciousActivity = new Map();
  }

  // Main security headers using Helmet
  securityHeaders() {
    return helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", "https://vjs.zencdn.net"],
          scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://vjs.zencdn.net"],
          imgSrc: ["'self'", "data:", "blob:", "*"],
          mediaSrc: ["'self'", "blob:", "*"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", "https://vjs.zencdn.net"],
          objectSrc: ["'none'"],
          frameSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      crossOriginEmbedderPolicy: false, // Allow embedding of external media
      crossOriginResourcePolicy: { policy: "cross-origin" },
    });
  }

  // Rate limiting for general routes
  generalRateLimit() {
    return rateLimit({
      ...this.config.rateLimit,
      keyGenerator: (req) => this.getClientIdentifier(req),
      handler: (req, res) => {
        logger.logSecurityEvent('rate_limit_exceeded', {
          ip: this.getClientIp(req),
          path: req.path,
          requestId: req.requestId
        });

        res.status(429).json({
          error: this.config.rateLimit.message,
          retryAfter: Math.ceil(this.config.rateLimit.windowMs / 1000)
        });
      }
    });
  }

  // Stricter rate limiting for API routes
  apiRateLimit() {
    return rateLimit({
      ...this.config.rateLimit,
      ...this.config.apiRateLimit,
      keyGenerator: (req) => this.getClientIdentifier(req),
      skip: (req) => this.isWhitelisted(req),
      handler: (req, res) => {
        logger.logSecurityEvent('api_rate_limit_exceeded', {
          ip: this.getClientIp(req),
          path: req.path,
          requestId: req.requestId
        });

        // Mark as suspicious if repeatedly hitting rate limit
        this.markSuspicious(this.getClientIp(req), 'api_rate_limit');

        res.status(429).json({
          error: 'API rate limit exceeded',
          retryAfter: Math.ceil(this.config.apiRateLimit.windowMs / 1000)
        });
      }
    });
  }

  // More lenient rate limiting for media routes
  mediaRateLimit() {
    return rateLimit({
      ...this.config.rateLimit,
      ...this.config.mediaRateLimit,
      keyGenerator: (req) => this.getClientIdentifier(req),
      handler: (req, res) => {
        logger.logSecurityEvent('media_rate_limit_exceeded', {
          ip: this.getClientIp(req),
          path: req.path,
          requestId: req.requestId
        });

        res.status(429).json({
          error: 'Media rate limit exceeded',
          retryAfter: Math.ceil(this.config.mediaRateLimit.windowMs / 1000)
        });
      }
    });
  }

  // Slow down requests after threshold
  speedLimiter() {
    return slowDown({
      ...this.config.slowDown,
      keyGenerator: (req) => this.getClientIdentifier(req),
      skip: (req) => this.isWhitelisted(req),
      onLimitReached: (req) => {
        logger.warn('Speed limit reached', {
          ip: this.getClientIp(req),
          path: req.path
        });
      }
    });
  }

  // Input validation and sanitization
  validateInput() {
    return (req, res, next) => {
      try {
        // Validate query parameters
        for (const [key, value] of Object.entries(req.query)) {
          const sanitized = this.sanitizeInput(value);
          if (sanitized !== value) {
            logger.logSecurityEvent('input_sanitized', {
              ip: this.getClientIp(req),
              parameter: key,
              original: value,
              sanitized: sanitized
            });
            req.query[key] = sanitized;
          }

          // Check for common injection patterns
          if (this.detectInjection(value)) {
            logger.logSecurityEvent('possible_injection_attempt', {
              ip: this.getClientIp(req),
              parameter: key,
              value: value,
              requestId: req.requestId
            });

            this.markSuspicious(this.getClientIp(req), 'injection_attempt');

            return res.status(400).json({
              error: 'Invalid input detected',
              requestId: req.requestId
            });
          }
        }

        // Validate specific parameters
        if (req.query.limit) {
          const limit = parseInt(req.query.limit);
          if (isNaN(limit) || limit < 1 || limit > 100) {
            req.query.limit = 20; // Default safe value
          }
        }

        if (req.query.page) {
          const page = parseInt(req.query.page);
          if (isNaN(page) || page < 1 || page > 1000) {
            req.query.page = 1;
          }
        }

        // Validate URL parameters
        if (req.params.id) {
          if (!this.isValidId(req.params.id)) {
            return res.status(400).json({
              error: 'Invalid ID format',
              requestId: req.requestId
            });
          }
        }

        next();
      } catch (error) {
        logger.logError('Input validation error', error, {
          requestId: req.requestId
        });
        res.status(500).json({
          error: 'Validation error',
          requestId: req.requestId
        });
      }
    };
  }

  // IP-based access control
  ipAccessControl() {
    return (req, res, next) => {
      const clientIp = this.getClientIp(req);

      // Check blacklist
      if (this.config.blacklist.has(clientIp)) {
        logger.logSecurityEvent('blacklisted_ip_blocked', {
          ip: clientIp,
          requestId: req.requestId
        });

        return res.status(403).json({
          error: 'Access denied',
          requestId: req.requestId
        });
      }

      // Check suspicious activity
      if (this.isSuspicious(clientIp)) {
        logger.logSecurityEvent('suspicious_ip_challenged', {
          ip: clientIp,
          requestId: req.requestId
        });

        // Add extra delay for suspicious IPs
        setTimeout(() => next(), 2000);
      } else {
        next();
      }
    };
  }

  // CSRF protection
  csrfProtection() {
    const tokens = new Map();

    return {
      generate: (req, res, next) => {
        if (!this.config.enableCsrf) return next();

        const token = crypto.randomBytes(32).toString('hex');
        const sessionId = this.getClientIdentifier(req);

        tokens.set(sessionId, token);

        // Clean old tokens
        setTimeout(() => tokens.delete(sessionId), 3600000); // 1 hour

        res.locals.csrfToken = token;
        next();
      },

      verify: (req, res, next) => {
        if (!this.config.enableCsrf) return next();
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

        const sessionId = this.getClientIdentifier(req);
        const providedToken = req.headers['x-csrf-token'] || req.body?.csrfToken;
        const expectedToken = tokens.get(sessionId);

        if (!providedToken || providedToken !== expectedToken) {
          logger.logSecurityEvent('csrf_token_mismatch', {
            ip: this.getClientIp(req),
            requestId: req.requestId
          });

          return res.status(403).json({
            error: 'Invalid CSRF token',
            requestId: req.requestId
          });
        }

        next();
      }
    };
  }

  // Request size limiting
  requestSizeLimit() {
    return (req, res, next) => {
      const contentLength = parseInt(req.headers['content-length'] || '0');
      const maxSize = this.parseSize(this.config.maxRequestSize);

      if (contentLength > maxSize) {
        logger.logSecurityEvent('oversized_request_blocked', {
          ip: this.getClientIp(req),
          size: contentLength,
          maxSize: maxSize,
          requestId: req.requestId
        });

        return res.status(413).json({
          error: 'Request entity too large',
          requestId: req.requestId
        });
      }

      next();
    };
  }

  // Security monitoring
  securityMonitoring() {
    return (req, res, next) => {
      const clientIp = this.getClientIp(req);

      // Track request patterns
      if (!this.requestCounts.has(clientIp)) {
        this.requestCounts.set(clientIp, {
          count: 0,
          paths: new Set(),
          userAgents: new Set(),
          firstSeen: Date.now(),
          lastSeen: Date.now()
        });
      }

      const clientData = this.requestCounts.get(clientIp);
      clientData.count++;
      clientData.lastSeen = Date.now();
      clientData.paths.add(req.path);
      clientData.userAgents.add(req.headers['user-agent'] || 'unknown');

      // Detect suspicious patterns
      if (clientData.paths.size > 50 && clientData.count < 100) {
        // Scanning behavior - many different paths with few requests
        logger.logSecurityEvent('possible_scanning_detected', {
          ip: clientIp,
          pathCount: clientData.paths.size,
          requestCount: clientData.count
        });

        this.markSuspicious(clientIp, 'scanning');
      }

      if (clientData.userAgents.size > 5) {
        // Multiple user agents from same IP
        logger.logSecurityEvent('multiple_user_agents_detected', {
          ip: clientIp,
          userAgentCount: clientData.userAgents.size
        });

        this.markSuspicious(clientIp, 'multiple_user_agents');
      }

      // Clean up old entries periodically
      if (Math.random() < 0.001) { // 0.1% chance
        this.cleanupOldEntries();
      }

      next();
    };
  }

  // Helper methods
  getClientIp(req) {
    // Handle proxy configurations
    if (this.config.trustedProxies.length > 0) {
      const xForwardedFor = req.headers['x-forwarded-for'];
      if (xForwardedFor) {
        const ips = xForwardedFor.split(',').map(ip => ip.trim());
        return ips[0];
      }
    }

    return req.ip || req.connection.remoteAddress || 'unknown';
  }

  getClientIdentifier(req) {
    // Combine IP with user agent for better identification
    const ip = this.getClientIp(req);
    const userAgent = req.headers['user-agent'] || 'unknown';
    return crypto.createHash('md5').update(`${ip}:${userAgent}`).digest('hex');
  }

  sanitizeInput(input) {
    if (typeof input !== 'string') return input;

    // Remove null bytes
    let sanitized = input.replace(/\0/g, '');

    // Escape HTML entities
    sanitized = validator.escape(sanitized);

    // Remove non-printable characters
    sanitized = sanitized.replace(/[\x00-\x1F\x7F]/g, '');

    // Trim whitespace
    sanitized = sanitized.trim();

    // Limit length
    if (sanitized.length > 1000) {
      sanitized = sanitized.substring(0, 1000);
    }

    return sanitized;
  }

  detectInjection(value) {
    if (typeof value !== 'string') return false;

    const patterns = [
      // SQL injection patterns
      /(\b(SELECT|INSERT|UPDATE|DELETE|DROP|UNION|ALTER|CREATE)\b)/i,
      /(\b(OR|AND)\b\s*\d+\s*=\s*\d+)/i,
      /(--|\||;|\/\*|\*\/)/,

      // XSS patterns
      /<script[^>]*>.*?<\/script>/gi,
      /<iframe[^>]*>.*?<\/iframe>/gi,
      /javascript:/gi,
      /on\w+\s*=/gi,

      // Command injection patterns
      /[;&|`$(){}[\]<>]/,

      // Path traversal
      /\.\.[\/\\]/,

      // LDAP injection
      /[*()\\]/
    ];

    return patterns.some(pattern => pattern.test(value));
  }

  isValidId(id) {
    // Allow alphanumeric IDs and hyphens/underscores
    return /^[a-zA-Z0-9_-]+$/.test(id) && id.length < 100;
  }

  isWhitelisted(req) {
    const clientIp = this.getClientIp(req);
    return this.config.whitelist.has(clientIp);
  }

  markSuspicious(ip, reason) {
    if (!this.suspiciousActivity.has(ip)) {
      this.suspiciousActivity.set(ip, {
        reasons: new Set(),
        count: 0,
        firstSeen: Date.now(),
        lastSeen: Date.now()
      });
    }

    const activity = this.suspiciousActivity.get(ip);
    activity.reasons.add(reason);
    activity.count++;
    activity.lastSeen = Date.now();

    // Auto-blacklist after too many suspicious activities
    if (activity.count > 10) {
      this.config.blacklist.add(ip);
      logger.logSecurityEvent('auto_blacklisted', {
        ip,
        reasons: Array.from(activity.reasons),
        count: activity.count
      });
    }
  }

  isSuspicious(ip) {
    const activity = this.suspiciousActivity.get(ip);
    if (!activity) return false;

    // Clear suspicion after 1 hour of no activity
    if (Date.now() - activity.lastSeen > 3600000) {
      this.suspiciousActivity.delete(ip);
      return false;
    }

    return activity.count > 3;
  }

  cleanupOldEntries() {
    const now = Date.now();
    const maxAge = 3600000; // 1 hour

    // Clean request counts
    for (const [ip, data] of this.requestCounts.entries()) {
      if (now - data.lastSeen > maxAge) {
        this.requestCounts.delete(ip);
      }
    }

    // Clean suspicious activity
    for (const [ip, data] of this.suspiciousActivity.entries()) {
      if (now - data.lastSeen > maxAge * 2) {
        this.suspiciousActivity.delete(ip);
      }
    }

    logger.debug('Security monitoring cleanup completed', {
      requestCounts: this.requestCounts.size,
      suspiciousActivity: this.suspiciousActivity.size
    });
  }

  parseSize(size) {
    if (typeof size === 'number') return size;

    const units = {
      b: 1,
      kb: 1024,
      mb: 1024 * 1024,
      gb: 1024 * 1024 * 1024
    };

    const match = size.toLowerCase().match(/^(\d+)(b|kb|mb|gb)?$/);
    if (!match) return 52428800; // Default 50MB

    const value = parseInt(match[1]);
    const unit = match[2] || 'b';

    return value * units[unit];
  }

  // Get security statistics
  getStats() {
    return {
      activeClients: this.requestCounts.size,
      suspiciousIPs: this.suspiciousActivity.size,
      blacklistedIPs: this.config.blacklist.size,
      whitelistedIPs: this.config.whitelist.size
    };
  }
}

module.exports = SecurityMiddleware;