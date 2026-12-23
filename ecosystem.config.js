module.exports = {
  apps: [
    {
      name: 'milo-server',
      script: './index.js',
      cwd: __dirname,
      instances: 1, // Keep 1 instance for in-memory live rooms
      autorestart: true,
      max_memory_restart: '300M',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        HOST: '0.0.0.0',
        DATA_FILE: './data/users.json',
        CORS_ORIGIN: '*',
        TURN_DURATION_MS: 20000,
        RECONNECT_GRACE_MS: 30000,
        AUTH_RATE_LIMIT_MAX: 30,
      },
    },
  ],
};
