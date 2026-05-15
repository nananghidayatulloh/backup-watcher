// /opt/backup-watcher/config.js
const path = require('path');
require('dotenv').config();

module.exports = {
    // Folder yang di-monitor ketua (tempat file dari Laravel di-copy)
    watchFolder: process.env.WATCH_FOLDER || '/tmp/backup-queue',
    
    // Folder untuk file yang gagal 
    quarantineFolder: process.env.QUARANTINE_FOLDER || '/tmp/backup-failed',
    
    // Log folder
    logFolder: process.env.LOG_FOLDER || '/var/log/backup-watcher',
    
    // Router configuration
    router: {
        ip: process.env.ROUTER_IP || '100.64.32.88',
        user: process.env.ROUTER_USER || 'root',
        basePath: process.env.ROUTER_PATH || '/mnt/usb/backup/laravel/',
        sshKey: process.env.ROUTER_SSH_KEY || path.join(process.env.HOME, '.ssh/tplink_backup'),
        port: parseInt(process.env.ROUTER_PORT) || 22,
        basePath: (process.env.ROUTER_PATH || '/mnt/usb/backup/laravel/').replace(/\/?$/, '/'),
    },
    
    // Backup settings
    backup: {
        maxRetries: parseInt(process.env.MAX_RETRIES) || 3,
        retryDelay: parseInt(process.env.RETRY_DELAY) || 5000, // milliseconds
        uploadTimeout: parseInt(process.env.UPLOAD_TIMEOUT) || 60000, // 60 seconds
        verifyChecksum: process.env.VERIFY_CHECKSUM !== 'false', // default true
        deleteAfterSuccess: process.env.DELETE_AFTER_SUCCESS !== 'false',
    },
    
    // filter
    fileFilter: {
        excludeExtensions: ['.tmp', '.part', '.lock'],
        maxFileSize: parseInt(process.env.MAX_FILE_SIZE) || 100 * 1024 * 1024, // 100MB default
    },
};