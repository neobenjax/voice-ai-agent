import fs from 'fs';
import path from 'path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEYS = /(?:access|refresh|auth|bearer|id)_?token|secret|password|authorization|api_?key|credential/i;

function redactValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEYS.test(key)) {
    return '[REDACTED]';
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(k, v);
    }
    return out;
  }
  return value;
}

export class Logger {
  private minWeight: number;
  private logFilePath: string | null;

  constructor(logDir: string | null, minLevel: LogLevel = 'info') {
    this.minWeight = LEVEL_WEIGHT[minLevel] ?? LEVEL_WEIGHT.info;
    if (logDir) {
      fs.mkdirSync(logDir, { recursive: true });
      this.logFilePath = path.join(logDir, 'app.log');
    } else {
      this.logFilePath = null;
    }
  }

  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < this.minWeight) return;

    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      severity: level.toUpperCase(),
      message,
    };

    if (meta) {
      for (const [k, v] of Object.entries(meta)) {
        entry[k] = redactValue(k, v);
      }
    }

    const line = JSON.stringify(entry);
    if (level === 'error') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }

    if (this.logFilePath) {
      try {
        fs.appendFileSync(this.logFilePath, line + '\n', 'utf8');
      } catch {
        // Ignore file write errors so logging never crashes requests
      }
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.log('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.log('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.log('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.log('error', message, meta);
  }

  child(defaultMeta: Record<string, unknown>): {
    debug: (msg: string, meta?: Record<string, unknown>) => void;
    info: (msg: string, meta?: Record<string, unknown>) => void;
    warn: (msg: string, meta?: Record<string, unknown>) => void;
    error: (msg: string, meta?: Record<string, unknown>) => void;
  } {
    return {
      debug: (msg, meta) => this.debug(msg, { ...defaultMeta, ...meta }),
      info: (msg, meta) => this.info(msg, { ...defaultMeta, ...meta }),
      warn: (msg, meta) => this.warn(msg, { ...defaultMeta, ...meta }),
      error: (msg, meta) => this.error(msg, { ...defaultMeta, ...meta }),
    };
  }
}
