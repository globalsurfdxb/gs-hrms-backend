import { Injectable } from '@nestjs/common';
import mammoth from 'mammoth';
import { AppError } from '../../../shared/errors/app-error.js';
import { escapeHtml } from '../domain/offer-letter.js';

/* Turns an uploaded letter template into HTML (step 6a, frontend lib/hiringLetters.ts importTemplateFile). Word
   (.docx) goes through mammoth on the server; HTML is taken as is; text becomes paragraphs. The type is decided by the
   file's bytes, not only its name (security.md §3). The caller sanitises the result — this class does not. The
   uploaded file is not kept (decided 2026-12-03, C). */

export const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

export interface ConvertedTemplate {
  html: string;
  /** Something the person should check in the preview (e.g. Word formatting that could not be carried over). */
  notes: string[];
}

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

@Injectable()
export class LetterFileConverter {
  async convert(fileName: string, bytes: Buffer): Promise<ConvertedTemplate> {
    const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
    if (ext === 'docx') {
      if (!bytes.subarray(0, 4).equals(ZIP)) throw notWord();
      let result: { value: string; messages: { type: string }[] };
      try {
        result = await mammoth.convertToHtml({ buffer: bytes });
      } catch {
        throw notWord();
      }
      const notes = result.messages.some((m) => m.type === 'warning')
        ? ['Some Word formatting (such as text boxes or headers) could not be carried over. Check the preview.']
        : [];
      return { html: result.value, notes };
    }
    if (ext === 'html' || ext === 'htm' || ext === 'txt') {
      const text = this.text(bytes);
      if (ext === 'txt') return { html: paragraphs(text), notes: [] };
      return {
        html: bodyOf(text),
        notes: ['HTML imported. Scripts, styles and anything not allowed in a letter were removed.'],
      };
    }
    if (ext === 'pdf') {
      throw new AppError(
        'letter_template.pdf_not_supported',
        'A PDF cannot be filled in with each candidate’s details. Upload the Word version of the letter.',
      );
    }
    throw new AppError('letter_template.file_type', 'Upload a Word (.docx), HTML or text file');
  }

  /** UTF-8 text only: no binary bytes (a renamed file of another type is refused). */
  private text(bytes: Buffer): string {
    if (bytes.includes(0)) throw new AppError('letter_template.file_type', 'That file is not a text or HTML file');
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^﻿/, '');
    if (text.includes('�')) {
      throw new AppError('letter_template.file_type', 'Save the file as UTF-8 text and upload it again');
    }
    return text;
  }
}

const notWord = () => new AppError('letter_template.file_type', 'That file is not a Word (.docx) document');

/** Plain text → paragraphs (blank line = new paragraph, line break kept). */
const paragraphs = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');

/** The inside of `<body>` when the file is a whole HTML page, else the text as it is. Plain string search, not a
    regular expression: the file is untrusted and a backtracking pattern could be made to run for a long time. The
    sanitiser drops anything outside the allowlist afterwards. */
export function bodyOf(html: string): string {
  const lower = html.toLowerCase();
  const open = lower.indexOf('<body');
  if (open < 0) return html;
  const start = html.indexOf('>', open);
  if (start < 0) return html;
  const end = lower.lastIndexOf('</body>');
  return end > start ? html.slice(start + 1, end) : html.slice(start + 1);
}
