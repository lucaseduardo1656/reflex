import pino from 'pino';

export const log = pino({
  level: process.env.LOG_LEVEL || 'info',
  base: undefined,
  timestamp: () => `,"time":"${new Date().toLocaleTimeString('pt-BR')}"`,
});
