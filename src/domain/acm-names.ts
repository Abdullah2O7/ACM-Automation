/**
 * Names of what the ACM tests create (team decision, 2026-12-07, replacing the 'auto-test-<run id>-' prefix of
 * 2026-11-16): real Arabic names of Hawar Sports Club ('نادي الحوار الرياضي'), followed by the case's number, so no two
 * cases ever make the same name. Only user names (and e-mails) are Latin, as the portal's user names are.
 *
 *   autoName('17', 'إدارة الكرة')      ->  'إدارة الكرة /17'
 *   autoUserName('17', 'karim-hassan') ->  'hawar-karim-hassan-17'
 *
 * The number (the run id) is taken by the runId fixture from a counter on this computer (src/utils/runtime/run-number.ts):
 * 1, 2, 3 ... one per case. Clean-ups find a case's data by its marker ' /<number>' at the end of a word (isOfRun), never
 * by a plain "contains", so '/1' never matches '/12' or a reference number like '2026/1/I'.
 */

/** The club whose names the tests use. */
export const hawarClub = 'نادي الحوار الرياضي';

/** Latin prefix of the user names and e-mails the tests create. */
export const USER_NAME_PREFIX = 'hawar';

/** The marker a case's names end with: '/17'. Search boxes are given this, not the bare number. */
export const runMarker = (runId: string): string => `/${runId}`;

export const autoName = (runId: string, label: string): string => `${label} ${runMarker(runId)}`;

/** A user name or e-mail part: Latin only, as the portal's user names are. */
export const autoUserName = (runId: string, label: string): string =>
  `${USER_NAME_PREFIX}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${runId}`;

export const autoEmail = (runId: string, label: string): string => `${autoUserName(runId, label)}@example.com`;

/**
 * A password the portal's policy accepts (GET /api/acm/auth/password-policy: 6+ characters, upper and lower case
 * Latin letters, a digit and a symbol) and that differs per case.
 */
export const autoPassword = (runId: string): string => `Hawar#${runId.slice(-6)}9x`;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a name (or subject) belongs to the case: it carries ' /<number>' not followed by another digit. A run id that
 * is not a number (an older 'auto-test-...' text) is matched as plain text, for sweeping what older runs left.
 */
export const isOfRun = (text: string | undefined | null, runId: string): boolean => {
  if (!text) {
    return false;
  }
  if (/^\d+$/.test(runId)) {
    return new RegExp(`(^|\\s)${escape(runMarker(runId))}(?!\\d)`).test(text);
  }
  return text.includes(runId);
};

/** The text a server search is given to find a case's data ('/17' for a numbered case). */
export const searchTextOf = (runId: string): string => (/^\d+$/.test(runId) ? runMarker(runId) : runId);
