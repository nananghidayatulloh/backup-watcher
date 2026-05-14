module.exports = {
  apps: [{
    name: 'backup-watcher',
    script: 'index.js',
    cwd: '/opt/backup-watcher',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '200M',
    env: {
      NODE_ENV: 'production',
    },
    error_file: '/var/log/backup-watcher/pm2-error.log',
    out_file: '/var/log/backup-watcher/pm2-out.log',
    log_file: '/var/log/backup-watcher/pm2-combined.log',
    time: true
  }]
};