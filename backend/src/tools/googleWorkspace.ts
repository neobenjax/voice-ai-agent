import { google } from 'googleapis';
import { GoogleOAuthManager } from '../auth/googleOAuth';
import { UsageTracker } from '../observability/usageTracker';
import { Logger } from '../observability/logger';

export interface ToolExecutionContext {
  traceId: string;
  sessionId: string;
}

export class GoogleWorkspaceExecutor {
  constructor(
    private oauth: GoogleOAuthManager,
    private usageTracker: UsageTracker,
    private logger: Logger
  ) {}

  async execute(
    toolName: string,
    args: Record<string, unknown>,
    ctx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    const start = Date.now();
    try {
      const auth = await this.oauth.getAuthorizedClient();
      let result: Record<string, unknown>;

      switch (toolName) {
        case 'calendar_list_events':
          result = await this.calendarListEvents(auth, args);
          break;
        case 'calendar_create_event':
          result = await this.calendarCreateEvent(auth, args);
          break;
        case 'calendar_delete_event':
          result = await this.calendarDeleteEvent(auth, args);
          break;
        case 'drive_search_files':
          result = await this.driveSearchFiles(auth, args);
          break;
        case 'docs_read_document':
          result = await this.docsReadDocument(auth, args);
          break;
        case 'docs_create_draft':
          result = await this.docsCreateDraft(auth, args);
          break;
        case 'docs_append_text':
          result = await this.docsAppendText(auth, args);
          break;
        case 'sheets_read_range':
          result = await this.sheetsReadRange(auth, args);
          break;
        case 'sheets_append_row':
          result = await this.sheetsAppendRow(auth, args);
          break;
        case 'gmail_search_messages':
          result = await this.gmailSearchMessages(auth, args);
          break;
        case 'gmail_create_draft':
          result = await this.gmailCreateDraft(auth, args);
          break;
        case 'gmail_send_email':
          result = await this.gmailSendEmail(auth, args);
          break;
        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }

      this.usageTracker.recordToolCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        toolName,
        latencyMs: Date.now() - start,
        status: 'ok',
      });
      this.logger.info('Google Workspace tool executed', {
        trace_id: ctx.traceId,
        tool: toolName,
        latency_ms: Date.now() - start,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.usageTracker.recordToolCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        toolName,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: message,
      });
      this.logger.error('Google Workspace tool failed', {
        trace_id: ctx.traceId,
        tool: toolName,
        error: message,
      });
      return { error: message };
    }
  }

  private async calendarListEvents(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const calendar = google.calendar({ version: 'v3', auth });
    const res = await calendar.events.list({
      calendarId: 'primary',
      timeMin: (args.timeMin as string) || new Date().toISOString(),
      timeMax: args.timeMax as string | undefined,
      maxResults: Number(args.maxResults) || 10,
      singleEvents: true,
      orderBy: 'startTime',
      q: args.query as string | undefined,
    });
    const events = (res.data.items || []).map((e) => ({
      id: e.id,
      summary: e.summary,
      start: e.start?.dateTime || e.start?.date,
      end: e.end?.dateTime || e.end?.date,
      location: e.location,
      attendees: (e.attendees || []).map((a) => a.email),
    }));
    return { events };
  }

  private normalizeLocalIso(rawIso: string): string {
    const trimmed = String(rawIso || '').trim();
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMin);
    const localOffset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
    // If model mistakenly appended Z (UTC) or omitted offset, apply local offset
    if (trimmed.endsWith('Z')) {
      return `${trimmed.slice(0, -1)}${localOffset}`;
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
      return `${trimmed}${localOffset}`;
    }
    return trimmed;
  }

  private async calendarCreateEvent(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const calendar = google.calendar({ version: 'v3', auth });
    const attendees = Array.isArray(args.attendees)
      ? args.attendees.map((email) => ({ email: String(email) }))
      : undefined;

    const startDateTime = this.normalizeLocalIso(String(args.startIso));
    const endDateTime = this.normalizeLocalIso(String(args.endIso));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

    const res = await calendar.events.insert({
      calendarId: 'primary',
      requestBody: {
        summary: String(args.summary),
        description: args.description ? String(args.description) : undefined,
        location: args.location ? String(args.location) : undefined,
        start: { dateTime: startDateTime, timeZone },
        end: { dateTime: endDateTime, timeZone },
        attendees,
      },
    });
    return {
      created: true,
      id: res.data.id,
      summary: res.data.summary,
      htmlLink: res.data.htmlLink,
    };
  }

  private async calendarDeleteEvent(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const calendar = google.calendar({ version: 'v3', auth });
    await calendar.events.delete({
      calendarId: 'primary',
      eventId: String(args.eventId),
    });
    return { deleted: true, eventId: String(args.eventId) };
  }

  private async driveSearchFiles(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const drive = google.drive({ version: 'v3', auth });
    const clauses: string[] = ['trashed = false'];
    if (args.nameContains) {
      const safe = String(args.nameContains).replace(/'/g, "\\'");
      clauses.push(`name contains '${safe}'`);
    }
    if (args.mimeType) {
      const safeMime = String(args.mimeType).replace(/'/g, "\\'");
      clauses.push(`mimeType = '${safeMime}'`);
    }
    const res = await drive.files.list({
      q: clauses.join(' and '),
      pageSize: Number(args.maxResults) || 10,
      fields: 'files(id, name, mimeType, modifiedTime, webViewLink)',
      orderBy: 'modifiedTime desc',
    });
    return { files: res.data.files || [] };
  }

  private async docsReadDocument(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const docs = google.docs({ version: 'v1', auth });
    const res = await docs.documents.get({ documentId: String(args.documentId) });
    const parts: string[] = [];
    for (const elem of res.data.body?.content || []) {
      for (const pe of elem.paragraph?.elements || []) {
        if (pe.textRun?.content) parts.push(pe.textRun.content);
      }
    }
    return {
      title: res.data.title,
      content: parts.join('').slice(0, 8000),
    };
  }

  private async docsCreateDraft(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const docs = google.docs({ version: 'v1', auth });
    const created = await docs.documents.create({
      requestBody: { title: String(args.title) },
    });
    const documentId = created.data.documentId!;
    if (args.content) {
      await docs.documents.batchUpdate({
        documentId,
        requestBody: {
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: String(args.content),
              },
            },
          ],
        },
      });
    }
    return { created: true, documentId, title: String(args.title) };
  }

  private async docsAppendText(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const docs = google.docs({ version: 'v1', auth });
    const documentId = String(args.documentId);
    const current = await docs.documents.get({ documentId });
    const content = current.data.body?.content || [];
    const endIndex = content.length ? (content[content.length - 1].endIndex || 1) - 1 : 1;

    await docs.documents.batchUpdate({
      documentId,
      requestBody: {
        requests: [
          {
            insertText: {
              location: { index: Math.max(1, endIndex) },
              text: `\n${String(args.text)}`,
            },
          },
        ],
      },
    });
    return { appended: true, documentId };
  }

  private async sheetsReadRange(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: String(args.spreadsheetId),
      range: String(args.range),
    });
    return { range: res.data.range, values: res.data.values || [] };
  }

  private async sheetsAppendRow(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const sheets = google.sheets({ version: 'v4', auth });
    const row = Array.isArray(args.values) ? args.values.map(String) : [String(args.values)];
    const res = await sheets.spreadsheets.values.append({
      spreadsheetId: String(args.spreadsheetId),
      range: String(args.range),
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [row] },
    });
    return {
      appended: true,
      updatedRange: res.data.updates?.updatedRange,
      values: row,
    };
  }

  private async gmailSearchMessages(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const gmail = google.gmail({ version: 'v1', auth });
    const list = await gmail.users.messages.list({
      userId: 'me',
      q: String(args.query),
      maxResults: Number(args.maxResults) || 5,
    });
    const messages = [];
    for (const item of list.data.messages || []) {
      if (!item.id) continue;
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id: item.id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      });
      const headers = msg.data.payload?.headers || [];
      const getHeader = (name: string) =>
        headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';
      messages.push({
        id: item.id,
        from: getHeader('From'),
        subject: getHeader('Subject'),
        date: getHeader('Date'),
        snippet: msg.data.snippet,
      });
    }
    return { messages };
  }

  private encodeMimeEmail(to: string, subject: string, body: string): string {
    const raw = [`To: ${to}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset="UTF-8"', '', body].join('\r\n');
    return Buffer.from(raw, 'utf8').toString('base64url');
  }

  private async gmailCreateDraft(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const gmail = google.gmail({ version: 'v1', auth });
    const raw = this.encodeMimeEmail(String(args.to), String(args.subject), String(args.body));
    const res = await gmail.users.drafts.create({
      userId: 'me',
      requestBody: { message: { raw } },
    });
    return { created: true, draftId: res.data.id };
  }

  private async gmailSendEmail(auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>, args: Record<string, unknown>) {
    const gmail = google.gmail({ version: 'v1', auth });
    const raw = this.encodeMimeEmail(String(args.to), String(args.subject), String(args.body));
    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw },
    });
    return { sent: true, messageId: res.data.id };
  }
}
