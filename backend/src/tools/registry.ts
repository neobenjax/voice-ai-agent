import { Type, type FunctionDeclaration } from '@google/genai';

export type ToolRiskLevel = 'read' | 'write_low_risk' | 'write_high_risk';

export interface ToolSpec {
  name: string;
  riskLevel: ToolRiskLevel;
  /** Whether the user is allowed to click "Always Approve" for this tool */
  allowAlwaysApprove: boolean;
  /** Pure local side-effect-free math tools can auto-approve without HITL friction */
  autoApprove?: boolean;
  /** Cache namespace for read caching & write invalidation */
  cacheNamespace?: string;
  /** Whether read responses from this tool can be cached in SQLite */
  cacheable?: boolean;
  /** Optional custom TTL override in seconds */
  cacheTtlSec?: number;
  /** Namespaces to invalidate when this write tool succeeds */
  invalidatesNamespaces?: string[];
  declaration: FunctionDeclaration;
  summarize: (args: Record<string, unknown>) => string;
}

export const TOOL_SPECS: ToolSpec[] = [
  // --- Deterministic Local Tools ---
  {
    name: 'convert_units',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    autoApprove: true,
    cacheNamespace: 'unit_convert',
    cacheable: true,
    cacheTtlSec: 60 * 60 * 24 * 30, // 30 days
    declaration: {
      name: 'convert_units',
      description:
        'Deterministically convert measurements and units (length/height, weight/mass, temperature, volume, speed, area, data). ALWAYS use this instead of web_search for any unit conversion.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.NUMBER, description: 'Numeric value to convert (e.g., 5.4, 2, 72).' },
          fromUnit: { type: Type.STRING, description: 'Source unit (e.g., ft, in, cm, m, lb, kg, F, C, km/h, mph, gal, L).' },
          toUnit: { type: Type.STRING, description: 'Target unit (e.g., cm, ft, kg, lb, C, F, mph, km/h, L, gal).' },
          inchesExtra: {
            type: Type.NUMBER,
            description: 'Optional extra inches when converting compound height like 5 ft 4 in (value=5, fromUnit="ft", inchesExtra=4).',
          },
        },
        required: ['value', 'fromUnit', 'toUnit'],
      },
    },
    summarize: (a) => `Convert ${a.value} ${a.fromUnit} to ${a.toUnit}`,
  },
  {
    name: 'smart_translate',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    autoApprove: true,
    cacheNamespace: 'smart_translate',
    cacheable: true,
    cacheTtlSec: 60 * 60 * 24 * 30, // 30 days
    declaration: {
      name: 'smart_translate',
      description:
        'Translate phrases, explain regional slang/idioms, or check grammar/naturalness across English (en-CA default), Spanish (es-MX default), Quebec French (fr-CA default), France French (fr-FR), Chinese (zh-CN), Japanese (ja-JP), and Arabic (ar-SA). Uses local phrasebook & free translation first before AI. Always use this for translation, slang meaning, or phrasing checks.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          text: {
            type: Type.STRING,
            description: 'The phrase, expression, or sentence to translate, explain, or check.',
          },
          targetLang: {
            type: Type.STRING,
            description:
              'Target language/locale (e.g., es-MX, fr-CA, fr-FR, en-CA, zh-CN, ja-JP, ar-SA). Defaults to fr-CA for French and es-MX for Spanish.',
          },
          sourceLang: {
            type: Type.STRING,
            description: 'Optional source language/locale of text.',
          },
          responseLang: {
            type: Type.STRING,
            description: 'Locale to speak/write the explanation in (match the language the user asked in, e.g., es-MX or en-CA).',
          },
          mode: {
            type: Type.STRING,
            description: 'One of: translate, meaning, grammar_check, pronunciation.',
          },
          intendedMeaning: {
            type: Type.STRING,
            description: 'For grammar_check: what the user is trying to express (e.g., "qué tan alto soy?").',
          },
          regionOrContext: {
            type: Type.STRING,
            description: 'Optional regional context (e.g., "Canadian slang", "Quebec French", "Mexican Spanish").',
          },
          register: {
            type: Type.STRING,
            description: 'Optional tone: casual, polite, formal, or slang.',
          },
        },
        required: ['text'],
      },
    },
    summarize: (a) => `Translate/check "${a.text}"${a.targetLang ? ` (${a.targetLang})` : ''}`,
  },

  // --- Web Search (Budget-Conscious Watch Summary) ---
  {
    name: 'web_search',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'web_search',
    cacheable: true,
    declaration: {
      name: 'web_search',
      description:
        'Search the live web for quick general inquiries (news, weather, facts, store hours, sports) and return a concise watch-friendly summary. Do NOT use for unit conversions or personal Google Workspace data.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'Concise web search query.' },
        },
        required: ['query'],
      },
    },
    summarize: (a) => `Search the web for "${a.query}"`,
  },

  // --- Google Calendar ---
  {
    name: 'calendar_list_events',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'calendar',
    cacheable: true,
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
    invalidatesNamespaces: ['calendar', 'query'],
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
    name: 'calendar_update_event',
    riskLevel: 'write_high_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['calendar', 'query'],
    declaration: {
      name: 'calendar_update_event',
      description: 'Modify/reschedule an existing event on the user primary Google Calendar by eventId.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          eventId: { type: Type.STRING, description: 'Google Calendar event ID to update.' },
          summary: { type: Type.STRING, description: 'Optional new event title.' },
          startIso: { type: Type.STRING, description: 'Optional new start datetime in ISO 8601 format with timezone offset.' },
          endIso: { type: Type.STRING, description: 'Optional new end datetime in ISO 8601 format with timezone offset.' },
          description: { type: Type.STRING, description: 'Optional new agenda or notes.' },
          location: { type: Type.STRING, description: 'Optional new location.' },
        },
        required: ['eventId'],
      },
    },
    summarize: (a) =>
      `Update calendar event "${a.summary || a.eventId}"${a.startIso ? ` to ${a.startIso}` : ''}`,
  },
  {
    name: 'calendar_delete_event',
    riskLevel: 'write_high_risk',
    allowAlwaysApprove: false,
    invalidatesNamespaces: ['calendar', 'query'],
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

  // --- Gmail ---
  {
    name: 'gmail_summarize_inbox',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'gmail',
    cacheable: true,
    declaration: {
      name: 'gmail_summarize_inbox',
      description:
        'Fetch recent Gmail inbox messages (compact headers + short snippets) so you can summarize the inbox cleanly for the watch.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          unreadOnly: { type: Type.BOOLEAN, description: 'If true, only include unread inbox emails (default true).' },
          maxResults: { type: Type.NUMBER, description: 'Max emails to inspect (default 8, max 15).' },
        },
      },
    },
    summarize: (a) => `Summarize ${a.unreadOnly === false ? 'recent' : 'unread'} Gmail inbox`,
  },
  {
    name: 'gmail_search_messages',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'gmail',
    cacheable: true,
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
    name: 'gmail_get_message',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'gmail',
    cacheable: true,
    declaration: {
      name: 'gmail_get_message',
      description: 'Read the full plain-text body and metadata of a specific Gmail message by messageId.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          messageId: { type: Type.STRING, description: 'Gmail message ID returned by gmail_search_messages or gmail_summarize_inbox.' },
        },
        required: ['messageId'],
      },
    },
    summarize: (a) => `Read Gmail message (${a.messageId})`,
  },
  {
    name: 'gmail_create_draft',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['gmail', 'query'],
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
    invalidatesNamespaces: ['gmail', 'query'],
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

  // --- Google Drive ---
  {
    name: 'drive_search_files',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'drive',
    cacheable: true,
    declaration: {
      name: 'drive_search_files',
      description: 'Search files in Google Drive (Docs, Sheets, Slides, PDFs, folders) by name or MIME type.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          nameContains: { type: Type.STRING, description: 'Substring of the file name to search for.' },
          mimeType: {
            type: Type.STRING,
            description:
              'Optional MIME type filter (e.g., application/vnd.google-apps.spreadsheet, document, presentation, folder).',
          },
          maxResults: { type: Type.NUMBER, description: 'Max files to return (default 10).' },
        },
      },
    },
    summarize: (a) => `Search Google Drive for "${a.nameContains || 'recent files'}"`,
  },
  {
    name: 'drive_create_folder',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['drive', 'query'],
    declaration: {
      name: 'drive_create_folder',
      description: 'Create a new folder in Google Drive.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: 'Folder name.' },
          parentFolderId: { type: Type.STRING, description: 'Optional parent folder ID.' },
        },
        required: ['name'],
      },
    },
    summarize: (a) => `Create Drive folder "${a.name}"`,
  },
  {
    name: 'drive_create_file',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['drive', 'query'],
    declaration: {
      name: 'drive_create_file',
      description: 'Create a new plain-text or Markdown file in Google Drive.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: 'File name (e.g., "notes.md" or "ideas.txt").' },
          content: { type: Type.STRING, description: 'Text content of the file.' },
          mimeType: { type: Type.STRING, description: 'Optional MIME type (default text/plain).' },
          parentFolderId: { type: Type.STRING, description: 'Optional parent folder ID.' },
        },
        required: ['name', 'content'],
      },
    },
    summarize: (a) => `Create Drive file "${a.name}"`,
  },
  {
    name: 'drive_update_file',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['drive', 'docs', 'sheets', 'slides', 'tracker', 'query'],
    declaration: {
      name: 'drive_update_file',
      description: 'Rename a Google Drive file, move it to another folder, or update its plain-text content.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          fileId: { type: Type.STRING, description: 'Google Drive file ID.' },
          newName: { type: Type.STRING, description: 'Optional new file name.' },
          content: { type: Type.STRING, description: 'Optional replacement plain-text content (for text/markdown files).' },
          addParentFolderId: { type: Type.STRING, description: 'Optional folder ID to move the file into.' },
        },
        required: ['fileId'],
      },
    },
    summarize: (a) => `Update Drive file ${a.newName ? `"${a.newName}"` : `(${a.fileId})`}`,
  },

  // --- Google Docs ---
  {
    name: 'docs_read_document',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'docs',
    cacheable: true,
    declaration: {
      name: 'docs_read_document',
      description: 'Read plain text content of a Google Doc by documentId (truncated to keep context compact).',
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
    invalidatesNamespaces: ['docs', 'drive', 'query'],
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
    invalidatesNamespaces: ['docs', 'query'],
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
    name: 'sheets_create_spreadsheet',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['sheets', 'drive', 'query'],
    declaration: {
      name: 'sheets_create_spreadsheet',
      description: 'Create a new Google Spreadsheet saved in Google Drive, with optional initial tab names and header row.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Spreadsheet title.' },
          sheetNames: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Optional list of tab names (default ["Sheet1"]).',
          },
          headers: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Optional header row values for the first tab.',
          },
        },
        required: ['title'],
      },
    },
    summarize: (a) => `Create Google Sheet "${a.title}"`,
  },
  {
    name: 'sheets_read_range',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'sheets',
    cacheable: true,
    declaration: {
      name: 'sheets_read_range',
      description: 'Read values from a Google Sheet range (e.g., "Sheet1!A1:D20"). Caps rows to avoid context bloat.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          spreadsheetId: { type: Type.STRING, description: 'Google Sheets file ID.' },
          range: { type: Type.STRING, description: 'A1 notation range, e.g. "Sheet1!A1:D30".' },
          maxRows: { type: Type.NUMBER, description: 'Max rows to return (default 25, max 100).' },
        },
        required: ['spreadsheetId', 'range'],
      },
    },
    summarize: (a) => `Read Sheet (${a.spreadsheetId}) range ${a.range}`,
  },
  {
    name: 'sheets_update_range',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['sheets', 'tracker', 'query'],
    declaration: {
      name: 'sheets_update_range',
      description: 'Update specific cells in a Google Sheet range.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          spreadsheetId: { type: Type.STRING, description: 'Google Sheets file ID.' },
          spreadsheetTitle: { type: Type.STRING, description: 'Human-readable sheet name for confirmation.' },
          range: { type: Type.STRING, description: 'Target A1 range, e.g. "Sheet1!B2:C2".' },
          values: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Row cell values to write.',
          },
        },
        required: ['spreadsheetId', 'range', 'values'],
      },
    },
    summarize: (a) => `Update Sheet "${a.spreadsheetTitle || a.spreadsheetId}" (${a.range})`,
  },
  {
    name: 'sheets_append_row',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['sheets', 'tracker', 'query'],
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

  // --- Google Slides ---
  {
    name: 'slides_create_presentation',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['slides', 'drive', 'query'],
    declaration: {
      name: 'slides_create_presentation',
      description: 'Create a new Google Slides presentation saved in Google Drive, optionally with initial slides.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Presentation title.' },
          slides: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'Slide heading.' },
                body: { type: Type.STRING, description: 'Slide bullet points or body text.' },
              },
              required: ['title'],
            },
            description: 'Optional initial slides to populate.',
          },
        },
        required: ['title'],
      },
    },
    summarize: (a) => `Create Google Slides "${a.title}"`,
  },
  {
    name: 'slides_read_presentation',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'slides',
    cacheable: true,
    declaration: {
      name: 'slides_read_presentation',
      description: 'Read slide titles and text summary from a Google Slides presentation by presentationId.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          presentationId: { type: Type.STRING, description: 'Google Slides presentation ID.' },
        },
        required: ['presentationId'],
      },
    },
    summarize: (a) => `Read Google Slides (${a.presentationId})`,
  },
  {
    name: 'slides_add_slide',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['slides', 'query'],
    declaration: {
      name: 'slides_add_slide',
      description: 'Add a new title-and-body slide to an existing Google Slides presentation.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          presentationId: { type: Type.STRING, description: 'Google Slides presentation ID.' },
          presentationTitle: { type: Type.STRING, description: 'Human-readable presentation title.' },
          title: { type: Type.STRING, description: 'Slide heading.' },
          body: { type: Type.STRING, description: 'Optional slide body text or bullet points.' },
        },
        required: ['presentationId', 'title'],
      },
    },
    summarize: (a) => `Add slide "${a.title}" to "${a.presentationTitle || a.presentationId}"`,
  },

  // --- Drive-Backed Central Hub: Reminders, Todos, Tracking ---
  {
    name: 'tracker_list_items',
    riskLevel: 'read',
    allowAlwaysApprove: true,
    cacheNamespace: 'tracker',
    cacheable: true,
    declaration: {
      name: 'tracker_list_items',
      description:
        'Read reminders, todo items, or tracking entries from the central Google Drive Tracker spreadsheet. Filtered server-side to minimize tokens.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          tab: {
            type: Type.STRING,
            description: 'Tracker tab: "Reminders", "Todos", or "Tracking" (default "Todos").',
          },
          status: {
            type: Type.STRING,
            description: 'Filter by status: "open", "done", or "all" (default "open" for Reminders/Todos, "all" for Tracking).',
          },
          category: { type: Type.STRING, description: 'Optional category filter (e.g., "groceries", "fitness", "expenses").' },
          query: { type: Type.STRING, description: 'Optional text substring filter.' },
          limit: { type: Type.NUMBER, description: 'Max items to return (default 15, max 30).' },
        },
      },
    },
    summarize: (a) => `Read ${a.tab || 'Todos'} from Drive Tracker`,
  },
  {
    name: 'tracker_add_item',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['tracker', 'sheets', 'query'],
    declaration: {
      name: 'tracker_add_item',
      description:
        'Add a reminder, todo item, or tracking log entry (habits, expenses, workouts, metrics) to the central Google Drive Tracker spreadsheet.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          tab: {
            type: Type.STRING,
            description: 'Target tab: "Reminders", "Todos", or "Tracking".',
          },
          title: { type: Type.STRING, description: 'Short item description (e.g., "Call dentist", "Buy milk", "5km run").' },
          category: { type: Type.STRING, description: 'Optional category (e.g., "health", "work", "groceries", "expenses").' },
          dueDate: { type: Type.STRING, description: 'Optional due date/time string (e.g., "2026-12-26 15:00").' },
          value: { type: Type.STRING, description: 'Optional metric/amount for Tracking entries (e.g., "5 km", "$18.50").' },
        },
        required: ['tab', 'title'],
      },
    },
    summarize: (a) => `Add "${a.title}" to ${a.tab || 'Todos'} on Drive`,
  },
  {
    name: 'tracker_update_item',
    riskLevel: 'write_low_risk',
    allowAlwaysApprove: true,
    invalidatesNamespaces: ['tracker', 'sheets', 'query'],
    declaration: {
      name: 'tracker_update_item',
      description:
        'Mark a reminder/todo item as done or update its due date/value in the central Google Drive Tracker spreadsheet.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          tab: { type: Type.STRING, description: 'Tab: "Reminders", "Todos", or "Tracking".' },
          itemId: { type: Type.STRING, description: 'Item ID (e.g., "T-104") or exact/partial title to match.' },
          status: { type: Type.STRING, description: 'Optional new status ("open" or "done").' },
          dueDate: { type: Type.STRING, description: 'Optional updated due date.' },
          value: { type: Type.STRING, description: 'Optional updated value/notes.' },
        },
        required: ['tab', 'itemId'],
      },
    },
    summarize: (a) => `Update "${a.itemId}" in ${a.tab} (${a.status || 'edit'})`,
  },
];

export const TOOL_SPEC_MAP = new Map<string, ToolSpec>(TOOL_SPECS.map((t) => [t.name, t]));

export function getGeminiFunctionDeclarations(): FunctionDeclaration[] {
  return TOOL_SPECS.map((t) => t.declaration);
}
