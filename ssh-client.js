// /opt/backup-watcher/ssh-client.js
const { exec } = require('child_process');
const util = require('util');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const logger = require('./logger');
const config = require('./config');

const execPromise = util.promisify(exec);

class SSHClient {
    constructor() {
        this.sshKey = config.router.sshKey;
        this.remoteHost = `${config.router.user}@${config.router.ip}`;
        this.rsyncPath = this.detectRsyncPath();
    }
    
    /**
     * Deteksi path rsync 
     */
    detectRsyncPath() {
        // Rsync biasanya di /usr/bin/rsync
        return '/usr/bin/rsync';
    }
    
    /**
     * Upload file dengan rsync 
     */
    async uploadFile(localPath, remotePath) {
        const stats = fs.statSync(localPath);
        const isLargeFile = stats.size > 10 * 1024 * 1024; // >10MB
        const fileName = path.basename(localPath);
        
        // remote directory
        const remoteDir = path.dirname(remotePath);
        await this.ensureRemoteDir(remoteDir);
        
        const rsyncOptions = [
            '--archive',                   // -a: preserve permissions, timestamps
            '--verbose',                   // -v: biar keliatan prosesnya
            '--partial',                   // resume jika terputus
            '--inplace',                   // update file di tempat (hemat disk I/O)
            '--size-only',                 // bandingkan ukuran saja 
            '--no-whole-file',             // gunakan delta transfer
            '--compress-level=1',          // kompresi minimal 
            `--timeout=120`,               // timeout 2 menit
            `--rsh="ssh -i ${this.sshKey} -o StrictHostKeyChecking=no -o Compression=no -o Cipher=aes128-ctr"`
        ];
        
        // File besar: matikan kompresi 
        if (isLargeFile) {
            rsyncOptions.push('--no-compress');
        }
        
        const command = `${this.rsyncPath} ${rsyncOptions.join(' ')} "${localPath}" "${this.remoteHost}:${remotePath}"`;
        
        const startTime = Date.now();
        
        try {
            const { stdout, stderr } = await execPromise(command, {
                timeout: config.backup.uploadTimeout * (isLargeFile ? 10 : 5),
                maxBuffer: 100 * 1024 * 1024 // 100MB buffer
            });
            
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
            const speed = (stats.size / 1024 / 1024 / elapsed).toFixed(2);
            
            logger.debug(`Rsync: ${fileName} (${sizeMB}MB) in ${elapsed}s ≈ ${speed} MB/s`);
            
            return { success: true, remotePath, elapsed, size: stats.size };
            
        } catch (error) {
            logger.error(`Rsync failed for ${fileName}: ${error.message}`);
            throw error;
        }
    }
    
    /**
     * remote directory
     */
    async ensureRemoteDir(remoteDir) {
        try {
            const command = `ssh -i ${this.sshKey} -o StrictHostKeyChecking=no ${this.remoteHost} "mkdir -p '${remoteDir}'"`;
            await execPromise(command, { timeout: 10000 });
        } catch (error) {
            // Abaikan error jika directory sudah ada
        }
    }
    

    async uploadBatch(localFiles, remoteDir) {
    if (!localFiles || localFiles.length === 0) {
        return { success: true, files: 0 };
    }
    
    const totalSize = localFiles.reduce((sum, f) => sum + (f.size || 0), 0);
    const totalSizeKB = (totalSize / 1024).toFixed(1);
    
    logger.info(`Batch upload: ${localFiles.length} files (${totalSizeKB} KB)`);
    
    await this.ensureRemoteDir(remoteDir);
    
    // Buat temporary folder
    const tempDir = `/tmp/batch-${Date.now()}`;
    fs.mkdirSync(tempDir, { recursive: true });
    
    try {
        // Copy files ke temp folder (gunakan copy, bukan hard link)
        const fileNames = [];
        for (const file of localFiles) {
            const destName = path.basename(file.path);
            fileNames.push(destName);
            fs.copyFileSync(file.path, path.join(tempDir, destName));
        }
        
        // Buat file list
        const fileListPath = `/tmp/rsync-files-${Date.now()}.txt`;
        fs.writeFileSync(fileListPath, fileNames.join('\n'));
        
        const rsyncOptions = [
            '-av',
            '--partial',
            '--size-only',
            `--files-from=${fileListPath}`,
            `--rsh="ssh -i ${this.sshKey} -o StrictHostKeyChecking=no -o Compression=no"`
        ];
        
        const command = `rsync ${rsyncOptions.join(' ')} "${tempDir}/" "${this.remoteHost}:${remoteDir}/"`;
        
        await execPromise(command, {
            timeout: config.backup.uploadTimeout * 2,
            maxBuffer: 50 * 1024 * 1024
        });
        
        // Cleanup
        fs.unlinkSync(fileListPath);
        
        logger.info(`Batch upload completed: ${localFiles.length} files`);
        return { success: true, files: localFiles.length };
        
    } catch (error) {
        logger.error(`Batch upload failed: ${error.message}`);
        throw error;
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}
    /**
     * Upload folder dengan rsync
     */
    async uploadFolder(localFolder, remoteFolder) {
        const source = localFolder.endsWith('/') ? localFolder : `${localFolder}/`;
        const dest = `${this.remoteHost}:${remoteFolder}/`;
        
        const rsyncOptions = [
            '--archive',
            '--verbose',
            '--partial',
            '--inplace',
            '--size-only',
            '--no-whole-file',
            '--delete',                    // mirror: hapus file di remote yang tidak ada di lokal
            '--no-compress',
            `--rsh="ssh -i ${this.sshKey} -o StrictHostKeyChecking=no -o Compression=no"`
        ];
        
        const command = `rsync ${rsyncOptions.join(' ')} "${source}" "${dest}"`;
        
        try {
            const { stdout, stderr } = await execPromise(command, {
                timeout: config.backup.uploadTimeout * 10,
                maxBuffer: 100 * 1024 * 1024
            });
            return { success: true };
        } catch (error) {
            logger.error(`Folder upload failed: ${error.message}`);
            throw error;
        }
    }
    
    /**
     * Cek file di remote (skip untuk file besar)
     */
    async fileExists(remotePath) {
        try {
            const command = `ssh -i ${this.sshKey} -o StrictHostKeyChecking=no ${this.remoteHost} "test -f '${remotePath}' && echo 'EXISTS' || echo 'NOT_EXISTS'"`;
            const { stdout } = await execPromise(command, { timeout: 5000 });
            return { exists: stdout.trim() === 'EXISTS' };
        } catch (error) {
            return { exists: false };
        }
    }
    
    /**
     * Delete file di remote
     */
    async deleteFile(remotePath) {
        try {
            const command = `ssh -i ${this.sshKey} ${this.remoteHost} "rm -f '${remotePath}'"`;
            await execPromise(command, { timeout: 5000 });
            return true;
        } catch (error) {
            return false;
        }
    }
    
    /**
     * Get checksum (hanya untuk file kecil < 10MB)
     */
    async getFileChecksum(remotePath) {
        try {
            const command = `ssh -i ${this.sshKey} ${this.remoteHost} "md5sum '${remotePath}' 2>/dev/null | cut -d' ' -f1"`;
            const { stdout } = await execPromise(command, { timeout: 10000 });
            return stdout.trim();
        } catch (error) {
            return null;
        }
    }
    
    calculateLocalChecksum(filePath) {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash('md5');
            const stream = fs.createReadStream(filePath);
            stream.on('data', data => hash.update(data));
            stream.on('end', () => resolve(hash.digest('hex')));
            stream.on('error', reject);
        });
    }
    
    async compareWithRemote(localPath, remotePath) {
        const localStat = fs.statSync(localPath);
        const localSize = localStat.size;
        
        // Untuk file besar, skip verifikasi, langsung upload
        if (localSize > 10 * 1024 * 1024) {
            return { action: 'upload', reason: 'large file, skip verification' };
        }
        
        const remoteInfo = await this.fileExists(remotePath);
        
        if (!remoteInfo.exists) {
            return { action: 'upload', reason: 'file does not exist on router' };
        }
        
        // Bandingkan ukuran saja 
        return { action: 'upload', reason: 'will overwrite (rsync handles diff)' };
    }
}

module.exports = SSHClient;