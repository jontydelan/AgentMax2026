import fs from 'node:fs';
import path from 'node:path';

export const LOGS_DIR = path.resolve(process.cwd(), 'logs');
export const LOG_CSV_PATH = path.resolve(LOGS_DIR, 'llm_api_calls.csv');
export const CSV_HEADERS = ['date', 'time', 'api_type', 'model', 'input', 'output'] as const;

const MAX_CELL_CHARS = 8000;

function ensureConfinedLogPath(): string {
  const rel = path.relative(LOGS_DIR, LOG_CSV_PATH);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved LLM log path escapes confined logs directory.');
  }
  if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  }
  if (!fs.existsSync(LOG_CSV_PATH) || fs.statSync(LOG_CSV_PATH).size === 0) {
    fs.writeFileSync(LOG_CSV_PATH, `${CSV_HEADERS.join(',')}\n`, 'utf-8');
  }
  return LOG_CSV_PATH;
}

export function sanitizeCsvCell(value: string): string {
  let text = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (text.length > MAX_CELL_CHARS) {
    text = `${text.slice(0, MAX_CELL_CHARS)}...[truncated]`;
  }
  // Neutralize spreadsheet formula injection (=, +, -, @ at start of cell)
  if (text.length > 0 && ['=', '+', '-', '@'].includes(text[0])) {
    text = `'${text}`;
  }
  if (text.includes(',') || text.includes('"') || text.includes('\n')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function serializeChatMessagesForLog(
  messages: Array<{ role: string; content: string | null; tool_calls?: unknown }>
): string {
  const compact = messages.map((m) => ({
    role: m.role,
    content: (m.content ?? '').slice(0, 1500),
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
  }));
  return JSON.stringify(compact);
}

export function logLlmApiCallNode(
  apiType: string,
  model: string,
  inputPayload: string,
  outputPayload: string
): void {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = `${now.toISOString().slice(11, 19)} UTC`;

  const row = [
    dateStr,
    timeStr,
    sanitizeCsvCell(apiType),
    sanitizeCsvCell(model),
    sanitizeCsvCell(inputPayload),
    sanitizeCsvCell(outputPayload),
  ].join(',');

  const filePath = ensureConfinedLogPath();
  fs.appendFileSync(filePath, `${row}\n`, 'utf-8');
}

export function countCsvRecords(csvText: string): number {
  let rows = 0;
  let inQuotes = false;
  let hasContentOnLine = false;
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (ch === '"') {
      if (inQuotes && csvText[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      hasContentOnLine = true;
    } else if (ch === '\n' && !inQuotes) {
      if (hasContentOnLine) {
        rows++;
        hasContentOnLine = false;
      }
    } else if (ch !== '\r') {
      hasContentOnLine = true;
    }
  }
  if (hasContentOnLine) {
    rows++;
  }
  // Subtract header row
  return Math.max(0, rows - 1);
}

export function readLlmLogCsvNode(): { filePath: string; content: string; rowCount: number } {
  const filePath = ensureConfinedLogPath();
  const content = fs.readFileSync(filePath, 'utf-8');
  return {
    filePath,
    content,
    rowCount: countCsvRecords(content),
  };
}
