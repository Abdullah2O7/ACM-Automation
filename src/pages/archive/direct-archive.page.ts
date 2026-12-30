import type { Locator, Page, Response } from '@playwright/test';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { acmTimeouts } from '../../config/timeouts';
import { escapeRegExp } from '../../utils/core/text';

/**
 * 'الأرشيف' > 'إضافة' (/secretary/archive/new): "إضافة ملف إلى الأرشيف" - archiving a document straight into a folder,
 * without a correspondence. As seen on the live portal (December 2026 build, read-only audit 2026-12-06):
 *
 * 'إلغاء', 'حفظ'; combobox 'نوع المستند' (بريد الكترونى / فاكس / خطاب); 'تاريخ الوثيقة' (dd/mm/yyyy, today by default);
 * 'الموضوع' (حقل مطلوب); combobox 'المجلد' (each option: the folder, then its template or "بدون نموذج"); the chosen
 * folder's template adds "حقول الفهرسة — <template>" with one field per index field ("<label> مطلوب" when mandatory,
 * lists are comboboxes "اختر قيمة"); 'المحتوى' (a rich editor); 'ملاحظات'; 'المرفقات' with a file input.
 * Empty 'حفظ': alerts "أدخل موضوع الوثيقة." and "اختر المجلد الذي يُحفَظ فيه الملف."; a mandatory index field left empty:
 * "لم تُدخل قيمة في: ...". Saving sends POST /api/acm/archive.
 */
export class DirectArchivePage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly main = this.page.getByRole('main');
  readonly heading = this.main.getByRole('heading', { name: 'إضافة ملف إلى الأرشيف' });
  readonly saveButton = this.main.getByRole('button', { name: /^\s*حفظ\s*$/ });
  // The page's own 'إلغاء' (the first: an attached file's row has one too)
  readonly cancelButton = this.main.getByRole('button', { name: /^\s*إلغاء\s*$/ }).first();
  readonly documentType = this.main.getByRole('combobox', { name: 'نوع المستند' });
  readonly documentDate = this.main.getByRole('textbox', { name: 'تاريخ الوثيقة' });
  readonly subject = this.main.getByRole('textbox', { name: /^الموضوع/ });
  readonly folder = this.main.getByRole('combobox', { name: 'المجلد' });
  readonly content = this.main.locator('[contenteditable="true"]').first();
  readonly notes = this.main.getByRole('textbox', { name: 'ملاحظات', exact: true });
  readonly fileInput = this.main.locator('input[type="file"]');
  readonly indexHeading = this.main.getByRole('heading', { name: /^حقول الفهرسة/ });
  readonly alerts = this.main.getByRole('alert');
  readonly subjectRequired = this.main.getByText('أدخل موضوع الوثيقة.');
  readonly folderRequired = this.main.getByText('اختر المجلد الذي يُحفَظ فيه الملف.');
  readonly missingIndexValues = this.page.getByText(/لم تُدخل قيمة في/).first();

  /** Opens the form (from a folder: its id preselects it). */
  async open(cabinetId?: number): Promise<void> {
    await this.visit(cabinetId ? `/secretary/archive/new?cabinet=${cabinetId}` : '/secretary/archive/new');
    await expect(this.heading).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  /** The folders 'المجلد' offers (their names, without the template shown next to each). */
  async folderNames(): Promise<string[]> {
    await this.folder.click();
    const options = this.page.getByRole('option');
    await expect(options.first()).toBeVisible();
    const names = await options.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? node.textContent ?? ''));
    await this.page.keyboard.press('Escape');
    return names.map((name) => name.trim());
  }

  async chooseFolder(name: string): Promise<void> {
    await this.folder.click();
    await this.page.getByRole('option', { name: new RegExp(`^${escapeRegExp(name)}`) }).first().click();
    await expect(this.folder).toContainText(name);
  }

  async chooseDocumentType(name: string): Promise<void> {
    await this.documentType.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  /** The values 'نوع المستند' offers, in their order. */
  async documentTypes(): Promise<string[]> {
    await this.documentType.click();
    const names = await this.page.getByRole('option').allInnerTexts();
    await this.page.keyboard.press('Escape');
    return names.map((name) => name.trim());
  }

  /** An index field of the chosen folder's template, by its label ("<label> مطلوب" for a mandatory one). */
  indexField(label: string): Locator {
    return this.main.getByRole('textbox', { name: new RegExp(`^${escapeRegExp(label)}( مطلوب)?$`) }).first();
  }

  indexList(label: string): Locator {
    return this.main.getByRole('combobox', { name: new RegExp(`^${escapeRegExp(label)}( مطلوب)?$`) }).first();
  }

  async chooseIndexValue(label: string, value: string): Promise<void> {
    await this.indexList(label).click();
    await this.page.getByRole('option', { name: value, exact: true }).click();
  }

  /** Types a value into an index field as a person does, then leaves the field. */
  async typeIndexValue(label: string, value: string): Promise<void> {
    await this.indexField(label).fill('');
    await this.indexField(label).pressSequentially(value);
    await this.indexField(label).blur();
  }

  /** The error under an index field, without its hint ("بحد أقصى 500", "المتوقع: رقم هاتف", "اكتب التاريخ بترتيب ..."). */
  async indexFieldErrors(label: string): Promise<string[]> {
    const texts = await this.indexField(label).evaluate((input) =>
      (input.getAttribute('aria-describedby') ?? '').split(/\s+/).map((id) => (id ? (document.getElementById(id)?.textContent ?? '') : '').trim()),
    );
    return texts.filter((text) => text && !/^(بحد أقصى|المتوقع|اكتب التاريخ)/.test(text));
  }

  /** 'حفظ' of data that should be refused: the server's answer, or undefined when nothing was sent within 5 seconds. */
  async trySave(): Promise<Response | undefined> {
    const isSave = (url: string, method: string): boolean => /\/api\/acm\/archive(\?|$)/.test(url) && method === 'POST';
    const sent = this.page.waitForRequest((request) => isSave(request.url(), request.method()), { timeout: 5_000 }).catch(() => undefined);
    await this.saveButton.click();
    return (await (await sent)?.response()) ?? undefined;
  }

  async attach(...files: string[]): Promise<void> {
    await this.fileInput.setInputFiles(files);
  }

  /** An attachment listed on the form, by its file name. */
  attachment(fileName: string): Locator {
    return this.main.getByText(fileName, { exact: false }).first();
  }

  /**
   * 'حفظ', waiting for the server's answer. Returns the answer, or undefined when the form sent nothing (it refused the
   * data itself - a required field or index value is missing).
   */
  async save(): Promise<Response | undefined> {
    // The attachments travel inside POST /archive itself (seen live 2026-12-06 evening): each row's progress bar is only
    // shown and never clears, so nothing waits for it. A large file makes the save itself slow.
    const answer = this.page
      .waitForResponse((response) => /\/api\/acm\/archive(\?|$)/.test(response.url()) && response.request().method() === 'POST', { timeout: 180_000 })
      .catch(() => undefined);
    await this.saveButton.click();
    return answer;
  }

  /** The id of the archived document from the server's answer to 'حفظ' ({status:'Ok', value: id}). */
  static async documentIdOf(answer: Response | undefined): Promise<number | undefined> {
    if (!answer || !answer.ok()) {
      return undefined;
    }
    const body = (await answer.json().catch(() => ({}))) as { value?: number | { documentId?: number } };
    return typeof body.value === 'number' ? body.value : body.value?.documentId;
  }
}
