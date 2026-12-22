import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { BasePage } from '../base.page';
import { acmTimeouts } from '../../config/timeouts';

/**
 * 'الإدارة' > 'سجل التدقيق' (/secretary/admin/audit), as seen on the live portal (2026-12-16). Filters: 'اسم المستخدم'
 * (the start of the user name), 'الحدث' ('كل الأحداث' and every event), 'الرقم المرجعي أو المعرّف كاملًا', 'النتيجة'
 * ('كل النتائج', 'ناجح', 'فاشل', 'مرفوض'), 'من تاريخ' / 'إلى تاريخ' (يوم/شهر/سنة) and 'مسح'. The table: 'التاريخ والوقت',
 * 'المستخدم', 'الحدث', 'معرّف العنصر', 'عرض التفاصيل' - 25 a page. Every change of a filter reloads the list through
 * GET /api/audit/SearchAudits (UserName, EventTypes, ObjectReferenceId, Outcomes, DtFrom, DtTo). 'عرض التفاصيل' opens
 * 'تفاصيل الحدث': التاريخ والوقت, المستخدم, الخدمة, الحدث, نوع العنصر, معرّف العنصر, الحقول المتغيّرة, 'إغلاق'.
 */
export class AuditPage extends BasePage {
  constructor(page: Page) {
    super(page, 'acm');
  }

  readonly main = this.page.locator('main');
  readonly user = this.main.getByPlaceholder('بداية اسم المستخدم');
  readonly event = this.main.getByRole('combobox', { name: 'الحدث' });
  readonly reference = this.main.getByPlaceholder('الرقم المرجعي أو المعرّف كاملًا');
  readonly outcome = this.main.getByRole('combobox', { name: 'النتيجة' });
  readonly from = this.main.getByLabel('من تاريخ').first();
  readonly to = this.main.getByLabel('إلى تاريخ').first();
  readonly clearButton = this.main.getByRole('button', { name: 'مسح', exact: true });
  readonly rows = this.main.locator('tbody tr');
  readonly nextPageButton = this.main.getByRole('button', { name: 'الصفحة التالية' });
  readonly details = this.page.getByRole('dialog').filter({ hasText: 'تفاصيل الحدث' });

  /** The query string of the last list the screen asked for (decoded), e.g. "UserName=x&EventTypes=Successlogin". */
  lastQuery = '';

  async open(): Promise<void> {
    this.page.on('request', (sent) => {
      if (sent.url().includes('/api/audit/SearchAudits')) {
        this.lastQuery = decodeURIComponent(sent.url().split('?')[1] ?? '');
      }
    });
    await Promise.all([this.waitForList(), this.visit('/secretary/admin/audit')]);
    await expect(this.event).toBeVisible({ timeout: acmTimeouts.pageLoad });
  }

  /** Goes to the screen's address without waiting for its list (for a user who may be refused). */
  async openByAddress(): Promise<void> {
    await this.visit('/secretary/admin/audit');
    await this.page.waitForLoadState('networkidle').catch(() => undefined);
  }

  /** The events 'الحدث' offers, in its order. */
  async eventOptions(): Promise<string[]> {
    return this.optionsOf(this.event);
  }

  /** The outcomes 'النتيجة' offers, in its order. */
  async outcomeOptions(): Promise<string[]> {
    return this.optionsOf(this.outcome);
  }

  private async optionsOf(box: Locator): Promise<string[]> {
    await box.click();
    const options = (await this.page.getByRole('option').allInnerTexts()).map((text) => text.trim());
    await this.page.keyboard.press('Escape');
    return options;
  }

  /** Sets the filters given (dates as dd/mm/yyyy); each one reloads the list. */
  async filter({ user, event, reference, outcome, from, to }: { user?: string; event?: string; reference?: string; outcome?: string; from?: string; to?: string }): Promise<void> {
    if (event) {
      await this.event.click();
      await Promise.all([this.waitForList(), this.page.getByRole('option', { name: event, exact: true }).click()]);
    }
    if (outcome) {
      await this.outcome.click();
      await Promise.all([this.waitForList(), this.page.getByRole('option', { name: outcome, exact: true }).click()]);
    }
    if (from) {
      await Promise.all([this.waitForList(), this.from.fill(from).then(() => this.from.press('Tab'))]);
    }
    if (to) {
      await Promise.all([this.waitForList(), this.to.fill(to).then(() => this.to.press('Tab'))]);
    }
    if (reference !== undefined) {
      await Promise.all([this.waitForList(), this.reference.fill(reference)]);
    }
    if (user !== undefined) {
      await Promise.all([this.waitForList(), this.user.fill(user)]);
    }
  }

  /** 'مسح': every filter back to empty. */
  async clear(): Promise<void> {
    await Promise.all([this.waitForList(), this.clearButton.click()]);
  }

  /** What the filters show now: the text boxes' values and the two lists' chosen items. */
  async filterValues(): Promise<{ user: string; reference: string; from: string; to: string; event: string; outcome: string }> {
    return {
      user: await this.user.inputValue(),
      reference: await this.reference.inputValue(),
      from: await this.from.inputValue(),
      to: await this.to.inputValue(),
      event: (await this.event.innerText()).trim(),
      outcome: (await this.outcome.innerText()).trim(),
    };
  }

  /** The listed rows as cells: [date and time, user, event, object id]. */
  async rowCells(): Promise<string[][]> {
    const cells: string[][] = [];
    for (const row of await this.rows.all()) {
      cells.push((await row.locator('td').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()));
    }
    return cells.filter((row) => row.length >= 4);
  }

  async nextPage(): Promise<void> {
    await Promise.all([this.waitForList(), this.nextPageButton.click()]);
  }

  /** 'عرض التفاصيل' of the n-th listed row; answers the dialog's text. */
  async openDetails(index = 0): Promise<string> {
    await this.rows.nth(index).getByRole('button', { name: 'عرض التفاصيل' }).click();
    await expect(this.details).toBeVisible();
    // 'جارٍ تحميل تفاصيل الحدث…' first
    await expect(this.details).not.toContainText('جارٍ تحميل', { timeout: acmTimeouts.pageLoad });
    return (await this.details.innerText()).replace(/\s+/g, ' ');
  }

  async closeDetails(): Promise<void> {
    await this.details.getByRole('button', { name: 'إغلاق' }).first().click();
    await expect(this.details).toBeHidden();
  }

  /** The list's reload; a filter set to the value it already has sends none, so not getting one is not an error. */
  waitForList(): Promise<unknown> {
    return this.page
      .waitForResponse((answer) => answer.url().includes('/api/audit/SearchAudits') && answer.request().method() === 'GET', { timeout: 15_000 })
      .catch(() => undefined);
  }
}
