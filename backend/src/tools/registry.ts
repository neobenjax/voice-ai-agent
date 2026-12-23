import { Type, type FunctionDeclaration } from '@google/genai';

export type ToolRiskLevel = 'read' | 'write_low_risk' | 'write_high_risk';

export interface ToolSpec {
  name: string;
  riskLevel: ToolRiskLevel;
  /** Whether the user is allowed to click "Always Approve" for this tool */
  allowAlwaysApprove: boolean;
  declaration: FunctionDeclaration;
  summarize: (args: Record<string, unknown>) => string;
}

export const TOOL_SPECS: ToolSpec[] = [
  // --- Google Calendar ---
  {
    name: 'calendar_list_events',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    declaration: {
      name: 'calendar_list_events',
      description: 'List upcoming events from the user primary Google Calendar within a time range.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          timeMin: { type: Type.STRING, description: 'ISO 8601 start datetime (defaults to now).' },
          timeMax: { type: Type.STRING, description: 'ISO 8601 end datetime (optional).' },
          maxResults: { type: Type.NUMBER, description: 'Max number of events to return (default 10).' },
          query: { type: Type.STRING, description: 'Optional free-text search query.' },
        },
      },
    },
    summarize: (a) => `Read Calendar events${a.query ? ` matching "${a.query}"` : ''}`,
  },
  {
    name: 'calendar_create_event',
    riskLevel: 'write_high_risk',
    allowAlwaysApprove: true,
    declaration: {
      name: 'calendar_create_event',
      description: 'Schedule a new event or meeting on the user primary Google Calendar.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: 'Event title.' },
          startIso: { type: Type.STRING, description: 'Start datetime in ISO 8601 format with timezone offset.' },
          endIso: { type: Type.STRING, description: 'End datetime in ISO 8601 format with timezone offset.' },
          description: { type: Type.STRING, description: 'Optional agenda or notes.' },
          attendees: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Optional list of attendee email addresses.',
          },
          location: { type: Type.STRING, description: 'Optional location or meeting link.' },
        },
        required: ['summary', 'startIso', 'endIso'],
      },
    },
    summarize: (a) => {
      const attendees = Array.isArray(a.attendees) && a.attendees.length ? ` with ${a.attendees.join(', ')}` : '';
      return `Schedule "${a.summary}" at ${a.startIso}${attendees}`;
    },
  },
  {
    name: 'calendar_delete_event',
    riskLevel: 'write_high_risk',
    allowAlwaysApprove: false,
    declaration: {
      name: 'calendar_delete_event',
      description: 'Delete/cancel an event from the user primary Google Calendar by eventId.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          eventId: { type: Type.STRING, description: 'Google Calendar event ID.' },
          reason: { type: Type.STRING, description: 'Human-readable event title/time for confirmation.' },
        },
        required: ['eventId'],
      },
    },
    summarize: (a) => `Cancel calendar event ${a.reason || a.eventId}`,
  },

  // --- Google Drive ---
  {
    name: 'drive_search_files',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    declaration: {
      name: 'drive_search_files',
      description: 'Search files in Google Drive (Docs, Sheets, Slides, PDFs, folders) by name or query.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          nameContains: { type: Type.STRING, description: 'Substring of the file name to search for.' },
          mimeType: {
            type: Type.STRING,
            description:
              'Optional MIME type filter (e.g., application/vnd.google-apps.spreadsheet or application/vnd.google-apps.document).',
          },
          maxResults: { type: Type.NUMBER, description: 'Max files to return (default 10).' },
        },
      },
    },
    summarize: (a) => `Search Google Drive for "${a.nameContains || 'recent files'}"`,
  },

  // --- Google Docs ---
  {
    name: 'docs_read_document',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    declaration: {
      name: 'docs_read_document',
      description: 'Read plain text content of a Google Doc by documentId.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          documentId: { type: Type.STRING, description: 'Google Docs file ID.' },
        },
        required: ['documentId'],
      },
    },
    summarize: (a) => `Read Google Doc (${a.documentId})`,
  },
  {
    name: 'docs_create_draft',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    declaration: {
      name: 'docs_create_draft',
      description: 'Create a new Google Doc draft with a title and initial text content.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Document title.' },
          content: { type: Type.STRING, description: 'Initial body text for the document.' },
        },
        required: ['title', 'content'],
      },
    },
    summarize: (a) => `Create Google Doc draft "${a.title}"`,
  },
  {
    name: 'docs_append_text',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    declaration: {
      name: 'docs_append_text',
      description: 'Append text to the end of an existing Google Doc.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          documentId: { type: Type.STRING, description: 'Google Docs file ID.' },
          documentTitle: { type: Type.STRING, description: 'Human-readable title for confirmation.' },
          text: { type: Type.STRING, description: 'Text to append to the document.' },
        },
        required: ['documentId', 'text'],
      },
    },
    summarize: (a) =>
      `Append text to Doc "${a.documentTitle || a.documentId}": "${String(a.text || '').slice(0, 60)}"`,
  },

  // --- Google Sheets ---
  {
    name: 'sheets_read_range',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    declaration: {
      name: 'sheets_read_range',
      description: 'Read values from a Google Sheet range (e.g., "Sheet1!A1:D20").',
      parameters: {
        type: Type.OBJECT,
        properties: {
          spreadsheetId: { type: Type.STRING, description: 'Google Sheets file ID.' },
          range: { type: Type.STRING, description: 'A1 notation range, e.g. "Sheet1!A1:D50".' },
        },
        required: ['spreadsheetId', 'range'],
      },
    },
    summarize: (a) => `Read Sheet (${a.spreadsheetId}) range ${a.range}`,
  },
  {
    name: 'sheets_append_row',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    declaration: {
      name: 'sheets_append_row',
      description: 'Append a row of values to a Google Sheet (e.g., adding an item to a grocery list).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          spreadsheetId: { type: Type.STRING, description: 'Google Sheets file ID.' },
          spreadsheetTitle: { type: Type.STRING, description: 'Human-readable sheet name for confirmation.' },
          range: { type: Type.STRING, description: 'Target sheet/range, e.g. "Sheet1!A:D".' },
          values: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Row cell values to append.',
          },
        },
        required: ['spreadsheetId', 'range', 'values'],
      },
    },
    summarize: (a) => {
      const vals = Array.isArray(a.values) ? a.values.join(', ') : String(a.values);
      return `Add [${vals}] to Sheet "${a.spreadsheetTitle || a.spreadsheetId}"`;
    },
  },

  // --- Gmail ---
  {
    name: 'gmail_search_messages',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    declaration: {
      name: 'gmail_search_messages',
      description: 'Search Gmail messages using standard Gmail query syntax (e.g. "from:alex is:unread").',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'Gmail search query.' },
          maxResults: { type: Type.NUMBER, description: 'Max messages to return (default 5).' },
        },
        required: ['query'],
      },
    },
    summarize: (a) => `Search Gmail for "${a.query}"`,
  },
  {
    name: 'gmail_create_draft',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    declaration: {
      name: 'gmail_create_draft',
      description: 'Create an email draft in Gmail (does not send it).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          to: { type: Type.STRING, description: 'Recipient email address.' },
          subject: { type: Type.STRING, description: 'Email subject.' },
          body: { type: Type.STRING, description: 'Plain text email body.' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
    summarize: (a) => `Create Gmail draft to ${a.to} ("${a.subject}")`,
  },
  {
    name: 'gmail_send_email',
    riskLevel: 'write_high_risk',
    allowAlwaysApprove: false,
    declaration: {
      name: 'gmail_send_email',
      description: 'Send an email via Gmail immediately. Always requires explicit confirmation.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          to: { type: Type.STRING, description: 'Recipient email address.' },
          subject: { type: Type.STRING, description: 'Email subject.' },
          body: { type: Type.STRING, description: 'Plain text email body.' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
    summarize: (a) => `Send email to ${a.to} ("${a.subject}")`,
  },
];

export const TOOL_SPEC_MAP = new Map<string, ToolSpec>(TOOL_SPECS.map((t) => [t.name, t]));

export function getGeminiFunctionDeclarations(): FunctionDeclaration[] {
  return TOOL_SPECS.map((t) => t.declaration);
}
