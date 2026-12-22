import type { Locator, Page, Response } from '@playwright/test';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { acmTimeouts } from '../../config/timeouts';

/** Folders of 'الصادر و الوارد' as the address names them (?folder=...). */
export type RegisterFolder = 'Triage' | 'Register' | 'Draft' | 'Inbox' | 'Outbox' | 'Spam' | 'Deleted' | 'All';

/**
 * 'الصادر و الوارد' (/secretary/register?folder=...), as seen on the live portal (2026-11-16).
 *
 * List: search "ابحث بالموضوع…", switch 'البحث في متن الرسالة أيضًا' (since 2026-12-17 'البحث في نص الرسالة أيضًا', hint 'في النص' - same meaning, both accepted) (hint "يتطلب البحث في المتن ثلاثة أحرف على الأقل."),
 * 'تصفية' (a dialog of radio buttons: الاتجاه, النوع, التصنيف, المجلد, and #filter-date-from / #filter-date-to), 'إنشاء',
 * sortable columns (aria "ترتيب حسب الموضوع" / "...الرقم المرجعي" / "...التاريخ"), page size ("عدد السجلات في الصفحة",
 * 50) and "عرض x–y من z". A row shows مقروء / غير مقروء, من / إلى, the subject, flags ('سرّي', 'رد', 'به مرفقات'), the
 * reference number, النوع, المجلد and the date.
 *
 * A record opened beside the list (?focus=<id>): 'رجوع', 'رد', 'رد على الجميع', 'إعادة إرسال', 'طباعة الملصق', 'حذف',
 * the reference number (or #<id> while it has none), the subject, من / إلى, the body, 'المرفقات', 'تفاصيل الرسالة'
 * (النوع, المجلد, التصنيف, تاريخ القيد) and 'المهام' ('مهمة جديدة'). An unclassified one ('غير مصنّف') shows instead
 * "في انتظار القبول", 'النوع' (#classify-type-<id>), 'قبول في الوارد' and 'توجيه داخلي'.
 */
export class RegisterPage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly details = this.page.locator('main');
  readonly searchBox = this.page.getByPlaceholder('ابحث بالموضوع…');
  readonly bodySearchSwitch = this.page.getByRole('switch', { name: /البحث في (متن|نص) الرسالة أيضًا/ });
  readonly bodySearchHint = this.page.getByText(/يتطلب البحث في (المتن|النص) ثلاثة أحرف على الأقل/);
  // Its name tells how many filters are on once one is set: 'تصفية 1', 'تصفية مرشّح واحد' (seen live 2026-11-17)
  readonly filterButton = this.page.getByRole('button', { name: /^\s*(\d+\s*)?تصفية/ }).first();
  readonly createLink = this.page.getByRole('link', { name: 'إنشاء', exact: true });
  readonly rows = this.page.locator('main tbody tr');
  readonly pageSize = this.page.getByRole('combobox', { name: 'عدد السجلات في الصفحة' });
  readonly rangeText = this.page.getByText(/عرض \S+–\S+ من \S+/);
  readonly backButton = this.page.getByRole('button', { name: 'رجوع', exact: true });

  // Actions of an opened record
  readonly replyButton = this.page.getByRole('button', { name: 'رد', exact: true });
  readonly replyAllButton = this.page.getByRole('button', { name: 'رد على الجميع', exact: true });
  readonly resendButton = this.page.getByRole('button', { name: 'إعادة إرسال', exact: true });
  readonly deleteButton = this.page.getByRole('button', { name: 'حذف', exact: true });
  readonly acceptToInboxButton = this.page.getByRole('button', { name: 'قبول في الوارد', exact: true });
  readonly routeInternallyButton = this.page.getByRole('button', { name: 'توجيه داخلي', exact: true });

  /**
   * How a text of the shown body looks: bold, italic, underline and strikethrough (from the element or one around it up to
   * the body), and the font, size, colour, background and alignment the browser computed for it.
   */
  async styleOf(text: string): Promise<{ bold: boolean; italic: boolean; underline: boolean; strike: boolean; font: string; size: string; color: string; background: string; align: string; list: string }> {
    const element = this.details.getByText(text, { exact: true }).last();
    await expect(element, `'${text}' in the body`).toBeVisible();
    return element.evaluate((node) => {
      const chain: Element[] = [];
      for (let current: Element | null = node; current && current.tagName !== 'MAIN'; current = current.parentElement) {
        chain.push(current);
      }
      const style = getComputedStyle(node);
      const decorated = (line: string) => chain.some((item) => getComputedStyle(item).textDecorationLine.includes(line) || (line === 'underline' ? item.tagName === 'U' : ['S', 'STRIKE', 'DEL'].includes(item.tagName)));
      const background = chain.map((item) => getComputedStyle(item).backgroundColor).find((color) => color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') ?? '';
      const block = chain.find((item) => getComputedStyle(item).display !== 'inline') ?? node;
      const list = chain.find((item) => item.tagName === 'UL' || item.tagName === 'OL');
      return {
        bold: Number(style.fontWeight) >= 600,
        italic: style.fontStyle === 'italic',
        underline: decorated('underline'),
        strike: decorated('line-through'),
        font: style.fontFamily,
        size: style.fontSize,
        color: style.color,
        background: chain.length ? background : '',
        align: getComputedStyle(block).textAlign,
        list: list ? list.tagName.toLowerCase() : '',
      };
    });
  }

  /** 'إرسال بالبريد الإلكتروني' (seen live 2026-12-07): إلى, نسخة إلى, 'المرفقات المضمّنة', 'إلغاء', 'إرسال البريد'. */
  readonly mailDialog = this.page.getByRole('dialog').filter({ hasText: 'إرسال بالبريد الإلكتروني' });

  /**
   * 'إرسال بالبريد' on the open record, then 'إرسال البريد' in its dialog: since December 2026 registering an outgoing
   * e-mail does not send it; this does (through the page's live connection, not a plain request - check the record's
   * dispatches after). Returns what the dialog listed (recipients, 'المرفقات المضمّنة').
   */
  async sendByMail(addRecipient?: string): Promise<string> {
    await this.details.getByRole('button', { name: 'إرسال بالبريد', exact: true }).click();
    await expect(this.mailDialog).toBeVisible();
    // It first shows "جارٍ تحميل المراسَلين…" while it loads the recipients and attachments
    await expect(this.mailDialog).not.toContainText('جارٍ تحميل', { timeout: acmTimeouts.apiCall });
    if (addRecipient) {
      // A record registered from a Registry request has no 'إلى' yet: 'إضافة من الجهات' (a search box) adds one
      await this.mailDialog.getByRole('combobox').first().click();
      // The whole name: with only its first word, older entries of the same name fill the list (2026-12-21)
      await this.page.keyboard.type(addRecipient);
      await this.page.locator('[role="option"]').filter({ hasText: addRecipient }).first().click();
    }
    const dialog = await this.mailDialog.innerText();
    await this.mailDialog.getByRole('button', { name: 'إرسال البريد', exact: true }).click();
    // Then a confirmation: "إرسال هذا المستند بالبريد الإلكتروني؟" - "إلى: 1 · نسخة إلى: 0 · المرفقات: 1. لا يمكن استرجاع البريد بعد إرساله."
    const confirmation = this.page.getByRole('alertdialog').or(this.page.getByRole('dialog').filter({ hasText: 'إرسال هذا المستند بالبريد الإلكتروني؟' })).last();
    await expect(confirmation).toBeVisible();
    const confirmed = await confirmation.innerText();
    await confirmation.getByRole('button', { name: 'إرسال البريد', exact: true }).click();
    await expect(this.mailDialog).toBeHidden({ timeout: acmTimeouts.apiCall });
    return `${dialog}\n${confirmed}`;
  }

  /**
   * 'بانتظار التسجيل' (?folder=RegistryRequests, seen live 2026-12-09): internal requests sent to 'السجل / Registry'. A
   * request opens (&request=<id>) as 'مسودة صادرة رسمية': الموضوع, النص, 'نوع المستند' (required), ملاحظات, سري,
   * 'المجلد' (required), 'إضافة مرفق', 'تسجيل الصادر' and 'حفظ المسودة'. There is no recipient: it is added when sending.
   */
  readonly registerRequestButton = this.page.locator('main').getByRole('button', { name: 'تسجيل الصادر', exact: true });

  async openRegistryRequests(): Promise<void> {
    await this.visit('/secretary/register?folder=RegistryRequests');
    await expect(this.page.getByRole('heading', { name: 'بانتظار التسجيل' }).first()).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  async openRegistryRequest(requestId: number): Promise<void> {
    await this.visit(`/secretary/register?folder=RegistryRequests&request=${requestId}`);
    await expect(this.registerRequestButton).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  /**
   * Registers the open request as outgoing: attaches the files first (the first upload saves the draft and the form
   * stops answering, so the request is opened again - the draft keeps the file), then 'نوع المستند', 'المجلد' and
   * 'تسجيل الصادر' (POST /registry/requests/{id}/finalize answers the reference, e.g. '2026/328/O').
   */
  async registerRequest(requestId: number, { type, folder, files = [] }: { type: string; folder: string; files?: string[] }): Promise<{ status: number; reference?: string; error?: string }> {
    const main = this.page.locator('main');
    if (files.length) {
      const chooser = this.page.waitForEvent('filechooser');
      const uploaded = this.page.waitForResponse((answer) => /\/registry\/requests\/\d+\/official-draft\/attachments$/.test(answer.url()) && answer.request().method() === 'POST', { timeout: acmTimeouts.apiCall });
      await main.getByText('إضافة مرفق', { exact: true }).click();
      await (await chooser).setFiles(files);
      await uploaded;
      await this.openRegistryRequest(requestId);
    }
    await main.getByRole('combobox', { name: 'نوع المستند' }).selectOption({ label: type });
    await main.getByRole('combobox', { name: 'المجلد' }).click();
    await this.page.locator('[role="option"]').filter({ hasText: folder }).first().click();
    const [answer] = await Promise.all([
      this.page.waitForResponse((response) => /\/registry\/requests\/\d+\/finalize$/.test(response.url()) && response.request().method() === 'POST', { timeout: acmTimeouts.apiCall }),
      this.registerRequestButton.click(),
    ]);
    const body = (await answer.json().catch(() => ({}))) as { value?: string; errorMessage?: string };
    return { status: answer.status(), reference: typeof body.value === 'string' ? body.value : undefined, error: body.errorMessage };
  }

  /**
   * Opens a folder when the account may open 'المخاطبات الرسمية'; false when the screen refuses it («لا تملك صلاحية
   * الوصول إلى هذه الشاشة», no list call - e.g. 'مشغل' without register:view, seen 2026-12-21).
   */
  async openFolderIfAllowed(folder: RegisterFolder): Promise<boolean> {
    const refused = this.page.getByText('لا تملك صلاحية الوصول إلى هذه الشاشة').first();
    const listed = this.waitForList().then(() => true).catch(() => false);
    await this.visit(`/secretary/register?folder=${folder}`);
    const allowed = await Promise.race([listed, refused.waitFor({ timeout: acmTimeouts.pageLoad }).then(() => false)]);
    if (allowed) {
      await expect(this.searchBox).toBeVisible({ timeout: acmTimeouts.pageLoad });
    }
    return allowed;
  }

  async openFolder(folder: RegisterFolder): Promise<void> {
    await Promise.all([this.waitForList(), this.visit(`/secretary/register?folder=${folder}`)]);
    await expect(this.searchBox).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  /** Opens a record of a folder by its document id, and waits for its details. */
  /**
   * 'توجيه داخلي' of the opened unclassified record (dialog seen live 2026-12-09: 'إلى *', 'إضافة نسخة', 'إضافة نسخة مخفية',
   * 'المجلد *', 'ملاحظة اختيارية'). The screen then sends POST /registry/incoming/{id}/route (no folder in it) and, for the
   * folder, POST /correspondence/{id}/archive. Returns the route's answer and whether the dialog closed.
   */
  async routeInternally(recipient: string, folder: string): Promise<{ routeStatus?: number; archiveStatus?: number; dialogClosed: boolean; shownMessage: string }> {
    await this.routeInternallyButton.click();
    const dialog = this.page.getByRole('dialog').filter({ hasText: 'توجيه داخلي' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('combobox', { name: /^إلى/ }).click();
    await this.page.keyboard.type(recipient);
    const escaped = recipient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await this.page.locator('[role="option"]').filter({ hasText: new RegExp(`^\\s*${escaped}`) }).first().click();
    await this.page.keyboard.press('Escape');
    await dialog.getByRole('combobox', { name: 'المجلد' }).click();
    await this.page.locator('[role="option"]').filter({ hasText: folder }).first().click();
    let archiveStatus: number | undefined;
    const archiveWatch = (answer: Response): void => {
      if (/\/correspondence\/\d+\/archive$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST') archiveStatus = answer.status();
    };
    this.page.on('response', archiveWatch);
    const [route] = await Promise.all([
      this.page.waitForResponse((answer) => /\/registry\/incoming\/\d+\/route$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST', { timeout: acmTimeouts.pageLoad }).catch(() => undefined),
      dialog.getByRole('button', { name: 'توجيه داخلي', exact: true }).click(),
    ]);
    // the dialog closes on success; the archive call follows the route (none is made for some folders: wait a little)
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
    if (archiveStatus === undefined) {
      await this.page.waitForResponse((answer) => /\/correspondence\/\d+\/archive$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST', { timeout: 5_000 }).catch(() => undefined);
    }
    this.page.off('response', archiveWatch);
    const dialogClosed = !(await dialog.isVisible().catch(() => false));
    const shownMessage = (await this.page.locator('[role="alert"], [role="status"], .toast, [data-sonner-toast]').allInnerTexts().catch(() => [])).join(' | ').trim();
    return { routeStatus: route?.status(), archiveStatus, dialogClosed, shownMessage };
  }

  async openRecord(folder: RegisterFolder, documentId: number): Promise<void> {
    await this.visit(`/secretary/register?folder=${folder}&focus=${documentId}`);
    await expect(this.details.getByText('تفاصيل الرسالة').first().or(this.details.getByText(`#${documentId}`).first()).first()).toBeVisible({
      timeout: acmTimeouts.pageLoad,
    });
  }

  /** Types in the search box and waits for the list the server answers. */
  async search(text: string): Promise<void> {
    await Promise.all([this.waitForList(), this.searchBox.fill(text)]);
  }

  /** The list row of a record, by (a part of) its subject. */
  row(subject: string): Locator {
    return this.rows.filter({ hasText: subject });
  }

  /** The subjects of the rows shown now. */
  async listedSubjects(): Promise<string[]> {
    return this.rows.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText));
  }

  /** A value of 'تفاصيل الرسالة' of the opened record, e.g. detailValue('النوع') -> 'خطاب'. */
  async detailValue(label: string): Promise<string> {
    const text = await this.details.innerText();
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const found = text.split('تفاصيل الرسالة').pop()?.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\n([^\\n]+)`))?.[1]?.trim();
    expect(found, `'${label}' in 'تفاصيل الرسالة'`).toBeTruthy();
    return found as string;
  }

  /** The reference number the opened record shows (YYYY/N/I, YYYY/N/O ...), or '' when it has none yet. */
  async referenceNumber(): Promise<string> {
    const text = await this.details.innerText();
    return text.match(/\b\d{4}\/\d+\/[A-Z]\b/)?.[0] ?? '';
  }

  /** Opens the 'تصفية' dialog, picks radio values by their labels and closes it. */
  async filter(choices: string[], range?: { from?: string; to?: string }): Promise<void> {
    await this.filterButton.click();
    const dialog = this.page.getByRole('dialog');
    for (const choice of choices) {
      const radio = dialog.getByRole('radio', { name: choice, exact: true });
      await radio.click();
      await expect(radio).toHaveAttribute('aria-checked', 'true');
    }
    if (range?.from) {
      await dialog.locator('#filter-date-from').fill(range.from);
    }
    if (range?.to) {
      await dialog.locator('#filter-date-to').fill(range.to);
    }
    // The list may answer each change or only the last one: wait briefly for an answer, then for the list to settle
    const answered = this.waitForList(5_000).catch(() => undefined);
    await this.page.keyboard.press('Escape');
    await answered;
    await expect(this.rows.first().or(this.page.getByText(/لا توجد|لا نتائج/).first()).first()).toBeVisible();
  }

  /** Sorts by a column header ('الموضوع', 'الرقم المرجعي', 'التاريخ'). */
  async sortBy(column: string): Promise<void> {
    const answered = this.waitForList(5_000).catch(() => undefined);
    await this.page.getByRole('button', { name: `ترتيب حسب ${column}` }).click();
    await answered;
  }

  /** Waits for the list the server answers (GET /api/acm/correspondence?...). */
  waitForList(timeout: number = acmTimeouts.pageLoad): Promise<unknown> {
    return this.page.waitForResponse((answer) => /\/api\/acm\/correspondence\?/.test(answer.url()) && answer.request().method() === 'GET', { timeout });
  }
}
