import { statSync } from 'node:fs';
import path from 'node:path';
import { writeTestFile } from '../utils/core/test-files';

/**
 * The attachments of the mail cases (v12 TC168-TC175, 2026-12-07): real files of each type the portal accepts, with the
 * Arabic names a club would give them. Each is written for the case under its output folder.
 */
export const clubFiles = {
  approvalLetter: { name: 'خطاب_الاعتماد', kind: 'pdf', size: 150 * 1024 },
  stadiumPhoto: { name: 'صورة_الملعب', kind: 'png', size: 200 * 1024 },
  matchSchedule: { name: 'جدول_المباريات', kind: 'xlsx', size: 60 * 1024 },
  meetingMinutes: { name: 'محضر_الاجتماع', kind: 'docx', size: 80 * 1024 },
  playersList: { name: 'قائمة_اللاعبين_المعتمدة', kind: 'pdf', size: 120 * 1024 },
  federationLetter: { name: 'خطاب_الاتحاد_بشأن_المباريات', kind: 'pdf', size: 90 * 1024 },
  attendance: { name: 'كشف_الحضور', kind: 'pdf', size: 40 * 1024 },
} as const;

export type MailFile = { fileName: string; path: string; size: number };

export const writeClubFiles = (folder: string, ...files: (typeof clubFiles)[keyof typeof clubFiles][]): MailFile[] =>
  files.map((file) => {
    const written = writeTestFile(folder, file.name, file.kind, file.size);
    return { fileName: path.basename(written), path: written, size: statSync(written).size };
  });

/** The formatting the mail cases give a body: the same words as HTML, as the portal's editor and a mail client write them. */
export const formattedBody = {
  words: { bold: 'عبارة عريضة', italic: 'عبارة مائلة', underline: 'عبارة مسطرة', styled: 'عبارة بخط تايمز حجم ٢٤ باللون الأحمر' },
  html: (): string =>
    '<div dir="rtl"><p>نادي الحوار الرياضي</p><p><strong>عبارة عريضة</strong></p><p><em>عبارة مائلة</em></p><p><u>عبارة مسطرة</u></p>' +
    '<p><span style="font-family: \'Times New Roman\'; font-size: 24px; color: #dc2626">عبارة بخط تايمز حجم ٢٤ باللون الأحمر</span></p></div>',
};

/** What a received HTML body must show of formattedBody (checked on the HTML text). */
export const formattingIn = (html: string): Record<'bold' | 'italic' | 'underline' | 'font' | 'size' | 'red', boolean> => ({
  bold: /<(strong|b)\b[^>]*>\s*عبارة عريضة|font-weight:\s*(bold|[6-9]00)[^>]*>\s*عبارة عريضة/.test(html),
  italic: /<(em|i)\b[^>]*>\s*عبارة مائلة|font-style:\s*italic[^>]*>\s*عبارة مائلة/.test(html),
  underline: /<u\b[^>]*>\s*عبارة مسطرة|underline[^>]*>\s*عبارة مسطرة/.test(html),
  font: /Times New Roman/.test(html),
  // the editor writes 24 as the CSS keyword x-large (24 px in every browser): seen in the received e-mail 2026-12-20
  size: /font-size:\s*(24px|x-large)/.test(html),
  red: /#dc2626|rgb\(220,\s*38,\s*38\)/i.test(html),
});
