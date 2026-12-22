import type { Download, Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { acmTimeouts } from '../../config/timeouts';

/**
 * 'التقارير' (/secretary/reports), as seen on the live portal (2026-11-16): 'التقرير' (#report-picker, default
 * 'سجل الوارد'), 'صيغة الإخراج' (#format-picker, default PDF), 'من تاريخ' (#report-from), 'إلى تاريخ' (#report-to),
 * 'معاينة', 'تنزيل'. Other reports add their own parameters under the picker.
 */
export class ReportsPage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly reportPicker = this.page.locator('#report-picker');
  readonly formatPicker = this.page.locator('#format-picker');
  readonly from = this.page.locator('#report-from');
  readonly to = this.page.locator('#report-to');
  readonly previewButton = this.page.getByRole('button', { name: 'معاينة', exact: true });
  readonly downloadButton = this.page.getByRole('button', { name: 'تنزيل', exact: true });
  /**
   * Where the preview is shown: since December 2026 a region 'معاينة التقرير' under the form ("تُعرض المعاينة بصيغة PDF؛
   * ويُنزَّل الملف بالصيغة المختارة.") with its own 'تنزيل' and 'إغلاق' (until then a dialog).
   */
  readonly preview = this.page.getByRole('region', { name: 'معاينة التقرير' }).or(this.page.getByRole('dialog')).first();
  readonly closePreviewButton = this.preview.getByRole('button', { name: 'إغلاق' });
  /**
   * The entity filter of 'مؤشرات الأداء': since December 2026 'الجهات' (#report-unit, 'كل الجهات المتاحة لك' or one entity,
   * a searchable list 'ابحث عن جهة…'); until then 'الوحدة' with 'كل الوحدات المتاحة لك'.
   */
  readonly unitPicker = this.page.locator('#report-unit');

  /** The texts of a picker's options (the list is closed again). */
  async optionsOf(picker: 'report' | 'format' | 'unit'): Promise<string[]> {
    const control = picker === 'report' ? this.reportPicker : picker === 'format' ? this.formatPicker : this.unitPicker;
    await control.click();
    await expect(this.page.getByRole('option').first()).toBeVisible();
    if (picker === 'unit') {
      // 'الجهات' opens with 'كل الجهات المتاحة لك' alone and loads the entities a moment later (seen live 2026-12-20)
      await expect.poll(() => this.page.getByRole('option').count(), { timeout: 10_000 }).toBeGreaterThan(1).catch(() => undefined);
    }
    const options = (await this.page.getByRole('option').allInnerTexts()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape');
    return options;
  }

  /** The messages shown under the period (e.g. "أدخل تاريخ البداية وتاريخ النهاية."). */
  periodMessage(text: string | RegExp) {
    return this.page.locator('main').getByText(text).first();
  }

  async chooseUnit(name: string): Promise<void> {
    await this.unitPicker.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  async closePreview(): Promise<void> {
    if (await this.closePreviewButton.isVisible()) {
      await this.closePreviewButton.click();
    }
  }

  /** Every row of a downloaded Excel report as cell texts (row 1 the period, row 2 the count, then the header and the lines). */
  async rowsOf(download: Download): Promise<string[][]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await download.path());
    const rows: string[][] = [];
    workbook.worksheets[0].eachRow((row) => {
      rows.push((row.values as unknown[]).slice(1).map((cell) => (cell === null || cell === undefined ? '' : String(cell).trim())));
    });
    return rows;
  }

  async open(): Promise<void> {
    await this.visit('/secretary/reports');
    await expect(this.reportPicker).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  async chooseReport(name: string): Promise<void> {
    await this.reportPicker.click();
    await this.page.getByRole('option', { name, exact: true }).click();
    await expect(this.reportPicker).toHaveText(name);
  }

  async chooseFormat(name: string): Promise<void> {
    await this.formatPicker.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  async period(from: string, to: string): Promise<void> {
    await this.from.fill(from);
    await this.to.fill(to);
  }

  /** Clicks 'معاينة'; returns the report request's status, or undefined when nothing was sent (the form keeps 'معاينة' disabled while its parameters are invalid). */
  async runPreview(): Promise<number | undefined> {
    // GET /api/acm/reports/<report>/export?Format=Pdf&From=..&To=.. - none is sent when the form refuses the parameters
    if (await this.previewButton.isDisabled()) {
      return undefined;
    }
    const response = this.page.waitForResponse((answer) => answer.url().includes('/api/acm/reports'), { timeout: 15_000 }).catch(() => undefined);
    await this.previewButton.click();
    return (await response)?.status();
  }

  // 'تتبّع مسار المستند': 'رقم المستند' - the record's id ("رقم قيد المستند"); 'معاينة' stays disabled until it is given
  readonly documentId = this.page.locator('#report-document-id');

  // 'نشاط المستخدم' has its own form (seen live 2026-11-17): 'المستخدم' (#activity-user, a searchable list), 'نوع الإجراء',
  // 'صيغة الإخراج' (default إكسل), the period, and 'عرض النشاط', which lists the actions in the page under
  // "النشاط المسجّل للمستخدم <name>" (GET /api/acm/reports/user-activity?UserName=..).
  readonly activityUser = this.page.locator('#activity-user');
  readonly activityResult = this.page.getByText(/النشاط المسجّل للمستخدم/).first();

  /** Picks the user (the first one when none is named) and clicks 'عرض النشاط'; returns the answer's status. */
  async showActivity(user?: string): Promise<number | undefined> {
    await this.activityUser.click();
    const option = user ? this.page.getByRole('option').filter({ hasText: user }) : this.page.getByRole('option');
    await option.first().click();
    const response = this.page.waitForResponse((answer) => answer.url().includes('/api/acm/reports/user-activity'), { timeout: 15_000 }).catch(() => undefined);
    await this.page.getByRole('button', { name: 'عرض النشاط', exact: true }).click();
    return (await response)?.status();
  }

  /**
   * The row of an entity in a downloaded 'معدل التشغيل' Excel file (seen live 2026-11-17: a sheet 'معدل التشغيل', the
   * period on row 1, the header on row 3 - م, الجهة, وارد عام, صادر عام, مراسلات واردة, مراسلات صادرة, الإجمالي - then one
   * row per entity). Returns the figures by column name, or undefined when the entity is not listed.
   */
  async throughputRow(download: Download, entity: string): Promise<Record<string, number> | undefined> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await download.path());
    const sheet = workbook.worksheets[0];
    let header: string[] = [];
    let found: Record<string, number> | undefined;
    sheet.eachRow((row) => {
      const cells = (row.values as unknown[]).slice(1).map((cell) => (cell === null || cell === undefined ? '' : String(cell).trim()));
      if (cells.includes('الجهة')) {
        header = cells;
      } else if (header.length && cells[header.indexOf('الجهة')] === entity) {
        found = Object.fromEntries(header.map((name, index) => [name, Number(cells[index])]).filter(([name]) => name && name !== 'الجهة' && name !== 'م'));
      }
    });
    return found;
  }

  async download(): Promise<Download> {
    const [download] = await Promise.all([this.page.waitForEvent('download', { timeout: acmTimeouts.pageLoad }), this.downloadButton.first().click()]);
    return download;
  }
}
