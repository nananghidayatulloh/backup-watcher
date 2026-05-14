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
    }
    
    async start() {
        logger.info('Starting Backup Watcher Service...');
        logger.info(`Watching folder: ${config.watchFolder}`);
        logger.info(`Router target: ${config.router.ip}:${config.router.basePath}`);
        
        await this.ensureDirectories();
        
        await this.testRouterConnection();
        
        this.startWatcher();
        
        this.startCleanupJob();
 
        await this.processExistingFiles();
        
        logger.info('Backup Watcher Service started successfully');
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
            
            const command = `ssh -i ${config.router.sshKey} -o ConnectTimeout=5 ${config.router.user}@${config.router.ip} "echo OK"`;
            const { stdout } = await execPromise(command);
            
            if (stdout.trim() === 'OK') {
                logger.info(`Router connection OK: ${config.router.ip}`);
            } else {
                logger.error(`Router connection failed: ${config.router.ip}`);
            }
        } catch (error) {
            logger.error(`Router connection error: ${error.message}`);
        }
    }
    

    startWatcher() {
        const watchOptions = {
            ignored: this.getIgnoredPatterns(),
            persistent: true,
            ignoreInitial: true,
            awaitWriteFinish: {
                stabilityThreshold: 2000,
                pollInterval: 500,
            },
        };
        
        this.watcher = chokidar.watch(config.watchFolder, watchOptions);
        

        this.watcher
            .on('add', (filePath) => this.onFileAdded(filePath))
            .on('change', (filePath) => this.onFileChanged(filePath))
            .on('unlink', (filePath) => this.onFileDeleted(filePath))
            .on('error', (error) => logger.error(`Watcher error: ${error.message}`));
        
        logger.info('File watcher started');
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
        logger.info('Processing existing files...');
        
        const files = await this.getAllFiles(config.watchFolder);
        
        for (const file of files) {
            if (this.shouldProcessFile(file)) {
                await this.processor.processFile(file);
            }
        }
        
        logger.info(`Processed ${files.length} existing files`);
    }
    

    async getAllFiles(dir) {
        const files = [];
        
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
        
        return files;
    }
    
  
  /*   startCleanupJob() {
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
    } */
    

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
        
        }
    }
    
  
    async stop() {
        logger.info('Stopping Backup Watcher Service...');
        
        if (this.watcher) {
            await this.watcher.close();
        }
        
        logger.info('Backup Watcher Service stopped');
        process.exit(0);
    }
}


process.on('SIGINT', () => {
    logger.info('Received SIGINT, shutting down...');
    process.exit(0);
});

process.on('SIGTERM', () => {
    logger.info('Received SIGTERM, shutting down...');
    process.exit(0);
});


const watcher = new BackupWatcher();
watcher.start().catch((error) => {
    logger.error(`Failed to start service: ${error.message}`);
    process.exit(1);
});

module.exports = BackupWatcher;