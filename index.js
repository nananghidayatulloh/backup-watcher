// /opt/backup-watcher/index.js
const chokidar = require('chokidar');
const fs = require('fs-extra');
const path = require('path');
//const { CronJob } = require('cron');
const logger = require('./logger');
const BackupProcessor = require('./backup-processor');
const config = require('./config');

class BackupWatcher {
    constructor() {
        this.processor = new BackupProcessor();
        this.watcher = null;
        this.processingQueue = new Set();
        this.debounceTimers = new Map();
        this.healthCheckInterval = null; 
        this.startTime = null;            
    }
    
    async start() {
        this.startTime = Date.now();
        
        logger.info('========================================');
        logger.info('Starting Backup Watcher Service...');
        logger.info(`Watch folder: ${config.watchFolder}`);
        logger.info(`Router target: ${config.router.ip}:${config.router.basePath}`);
        logger.info('========================================');
        
        await this.ensureDirectories();
        
        await this.testRouterConnection();
        
        this.startWatcher();
        
     
        this.healthCheckInterval = setInterval(async () => {
            const uptime = Math.floor((Date.now() - this.startTime) / 1000 / 60);
            logger.info(`[Health Check] Service running for ${uptime} minutes`);
            await this.testRouterConnection();
        }, 3600000); // 1 jam = 3600000 ms
        
        //this.startCleanupJob();
 
        await this.processExistingFiles();
        
        logger.info('========================================');
        logger.info(' - Backup Watcher Service started successfully!');
        logger.info(`   Waiting for files in: ${config.watchFolder}`);
        logger.info('========================================');
    }
    
    async ensureDirectories() {
        const dirs = [config.watchFolder, config.quarantineFolder, config.logFolder];
        
        for (const dir of dirs) {
            if (!fs.existsSync(dir)) {
                await fs.mkdir(dir, { recursive: true });
                logger.info(`Created directory: ${dir}`);
            }
        }
    }
    
    async testRouterConnection() {
        try {
            const { exec } = require('child_process');
            const util = require('util');
            const execPromise = util.promisify(exec);
            
            const command = `ssh -i ${config.router.sshKey} -o ConnectTimeout=5 -o StrictHostKeyChecking=no ${config.router.user}@${config.router.ip} "echo OK"`;
            const { stdout } = await execPromise(command);
            
            if (stdout.trim() === 'OK') {
                logger.debug(`Router connection OK: ${config.router.ip}`);
                return true;
            } else {
                logger.error(`Router connection failed: ${config.router.ip}`);
                return false;
            }
        } catch (error) {
            logger.error(`Router connection error: ${error.message}`);
            return false;
        }
    }
    
    startWatcher() {
        const watchOptions = {
            ignored: this.getIgnoredPatterns(),
            persistent: true,
            ignoreInitial: true,
            awaitWriteFinish: {
                stabilityThreshold: 5000, // File dianggap siap jika 5 detik tidak berubah
                pollInterval: 1000,  // Cek ukuran file setiap 1 detik
            },
        };
        
        this.watcher = chokidar.watch(config.watchFolder, watchOptions);
        
        this.watcher
            .on('add', (filePath) => this.onFileAdded(filePath))
            .on('change', (filePath) => this.onFileChanged(filePath))
            .on('unlink', (filePath) => this.onFileDeleted(filePath))
            .on('error', (error) => logger.error(`Watcher error: ${error.message}`));
        
        logger.info(`File watcher started on: ${config.watchFolder}`);
    }
    
    async onFileAdded(filePath) {
        if (this.processingQueue.has(filePath)) {
            return;
        }
        
        if (this.debounceTimers.has(filePath)) {
            clearTimeout(this.debounceTimers.get(filePath));
        }
        
        this.debounceTimers.set(filePath, setTimeout(async () => {
            this.debounceTimers.delete(filePath);
            
            if (this.shouldProcessFile(filePath)) {
                this.processingQueue.add(filePath);
                await this.processor.processFile(filePath);
                this.processingQueue.delete(filePath);
            }
        }, 1000));
    }
    
    async onFileChanged(filePath) {
        await this.onFileAdded(filePath);
    }
    
    onFileDeleted(filePath) {
        logger.debug(`File deleted: ${filePath}`);
    }
    
    shouldProcessFile(filePath) {
        const ext = path.extname(filePath).toLowerCase();
        
        if (config.fileFilter.excludeExtensions.includes(ext)) {
            logger.debug(`Skipping excluded extension: ${filePath}`);
            return false;
        }
        
        try {
            const stats = fs.statSync(filePath);
            if (stats.size > config.fileFilter.maxFileSize) {
                logger.warn(`File too large (${stats.size} bytes), skipping: ${filePath}`);
                return false;
            }
            if (stats.size === 0) {
                logger.warn(`Empty file, skipping: ${filePath}`);
                return false;
            }
        } catch (error) {
            logger.error(`Error checking file: ${filePath} - ${error.message}`);
            return false;
        }
        
        return true;
    }
    
    getIgnoredPatterns() {
        return [
            '**/.DS_Store',
            '**/*.tmp',
            '**/*.part',
            '**/*.lock',
            '**/._*',
        ];
    }
    
    async processExistingFiles() {
        logger.info('Processing existing files in queue...');
        
        const files = await this.getAllFiles(config.watchFolder);
        
        if (files.length === 0) {
            logger.info('No existing files found in queue');
            return;
        }
        
        logger.info(`Found ${files.length} existing file(s) to process`);
        
        for (const file of files) {
            if (this.shouldProcessFile(file)) {
                await this.processor.processFile(file);
            }
        }
        
        logger.info(`Finished processing ${files.length} existing file(s)`);
    }
    
    async getAllFiles(dir) {
        const files = [];
        
        try {
            const items = await fs.readdir(dir);
            
            for (const item of items) {
                const fullPath = path.join(dir, item);
                const stat = await fs.stat(fullPath);
                
                if (stat.isDirectory()) {
                    const subFiles = await this.getAllFiles(fullPath);
                    files.push(...subFiles);
                } else {
                    files.push(fullPath);
                }
            }
        } catch (error) {
            logger.error(`Error reading directory ${dir}: ${error.message}`);
        }
        
        return files;
    }
    
    startCleanupJob() {
        const cleanupJob = new CronJob('0 3 * * *', async () => {
            logger.info('Running scheduled cleanup...');
            
            try {
                if (fs.existsSync(config.quarantineFolder)) {
                    const files = await fs.readdir(config.quarantineFolder);
                    const now = Date.now();
                    const maxAge = 7 * 24 * 60 * 60 * 1000; // 7 hari
                    
                    for (const file of files) {
                        const filePath = path.join(config.quarantineFolder, file);
                        const stats = await fs.stat(filePath);
                        
                        if (now - stats.mtimeMs > maxAge) {
                            await fs.remove(filePath);
                            logger.info(`Removed old quarantined file: ${file}`);
                        }
                    }
                }
                
                await this.removeEmptyDirectories(config.watchFolder);
                
                logger.info('Cleanup completed');
            } catch (error) {
                logger.error(`Cleanup error: ${error.message}`);
            }
        });
        
        cleanupJob.start();
        logger.info('Cleanup job scheduled for 3:00 AM daily');
    }
    
    async removeEmptyDirectories(dir) {
        try {
            const items = await fs.readdir(dir);
            
            for (const item of items) {
                const fullPath = path.join(dir, item);
                const stat = await fs.stat(fullPath);
                
                if (stat.isDirectory()) {
                    await this.removeEmptyDirectories(fullPath);
                    
                    const remaining = await fs.readdir(fullPath);
                    if (remaining.length === 0) {
                        await fs.rmdir(fullPath);
                        logger.debug(`Removed empty directory: ${fullPath}`);
                    }
                }
            }
        } catch (error) {
            // Ignore errors
        }
    }
    
    async stop() {
        logger.info('========================================');
        logger.info('Stopping Backup Watcher Service...');
        
        // HENTIKAN HEALTH CHECK INTERVAL
        if (this.healthCheckInterval) {
            clearInterval(this.healthCheckInterval);
            this.healthCheckInterval = null;
        }
        
        if (this.watcher) {
            await this.watcher.close();
            logger.info('File watcher closed');
        }
        
        logger.info('Backup Watcher Service stopped');
        logger.info('========================================');
        process.exit(0);
    }
    
    // METHOD UNTUK GET STATUS
    async getStatus() {
        return {
            uptime: Math.floor((Date.now() - this.startTime) / 1000),
            watchFolder: config.watchFolder,
            router: `${config.router.ip}:${config.router.basePath}`,
            watcherRunning: this.watcher !== null,
            queueSize: this.processingQueue.size
        };
    }
}

// Graceful shutdown handlers
process.on('SIGINT', () => {
    logger.info('Received SIGINT, shutting down gracefully...');
    if (watcher) {
        watcher.stop();
    } else {
        process.exit(0);
    }
});

process.on('SIGTERM', () => {
    logger.info('Received SIGTERM, shutting down gracefully...');
    if (watcher) {
        watcher.stop();
    } else {
        process.exit(0);
    }
});

// Unhandled rejection handler
process.on('unhandledRejection', (reason, promise) => {
    logger.error(`Unhandled Rejection at: ${promise}, reason: ${reason}`);
});

// Uncaught exception handler
process.on('uncaughtException', (error) => {
    logger.error(`Uncaught Exception: ${error.message}`);
    logger.error(error.stack);
    process.exit(1);
});

const watcher = new BackupWatcher();
watcher.start().catch((error) => {
    logger.error(`Failed to start service: ${error.message}`);
    process.exit(1);
});

module.exports = BackupWatcher;