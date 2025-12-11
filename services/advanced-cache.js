const redis = require('redis');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const stream = require('stream');
const pipeline = promisify(stream.pipeline);

class AdvancedCacheService {
  constructor(config) {
    this.config = {
      redis: config.redis || {},
      disk: {
        enabled: config.disk?.enabled ?? true,
        path: config.disk?.path || './cache/media',
        maxSize: config.disk?.maxSize || 10 * 1024 * 1024 * 1024, // 10GB default
        cleanupInterval: config.disk?.cleanupInterval || 3600000, // 1 hour
      },
      memory: {
        maxItems: config.memory?.maxItems || 1000,
        ttl: config.memory?.ttl || 300, // 5 minutes for memory cache
      },
      strategies: {
        api: 'memory-redis',
        smallMedia: 'memory-redis-disk', // < 5MB
        largeMedia: 'disk-redis', // >= 5MB
      }
    };

    this.memoryCache = new Map();
    this.cacheStats = {
      hits: { memory: 0, redis: 0, disk: 0 },
      misses: 0,
      errors: 0,
      bytesServed: 0,
      requestsServed: 0
    };

    this.initializeRedis();
    this.initializeDiskCache();
    this.startCleanupTimer();
  }

  async initializeRedis() {
    this.client = redis.createClient(this.config.redis);

    this.client.on('error', (err) => {
      console.error('Redis Client Error:', err);
      this.cacheStats.errors++;
    });

    this.client.on('connect', () => {
      console.log('Advanced Cache: Redis connected');
    });

    await this.client.connect();
  }

  async initializeDiskCache() {
    if (!this.config.disk.enabled) return;

    try {
      await fs.mkdir(this.config.disk.path, { recursive: true });
      console.log(`Disk cache initialized at: ${this.config.disk.path}`);
    } catch (error) {
      console.error('Failed to initialize disk cache:', error);
      this.config.disk.enabled = false;
    }
  }

  startCleanupTimer() {
    setInterval(async () => {
      await this.cleanupMemoryCache();
      await this.cleanupDiskCache();
    }, this.config.disk.cleanupInterval);
  }

  async cleanupMemoryCache() {
    if (this.memoryCache.size > this.config.memory.maxItems) {
      const toDelete = this.memoryCache.size - this.config.memory.maxItems;
      const entries = Array.from(this.memoryCache.entries());

      // Sort by last access time and remove oldest
      entries.sort((a, b) => a[1].lastAccess - b[1].lastAccess);

      for (let i = 0; i < toDelete; i++) {
        this.memoryCache.delete(entries[i][0]);
      }
    }
  }

  async cleanupDiskCache() {
    if (!this.config.disk.enabled) return;

    try {
      const files = await fs.readdir(this.config.disk.path);
      let totalSize = 0;
      const fileStats = [];

      for (const file of files) {
        const filePath = path.join(this.config.disk.path, file);
        const stats = await fs.stat(filePath);
        totalSize += stats.size;
        fileStats.push({ path: filePath, size: stats.size, mtime: stats.mtime });
      }

      if (totalSize > this.config.disk.maxSize) {
        // Sort by modification time (oldest first)
        fileStats.sort((a, b) => a.mtime - b.mtime);

        let currentSize = totalSize;
        for (const file of fileStats) {
          if (currentSize <= this.config.disk.maxSize * 0.8) break; // Keep 80% of max size

          await fs.unlink(file.path);
          currentSize -= file.size;
          console.log(`Cleaned up disk cache file: ${file.path}`);
        }
      }
    } catch (error) {
      console.error('Disk cache cleanup error:', error);
    }
  }

  generateCacheKey(type, identifier) {
    return `${type}:${crypto.createHash('md5').update(identifier).digest('hex')}`;
  }

  async get(key, options = {}) {
    const strategy = options.strategy || 'memory-redis';
    let result = null;

    // Check memory cache first
    if (strategy.includes('memory')) {
      result = this.getFromMemory(key);
      if (result) {
        this.cacheStats.hits.memory++;
        this.cacheStats.requestsServed++;
        return result;
      }
    }

    // Check Redis
    if (strategy.includes('redis')) {
      result = await this.getFromRedis(key, options);
      if (result) {
        this.cacheStats.hits.redis++;
        this.cacheStats.requestsServed++;

        // Populate memory cache if part of strategy
        if (strategy.includes('memory')) {
          this.setInMemory(key, result);
        }

        return result;
      }
    }

    // Check disk cache
    if (strategy.includes('disk')) {
      result = await this.getFromDisk(key);
      if (result) {
        this.cacheStats.hits.disk++;
        this.cacheStats.requestsServed++;

        // Populate higher level caches
        if (strategy.includes('redis')) {
          await this.setInRedis(key, result, options.ttl);
        }
        if (strategy.includes('memory')) {
          this.setInMemory(key, result);
        }

        return result;
      }
    }

    this.cacheStats.misses++;
    return null;
  }

  async set(key, value, options = {}) {
    const strategy = options.strategy || 'memory-redis';
    const ttl = options.ttl || 3600;

    // Determine size for strategy selection
    const size = Buffer.isBuffer(value) ? value.length :
                  JSON.stringify(value).length;

    // Set in memory cache
    if (strategy.includes('memory') && size < 1024 * 1024) { // Only cache < 1MB in memory
      this.setInMemory(key, value);
    }

    // Set in Redis
    if (strategy.includes('redis')) {
      await this.setInRedis(key, value, ttl);
    }

    // Set in disk cache
    if (strategy.includes('disk') && this.config.disk.enabled) {
      await this.setOnDisk(key, value);
    }

    if (Buffer.isBuffer(value)) {
      this.cacheStats.bytesServed += value.length;
    }

    return true;
  }

  getFromMemory(key) {
    const item = this.memoryCache.get(key);
    if (!item) return null;

    if (Date.now() - item.timestamp > this.config.memory.ttl * 1000) {
      this.memoryCache.delete(key);
      return null;
    }

    item.lastAccess = Date.now();
    return item.data;
  }

  setInMemory(key, value) {
    this.memoryCache.set(key, {
      data: value,
      timestamp: Date.now(),
      lastAccess: Date.now()
    });
  }

  async getFromRedis(key, options = {}) {
    try {
      if (options.binary) {
        const data = await this.client.getBuffer(key);
        return data;
      } else {
        const data = await this.client.get(key);
        return data ? JSON.parse(data) : null;
      }
    } catch (error) {
      console.error('Redis get error:', error);
      this.cacheStats.errors++;
      return null;
    }
  }

  async setInRedis(key, value, ttl = 3600) {
    try {
      if (Buffer.isBuffer(value)) {
        await this.client.setEx(key, ttl, value);
      } else {
        await this.client.setEx(key, ttl, JSON.stringify(value));
      }
    } catch (error) {
      console.error('Redis set error:', error);
      this.cacheStats.errors++;
    }
  }

  async getFromDisk(key) {
    if (!this.config.disk.enabled) return null;

    const filePath = path.join(this.config.disk.path, `${key}.cache`);

    try {
      const data = await fs.readFile(filePath);

      // Update access time
      const now = new Date();
      await fs.utimes(filePath, now, now);

      return data;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('Disk cache read error:', error);
        this.cacheStats.errors++;
      }
      return null;
    }
  }

  async setOnDisk(key, value) {
    if (!this.config.disk.enabled) return;

    const filePath = path.join(this.config.disk.path, `${key}.cache`);

    try {
      const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
      await fs.writeFile(filePath, data);
    } catch (error) {
      console.error('Disk cache write error:', error);
      this.cacheStats.errors++;
    }
  }

  async streamFromCache(key, res, options = {}) {
    // Try to stream from disk first for large files
    if (this.config.disk.enabled) {
      const filePath = path.join(this.config.disk.path, `${key}.cache`);

      try {
        await fs.access(filePath);
        const stream = fs.createReadStream(filePath);

        this.cacheStats.hits.disk++;
        this.cacheStats.requestsServed++;

        return pipeline(stream, res);
      } catch (error) {
        // File doesn't exist, continue to other methods
      }
    }

    // Fall back to regular get
    const data = await this.get(key, options);
    if (data) {
      res.send(data);
      return true;
    }

    return false;
  }

  async clear(pattern = '*') {
    // Clear memory cache
    if (pattern === '*') {
      this.memoryCache.clear();
    } else {
      for (const [key] of this.memoryCache) {
        if (key.includes(pattern)) {
          this.memoryCache.delete(key);
        }
      }
    }

    // Clear Redis
    try {
      const keys = await this.client.keys(pattern);
      if (keys.length > 0) {
        await this.client.del(keys);
      }
    } catch (error) {
      console.error('Redis clear error:', error);
    }

    // Clear disk cache
    if (this.config.disk.enabled && pattern === '*') {
      try {
        const files = await fs.readdir(this.config.disk.path);
        await Promise.all(
          files.map(file => fs.unlink(path.join(this.config.disk.path, file)))
        );
      } catch (error) {
        console.error('Disk cache clear error:', error);
      }
    }

    return true;
  }

  getStats() {
    const totalHits = this.cacheStats.hits.memory +
                     this.cacheStats.hits.redis +
                     this.cacheStats.hits.disk;

    const hitRate = this.cacheStats.requestsServed > 0
      ? (totalHits / this.cacheStats.requestsServed * 100).toFixed(2)
      : 0;

    return {
      ...this.cacheStats,
      totalHits,
      hitRate: `${hitRate}%`,
      memoryCacheSize: this.memoryCache.size,
      bytesServedFormatted: this.formatBytes(this.cacheStats.bytesServed)
    };
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  async healthCheck() {
    const health = {
      redis: false,
      disk: false,
      memory: true
    };

    // Check Redis
    try {
      await this.client.ping();
      health.redis = true;
    } catch (error) {
      health.redis = false;
    }

    // Check disk
    if (this.config.disk.enabled) {
      try {
        await fs.access(this.config.disk.path);
        health.disk = true;
      } catch (error) {
        health.disk = false;
      }
    }

    return health;
  }

  async disconnect() {
    if (this.client) {
      await this.client.quit();
    }
  }
}

module.exports = AdvancedCacheService;