import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { acmTimeouts } from '../../config/timeouts';

/**
 * An index field as the sheet writes it: type 'نص', 'رقم', 'رقم عشري', 'تاريخ', 'قائمة' (with its options) or 'نعم/لا',
 * and the field's own settings when the sheet gives them: 'أقصى طول' (maxLength), 'نوع المدخلات' (mask), 'شكل البيانات'
 * (format - offered for 'حروف فقط' only), 'جدول القيم' (lookup, a list taking its values from a code table) and 'أقصى
 * قيمة' (maxValue, numbers).
 */
export type IndexField = {
  name: string;
  type: 'نص' | 'رقم' | 'رقم عشري' | 'تاريخ' | 'قائمة' | 'نعم/لا';
  mandatory: boolean;
  options?: readonly string[];
  maxLength?: number;
  mask?: string;
  format?: string;
  lookup?: string;
  maxValue?: number;
};

/** The portal's data type for a sheet type: 'قائمة' and 'نعم/لا' are 'كود (قائمة)' lists, 'رقم' a whole number. */
export const portalType: Record<IndexField['type'], string> = { نص: 'نص', رقم: 'رقم صحيح', 'رقم عشري': 'رقم عشري', تاريخ: 'تاريخ', قائمة: 'كود (قائمة)', 'نعم/لا': 'كود (قائمة)' };

/**
 * 'القوالب' (/secretary/templates), as seen on the live portal (2026-11-16, field settings 2026-12-07).
 *
 * List: 'قالب جديد' and one card (a button) per template: its name, description, its fields count ("3 حقول فهرسة",
 * "حقل فهرسة واحد", "لا حقول فهرسة") and folders count ("مجلدان", "لا مجلدات"). 'قالب جديد' opens a dialog
 * ('اسم القالب' #new-template-name, 'الوصف' #new-template-description - both required since December 2026: "الوصف إلزامي" -,
 * 'إنشاء') and then the template's page. 'تعديل القالب' opens the same dialog (#edit-template-name, #edit-template-description, 'حفظ').
 *
 * A template's page (/secretary/templates/<id>): 'رجوع', 'إضافة حقل', 'حفظ القالب' (enabled once changed), 'تعديل
 * القالب', 'حذف القالب'. Field N: 'التسمية' #f-N-label, 'النوع' #f-N-type (نص, كود (قائمة), تاريخ, رقم صحيح, رقم
 * عشري), 'إلزامي' (checkbox), and by type:
 *  - نص: 'أقصى طول' #f-N-maxlen, 'نوع المدخلات' #f-N-mask (بدون قناع, أرقام فقط, حروف فقط, أرقام وحروف) and, for 'حروف فقط'
 *    only, 'شكل البيانات' #f-N-format (محتوى نصي, رقم هاتف, بريد إلكتروني);
 *  - كود (قائمة): 'جدول القيم' #f-N-lookup ('بدون جدول قيم' or a code table: الأقسام, الأولوية, نوع الجهة, نوع الوثيقة) and,
 *    without a table, 'خيارات القائمة' ('إضافة خيار'; option K: 'القيمة' #f-N-optK-value, 'التسمية بالعربية' -ar,
 *    'بالإنجليزية' -en, 'حذف الخيار'; an option without its two names is refused: "يجب إدخال البيانات.");
 *  - تاريخ: 'أقصى طول'; رقم صحيح / رقم عشري: 'أقصى طول' and 'أقصى قيمة' #f-N-maxval.
 * 'معاينة' shows the form as it will be filled: each field with its hints ("بحد أقصى 20 حرفًا · المتوقع: حروف", "بحد أقصى
 * 500", "اكتب التاريخ بترتيب يوم ثم شهر ثم سنة، مثل ٢٥/١٢/٢٠٢٦."), '*' and 'مطلوب' on a required one, 'اختر قيمة' on a
 * list. The N of a saved template's ids is its own: read it from the field's 'التسمية' (fieldPart).
 * Folders are linked to a template from 'الأرشيف' > 'إدارة المجلد' (see ArchivePage.linkTemplate).
 */
export class TemplatesPage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly newTemplateButton = this.page.getByRole('button', { name: 'قالب جديد', exact: true });
  readonly dialog = this.page.getByRole('dialog');
  readonly addFieldButton = this.page.getByRole('button', { name: 'إضافة حقل', exact: true });
  readonly saveButton = this.page.getByRole('button', { name: 'حفظ القالب', exact: true });
  readonly deleteButton = this.page.getByRole('button', { name: 'حذف القالب', exact: true });
  readonly backButton = this.page.getByRole('button', { name: 'رجوع', exact: true });

  async open(): Promise<void> {
    await this.visit('/secretary/templates');
    await expect(this.newTemplateButton).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  /**
   * 'قالب جديد' with its fields ('حفظ القالب'). `folders` are linked from the archive, not here: the caller links them
   * (ArchivePage.linkTemplate). Ends on the template's page.
   */
  async createTemplate(template: { name: string; description?: string; fields: readonly IndexField[] }): Promise<void> {
    await this.newTemplateButton.click();
    await this.dialog.locator('#new-template-name').fill(template.name);
    // 'الوصف' is required: the name stands in when the sheet gives none
    await this.dialog.locator('#new-template-description').fill(template.description ?? template.name);
    await Promise.all([
      this.page.waitForResponse((answer) => /\/api\/acm\/templates$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'POST'),
      this.dialog.getByRole('button', { name: 'إنشاء', exact: true }).click(),
    ]);
    await expect(this.addFieldButton).toBeVisible();
    for (const field of template.fields) {
      await this.addField(field);
    }
    if (template.fields.length) {
      await this.save();
    }
  }

  /** Opens a template's page from the list. */
  async openTemplate(name: string): Promise<void> {
    await this.templateCard(name).click();
    await expect(this.addFieldButton).toBeVisible();
    await expect(this.page.locator('main')).toContainText(name);
  }

  /** Adds a field on the open template's page (not saved yet). */
  async addField(field: IndexField): Promise<void> {
    const before = await this.fieldLabels().count();
    await this.addFieldButton.click();
    await expect(this.fieldLabels()).toHaveCount(before + 1);
    // The new field is the last; its inputs share its id's prefix (f-3-label, f-3-type ... - a saved template numbers
    // its fields its own way, so the prefix is read, not assumed)
    const prefix = ((await this.fieldLabels().last().getAttribute('id')) ?? '').replace(/-label$/, '');
    const id = (part: string): Locator => this.page.locator(`#${prefix}-${part}`);
    await id('label').fill(field.name);
    await id('type').click();
    await this.page.getByRole('option', { name: portalType[field.type], exact: true }).click();
    await expect(id('type')).toHaveText(portalType[field.type]);
    if (field.mask) {
      await this.choose(id('mask'), field.mask);
    }
    if (field.format) {
      await this.choose(id('format'), field.format);
    }
    if (field.lookup) {
      await this.choose(id('lookup'), field.lookup);
    }
    if (field.maxLength !== undefined) {
      await id('maxlen').fill(String(field.maxLength));
    }
    if (field.maxValue !== undefined) {
      await id('maxval').fill(String(field.maxValue));
    }
    const options = field.type === 'نعم/لا' ? ['نعم', 'لا'] : [...(field.options ?? [])];
    for (const [order, value] of options.entries()) {
      await this.page.getByRole('button', { name: 'إضافة خيار', exact: true }).last().click();
      await id(`opt${order}-value`).fill(value);
      await id(`opt${order}-ar`).fill(value);
      await id(`opt${order}-en`).fill(value);
    }
    if (field.mandatory) {
      const mandatory = this.mandatoryOf(before);
      await mandatory.click();
      await expect(mandatory).toHaveAttribute('data-state', 'checked');
    }
  }

  /**
   * The 'التسمية' inputs of the template's fields, in their order: the inputs whose id ends in '-label' (a list's
   * options have inputs named 'التسمية بالعربية' / 'بالإنجليزية' too, with ids ending in -ar / -en).
   */
  fieldLabels(): Locator {
    return this.page.locator('main input[id$="-label"]');
  }

  /** A picker of a field (its 'النوع', 'نوع المدخلات', 'شكل البيانات', 'جدول القيم'): opens it and picks a choice. */
  async choose(picker: Locator, choice: string): Promise<void> {
    await picker.click();
    await this.page.getByRole('option', { name: choice, exact: true }).click();
    await expect(picker).toHaveText(choice);
  }

  /** The choices a field's picker offers (opened, read, closed). */
  async choicesOf(picker: Locator): Promise<string[]> {
    await picker.click();
    const options = this.page.getByRole('option');
    await expect(options.first()).toBeVisible();
    const texts = (await options.allInnerTexts()).map((text) => text.trim());
    await this.page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    return texts;
  }

  /**
   * A setting of the field at a position (0 = first), by the end of its id: 'label', 'type', 'maxlen', 'mask', 'format',
   * 'lookup', 'maxval', 'opt0-ar' ... (a saved template numbers its fields its own way: the prefix is read from the field).
   */
  async fieldPart(position: number, part: string): Promise<Locator> {
    const prefix = ((await this.fieldLabels().nth(position).getAttribute('id')) ?? '').replace(/-label$/, '');
    return this.page.locator(`#${prefix}-${part}`);
  }

  /** 'معاينة' (the form as it will be filled): the card around its heading (the nearest one holding a form control). */
  readonly preview = this.page
    .getByRole('heading', { name: 'معاينة', exact: true })
    .locator('xpath=ancestor::*[.//input or .//button[@role="combobox"] or .//*[@role="combobox"]][1]');

  /** The text of 'معاينة', one line per piece. */
  async previewText(): Promise<string> {
    await expect(this.preview, "'معاينة' on the template's page").toBeVisible();
    return (await this.preview.innerText()).replace(/^\s*معاينة/, '').replace(/\n+/g, '\n').trim();
  }

  /** A button of the field at a position (0 = first): 'تحريك لأعلى', 'تحريك لأسفل', 'حذف الحقل'. */
  fieldButton(position: number, name: 'تحريك لأعلى' | 'تحريك لأسفل' | 'حذف الحقل'): Locator {
    return this.page.locator('main li').filter({ has: this.page.locator('input[id$="-label"]') }).nth(position).getByRole('button', { name, exact: true });
  }

  /** A count a template's card shows: 'فهرسة' ("10 حقول فهرسة", "حقل فهرسة واحد") or 'مجلد' ("3 مجلدات", "مجلدان"). */
  cardCount(name: string, of: 'فهرسة' | 'مجلد'): Locator {
    return this.templateCard(name).getByText(new RegExp(of)).last();
  }

  /** 'تعديل القالب' of the open template: a new name and description, then 'حفظ'. */
  async editDetails(name: string, description: string): Promise<void> {
    await this.page.getByRole('button', { name: 'تعديل القالب', exact: true }).click();
    await this.dialog.locator('#edit-template-name').fill(name);
    await this.dialog.locator('#edit-template-description').fill(description);
    await Promise.all([
      this.page.waitForResponse((answer) => /\/api\/acm\/templates\/\d+$/.test(new URL(answer.url()).pathname) && answer.request().method() === 'PUT'),
      this.dialog.getByRole('button', { name: 'حفظ', exact: true }).click(),
    ]);
    await expect(this.dialog).toBeHidden();
  }

  /** The 'النوع' pickers of the template's fields, in their order. */
  fieldTypes(): Locator {
    return this.page.locator('main').getByRole('combobox', { name: 'النوع', exact: true });
  }

  /** The 'إلزامي' checkbox of the field at a position (0 = first). */
  mandatoryOf(position: number): Locator {
    return this.fieldLabels().nth(position).locator('xpath=ancestor::*[.//button[@role="checkbox"]][1]').getByRole('checkbox').first();
  }

  /** 'حفظ القالب', waiting for the server (PUT /templates/{id}/fields). */
  async save(): Promise<void> {
    const [response] = await Promise.all([
      this.page.waitForResponse((answer) => /\/api\/acm\/templates\/\d+\/fields$/.test(answer.url()) && answer.request().method() === 'PUT'),
      this.saveButton.click(),
    ]);
    expect(response.ok(), `the template should be saved: ${(await response.text()).slice(0, 200)}`).toBe(true);
  }

  /** Opens a template, adds a field and saves. */
  async addFieldToTemplate(templateName: string, field: IndexField): Promise<void> {
    await this.open();
    await this.openTemplate(templateName);
    await this.addField(field);
    await this.save();
  }

  /** 'حذف القالب' of a template, confirmed. */
  async deleteTemplate(name: string): Promise<void> {
    await this.open();
    await this.openTemplate(name);
    await this.deleteButton.click();
    const confirm = this.page.getByRole('alertdialog').or(this.dialog).first();
    await Promise.all([
      this.page.waitForResponse((answer) => /\/api\/acm\/templates\/\d+$/.test(answer.url()) && answer.request().method() === 'DELETE'),
      confirm.getByRole('button', { name: /^(حذف|حذف القالب|تأكيد)$/ }).last().click(),
    ]);
  }

  /** A template's card in the list, by its exact name (the card's text starts with it). */
  templateCard(name: string): Locator {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return this.page.locator('main').getByRole('button', { name: new RegExp(`^${escaped}(\\s|$)`) }).first();
  }

}
