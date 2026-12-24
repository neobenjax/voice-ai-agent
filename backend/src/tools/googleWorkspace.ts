import crypto from 'crypto';
import { google } from 'googleapis';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { GoogleOAuthManager } from '../auth/googleOAuth';
import { UsageTracker } from '../observability/usageTracker';
import { Logger } from '../observability/logger';
import { normalizeIsoWithTimezone } from '../utils/timeAndText';

export interface ToolExecutionContext {
  traceId: string;
  sessionId: string;
}

const TRACKER_TABS = ['Reminders', 'Todos', 'Tracking'] as const;
type TrackerTab = (typeof TRACKER_TABS)[number];

const TRACKER_HEADERS = ['ID', 'Title', 'Category', 'DueDate', 'Status', 'Value', 'UpdatedAt'];

function normalizeTrackerTab(raw: unknown): TrackerTab {
  const s = String(raw || 'Todos').trim().toLowerCase();
  if (s.startsWith('rem')) return 'Reminders';
  if (s.startsWith('track') || s.startsWith('log') || s.startsWith('habit') || s.startsWith('exp')) {
    return 'Tracking';
  }
  return 'Todos';
}

function decodeBase64Url(input: string): string {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function extractPlainTextFromGmailPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const node = payload as {
    mimeType?: string;
    body?: { data?: string };
    parts?: unknown[];
  };

  if (node.mimeType === 'text/plain' && node.body?.data) {
    return decodeBase64Url(node.body.data);
  }
  if (Array.isArray(node.parts)) {
    for (const part of node.parts) {
      const text = extractPlainTextFromGmailPayload(part);
      if (text) return text;
    }
  }
  if (node.mimeType === 'text/html' && node.body?.data) {
    return decodeBase64Url(node.body.data)
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

export class GoogleWorkspaceExecutor {
  constructor(
    private oauth: GoogleOAuthManager,
    private usageTracker: UsageTracker,
    private logger: Logger,
    private config: Pick<AppConfig, 'userTimezone' | 'driveTrackerFolderName' | 'driveTrackerSheetName'>,
    private store: Pick<AppStore, 'getMeta' | 'setMeta'>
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
        // Calendar
        case 'calendar_list_events':
          result = await this.calendarListEvents(auth, args);
          break;
        case 'calendar_create_event':
          result = await this.calendarCreateEvent(auth, args);
          break;
        case 'calendar_update_event':
          result = await this.calendarUpdateEvent(auth, args);
          break;
        case 'calendar_delete_event':
          result = await this.calendarDeleteEvent(auth, args);
          break;

        // Gmail
        case 'gmail_summarize_inbox':
          result = await this.gmailSummarizeInbox(auth, args);
          break;
        case 'gmail_search_messages':
          result = await this.gmailSearchMessages(auth, args);
          break;
        case 'gmail_get_message':
          result = await this.gmailGetMessage(auth, args);
          break;
        case 'gmail_create_draft':
          result = await this.gmailCreateDraft(auth, args);
          break;
        case 'gmail_send_email':
          result = await this.gmailSendEmail(auth, args);
          break;

        // Drive
        case 'drive_search_files':
          result = await this.driveSearchFiles(auth, args);
          break;
        case 'drive_create_folder':
          result = await this.driveCreateFolder(auth, args);
          break;
        case 'drive_create_file':
          result = await this.driveCreateFile(auth, args);
          break;
        case 'drive_update_file':
          result = await this.driveUpdateFile(auth, args);
          break;

        // Docs
        case 'docs_read_document':
          result = await this.docsReadDocument(auth, args);
          break;
        case 'docs_create_draft':
          result = await this.docsCreateDraft(auth, args);
          break;
        case 'docs_append_text':
          result = await this.docsAppendText(auth, args);
          break;

        // Sheets
        case 'sheets_create_spreadsheet':
          result = await this.sheetsCreateSpreadsheet(auth, args);
          break;
        case 'sheets_read_range':
          result = await this.sheetsReadRange(auth, args);
          break;
        case 'sheets_update_range':
          result = await this.sheetsUpdateRange(auth, args);
          break;
        case 'sheets_append_row':
          result = await this.sheetsAppendRow(auth, args);
          break;

        // Slides
        case 'slides_create_presentation':
          result = await this.slidesCreatePresentation(auth, args);
          break;
        case 'slides_read_presentation':
          result = await this.slidesReadPresentation(auth, args);
          break;
        case 'slides_add_slide':
          result = await this.slidesAddSlide(auth, args);
          break;

        // Drive-Backed Central Hub Tracker
        case 'tracker_list_items':
          result = await this.trackerListItems(auth, args);
          break;
        case 'tracker_add_item':
          result = await this.trackerAddItem(auth, args);
          break;
        case 'tracker_update_item':
          result = await this.trackerUpdateItem(auth, args);
          break;

        default:
          throw new Error(`Unknown Google Workspace tool: ${toolName}`);
      }

      this.usageTracker.recordToolCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        toolName,
        latencyMs: Date.now() - start,
        status: 'ok',
        eventType: 'google_tool',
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
        eventType: 'google_tool',
      });
      this.logger.error('Google Workspace tool failed', {
        trace_id: ctx.traceId,
        tool: toolName,
        error: message,
      });
      return { error: message };
    }
  }

  // --- Calendar ---

  private async calendarListEvents(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const calendar = google.calendar({ version: 'v3', auth });
    const res = await calendar.events.list({
      calendarId: 'primary',
      timeMin: (args.timeMin as string) || new Date().toISOString(),
      timeMax: args.timeMax as string | undefined,
      maxResults: Math.min(25, Math.max(1, Number(args.maxResults) || 10)),
      singleEvents: true,
      orderBy: 'startTime',
      q: args.query as string | undefined,
    });
    const events = (res.data.items || []).map((e) => ({
      id: e.id,
      summary: e.summary,
      start: e.start?.dateTime || e.start?.date,
      end: e.end?.dateTime || e.end?.date,
      ...(e.location ? { location: e.location } : {}),
      ...(e.attendees?.length ? { attendees: e.attendees.map((a) => a.email).filter(Boolean) } : {}),
    }));
    return { events };
  }

  private async calendarCreateEvent(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const calendar = google.calendar({ version: 'v3', auth });
    const attendees = Array.isArray(args.attendees)
      ? args.attendees.map((email) => ({ email: String(email) }))
      : undefined;

    const tz = this.config.userTimezone || 'UTC';
    const startDateTime = normalizeIsoWithTimezone(String(args.startIso), tz);
    const endDateTime = normalizeIsoWithTimezone(String(args.endIso), tz);

    const res = await calendar.events.insert({
      calendarId: 'primary',
      requestBody: {
        summary: String(args.summary),
        description: args.description ? String(args.description) : undefined,
        location: args.location ? String(args.location) : undefined,
        start: { dateTime: startDateTime, timeZone: tz },
        end: { dateTime: endDateTime, timeZone: tz },
        attendees,
      },
    });
    return {
      created: true,
      id: res.data.id,
      summary: res.data.summary,
      start: res.data.start?.dateTime || startDateTime,
      end: res.data.end?.dateTime || endDateTime,
    };
  }

  private async calendarUpdateEvent(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const calendar = google.calendar({ version: 'v3', auth });
    const tz = this.config.userTimezone || 'UTC';
    const requestBody: Record<string, unknown> = {};
    if (args.summary) requestBody.summary = String(args.summary);
    if (args.description !== undefined) requestBody.description = String(args.description);
    if (args.location !== undefined) requestBody.location = String(args.location);
    if (args.startIso) {
      requestBody.start = { dateTime: normalizeIsoWithTimezone(String(args.startIso), tz), timeZone: tz };
    }
    if (args.endIso) {
      requestBody.end = { dateTime: normalizeIsoWithTimezone(String(args.endIso), tz), timeZone: tz };
    }

    const res = await calendar.events.patch({
      calendarId: 'primary',
      eventId: String(args.eventId),
      requestBody,
    });
    return {
      updated: true,
      id: res.data.id,
      summary: res.data.summary,
      start: res.data.start?.dateTime || res.data.start?.date,
      end: res.data.end?.dateTime || res.data.end?.date,
    };
  }

  private async calendarDeleteEvent(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const calendar = google.calendar({ version: 'v3', auth });
    await calendar.events.delete({
      calendarId: 'primary',
      eventId: String(args.eventId),
    });
    return { deleted: true, eventId: String(args.eventId) };
  }

  // --- Gmail ---

  private async gmailSummarizeInbox(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const unreadOnly = args.unreadOnly !== false;
    const maxResults = Math.min(15, Math.max(1, Number(args.maxResults) || 8));
    const query = unreadOnly ? 'in:inbox is:unread' : 'in:inbox';
    const result = await this.gmailSearchMessages(auth, { query, maxResults });
    return {
      unreadOnly,
      count: result.messages.length,
      messages: result.messages,
    };
  }

  private async gmailSearchMessages(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const gmail = google.gmail({ version: 'v1', auth });
    const list = await gmail.users.messages.list({
      userId: 'me',
      q: String(args.query),
      maxResults: Math.min(15, Math.max(1, Number(args.maxResults) || 5)),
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
        snippet: (msg.data.snippet || '').slice(0, 140),
      });
    }
    return { messages };
  }

  private async gmailGetMessage(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const gmail = google.gmail({ version: 'v1', auth });
    const msg = await gmail.users.messages.get({
      userId: 'me',
      id: String(args.messageId),
      format: 'full',
    });
    const headers = msg.data.payload?.headers || [];
    const getHeader = (name: string) =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';
    const body = extractPlainTextFromGmailPayload(msg.data.payload) || msg.data.snippet || '';
    return {
      id: msg.data.id,
      from: getHeader('From'),
      to: getHeader('To'),
      subject: getHeader('Subject'),
      date: getHeader('Date'),
      body: body.slice(0, 4000),
    };
  }

  private encodeMimeEmail(to: string, subject: string, body: string): string {
    const safeTo = String(to || '').replace(/[\r\n]+/g, ' ').trim();
    const safeSubject = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
    const raw = [
      `To: ${safeTo}`,
      `Subject: ${safeSubject}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      body,
    ].join('\r\n');
    return Buffer.from(raw, 'utf8').toString('base64url');
  }

  private async gmailCreateDraft(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const gmail = google.gmail({ version: 'v1', auth });
    const raw = this.encodeMimeEmail(String(args.to), String(args.subject), String(args.body));
    const res = await gmail.users.drafts.create({
      userId: 'me',
      requestBody: { message: { raw } },
    });
    return { created: true, draftId: res.data.id };
  }

  private async gmailSendEmail(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const gmail = google.gmail({ version: 'v1', auth });
    const raw = this.encodeMimeEmail(String(args.to), String(args.subject), String(args.body));
    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw },
    });
    return { sent: true, messageId: res.data.id };
  }

  // --- Drive ---

  private async driveSearchFiles(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const drive = google.drive({ version: 'v3', auth });
    const clauses: string[] = ['trashed = false'];
    if (args.nameContains) {
      const safe = String(args.nameContains).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      clauses.push(`name contains '${safe}'`);
    }
    if (args.mimeType) {
      const safeMime = String(args.mimeType).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      clauses.push(`mimeType = '${safeMime}'`);
    }
    const res = await drive.files.list({
      q: clauses.join(' and '),
      pageSize: Math.min(20, Math.max(1, Number(args.maxResults) || 10)),
      fields: 'files(id, name, mimeType, modifiedTime)',
      orderBy: 'modifiedTime desc',
    });
    return { files: res.data.files || [] };
  }

  private async driveCreateFolder(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const drive = google.drive({ version: 'v3', auth });
    const res = await drive.files.create({
      requestBody: {
        name: String(args.name),
        mimeType: 'application/vnd.google-apps.folder',
        parents: args.parentFolderId ? [String(args.parentFolderId)] : undefined,
      },
      fields: 'id, name',
    });
    return { created: true, folderId: res.data.id, name: res.data.name };
  }

  private async driveCreateFile(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const drive = google.drive({ version: 'v3', auth });
    const mimeType = String(args.mimeType || 'text/plain');
    const res = await drive.files.create({
      requestBody: {
        name: String(args.name),
        mimeType,
        parents: args.parentFolderId ? [String(args.parentFolderId)] : undefined,
      },
      media: {
        mimeType,
        body: String(args.content ?? ''),
      },
      fields: 'id, name, mimeType',
    });
    return { created: true, fileId: res.data.id, name: res.data.name };
  }

  private async driveUpdateFile(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const drive = google.drive({ version: 'v3', auth });
    const fileId = String(args.fileId);
    const requestBody: Record<string, unknown> = {};
    if (args.newName) requestBody.name = String(args.newName);

    const res = await drive.files.update({
      fileId,
      addParents: args.addParentFolderId ? String(args.addParentFolderId) : undefined,
      requestBody: Object.keys(requestBody).length > 0 ? requestBody : undefined,
      media:
        args.content !== undefined
          ? { mimeType: 'text/plain', body: String(args.content) }
          : undefined,
      fields: 'id, name, modifiedTime',
    });
    return { updated: true, fileId: res.data.id, name: res.data.name };
  }

  // --- Docs ---

  private async docsReadDocument(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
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
      content: parts.join('').slice(0, 6000),
    };
  }

  private async docsCreateDraft(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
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

  private async docsAppendText(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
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

  // --- Sheets ---

  private async sheetsCreateSpreadsheet(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const sheets = google.sheets({ version: 'v4', auth });
    const sheetNames =
      Array.isArray(args.sheetNames) && args.sheetNames.length > 0
        ? args.sheetNames.map(String)
        : ['Sheet1'];

    const created = await sheets.spreadsheets.create({
      requestBody: {
        properties: { title: String(args.title) },
        sheets: sheetNames.map((name) => ({ properties: { title: name } })),
      },
    });
    const spreadsheetId = created.data.spreadsheetId!;

    if (Array.isArray(args.headers) && args.headers.length > 0) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `'${sheetNames[0]}'!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [args.headers.map(String)] },
      });
    }

    return {
      created: true,
      spreadsheetId,
      title: String(args.title),
      sheets: sheetNames,
    };
  }

  private async sheetsReadRange(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const sheets = google.sheets({ version: 'v4', auth });
    const maxRows = Math.min(100, Math.max(1, Number(args.maxRows) || 25));
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: String(args.spreadsheetId),
      range: String(args.range),
    });
    const allRows = res.data.values || [];
    const truncated = allRows.length > maxRows;
    return {
      range: res.data.range,
      values: truncated ? allRows.slice(0, maxRows) : allRows,
      ...(truncated ? { truncated: true, totalRows: allRows.length } : {}),
    };
  }

  private async sheetsUpdateRange(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const sheets = google.sheets({ version: 'v4', auth });
    const row = Array.isArray(args.values) ? args.values.map(String) : [String(args.values)];
    const res = await sheets.spreadsheets.values.update({
      spreadsheetId: String(args.spreadsheetId),
      range: String(args.range),
      valueInputOption: 'RAW',
      requestBody: { values: [row] },
    });
    return {
      updated: true,
      updatedRange: res.data.updatedRange,
      values: row,
    };
  }

  private async sheetsAppendRow(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const sheets = google.sheets({ version: 'v4', auth });
    const row = Array.isArray(args.values) ? args.values.map(String) : [String(args.values)];
    const res = await sheets.spreadsheets.values.append({
      spreadsheetId: String(args.spreadsheetId),
      range: String(args.range),
      valueInputOption: 'RAW',
      requestBody: { values: [row] },
    });
    return {
      appended: true,
      updatedRange: res.data.updates?.updatedRange,
      values: row,
    };
  }

  // --- Slides ---

  private async slidesCreatePresentation(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const slidesApi = google.slides({ version: 'v1', auth });
    const created = await slidesApi.presentations.create({
      requestBody: { title: String(args.title) },
    });
    const presentationId = created.data.presentationId!;

    const initialSlides = Array.isArray(args.slides)
      ? (args.slides as Array<{ title?: string; body?: string }>)
      : [];

    for (const s of initialSlides.slice(0, 10)) {
      await this.slidesAddSlide(auth, {
        presentationId,
        title: s.title || '',
        body: s.body || '',
      });
    }

    return {
      created: true,
      presentationId,
      title: String(args.title),
      slidesAdded: Math.min(10, initialSlides.length),
    };
  }

  private async slidesReadPresentation(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const slidesApi = google.slides({ version: 'v1', auth });
    const res = await slidesApi.presentations.get({
      presentationId: String(args.presentationId),
    });

    const summaries = (res.data.slides || []).slice(0, 20).map((slide, idx) => {
      const texts: string[] = [];
      for (const el of slide.pageElements || []) {
        for (const te of el.shape?.text?.textElements || []) {
          const content = te.textRun?.content?.trim();
          if (content) texts.push(content);
        }
      }
      return {
        slideNumber: idx + 1,
        text: texts.join(' — ').slice(0, 300),
      };
    });

    return {
      title: res.data.title,
      slideCount: (res.data.slides || []).length,
      slides: summaries,
    };
  }

  private async slidesAddSlide(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const slidesApi = google.slides({ version: 'v1', auth });
    const presentationId = String(args.presentationId);
    const slideId = `slide_${crypto.randomBytes(6).toString('hex')}`;
    const titleId = `title_${crypto.randomBytes(6).toString('hex')}`;
    const bodyId = `body_${crypto.randomBytes(6).toString('hex')}`;

    const requests: Array<Record<string, unknown>> = [
      {
        createSlide: {
          objectId: slideId,
          slideLayoutReference: { predefinedLayout: 'TITLE_AND_BODY' },
          placeholderIdMappings: [
            { layoutPlaceholder: { type: 'TITLE', index: 0 }, objectId: titleId },
            { layoutPlaceholder: { type: 'BODY', index: 0 }, objectId: bodyId },
          ],
        },
      },
    ];

    if (args.title) {
      requests.push({
        insertText: { objectId: titleId, text: String(args.title) },
      });
    }
    if (args.body) {
      requests.push({
        insertText: { objectId: bodyId, text: String(args.body) },
      });
    }

    await slidesApi.presentations.batchUpdate({
      presentationId,
      requestBody: { requests },
    });

    return { added: true, presentationId, slideId, title: String(args.title || '') };
  }

  // --- Drive-Backed Central Hub Tracker (Low-Token Filtered Reads) ---

  private async ensureTrackerSpreadsheetId(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>
  ): Promise<string> {
    const cachedId = this.store.getMeta('drive_tracker_sheet_id');
    if (cachedId) {
      return cachedId;
    }

    const drive = google.drive({ version: 'v3', auth });
    const sheets = google.sheets({ version: 'v4', auth });

    // 1. Ensure folder exists
    let folderId = this.store.getMeta('drive_tracker_folder_id');
    if (!folderId) {
      const safeFolder = this.config.driveTrackerFolderName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const folderSearch = await drive.files.list({
        q: `name = '${safeFolder}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        pageSize: 1,
        fields: 'files(id)',
      });
      folderId = folderSearch.data.files?.[0]?.id || null;
      if (!folderId) {
        const createdFolder = await drive.files.create({
          requestBody: {
            name: this.config.driveTrackerFolderName,
            mimeType: 'application/vnd.google-apps.folder',
          },
          fields: 'id',
        });
        folderId = createdFolder.data.id!;
      }
      this.store.setMeta('drive_tracker_folder_id', folderId);
    }

    // 2. Search for existing tracker sheet in that folder
    const safeSheet = this.config.driveTrackerSheetName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const sheetSearch = await drive.files.list({
      q: `name = '${safeSheet}' and mimeType = 'application/vnd.google-apps.spreadsheet' and '${folderId}' in parents and trashed = false`,
      pageSize: 1,
      fields: 'files(id)',
    });
    let sheetId = sheetSearch.data.files?.[0]?.id || null;

    if (!sheetId) {
      const created = await sheets.spreadsheets.create({
        requestBody: {
          properties: { title: this.config.driveTrackerSheetName },
          sheets: TRACKER_TABS.map((tab) => ({ properties: { title: tab } })),
        },
      });
      sheetId = created.data.spreadsheetId!;

      // Move into AI Assistant folder
      await drive.files.update({
        fileId: sheetId,
        addParents: folderId,
        fields: 'id',
      });

      // Initialize headers for all 3 tabs in one batchUpdate
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: {
          valueInputOption: 'RAW',
          data: TRACKER_TABS.map((tab) => ({
            range: `${tab}!A1:G1`,
            values: [TRACKER_HEADERS],
          })),
        },
      });
    }

    this.store.setMeta('drive_tracker_sheet_id', sheetId);
    return sheetId;
  }

  private async trackerListItems(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const tab = normalizeTrackerTab(args.tab);
    const defaultStatus = tab === 'Tracking' ? 'all' : 'open';
    const statusFilter = String(args.status || defaultStatus).trim().toLowerCase();
    const categoryFilter = String(args.category || '').trim().toLowerCase();
    const queryFilter = String(args.query || '').trim().toLowerCase();
    const limit = Math.min(30, Math.max(1, Number(args.limit) || 15));

    const spreadsheetId = await this.ensureTrackerSpreadsheetId(auth);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${tab}!A2:G`,
    });

    const rows = res.data.values || [];
    const items: Array<Record<string, string>> = [];

    for (const row of rows) {
      const [id = '', title = '', category = '', due = '', status = 'open', value = ''] = row.map((v) =>
        String(v ?? '').trim()
      );
      if (!title) continue;

      if (statusFilter !== 'all' && status.toLowerCase() !== statusFilter) continue;
      if (categoryFilter && !category.toLowerCase().includes(categoryFilter)) continue;
      if (
        queryFilter &&
        !title.toLowerCase().includes(queryFilter) &&
        !category.toLowerCase().includes(queryFilter) &&
        !value.toLowerCase().includes(queryFilter)
      ) {
        continue;
      }

      // Omit empty fields to minimize LLM context tokens
      const compact: Record<string, string> = { id, title, status };
      if (category) compact.category = category;
      if (due) compact.due = due;
      if (value) compact.value = value;
      items.push(compact);
    }

    const totalMatched = items.length;
    const sliced = items.slice(-limit); // Return most recent matches
    return {
      tab,
      count: sliced.length,
      ...(totalMatched > limit ? { totalMatched, truncated: true } : {}),
      items: sliced,
    };
  }

  private async trackerAddItem(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const tab = normalizeTrackerTab(args.tab);
    const spreadsheetId = await this.ensureTrackerSpreadsheetId(auth);
    const sheets = google.sheets({ version: 'v4', auth });

    const prefix = tab === 'Reminders' ? 'R' : tab === 'Tracking' ? 'K' : 'T';
    const itemId = `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const status = tab === 'Tracking' ? 'logged' : 'open';

    const row = [
      itemId,
      String(args.title || '').trim(),
      String(args.category || '').trim(),
      String(args.dueDate || '').trim(),
      status,
      String(args.value || '').trim(),
      now,
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${tab}!A:G`,
      valueInputOption: 'RAW',
      requestBody: { values: [row] },
    });

    return {
      added: true,
      tab,
      id: itemId,
      title: row[1],
      status,
    };
  }

  private async trackerUpdateItem(
    auth: Awaited<ReturnType<GoogleOAuthManager['getAuthorizedClient']>>,
    args: Record<string, unknown>
  ) {
    const tab = normalizeTrackerTab(args.tab);
    const needle = String(args.itemId || '').trim().toLowerCase();
    if (!needle) {
      throw new Error('itemId or title is required to update a tracker item.');
    }

    const spreadsheetId = await this.ensureTrackerSpreadsheetId(auth);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${tab}!A2:G`,
    });

    const rows = res.data.values || [];
    let matchIndex = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      const id = String(rows[i][0] ?? '').trim().toLowerCase();
      const title = String(rows[i][1] ?? '').trim().toLowerCase();
      if (id === needle || title === needle || title.includes(needle)) {
        matchIndex = i;
        break;
      }
    }

    if (matchIndex === -1) {
      return { updated: false, error: `No matching item "${args.itemId}" found in ${tab}.` };
    }

    const rowNum = matchIndex + 2;
    const existing = rows[matchIndex];
    const updatedRow = [
      String(existing[0] ?? ''),
      String(existing[1] ?? ''),
      String(existing[2] ?? ''),
      args.dueDate !== undefined ? String(args.dueDate) : String(existing[3] ?? ''),
      args.status !== undefined ? String(args.status) : String(existing[4] ?? 'open'),
      args.value !== undefined ? String(args.value) : String(existing[5] ?? ''),
      new Date().toISOString(),
    ];

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${tab}!A${rowNum}:G${rowNum}`,
      valueInputOption: 'RAW',
      requestBody: { values: [updatedRow] },
    });

    return {
      updated: true,
      tab,
      id: updatedRow[0],
      title: updatedRow[1],
      status: updatedRow[4],
    };
  }
}
