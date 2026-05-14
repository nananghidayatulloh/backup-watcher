// /opt/backup-watcher/ssh-client.js
const { Client } = require('ssh2');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const logger = require('./logger');
const config = require('./config');

class SSHClient {
    constructor() {
        this.config = {
            host: config.router.ip,
            port: config.router.port,
            username: config.router.user,
            privateKey: fs.readFileSync(config.router.sshKey),
        };
    }
    
    /**
     * Check dan ambil info file di router
     */
    async fileExists(remotePath) {
        return new Promise((resolve, reject) => {
            const conn = new Client();
            
            conn.on('ready', () => {
                const command = `test -f "${remotePath}" && echo "EXISTS" && stat -c "%s|%Y" "${remotePath}" 2>/dev/null || echo "NOT_EXISTS"`;
                
                conn.exec(command, (err, stream) => {
                    if (err) {
                        conn.end();
                        reject(err);
                        return;
                    }
                    
                    let output = '';
                    stream.on('data', (data) => {
                        output += data.toString();
                    });
                    
                    stream.on('close', () => {
                        conn.end();
                        
                        if (output.includes('EXISTS')) {
                            const parts = output.trim().split('\n');
                            const sizeTimestamp = parts[1] || '';
                            const [size, timestamp] = sizeTimestamp.split('|');
                            
                            resolve({
                                exists: true,
                                size: parseInt(size) || 0,
                                modifiedTime: parseInt(timestamp) || 0,
                            });
                        } else {
                            resolve({ exists: false });
                        }
                    });
                    
                    stream.on('error', reject);
                });
            });
            
            conn.on('error', reject);
            conn.connect(this.config);
        });
    }
    
    /**
     * Upload file ke router pakai SCP
     */
    async uploadFile(localPath, remotePath) {
        return new Promise((resolve, reject) => {
            const conn = new Client();
            
            conn.on('ready', () => {
                // remote directory ada ?
                const remoteDir = path.dirname(remotePath);
                const mkdirCmd = `mkdir -p "${remoteDir}"`;
                
                conn.exec(mkdirCmd, (err, stream) => {
                    if (err) {
                        conn.end();
                        reject(err);
                        return;
                    }
                    
                    stream.on('close', (code) => {
                        if (code !== 0) {
                            conn.end();
                            reject(new Error(`Failed to create remote directory: ${remoteDir}`));
                            return;
                        }
                        
                        // Upload file via SCP
                        conn.sftp((err, sftp) => {
                            if (err) {
                                conn.end();
                                reject(err);
                                return;
                            }
                            
                            const readStream = fs.createReadStream(localPath);
                            const writeStream = sftp.createWriteStream(remotePath);
                            
                            writeStream.on('close', () => {
                                conn.end();
                                resolve({ success: true, remotePath });
                            });
                            
                            writeStream.on('error', (err) => {
                                conn.end();
                                reject(err);
                            });
                            
                            readStream.pipe(writeStream);
                        });
                    });
                    
                    stream.on('error', reject);
                });
            });
            
            conn.on('error', reject);
            conn.connect(this.config);
        });
    }
    
    /**
     * Delete file ddari router
     */
    async deleteFile(remotePath) {
        return new Promise((resolve, reject) => {
            const conn = new Client();
            
            conn.on('ready', () => {
                const command = `rm -f "${remotePath}"`;
                
                conn.exec(command, (err, stream) => {
                    if (err) {
                        conn.end();
                        reject(err);
                        return;
                    }
                    
                    stream.on('close', (code) => {
                        conn.end();
                        resolve(code === 0);
                    });
                    
                    stream.on('error', reject);
                });
            });
            
            conn.on('error', reject);
            conn.connect(this.config);
        });
    }
    
    /**
     * Get file checksum from router (MD5)
     */
    async getFileChecksum(remotePath) {
        return new Promise((resolve, reject) => {
            const conn = new Client();
            
            conn.on('ready', () => {
                const command = `md5sum "${remotePath}" 2>/dev/null | cut -d' ' -f1`;
                
                conn.exec(command, (err, stream) => {
                    if (err) {
                        conn.end();
                        reject(err);
                        return;
                    }
                    
                    let output = '';
                    stream.on('data', (data) => {
                        output += data.toString();
                    });
                    
                    stream.on('close', () => {
                        conn.end();
                        resolve(output.trim());
                    });
                    
                    stream.on('error', reject);
                });
            });
            
            conn.on('error', reject);
            conn.connect(this.config);
        });
    }
    
    /**
     * Calculate local file checksum
     */
    calculateLocalChecksum(filePath) {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash('md5');
            const stream = fs.createReadStream(filePath);
            
            stream.on('data', data => hash.update(data));
            stream.on('end', () => resolve(hash.digest('hex')));
            stream.on('error', reject);
        });
    }
    
    /**
     * Compare and handle file version on router
     * Returns: 'upload' if file needs upload, 'skip' if up-to-date, 'replace' if newer
     */
    async compareWithRemote(localPath, remotePath) {
        const localStat = fs.statSync(localPath);
        const localSize = localStat.size;
        const localMtime = localStat.mtimeMs / 1000;
        
        const remoteInfo = await this.fileExists(remotePath);
        
        if (!remoteInfo.exists) {
            return { action: 'upload', reason: 'file does not exist on router' };
        }
        
        // Compare file size and modification time
        if (remoteInfo.size === localSize && remoteInfo.modifiedTime >= localMtime) {
            // Optional: verify checksum for critical files
            if (config.backup.verifyChecksum && localSize < 50 * 1024 * 1024) {
                const localChecksum = await this.calculateLocalChecksum(localPath);
                const remoteChecksum = await this.getFileChecksum(remotePath);
                
                if (localChecksum === remoteChecksum) {
                    return { action: 'skip', reason: 'file already exists and matches checksum' };
                } else {
                    return { action: 'replace', reason: 'checksum mismatch, replacing' };
                }
            }
            
            return { action: 'skip', reason: 'file already exists and is up-to-date' };
        }
        
        if (remoteInfo.modifiedTime > localMtime) {
            return { action: 'replace', reason: 'remote file is newer, replacing' };
        }
        
        return { action: 'upload', reason: 'local file is newer' };
    }
}

module.exports = SSHClient;