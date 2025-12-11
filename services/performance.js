const axios = require('axios');
const axiosRetry = require('axios-retry');
const { Agent: HttpAgent } = require('http');
const { Agent: HttpsAgent } = require('https');
const logger = require('./logger');

class PerformanceOptimizer {
  constructor(config = {}) {
    this.config = {
      connectionPool: {
        maxSockets: config.connectionPool?.maxSockets || 100,
        maxFreeSockets: config.connectionPool?.maxFreeSockets || 20,
        timeout: config.connectionPool?.timeout || 60000,
        keepAliveTimeout: config.connectionPool?.keepAliveTimeout || 30000,
      },
      retry: {
        retries: config.retry?.retries || 3,
        retryDelay: axiosRetry.exponentialDelay,
        retryCondition: config.retry?.retryCondition || axiosRetry.isNetworkOrIdempotentRequestError,
        shouldResetTimeout: true,
      },
      streaming: {
        highWaterMark: config.streaming?.highWaterMark || 64 * 1024, // 64KB chunks
        enableCompression: config.streaming?.enableCompression !== false,
      },
      prefetch: {
        enabled: config.prefetch?.enabled !== false,
        maxConcurrent: config.prefetch?.maxConcurrent || 5,
        patterns: config.prefetch?.patterns || [],
      },
      cache: {
        warmup: config.cache?.warmup !== false,
        preloadPopular: config.cache?.preloadPopular !== false,
      }
    };

    this.axiosInstances = new Map();
    this.prefetchQueue = [];
    this.metrics = {
      requests: 0,
      retries: 0,
      failures: 0,
      avgResponseTime: 0,
      connectionPoolHits: 0,
      prefetchHits: 0,
    };

    this.initializeAxiosInstances();
    this.startMetricsCollection();
  }

  initializeAxiosInstances() {
    // Create optimized HTTP/HTTPS agents
    const httpAgent = new HttpAgent({
      keepAlive: true,
      keepAliveMsecs: this.config.connectionPool.keepAliveTimeout,
      maxSockets: this.config.connectionPool.maxSockets,
      maxFreeSockets: this.config.connectionPool.maxFreeSockets,
      timeout: this.config.connectionPool.timeout,
      scheduling: 'fifo',
    });

    const httpsAgent = new HttpsAgent({
      keepAlive: true,
      keepAliveMsecs: this.config.connectionPool.keepAliveTimeout,
      maxSockets: this.config.connectionPool.maxSockets,
      maxFreeSockets: this.config.connectionPool.maxFreeSockets,
      timeout: this.config.connectionPool.timeout,
      scheduling: 'fifo',
      rejectUnauthorized: false, // For self-signed certificates
    });

    // API client with retry and connection pooling
    const apiClient = axios.create({
      httpAgent,
      httpsAgent,
      timeout: 30000,
      maxRedirects: 5,
      validateStatus: (status) => status < 500,
      decompress: true,
      responseType: 'json',
      headers: {
        'Accept-Encoding': 'gzip, deflate, br',
        'Connection': 'keep-alive',
      },
    });

    // Configure retry logic
    axiosRetry(apiClient, {
      ...this.config.retry,
      onRetry: (retryCount, error, requestConfig) => {
        this.metrics.retries++;
        logger.debug(`Retrying request (attempt ${retryCount})`, {
          url: requestConfig.url,
          error: error.message,
        });
      },
    });

    // Add request/response interceptors
    this.addInterceptors(apiClient, 'api');
    this.axiosInstances.set('api', apiClient);

    // Media client for streaming large files
    const mediaClient = axios.create({
      httpAgent,
      httpsAgent,
      timeout: 120000, // 2 minutes for large files
      maxRedirects: 3,
      responseType: 'stream',
      decompress: false, // Handle decompression manually for streams
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      headers: {
        'Accept-Encoding': 'gzip, deflate',
        'Connection': 'keep-alive',
      },
    });

    axiosRetry(mediaClient, {
      retries: 2,
      retryDelay: axiosRetry.exponentialDelay,
      retryCondition: (error) => {
        return axiosRetry.isNetworkError(error) ||
               (error.response && error.response.status === 503);
      },
    });

    this.addInterceptors(mediaClient, 'media');
    this.axiosInstances.set('media', mediaClient);

    // Fast client for small, critical requests
    const fastClient = axios.create({
      httpAgent,
      httpsAgent,
      timeout: 5000, // 5 seconds
      validateStatus: (status) => status < 500,
      headers: {
        'Connection': 'keep-alive',
      },
    });

    this.addInterceptors(fastClient, 'fast');
    this.axiosInstances.set('fast', fastClient);
  }

  addInterceptors(client, type) {
    // Request interceptor
    client.interceptors.request.use(
      (config) => {
        config.metadata = { startTime: Date.now(), type };
        this.metrics.requests++;

        // Check if connection can be reused
        if (config.httpAgent || config.httpsAgent) {
          this.metrics.connectionPoolHits++;
        }

        logger.debug(`${type.toUpperCase()} request started`, {
          url: config.url,
          method: config.method,
        });

        return config;
      },
      (error) => {
        this.metrics.failures++;
        return Promise.reject(error);
      }
    );

    // Response interceptor
    client.interceptors.response.use(
      (response) => {
        const duration = Date.now() - response.config.metadata.startTime;

        // Update average response time
        this.metrics.avgResponseTime =
          (this.metrics.avgResponseTime * (this.metrics.requests - 1) + duration) / this.metrics.requests;

        logger.debug(`${type.toUpperCase()} request completed`, {
          url: response.config.url,
          status: response.status,
          duration: `${duration}ms`,
          size: response.headers['content-length'] || 'unknown',
        });

        // Trigger prefetch if applicable
        if (this.config.prefetch.enabled && response.data) {
          this.schedulePrefetch(response.config.url, response.data);
        }

        return response;
      },
      (error) => {
        this.metrics.failures++;

        if (error.config && error.config.metadata) {
          const duration = Date.now() - error.config.metadata.startTime;

          logger.error(`${type.toUpperCase()} request failed`, error, {
            url: error.config.url,
            duration: `${duration}ms`,
            status: error.response?.status,
          });
        }

        return Promise.reject(error);
      }
    );
  }

  // Get appropriate axios instance
  getClient(type = 'api') {
    return this.axiosInstances.get(type) || this.axiosInstances.get('api');
  }

  // Optimized request with automatic client selection
  async request(url, options = {}) {
    const clientType = options.clientType || this.selectClientType(url, options);
    const client = this.getClient(clientType);

    try {
      const response = await client.request({
        url,
        ...options,
        metadata: { ...options.metadata, startTime: Date.now() },
      });

      return response;
    } catch (error) {
      // Log and potentially retry with different strategy
      if (error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT') {
        logger.warn('Connection issue detected, attempting with fresh connection', {
          url,
          error: error.code,
        });

        // Try again with a new connection
        return this.requestWithNewConnection(url, options);
      }

      throw error;
    }
  }

  selectClientType(url, options) {
    // Select appropriate client based on request characteristics
    if (options.responseType === 'stream' || url.includes('/media/')) {
      return 'media';
    }

    if (options.priority === 'high' || options.timeout < 10000) {
      return 'fast';
    }

    return 'api';
  }

  async requestWithNewConnection(url, options) {
    // Create a one-time client without connection pooling
    const tempClient = axios.create({
      timeout: options.timeout || 30000,
      headers: options.headers,
      responseType: options.responseType,
    });

    return tempClient.request({ url, ...options });
  }

  // Stream optimization for large files
  async streamOptimized(url, destination, options = {}) {
    const client = this.getClient('media');
    const streamLogger = logger.createStreamLogger('download', url);

    try {
      const response = await client.get(url, {
        responseType: 'stream',
        ...options,
      });

      const stream = response.data;
      let transferred = 0;

      // Monitor progress
      stream.on('data', (chunk) => {
        transferred += chunk.length;
        streamLogger.logProgress(chunk.length);
      });

      // Handle stream completion
      stream.on('end', () => {
        streamLogger.logComplete(true);
      });

      stream.on('error', (error) => {
        streamLogger.logComplete(false);
        throw error;
      });

      // Pipe to destination with error handling
      await new Promise((resolve, reject) => {
        stream.pipe(destination)
          .on('finish', resolve)
          .on('error', reject);
      });

      return { success: true, bytesTransferred: transferred };
    } catch (error) {
      logger.error('Stream optimization failed', error, { url });
      throw error;
    }
  }

  // Batch request optimization
  async batchRequests(requests, options = {}) {
    const maxConcurrent = options.maxConcurrent || 10;
    const results = [];
    const errors = [];

    // Process in chunks
    for (let i = 0; i < requests.length; i += maxConcurrent) {
      const chunk = requests.slice(i, i + maxConcurrent);

      const chunkResults = await Promise.allSettled(
        chunk.map(req => this.request(req.url, req.options))
      );

      chunkResults.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          results.push({
            index: i + index,
            data: result.value.data,
            status: result.value.status,
          });
        } else {
          errors.push({
            index: i + index,
            error: result.reason,
          });
        }
      });

      // Add delay between batches to avoid overwhelming the server
      if (i + maxConcurrent < requests.length) {
        await this.delay(options.delayBetweenBatches || 100);
      }
    }

    return { results, errors, total: requests.length };
  }

  // Prefetching system
  schedulePrefetch(currentUrl, data) {
    if (!this.config.prefetch.enabled) return;

    // Extract URLs that might be requested next
    const urlsToFetch = this.extractPrefetchUrls(currentUrl, data);

    urlsToFetch.forEach(url => {
      if (!this.isPrefetched(url)) {
        this.prefetchQueue.push({
          url,
          timestamp: Date.now(),
          priority: this.calculatePrefetchPriority(url),
        });
      }
    });

    // Process prefetch queue
    this.processPrefetchQueue();
  }

  extractPrefetchUrls(currentUrl, data) {
    const urls = [];

    // Look for next/prev pagination
    if (data.meta) {
      if (data.meta.next) urls.push(data.meta.next);
      if (data.meta.prev) urls.push(data.meta.prev);
    }

    // Look for related resources
    if (Array.isArray(data)) {
      data.slice(0, 5).forEach(item => {
        if (item.preview_url) urls.push(item.preview_url);
        if (item.sample_url) urls.push(item.sample_url);
      });
    }

    // Apply custom patterns
    this.config.prefetch.patterns.forEach(pattern => {
      if (pattern.test(currentUrl)) {
        // Add predicted next URLs based on pattern
        urls.push(...this.generatePredictedUrls(currentUrl, pattern));
      }
    });

    return urls;
  }

  async processPrefetchQueue() {
    if (this.prefetchQueue.length === 0) return;

    // Sort by priority
    this.prefetchQueue.sort((a, b) => b.priority - a.priority);

    // Take top items up to max concurrent
    const toPrefetch = this.prefetchQueue.splice(0, this.config.prefetch.maxConcurrent);

    const prefetchPromises = toPrefetch.map(async (item) => {
      try {
        await this.request(item.url, {
          clientType: 'fast',
          priority: 'low',
        });

        this.metrics.prefetchHits++;
        logger.debug('Prefetch completed', { url: item.url });
      } catch (error) {
        // Silently fail prefetch
        logger.debug('Prefetch failed', { url: item.url, error: error.message });
      }
    });

    await Promise.allSettled(prefetchPromises);
  }

  calculatePrefetchPriority(url) {
    // Higher priority for smaller resources
    if (url.includes('thumb') || url.includes('preview')) return 10;
    if (url.includes('sample')) return 5;
    return 1;
  }

  isPrefetched(url) {
    // Check if URL has been recently prefetched
    // Implementation would check cache or tracking system
    return false;
  }

  generatePredictedUrls(currentUrl, pattern) {
    // Generate likely next URLs based on patterns
    const urls = [];

    // Example: if current is page=1, predict page=2
    const pageMatch = currentUrl.match(/page=(\d+)/);
    if (pageMatch) {
      const nextPage = parseInt(pageMatch[1]) + 1;
      urls.push(currentUrl.replace(`page=${pageMatch[1]}`, `page=${nextPage}`));
    }

    return urls;
  }

  // Resource pooling for database connections
  createResourcePool(factory, options = {}) {
    return {
      resources: [],
      available: [],
      inUse: new Set(),
      maxSize: options.maxSize || 10,
      minSize: options.minSize || 2,

      async acquire() {
        // Return available resource
        if (this.available.length > 0) {
          const resource = this.available.pop();
          this.inUse.add(resource);
          return resource;
        }

        // Create new resource if under limit
        if (this.resources.length < this.maxSize) {
          const resource = await factory();
          this.resources.push(resource);
          this.inUse.add(resource);
          return resource;
        }

        // Wait for available resource
        await this.waitForAvailable();
        return this.acquire();
      },

      release(resource) {
        this.inUse.delete(resource);
        this.available.push(resource);
      },

      async waitForAvailable() {
        return new Promise(resolve => {
          const checkInterval = setInterval(() => {
            if (this.available.length > 0) {
              clearInterval(checkInterval);
              resolve();
            }
          }, 100);
        });
      },

      async drain() {
        // Close all resources
        for (const resource of this.resources) {
          if (resource.close) await resource.close();
          if (resource.end) await resource.end();
        }
        this.resources = [];
        this.available = [];
        this.inUse.clear();
      },
    };
  }

  // Metrics collection
  startMetricsCollection() {
    setInterval(() => {
      const metrics = this.getMetrics();
      logger.info('Performance metrics', { performance: metrics });

      // Reset some metrics
      this.metrics.requests = 0;
      this.metrics.retries = 0;
      this.metrics.failures = 0;
      this.metrics.prefetchHits = 0;
    }, 60000); // Every minute
  }

  getMetrics() {
    return {
      ...this.metrics,
      avgResponseTimeMs: Math.round(this.metrics.avgResponseTime),
      successRate: this.metrics.requests > 0
        ? ((this.metrics.requests - this.metrics.failures) / this.metrics.requests * 100).toFixed(2) + '%'
        : '100%',
      connectionPoolEfficiency: this.metrics.requests > 0
        ? (this.metrics.connectionPoolHits / this.metrics.requests * 100).toFixed(2) + '%'
        : '0%',
      prefetchQueueSize: this.prefetchQueue.length,
    };
  }

  // Utility methods
  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Circuit breaker pattern
  createCircuitBreaker(fn, options = {}) {
    const state = {
      failures: 0,
      lastFailTime: null,
      state: 'CLOSED', // CLOSED, OPEN, HALF_OPEN
    };

    const config = {
      threshold: options.threshold || 5,
      timeout: options.timeout || 60000,
      resetTimeout: options.resetTimeout || 30000,
    };

    return async (...args) => {
      // Check circuit state
      if (state.state === 'OPEN') {
        if (Date.now() - state.lastFailTime > config.resetTimeout) {
          state.state = 'HALF_OPEN';
          logger.info('Circuit breaker half-open', { function: fn.name });
        } else {
          throw new Error('Circuit breaker is OPEN');
        }
      }

      try {
        const result = await fn(...args);

        // Reset on success
        if (state.state === 'HALF_OPEN') {
          state.state = 'CLOSED';
          state.failures = 0;
          logger.info('Circuit breaker closed', { function: fn.name });
        }

        return result;
      } catch (error) {
        state.failures++;
        state.lastFailTime = Date.now();

        if (state.failures >= config.threshold) {
          state.state = 'OPEN';
          logger.error('Circuit breaker opened', error, {
            function: fn.name,
            failures: state.failures,
          });
        }

        throw error;
      }
    };
  }

  // Cleanup
  async cleanup() {
    // Close all axios instances
    for (const [name, client] of this.axiosInstances) {
      if (client.defaults.httpAgent) {
        client.defaults.httpAgent.destroy();
      }
      if (client.defaults.httpsAgent) {
        client.defaults.httpsAgent.destroy();
      }
    }

    logger.info('Performance optimizer cleaned up');
  }
}

module.exports = PerformanceOptimizer;