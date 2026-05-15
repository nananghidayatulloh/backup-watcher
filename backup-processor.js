// /opt/backup-watcher/backup-processor.js
const fs = require('fs-extra');
const path = require('path');
const logger = require('./logger');
const SSHClient = require('./ssh-client');
const config = require('./config');

class BackupProcessor {
    constructor() {
        this.sshClient = new SSHClient();
        this.processingFiles = new Map();
        this.retryMap = new Map();
        
        // Batch processing untuk file kecil
        this.batchQueue = [];
        this.batchTimer = null;
        this.batchSize = 100;
        this.batchDelay = 2000;
        this.batchMaxSizeMB = 10;
    }
    
    /**
     * Process file dengan batch untuk file kecil
     */
    async processFile(filePath) {
        const fileName = path.basename(filePath);
        let fileSize = 0;
        
        try {
            const stats = fs.statSync(filePath);
            fileSize = stats.size;
        } catch (error) {
            logger.error(`Cannot stat file: ${filePath}`);
            return;
        }
        
        const SMALL_FILE_THRESHOLD = 1 * 1024 * 1024; // 1MB
        
        if (fileSize > SMALL_FILE_THRESHOLD) {
            await this.processFileDirect(filePath);
            return;
        }
        
        this.batchQueue.push({
            path: filePath,
            name: fileName,
            size: fileSize,
            timestamp: Date.now()
        });
        
        const totalBatchSize = this.batchQueue.reduce((sum, f) => sum + f.size, 0);
        
        if (this.batchQueue.length >= this.batchSize || totalBatchSize > this.batchMaxSizeMB * 1024 * 1024) {
            await this.flushBatch();
        } else {
            this.scheduleBatchUpload();
        }
    }
    
    async flushBatch() {
        if (this.batchTimer) {
            clearTimeout(this.batchTimer);
            this.batchTimer = null;
        }
        
        if (this.batchQueue.length === 0) return;
        
        const batch = [...this.batchQueue];
        this.batchQueue = [];
        
        await this.uploadBatch(batch);
    }
    
    scheduleBatchUpload() {
        if (this.batchTimer) {
            clearTimeout(this.batchTimer);
        }
        
        this.batchTimer = setTimeout(async () => {
            this.batchTimer = null;
            if (this.batchQueue.length === 0) return;
            
            const batch = [...this.batchQueue];
            this.batchQueue = [];
            
            await this.uploadBatch(batch);
        }, this.batchDelay);
    }
    
    async uploadBatch(files) {
        if (files.length === 0) return;
        
        const totalSizeKB = (files.reduce((a, b) => a + b.size, 0) / 1024).toFixed(1);
        logger.info(`Batch: ${files.length} files (${totalSizeKB} KB)`);
        
        const date = new Date();
        const remoteDir = `${config.router.basePath}${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}/`;
        
        const startTime = Date.now();
        
        try {
            await this.sshClient.uploadBatch(files, remoteDir);
            
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            
            for (const file of files) {
                await this.cleanupLocalFile(file.path);
            }
            
            logger.info(`Batch done: ${files.length} files in ${elapsed}s`);
            
        } catch (error) {
            logger.error(`Batch failed: ${error.message}`);
            for (const file of files) {
                await this.moveToQuarantine(file.path);
            }
        }
    }
    
    async uploadWithRetry(filePath, remotePath, attempt = 1) {
        const maxRetries = config.backup.maxRetries;
        const fileSize = fs.statSync(filePath).size;
        const isLargeFile = fileSize > 10 * 1024 * 1024;
        
        try {
            await this.sshClient.uploadFile(filePath, remotePath);
            
            if (config.backup.verifyChecksum && !isLargeFile) {
                logger.debug(`Verifying checksum for ${path.basename(filePath)}...`);
                const localChecksum = await this.sshClient.calculateLocalChecksum(filePath);
                const remoteChecksum = await this.sshClient.getFileChecksum(remotePath);
                
                if (localChecksum !== remoteChecksum) {
                    throw new Error(`Checksum mismatch`);
                }
            }
            
            return true;
            
        } catch (error) {
            logger.warn(`Upload attempt ${attempt}/${maxRetries} failed: ${error.message}`);
            
            if (attempt < maxRetries) {
                const delayMs = config.backup.retryDelay * (isLargeFile ? 2 : attempt);
                await this.delay(delayMs);
                return this.uploadWithRetry(filePath, remotePath, attempt + 1);
            }
            
            return false;
        }
    }
    
    async isFileReady(filePath, timeout = 5000) {
        const startTime = Date.now();
        let lastSize = -1;
        
        while (Date.now() - startTime < timeout) {
            try {
                const stats = fs.statSync(filePath);
                const currentSize = stats.size;
                
                if (currentSize === lastSize && currentSize > 0) {
                    return true;
                }
                
                lastSize = currentSize;
                await this.delay(500);
            } catch (error) {
                return false;
            }
        }
        
        return false;
    }
    
    getRelativePath(filePath) {
        // Normalize watchFolder path
        let watchFolder = config.watchFolder.endsWith('/') ? config.watchFolder : config.watchFolder + '/';
        let relative = filePath.replace(watchFolder, '');
        const date = new Date();
        const datePath = `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
        return path.join(datePath, relative);
    }
    
    async cleanupLocalFile(filePath) {
        try {
            if (config.backup.deleteAfterSuccess && fs.existsSync(filePath)) {
                await fs.remove(filePath);
                logger.debug(`Deleted local file: ${filePath}`);
            }
        } catch (error) {
            logger.error(`Failed to delete ${filePath}: ${error.message}`);
        }
    }
    
    async processFileDirect(filePath) {
        const fileName = path.basename(filePath);
        
        if (this.processingFiles.get(filePath)) return;
        this.processingFiles.set(filePath, true);
        
        try {
            const stats = fs.statSync(filePath);
            const fileSizeMB = (stats.size / 1024 / 1024).toFixed(2);
            const relativePath = this.getRelativePath(filePath);
            const remotePath = path.join(config.router.basePath, relativePath).replace(/\\/g, '/');
            
            logger.info(`Upload: ${fileName} (${fileSizeMB} MB)`);
            
            const startTime = Date.now();
            await this.sshClient.uploadFile(filePath, remotePath);
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            
            logger.info(`Done: ${fileName} (${elapsed}s)`);
            await this.cleanupLocalFile(filePath);
            this.retryMap.delete(filePath);
            
        } catch (error) {
            logger.error(`Failed: ${fileName} - ${error.message}`);
            await this.moveToQuarantine(filePath);
        } finally {
            this.processingFiles.delete(filePath);
        }

        await this.delay(1000);
    }
    
    async moveToQuarantine(filePath) {
        try {
            if (!fs.existsSync(config.quarantineFolder)) {
                await fs.mkdir(config.quarantineFolder, { recursive: true });
            }
            
            const fileName = path.basename(filePath);
            const quarantinePath = path.join(config.quarantineFolder, `${Date.now()}_${fileName}`);
            
            await fs.move(filePath, quarantinePath);
            logger.info(`Moved to quarantine: ${quarantinePath}`);
            
        } catch (error) {
            logger.error(`Failed to quarantine: ${error.message}`);
        }
    }
    
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}


module.exports = BackupProcessor;