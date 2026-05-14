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
    }
    

    async processFile(filePath) {
        const fileName = path.basename(filePath);
        
        if (this.processingFiles.get(filePath)) {
            logger.info(`Skipping ${fileName} - already being processed`);
            return;
        }
        
        this.processingFiles.set(filePath, true);
        
        try {
            if (!await this.isFileReady(filePath)) {
                logger.info(`File ${fileName} is still being written, waiting...`);
                return;
            }
            
            const relativePath = this.getRelativePath(filePath);
            const remotePath = path.join(config.router.basePath, relativePath).replace(/\\/g, '/');
            
            logger.info(`Processing: ${fileName} -> ${remotePath}`);
            
            const comparison = await this.sshClient.compareWithRemote(filePath, remotePath);
            
            if (comparison.action === 'skip') {
                logger.info(`Skipping ${fileName}: ${comparison.reason}`);
                await this.cleanupLocalFile(filePath);
                return;
            }
            
            if (comparison.action === 'replace') {
                logger.info(`Replacing ${fileName}: ${comparison.reason}`);
                await this.sshClient.deleteFile(remotePath);
            }
            
            // Upload file with retry
            const uploaded = await this.uploadWithRetry(filePath, remotePath);
            
            if (uploaded) {
                logger.info(`Successfully backed up: ${fileName}`);
                await this.cleanupLocalFile(filePath);
                this.retryMap.delete(filePath);
            } else {
                logger.error(`Failed to backup ${fileName} after ${config.backup.maxRetries} retries`);
                await this.moveToQuarantine(filePath);
            }
            
        } catch (error) {
            logger.error(`Error processing ${fileName}: ${error.message}`, { stack: error.stack });
            await this.moveToQuarantine(filePath);
        } finally {
            this.processingFiles.delete(filePath);
        }
    }
    

    async uploadWithRetry(filePath, remotePath, attempt = 1) {
        const maxRetries = config.backup.maxRetries;
        
        try {
            await this.sshClient.uploadFile(filePath, remotePath);
            
            // Verify upload
            if (config.backup.verifyChecksum) {
                const localChecksum = await this.sshClient.calculateLocalChecksum(filePath);
                const remoteChecksum = await this.sshClient.getFileChecksum(remotePath);
                
                if (localChecksum !== remoteChecksum) {
                    throw new Error(`Checksum mismatch: local=${localChecksum}, remote=${remoteChecksum}`);
                }
            }
            
            return true;
            
        } catch (error) {
            logger.warn(`Upload attempt ${attempt}/${maxRetries} failed for ${path.basename(filePath)}: ${error.message}`);
            
            if (attempt < maxRetries) {
                // tuggu sekitar delay sebelum retry
                await this.delay(config.backup.retryDelay * attempt);
                return this.uploadWithRetry(filePath, remotePath, attempt + 1);
            }
            
            return false;
        }
    }
    
    /**
     * cek apakah file sudah ada
     */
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
        let relative = path.relative(config.watchFolder, filePath);
        
        // tambah subfolder format tanggal 
        const date = new Date();
        const datePath = `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
        
        return path.join(datePath, relative);
    }
    
    /**
     * bersihkan local file setelah upload sukses
     */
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
    

    async moveToQuarantine(filePath) {
        try {
            if (!fs.existsSync(config.quarantineFolder)) {
                await fs.mkdir(config.quarantineFolder, { recursive: true });
            }
            
            const fileName = path.basename(filePath);
            const quarantinePath = path.join(config.quarantineFolder, `${Date.now()}_${fileName}`);
            
            await fs.move(filePath, quarantinePath);
            logger.info(`Moved failed file to quarantine: ${quarantinePath}`);
            
        } catch (error) {
            logger.error(`Failed to quarantine ${filePath}: ${error.message}`);
        }
    }
    
    /**
     * Delay helper
     */
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

module.exports = BackupProcessor;