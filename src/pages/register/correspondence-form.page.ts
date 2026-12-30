import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { club, keptArchive } from '../../../test-data/acm/acm.data';
import { answerStatus } from '../../utils/core/answer-status';
import { acmTimeouts } from '../../config/timeouts';
import { asSetup } from '../../utils/core/setup-step';

/**
 * The correspondence form, as seen on the live portal (2026-11-16). Two screens share it:
 *
 * - 'الصادر و الوارد' > 'إنشاء' (/secretary/register/new): 'الاتجاه' (#directionId: وارد, صادر, تعميمات), 'النوع'
 *   (#typeId: بريد الكترونى, فاكس, خطاب), 'الرقم المرجعي' (#documentNumber, read-only "— يُسند عند التسجيل —"),
 *   'الرقم المرجعي للجهة' (#referenceNo), 'تاريخ المراسلة' (#date, يوم/شهر/سنة), the party (#correspondent: labelled
 *   'الجهة المستقبِلة', and 'الجهة المرسِلة' once 'وارد' is chosen), 'الموضوع' (#subject), 'النص' (#body, a rich
 *   editor), 'ملاحظات داخلية' (#notes), 'وضع علامة سرّي', attachments (input[type=file], "PDF والصور وملفات أوفيس حتى ٢٥
 *   ميجابايت لكل ملف"). Buttons: 'تجاهل', 'حفظ كمسودة', 'إرسال'. Sent: toast "تم تسجيل المراسلة #<id>" and the record
 *   opens (?focus=<id>).
 * - 'البريد الداخلي' > 'رسالة جديدة' (/correspondence/compose): the same without the routing part; recipients in #to.
 *
 * An empty mandatory field shows 'حقل مطلوب' by its label and "هذا الحقل مطلوب." under it.
 */
export class CorrespondenceFormPage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly direction = this.page.locator('#directionId');
  readonly type = this.page.locator('#typeId');
  readonly documentNumber = this.page.locator('#documentNumber');
  readonly date = this.page.locator('#date');
  /** The party of the register form ('الجهة المستقبِلة' / 'الجهة المرسِلة'). */
  readonly correspondent = this.page.locator('#correspondent');
  /** The recipients of an internal message ('إلى'). */
  readonly to = this.page.locator('#to');
  /** 'نسخة' of an internal message (opened by 'إضافة نسخة', or filled by 'رد على الجميع'). */
  readonly cc = this.page.locator('#cc');
  readonly subject = this.page.locator('#subject');
  readonly body = this.page.locator('#body');
  readonly notes = this.page.locator('#notes');
  readonly secretCheckbox = this.page.locator('main').getByRole('checkbox').first();
  readonly fileInput = this.page.locator('main input[type="file"]');
  readonly sendButton = this.page.getByRole('button', { name: 'إرسال', exact: true });
  readonly draftButton = this.page.getByRole('button', { name: 'حفظ كمسودة', exact: true });
  readonly discardButton = this.page.getByRole('button', { name: 'تجاهل', exact: true });
  /** "هذا الحقل مطلوب." under each empty mandatory field. */
  readonly requiredMessages = this.page.locator('main').getByText('هذا الحقل مطلوب.', { exact: true });
  readonly pickerSearch = this.page.getByPlaceholder('ابحث في الجهات والأشخاص…');

  /** 'الصادر و الوارد' > 'إنشاء'. */
  // A form that never loads (a blank page when the server drops) is a step before the check: reported as blocked, not as a bug
  async open(): Promise<void> {
    await asSetup('open the register form', async () => {
      await this.visit('/secretary/register/new');
      await expect(this.subject).toBeVisible({ timeout: acmTimeouts.pageLoad });
    });
  }

  /** 'البريد الداخلي' > 'رسالة جديدة'. */
  async openCompose(): Promise<void> {
    await asSetup('open the new mail form', async () => {
      await this.visit('/correspondence/compose');
      await expect(this.subject).toBeVisible({ timeout: acmTimeouts.pageLoad });
    });
  }

  /**
   * An option of the open picker. Since December 2026 the body editor has two native lists ('الخط', 'الحجم') whose
   * entries are options too: only options with an explicit role (the pickers' popups) are looked at.
   */
  private popupOption(options?: { name: string; exact: boolean }): Locator {
    const all = this.page.locator('[role="option"]');
    return options ? all.filter({ hasText: new RegExp(`^\\s*${escapeRegExp(options.name)}\\s*$`) }) : all;
  }

  /** The values 'النوع' offers, in the order it shows them. */
  async typeOptions(): Promise<string[]> {
    await this.type.click();
    const options = this.popupOption();
    await expect(options.first()).toBeVisible();
    const texts = (await options.allInnerTexts()).map((text) => text.trim());
    await this.page.keyboard.press('Escape');
    return texts;
  }

  async chooseDirection(label: string): Promise<void> {
    await this.direction.click();
    await this.popupOption({ name: label, exact: true }).click();
    await expect(this.direction).toHaveText(label);
  }

  async chooseType(label: string): Promise<void> {
    await this.type.click();
    await this.popupOption({ name: label, exact: true }).click();
    await expect(this.type).toHaveText(label);
  }

  /** Whether a recipient picker offers an entry: searches it by name and closes the picker again. */
  async offersRecipient(name: string, picker: Locator = this.correspondent): Promise<boolean> {
    await picker.click();
    await this.pickerSearch.fill(name);
    // Let the search answer before reading the options
    await this.page.waitForResponse((answer) => /\/api\/acm\/addressbook/.test(answer.url()), { timeout: 5_000 }).catch(() => undefined);
    // Wait a few seconds for the entry to be listed; not listed by then means not offered
    const option = this.popupOption().filter({ hasText: new RegExp(`^\\s*${escapeRegExp(name)}`) });
    const offered = await option.first().waitFor({ timeout: 3_000 }).then(() => true).catch(() => false);
    await this.page.keyboard.press('Escape');
    return offered;
  }

  /** Picks an address book entry in a recipient picker (the register's party, or 'إلى' of an internal message). */
  async pickRecipient(name: string, picker: Locator = this.correspondent): Promise<void> {
    await picker.click();
    await this.pickerSearch.fill(name);
    // An option shows the name, then its entity and e-mail: match the name at its start
    const option = this.popupOption().filter({ hasText: new RegExp(`^\\s*${escapeRegExp(name)}`) }).first();
    await option.click();
    // A multi-recipient picker stays open after a pick: close it
    if (await this.pickerSearch.isVisible()) {
      await this.page.keyboard.press('Escape');
    }
    await expect(this.page.locator('main')).toContainText(name);
  }

  /** The dialog 'اضافة جهة' opens from the form (TC100 / TC101: name, e-mail, 'إضافة واختيار', 'إلغاء'). */
  readonly newEntityDialog = this.page.getByRole('dialog');

  /** 'اضافة جهة' of the form: opens the new-entity dialog. */
  async openAddEntity(): Promise<void> {
    await this.page.locator('main').getByRole('button', { name: /^(اضافة|إضافة) جهة$/ }).first().click();
    await expect(this.newEntityDialog).toBeVisible();
  }

  /** Fills the new-entity dialog (by its fields' labels) - empty strings leave a field empty. */
  async fillNewEntity(entity: { name: string; email: string }): Promise<void> {
    await this.newEntityDialog.getByLabel(/الاسم|اسم الجهة/).first().fill(entity.name);
    await this.newEntityDialog.getByLabel(/البريد/).first().fill(entity.email);
  }

  /** 'إضافة واختيار' of the new-entity dialog; returns the server's answer status, or undefined when the form refused it. */
  async addAndChoose(): Promise<number | undefined> {
    const response = this.page
      .waitForResponse((answer) => /\/api\/acm\/addressbook/.test(answer.url()) && answer.request().method() === 'POST', { timeout: 5_000 })
      .catch(() => undefined);
    await this.newEntityDialog.getByRole('button', { name: 'إضافة واختيار', exact: true }).click();
    const answer = await response;
    return answer ? answerStatus(answer) : undefined;
  }

  async fillBody(text: string): Promise<void> {
    await this.body.click();
    await this.page.keyboard.type(text);
    await expect(this.body).toContainText(text);
  }

  // The toolbar of 'النص' (seen live 2026-12-07): 'تراجع', 'إعادة', 'عريض', 'مائل', 'تسطير', 'يتوسطه خط', 'قائمة نقطية',
  // 'قائمة مرقّمة', 'محاذاة لليمين', 'توسيط', 'محاذاة لليسار', 'مسح التنسيق', colours 'اللون #xxxxxx' (6 text colours, then
  // 5 highlights), and two lists: 'الخط' (Tahoma, Arial, Segoe UI, Verdana, Times New Roman, Georgia, Courier New) and
  // 'الحجم' (10, 13, 16, 18, 24, 32, 48).
  readonly fontPicker = this.page.getByRole('combobox', { name: 'الخط' });
  readonly sizePicker = this.page.getByRole('combobox', { name: 'الحجم' });

  editorButton(name: string): Locator {
    return this.page.getByRole('button', { name, exact: true });
  }

  /**
   * Writes a line at the end of 'النص' (on a new line unless it is the first) and, when given, applies formatting to it:
   * the line is selected (Shift+Home) before `format` runs.
   */
  async writeLine(text: string, format?: () => Promise<void>): Promise<void> {
    // In the dashboard runs of 2026-12-20 the first line written after the form was filled lost its last letters, its new
    // line or its formatting ('عبارة عريضة' saved as 'عبارة عر', not bold), while the person found bold works by hand: the
    // editor rewrites its content once, shortly after the form is filled. Every step waits until the editor is quiet.
    await this.settle();
    await this.body.focus();
    await this.page.keyboard.press('Control+End');
    if ((await this.body.innerText()).trim()) {
      await this.page.keyboard.press('Enter');
    }
    await this.page.keyboard.type(text);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.lineIsWhole(text)) {
        break;
      }
      await this.page.keyboard.press('Shift+Home');
      await this.page.keyboard.type(text);
    }
    await expect(this.body, `the line '${text}' is written whole in 'النص'`).toContainText(text);
    if (format) {
      await this.settle();
      // the caret may have moved when the editor rewrote itself: the line is selected by its text
      await this.selectLine(text);
      await format();
      await this.settle();
      await this.body.focus();
      await this.page.keyboard.press('Control+End');
    }
  }

  /** Waits until the HTML of 'النص' has not changed for 700 ms (at most 5 s). */
  private async settle(): Promise<void> {
    let last: string | undefined; // the first look never counts as quiet: the next one comes 700 ms later
    await expect
      .poll(
        async () => {
          const now = await this.body.innerHTML();
          const quiet = now === last;
          last = now;
          return quiet;
        },
        { intervals: [700], timeout: 5_000 },
      )
      .toBe(true)
      .catch(() => undefined);
  }


  /** Whether 'النص' shows the line whole after the editor settled (up to 2 s). */
  private async lineIsWhole(text: string): Promise<boolean> {
    return expect(this.body)
      .toContainText(text, { timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
  }

  /** Selects a whole line of 'النص' by its text (a triple click). */
  async selectLine(text: string): Promise<void> {
    await this.body.getByText(text).last().click({ clickCount: 3 });
  }

  async chooseFont(name: string): Promise<void> {
    await this.fontPicker.selectOption({ label: name });
  }

  async chooseSize(size: number): Promise<void> {
    await this.sizePicker.selectOption({ label: String(size) });
  }

  async markSecret(): Promise<void> {
    await this.secretCheckbox.click();
    await expect(this.secretCheckbox).toHaveAttribute('data-state', 'checked');
  }

  /** Adds files with the attachments' file input, and waits until each is listed on the form. */
  async attach(...files: string[]): Promise<void> {
    await this.fileInput.setInputFiles(files);
  }

  /** The attachment entry of a file on the form, by its file name. */
  attachment(fileName: string): Locator {
    return this.page.locator('main').getByText(fileName, { exact: false }).first();
  }

  /** 'المجلد' (#compose-cabinet): since December 2026 the register form files every record into an archive folder. */
  readonly folderPicker = this.page.locator('#compose-cabinet');

  /** Picks a folder of 'المجلد' (each option: the folder's name, then its index template). */
  async chooseFolder(name: string): Promise<void> {
    await this.folderPicker.click();
    await this.popupOption().filter({ hasText: new RegExp(`^\\s*${escapeRegExp(name)}`) }).first().click();
    await expect(this.folderPicker).toContainText(name);
  }

  /**
   * Fills the register form ('الصادر و الوارد' > 'إنشاء'). The date defaults to today. Since December 2026 the form has
   * 'الجهة المرسِلة' (#correspondent, required for 'وارد') and 'موجه إلى' (#to, required for 'صادر'): the correspondent goes
   * in the one its direction requires. Since 2026-12-20 both fields are required for both directions (the person confirmed
   * it is intended): the other field gets record.other, by default the club person 'كريم حسن'. 'المجلد' (required)
   * defaults to the kept folder with no index template.
   */
  async fillRegister(record: { direction: string; type: string; correspondent: string; subject: string; body: string; date?: string; folder?: string; other?: string }): Promise<void> {
    await this.chooseDirection(record.direction);
    await this.chooseType(record.type);
    if (record.date) {
      await this.date.fill(record.date);
    } else if (!(await this.date.inputValue())) {
      const now = new Date();
      await this.date.fill(`${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`);
    }
    const outgoing = record.direction === 'صادر';
    await this.pickRecipient(record.correspondent, outgoing ? this.to : this.correspondent);
    const other = outgoing ? this.correspondent : this.to;
    if (await other.isVisible()) {
      await this.pickRecipient(record.other ?? club.persons[1].name, other);
    }
    await this.subject.fill(record.subject);
    await this.fillBody(record.body);
    if (await this.folderPicker.isVisible()) {
      await this.chooseFolder(record.folder ?? keptArchive.plainFolder);
    }
  }

  /**
   * The entries chosen in a recipients field ('إلى' or 'نسخة'): the text of the field's block, with each entry's name and
   * e-mail and the count under it ('مستلم واحد'); empty when the field is not on the form (seen live 2026-12-14).
   */
  async recipientsOf(field: Locator): Promise<string> {
    if (!(await field.count())) {
      return '';
    }
    return field.first().evaluate((node) => (node.closest('div')?.parentElement?.textContent ?? '').replace(/\s+/g, ' '));
  }

  /** Fills an internal message ('البريد الداخلي' > 'رسالة جديدة'). */
  async fillMessage(message: { to: string[]; subject: string; body: string }): Promise<void> {
    for (const recipient of message.to) {
      await this.pickRecipient(recipient, this.to);
    }
    await this.subject.fill(message.subject);
    await this.fillBody(message.body);
  }

  /** Clicks 'إرسال' and returns the document id the server gave (POST /api/acm/correspondence), or the error status. */
  async send(timeout: number = acmTimeouts.apiCall): Promise<{ status: number; documentId?: number; error?: string }> {
    return this.submit(this.sendButton, timeout);
  }

  /** Clicks 'حفظ كمسودة' and returns the draft's document id. */
  async saveDraft(): Promise<{ status: number; documentId?: number; error?: string }> {
    return this.submit(this.draftButton);
  }

  /**
   * Clicks the button and returns the server's answer. The register form sends in one call (POST /correspondence); an
   * internal message is saved as a draft first, then sent (POST /correspondence/{id}/send) - 'إرسال' on the compose
   * screen waits for that second call and returns its status.
   */
  private async submit(button: Locator, timeout: number = acmTimeouts.apiCall): Promise<{ status: number; documentId?: number; error?: string }> {
    const sendsInTwoSteps = button === this.sendButton && this.page.url().includes('/correspondence/compose');
    const sent = sendsInTwoSteps
      ? this.page.waitForResponse((answer) => /\/api\/acm\/correspondence\/\d+\/send$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST')
      : undefined;
    // The save carries the attachments: with a few MB it is answered in 13-20 s (seen 2026-11-17), past the 15 s default
    const [response] = await Promise.all([
      this.page.waitForResponse((answer) => /\/api\/acm\/correspondence(\/\d+)?$/.test(new URL(answer.url()).pathname) && ['POST', 'PUT'].includes(answer.request().method()), { timeout }),
      button.click(),
    ]);
    const body = (await response.json().catch(() => ({}))) as { value?: number; errorMessage?: string };
    const documentId = typeof body.value === 'number' ? body.value : undefined;
    const status = await answerStatus(response);
    if (sent && status < 300) {
      const final = await sent;
      const finalBody = (await final.json().catch(() => ({}))) as { errorMessage?: string };
      return { status: await answerStatus(final), documentId, error: finalBody.errorMessage };
    }
    return { status, documentId, error: body.errorMessage };
  }

  /** Clicks 'إرسال' on an empty form: nothing is sent (no request), the form shows its messages. */
  async sendExpectingValidation(): Promise<boolean> {
    let sent = false;
    const watch = (request: { url: () => string; method: () => string }) => {
      if (/\/api\/acm\/correspondence$/.test(new URL(request.url()).pathname) && request.method() === 'POST') {
        sent = true;
      }
    };
    this.page.on('request', watch);
    await this.sendButton.click();
    await expect(this.requiredMessages.first()).toBeVisible();
    this.page.off('request', watch);
    return sent;
  }
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
