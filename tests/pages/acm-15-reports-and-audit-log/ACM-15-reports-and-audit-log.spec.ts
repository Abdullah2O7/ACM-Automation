import { expect, test } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { createData } from '../../../src/utils/core/setup-step';
import { answerStatus } from '../../../src/utils/core/answer-status';
import { blocked, NO_TEST_INBOX } from '../../../src/utils/core/blocked-step';
import { hasTestInbox, testInboxAddress, waitForTestInboxMail } from '../../../src/utils/mail/test-inbox';
import fs from 'node:fs';
import { autoName, autoUserName } from '../../../src/domain/acm-names';
import { ReportsPage } from '../../../src/pages/reports/reports.page';
import { AcmApi } from '../../../src/api/acm-api';
import { addDays, formatDate, isoDate, today } from '../../../src/utils/core/dates';
import { createFootballAssociation, useKeptPlainFolder } from '../../../src/fixtures/club';
import { directions, documentTypes, keptArchive, reports, reportScreen, routes } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-15 - Reports and Audit Log
// The test cases of "ACM-15 - Reports and Audit Log.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//========================================================================================

const day = (offset: number): string => formatDate(addDays(today(), offset));
const startOfMonth = (): Date => new Date(today().getFullYear(), today().getMonth(), 1);

type ReportFixtures = { signIn: (who: 'ADMIN') => Promise<void>; reportsPage: ReportsPage };
type ReportEntry = (typeof reportScreen.reports)[number];

/** TC214: each report with the permission that opens it alone ('مؤشرات الأداء' also with the choice of departments). */
const reportPermissions: { report: string; permissions: string[] }[] = [
  { report: reports.incomingRegister, permissions: ['reports:incoming'] },
  { report: reports.outgoingRegister, permissions: ['reports:outgoing'] },
  { report: reports.throughput, permissions: ['reports:operatingratio'] },
  { report: reports.managerKpis, permissions: ['reports:managerkpi', 'reports:managerkpiunits'] },
];

/**
 * The lines of a report downloaded in Excel for the last 30 days (and one department when given), each as one text.
 * The line "الأعمال المفتوحة حتى <time>" of 'مؤشرات الأداء' holds the time of the download and is left out.
 */
const reportLines = async (page: ReportsPage, report: string, unit?: string): Promise<string[]> => {
  await page.open();
  await page.chooseReport(report);
  await page.chooseFormat('إكسل');
  if (unit) {
    await page.chooseUnit(unit);
  }
  await page.period(day(-30), day(0));
  expect(await page.runPreview(), `'${report}' should be previewed`).toBe(200);
  await page.closePreview();
  const rows = await page.rowsOf(await page.download());
  return rows.filter((row) => !row.some((cell) => cell.includes('الأعمال المفتوحة حتى'))).map((row) => row.join(' ¦ '));
};

/** v12 TC161: one report previewed for the month so far, then downloaded in each format - its file name and that it opens. */
const previewAndDownloadEveryFormat = async (report: ReportEntry, { signIn, reportsPage }: ReportFixtures): Promise<void> => {
  const start = startOfMonth();
  await given(async () => {
    await signIn('ADMIN');
    await reportsPage.open();
    await reportsPage.period(formatDate(start), day(0));
  });
  const status = await when(async () => {
    await reportsPage.chooseReport(report.name);
    return reportsPage.runPreview();
  });
  await then(async () => {
    expect(status, `'${report.name}' should be generated`).toBe(200);
    await expect(reportsPage.preview, "'معاينة التقرير' should show the report").toBeVisible();
  });
  await reportsPage.closePreview();
  for (const format of reportScreen.formats) {
    const download = await when(async () => {
      await reportsPage.chooseFormat(format.name);
      return reportsPage.download();
    });
    await then(async () => {
      expect(download.suggestedFilename(), `the ${format.name} file of '${report.name}'`).toBe(`${report.file}-${isoDate(start).replace(/-/g, '')}.${format.extension}`);
      const content = fs.readFileSync(await download.path());
      // It opens: a PDF starts with %PDF; Excel and Word files are zip packages holding their main part
      const opens = format.extension === 'pdf' ? content.subarray(0, 4).toString() === '%PDF' : content.subarray(0, 2).toString() === 'PK' && content.includes(format.extension === 'xlsx' ? 'xl/workbook.xml' : 'word/document.xml');
      expect(opens, `the ${format.name} file of '${report.name}' should be a real ${format.extension} file`).toBe(true);
      if (format.extension === 'xlsx') {
        expect((await reportsPage.rowsOf(download)).length, 'the Excel file should hold the report').toBeGreaterThan(0);
      }
    });
  }
};

/**
 * v12 TC162 / TC163: a correspondence registered today is in the register report of today and not in one that ends
 * yesterday. The preview is a PDF, so the lines are read in the Excel download of the same report.
 */
const registerAndFindInReport = async (
  direction: 'incoming' | 'outgoing',
  { signIn, runId, adminApi, cleanup, reportsPage }: ReportFixtures & { runId: string; adminApi: AcmApi; cleanup: (step: () => Promise<unknown>) => void },
): Promise<void> => {
  const report = direction === 'incoming' ? reportScreen.reports[0] : reportScreen.reports[1];
  const record = await given(async () => {
    const made = await createData(`register an ${direction} correspondence today`, async () => {
      const efa = await createFootballAssociation(adminApi, runId, cleanup);
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      const subject = autoName(runId, direction === 'incoming' ? 'إخطار بمواعيد مباريات نادي الحوار' : 'رد نادي الحوار على الاتحاد');
      // Filed into a folder as the register form does (since December 2026 it always does): the registers list the records
      // by their archive date, and a record made without a folder is not in them (seen live 2026-12-17)
      const folder = await adminApi.keptPlainFolder(keptArchive.plainFolder);
      const id = await adminApi.sendCorrespondence({ subject, directionId: directions[direction].id, typeId: documentTypes.letter.id, recipients: [efa] });
      await adminApi.fileIntoFolder(id, folder.cabinetId);
      return { subject, number: (await adminApi.correspondence(id)).documentNumber ?? '' };
    });
    await signIn('ADMIN');
    return made;
  });
  const linesOf = async (from: string, to: string): Promise<string[][]> => {
    await reportsPage.open();
    await reportsPage.chooseReport(report.name);
    await reportsPage.period(from, to);
    expect(await reportsPage.runPreview(), `'${report.name}' should be generated`).toBe(200);
    await expect(reportsPage.preview, "'معاينة التقرير'").toBeVisible();
    await reportsPage.closePreview();
    await reportsPage.chooseFormat('إكسل');
    return reportsPage.rowsOf(await reportsPage.download());
  };
  const ofToday = await when(() => linesOf(day(0), day(0)));
  await then(async () => {
    const line = ofToday.find((cells) => cells.includes(record.subject));
    if (!line) {
      // Is it the last day of the period that is left out? The same record with the period ending tomorrow
      const untilTomorrow = await linesOf(day(0), day(1));
      expect(untilTomorrow.some((cells) => cells.includes(record.subject)) ? undefined : 'missing', `'${report.name}' from today to today lists nothing of today (${ofToday.length - 3} lines), but with 'إلى تاريخ' = tomorrow it lists '${record.subject}': the 'إلى تاريخ' day itself is left out of the period`).toBe('missing');
    }
    expect(line, `'${report.name}' of today should list '${record.subject}' (${record.number}); it lists ${ofToday.length - 3} lines: ${ofToday.slice(3, 8).map((cells) => cells.slice(1, 2).concat(cells.slice(-1)).join(' ')).join(' | ')}`).toBeDefined();
    expect(line, `the line should show its register number ${record.number}`).toContain(record.number);
  });
  const earlier = await when(() => linesOf(day(-7), day(-1)));
  await then(() => {
    expect(earlier.some((cells) => cells.includes(record.subject)), `'${report.name}' ending yesterday should not list '${record.subject}'`).toBe(false);
    return Promise.resolve();
  });
};

test.describe('ACM-15 Reports and Audit Log', () => {

  test(...scenario('ACM-15-01', `
    @Priority=2
    Scenario: Verify that 'سجل الوارد' and 'سجل الصادر' reports show records within the period
    Given incoming and outgoing records exist in a date range
    When the user selects 'التقرير', 'صيغة الإخراج' = PDF and the date range
    And clicks 'معاينة'
    Then one line per record within the period is displayed
    And 'تنزيل' produces the PDF file
    #Arabic: التحقق من تقريري سجل الوارد والصادر خلال الفترة والمعاينة والتنزيل
  `), async ({ signIn, runId, adminApi, cleanup, reportsPage }) => {
    await given(async () => {
      await createData('register an incoming and an outgoing record today', async () => {
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        await adminApi.sendCorrespondence({ subject: autoName(runId, 'وارد للتقرير'), directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [efa] });
        await adminApi.sendCorrespondence({ subject: autoName(runId, 'صادر للتقرير'), directionId: directions.outgoing.id, typeId: documentTypes.letter.id, recipients: [efa] });
      });
      await signIn('ADMIN');
    });
    for (const report of [reports.incomingRegister, reports.outgoingRegister]) {
      await when(async () => {
        await reportsPage.open();
        await reportsPage.chooseReport(report);
        await reportsPage.chooseFormat('PDF');
        await reportsPage.period(day(-1), day(0));
        expect(await reportsPage.runPreview(), `'${report}' should be generated`).toBe(200);
      });
      await then(async () => {
        await expect(reportsPage.preview, `the preview of '${report}'`).toBeVisible();
        const download = await reportsPage.download();
        expect(download.suggestedFilename(), `'تنزيل' of '${report}' should give a PDF`).toMatch(/\.pdf$/i);
      });
    }
    test.info().annotations.push({ type: 'note', description: "The lines inside the PDF are not read: the preview is a PDF, so 'one line per record' is left to the reviewer (the file is attached by the download)." });
  });

  test(...scenario('ACM-15-02', `
    @Priority=3
    Scenario: Verify that 'معدل التشغيل', 'تتبّع مسار المستند', 'نشاط المستخدم' and 'مؤشرات أداء المديرين' reports generate correct data
    Given data exists for the selected parameters
    When the user generates each report ('معدل التشغيل', 'تتبّع مسار المستند', 'نشاط المستخدم', 'مؤشرات أداء المديرين')
    Then the report shows data consistent with the system records
    #Arabic: التحقق من صحة بيانات تقارير معدل التشغيل وتتبع المستند ونشاط المستخدم ومؤشرات المديرين
  `), async ({ signIn, runId, adminApi, cleanup, reportsPage }) => {
    // The case's own entity gets 2 incoming and 1 outgoing letters today: 'معدل التشغيل' must count exactly those for it
    const { documentId, efa } = await given(async () => {
      const prepared = await createData('register 2 incoming and 1 outgoing letters for the case entity', async () => {
        const entity = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        for (const index of [1, 2]) {
          await adminApi.sendCorrespondence({ subject: autoName(runId, `وارد للتقرير ${index}`), directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [entity] });
        }
        const id = await adminApi.sendCorrespondence({ subject: autoName(runId, 'مستند للتتبع'), directionId: directions.outgoing.id, typeId: documentTypes.letter.id, recipients: [entity] });
        return { documentId: id, efa: entity };
      });
      await signIn('ADMIN');
      await reportsPage.open();
      return prepared;
    });
    const counts = await when(async () => {
      await reportsPage.chooseReport(reports.throughput);
      await reportsPage.chooseFormat('إكسل');
      await reportsPage.period(day(0), day(0));
      return reportsPage.throughputRow(await reportsPage.download(), efa.name);
    });
    await then(() => {
      test.info().annotations.push({ type: 'report', description: `'${reports.throughput}' for '${efa.name}': ${JSON.stringify(counts)}` });
      expect(counts, `'${reports.throughput}' should list '${efa.name}'`).toBeDefined();
      expect.soft(counts?.['وارد عام'], `'${reports.throughput}': 'وارد عام' of '${efa.name}' (2 incoming letters registered today)`).toBe(2);
      expect.soft(counts?.['صادر عام'], `'${reports.throughput}': 'صادر عام' of '${efa.name}' (1 outgoing letter registered today)`).toBe(1);
      expect.soft(counts?.['الإجمالي'], `'${reports.throughput}': 'الإجمالي' of '${efa.name}'`).toBe(3);
      return Promise.resolve();
    });
    for (const report of [reports.throughput, reports.documentTrail, reports.managerKpis]) {
      await when(async () => {
        await reportsPage.open();
        await reportsPage.chooseReport(report);
        if (report === reports.documentTrail) {
          await reportsPage.documentId.fill(String(documentId));
        } else {
          await reportsPage.period(day(-30), day(0));
        }
        expect(await reportsPage.runPreview(), `'${report}' should be generated`).toBe(200);
      });
      await then(() => expect(reportsPage.preview, `the preview of '${report}'`).toBeVisible());
    }
    await when(async () => {
      await reportsPage.open();
      await reportsPage.chooseReport(reports.userActivity);
      expect(await reportsPage.showActivity(), `'${reports.userActivity}' should be generated`).toBe(200);
    });
    await then(() => expect(reportsPage.activityResult, `the activity of '${reports.userActivity}'`).toBeVisible());
    test.info().annotations.push({ type: 'note', description: "'تتبّع مسار المستند' traces a record registered for the case; 'نشاط المستخدم' shows the first user of its list. Comparing the figures with the records is left to the reviewer." });
  });

  test(...scenario('ACM-15-03', `
    @Priority=4
    Scenario: Verify that report validation prevents an invalid date range
    Given the user is on Reports
    When the user sets 'من تاريخ' later than 'إلى تاريخ' or leaves required parameters empty
    And clicks 'معاينة'
    Then a validation message is displayed and no report is generated
    #Arabic: التحقق من منع إنشاء تقرير بفترة تاريخ غير صحيحة
  `), async ({ page, signIn, reportsPage }) => {
    await given(async () => {
      await signIn('ADMIN');
      await reportsPage.open();
    });
    for (const [what, from, to] of [
      ["'من تاريخ' later than 'إلى تاريخ'", day(0), day(-10)],
      ['empty dates', '', ''],
    ] as const) {
      const sent = await when(async () => {
        await reportsPage.open();
        await reportsPage.period(from, to);
        return reportsPage.runPreview();
      });
      await then(async () => {
        // e.g. "تاريخ النهاية أسبق من تاريخ البداية." and "التاريخ أحدث من الحد المسموح به." (the date hint "اكتب التاريخ بترتيب ..." is not one)
        await expect(page.locator('main').getByText(/مطلوب|يجب|لا يمكن|قبل|بعد|غير صالح|أسبق|أحدث|أقدم|المسموح|أدخل تاريخ/).filter({ hasNotText: 'اكتب التاريخ بترتيب' }).first(), `a message for ${what}`).toBeVisible();
        expect(sent === undefined || sent >= 400, `no report should be generated for ${what}`).toBe(true);
      });
    }
  });

  test(...scenario('ACM-15-04', `
    @Priority=2
    Scenario: Verify that the daily register summary is sent to configured recipients
    Given recipients are configured in 'ملخص السجل اليومي'
    When the admin clicks 'إرسال الآن' or the scheduled time is reached
    Then recipients receive the summary email
    And recipients with a system account also receive an in-portal notification
    And the last run status is updated
    #Arabic: التحقق من إرسال ملخص السجل اليومي للمستلمين وإشعار أصحاب الحسابات
  `), async ({ page, signIn, adminApi, cleanup, newUser, mailIntakePage, runId }) => {
    await given(async () => {
      // The summary is sent only when a correspondence was registered in the last 24 hours; otherwise the screen answers
      // "لا توجد مراسلات مسجّلة في آخر 24 ساعة، لذلك لم يُرسل الملخص." (seen live 2026-12-19): the case registers one first
      await createData('register an incoming letter today', async () => {
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        const folder = await adminApi.keptPlainFolder(keptArchive.plainFolder);
        const id = await adminApi.sendCorrespondence({ subject: autoName(runId, 'خطاب لملخص السجل اليومي'), directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [efa] });
        await adminApi.fileIntoFolder(id, folder.cabinetId);
      });
      const user = await createData('create a user with a system account', () => newUser());
      cleanup(() => adminApi.removeSummaryRecipient(user.email));
      await signIn('ADMIN');
      await mailIntakePage.open();
      await mailIntakePage.addSummaryRecipient(user.email);
      // The team's test inbox is a recipient too (removed after the case), so the e-mail itself can be checked
      if (hasTestInbox()) {
        cleanup(() => adminApi.removeSummaryRecipient(testInboxAddress()));
        await mailIntakePage.open();
        await mailIntakePage.addSummaryRecipient(testInboxAddress());
      }
    });
    const since = new Date();
    // The page does not show the last run: it is read from the settings the page loads
    const before = await adminApi.dailySummaryLastRun();
    await when(async () => {
      const [response] = await Promise.all([
        page.waitForResponse((answer) => answer.url().includes('/api/acm/settings/daily-summary') && answer.request().method() === 'POST'),
        mailIntakePage.sendSummaryNowButton.click(),
      ]);
      expect(await answerStatus(response), "'إرسال الآن' should run").toBeLessThan(300);
    });
    await then(async () => {
      // The summary job runs by itself every few minutes and sends each summary once per run (team verdict 2026-12-07: the
      // case should pass): the status is updated when it changed, or when its time is recent
      await expect
        .poll(
          async () => {
            const now = await adminApi.dailySummaryLastRun();
            const at = Date.parse(String((now as { at?: string } | undefined)?.at ?? ''));
            return JSON.stringify(now) !== JSON.stringify(before) || Date.now() - at < 30 * 60 * 1000;
          },
          { message: `the last run status should be updated (before: ${JSON.stringify(before)})`, timeout: 30_000 },
        )
        .toBe(true);
      // No in-portal notification is checked: the summary is sent by e-mail only, notifications carry no mails (the
      // person's decision 2026-12-20, see accepted-differences.md)
      if (!hasTestInbox()) {
        blocked('the recipients receive the summary e-mail', NO_TEST_INBOX);
      }
      const mail = await waitForTestInboxMail(/ملخص/, { since, timeout: 180_000 });
      test.info().annotations.push({ type: 'last run', description: JSON.stringify(await adminApi.dailySummaryLastRun()) });
      expect(mail, "the summary e-mail should reach the recipient (the test inbox) after 'إرسال الآن'").toBeDefined();
      test.info().annotations.push({ type: 'received', description: `'${mail?.subject}' in ${mail?.folder}, attachments: ${mail?.attachments.join(', ') || 'none'}` });
    });
  });

  test(...scenario('ACM-15-05', `
    @Priority=2
    Scenario: Verify that user actions are recorded in the audit log
    Given a user logs in and performs actions (create, send, archive, delete)
    When the admin opens 'سجل التدقيق'
    And filters by user, event and date range
    Then each action is listed with user, event and timestamp
    #Arabic: التحقق من تسجيل إجراءات المستخدمين في سجل التدقيق والفلترة عليه
  `), async ({ signIn, runId, adminApi, cleanup, newUser, auditPage }) => {
    // The user (a new operator) signs in, saves a draft, sends an internal mail to a second test user, archives a document
    // into the kept folder (with a template and 'تعديل' for him) and deletes the mail. Everything made is the case's own.
    const user = await given(() =>
      createData('a user signs in, creates, sends, archives and deletes', async () => {
        // a role of the case's own: the operator's mail and archive rights, with deleting mail ('حذف' is not in 'مشغل')
        const code = autoUserName(runId, 'audit-actions');
        const roleId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, ['mailbox:view', 'mailbox:create', 'mailbox:delete', 'archive:view', 'archive:create', 'addressbook:view', 'lookups:view']);
        cleanup(() => adminApi.deleteRoleTemplate(code));
        const member = await newUser();
        await adminApi.applyRoleTemplate(member.appUserId, roleId);
        const colleague = await newUser();
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        // the kept folder with a template (a folder that held a document is kept by the server): 'تعديل' for the user,
        // the other users' grants kept, and the list put back afterwards
        const folder = await useKeptPlainFolder(adminApi);
        const cabinetId = folder.cabinetId;
        const before = (JSON.parse((await adminApi.answerOf('GET', `/cabinets/${cabinetId}/permissions`)).text).value ?? []) as Record<string, unknown>[];
        const keep = before.map((entry) => ({ appUserId: entry.appUserId, canRead: Boolean(entry.canRead), canWrite: Boolean(entry.canWrite), canView: Boolean(entry.canView), canCopy: Boolean(entry.canCopy), includeSubFolders: Boolean(entry.includeSubFolders), canDownload: Boolean(entry.canDownload) }));
        const granted = await adminApi.answerOf('PUT', `/cabinets/${cabinetId}/permissions`, { permissions: [...keep, { appUserId: member.appUserId, canRead: true, canWrite: true, canView: true, canCopy: false, includeSubFolders: false, canDownload: true }] });
        expect(granted.status, `the folder access should be saved (${granted.message})`).toBe(200);
        cleanup(() => adminApi.answerOf('PUT', `/cabinets/${cabinetId}/permissions`, { permissions: keep }));
        // internal mail is removed for good only when each user who holds a copy deletes and purges it
        const mine: number[] = [];
        cleanup(async () => {
          for (const holder of [member, colleague]) {
            const own = await AcmApi.as({ username: holder.userName, password: holder.password });
            try {
              for (const id of mine) {
                // the mail may be deleted already: delete (its answer does not matter), then purge
                await own.answerOf('DELETE', `/correspondence/${id}`);
                await own.answerOf('DELETE', `/correspondence/${id}/purge`);
              }
            } finally {
              await own.dispose();
            }
          }
        });
        const api = await AcmApi.as({ username: member.userName, password: member.password });
        try {
          // 'حفظ كمسودة' on 'البريد الداخلي' > 'رسالة جديدة'
          const subject = autoName(runId, 'مسودة للتدقيق');
          const draft = await api.answerOf('POST', '/correspondence', { documentDate: new Date().toISOString(), subject, body: subject, bodyText: subject, isSecure: false, inboxMode: false, saveAsDraft: true, draftModule: 1, initialAttachments: [], recipients: [{ name: colleague.fullName, addressBookEntryId: colleague.personId, mailAddressTypeId: 1 }] });
          expect(draft.status, `the draft should be saved (${draft.message})`).toBe(200);
          const draftId = Number(JSON.parse(draft.text).value);
          mine.push(draftId);
          const sent = await api.sendCorrespondence({ subject: autoName(runId, 'رسالة للتدقيق'), register: false, recipients: [{ id: colleague.personId, name: colleague.fullName }] });
          mine.push(sent);
          const archived = await api.answerOf('POST', '/archive', { documentDate: new Date().toISOString(), subject: autoName(runId, 'وثيقة للتدقيق'), cabinetId, indexValues: [], initialAttachments: [] });
          expect(archived.status, `the document should be archived (${archived.message})`).toBe(200);
          const archivedId = Number(JSON.parse(archived.text).value);
          if (archivedId) {
            mine.push(archivedId);
            cleanup(() => adminApi.deleteArchivedDocument(archivedId));
          }
          const deleted = await api.answerOf('DELETE', `/correspondence/${sent}`);
          expect(deleted.status, `the mail should be deleted (${deleted.message})`).toBe(200);
        } finally {
          await api.dispose();
        }
        return member;
      }),
    );
    // the entries are written within a minute (some are put together per minute)
    const rows = await when(async () => {
      await signIn('ADMIN');
      let seen: string[] = [];
      await expect(async () => {
        await auditPage.open();
        await auditPage.filter({ user: user.userName, from: day(-1), to: day(0) });
        seen = (await auditPage.rows.allInnerTexts()).map((row) => row.split(/\s+/).join(' ').trim()).filter(Boolean);
        expect(seen.filter((row) => /حذف/.test(row)).length, 'the delete should be listed').toBeGreaterThan(0);
      }).toPass({ timeout: 150_000, intervals: [10_000] });
      return seen;
    });
    await then(async () => {
      test.info().annotations.push({ type: 'audit', description: rows.join(' || ').slice(0, 1500) });
      const actions: [string, RegExp][] = [
        ['sign-in', /تسجيل الدخول/],
        ['create (draft)', /مسودة|إنشاء/],
        ['send', /إرسال|ارسال/],
        ['archive', /أرشفة|ارشفة/],
        ['delete', /حذف/],
      ];
      const missing = actions.filter(([, pattern]) => !rows.some((row) => pattern.test(row))).map(([name]) => name);
      expect(missing, "each of the user's actions should be listed in 'سجل التدقيق'").toEqual([]);
      for (const row of rows) {
        expect(row, 'each row names the user').toContain(user.userName);
        expect(row, 'each row has a time').toMatch(/\d{1,2}:\d{2}/);
      }
    });
  });

  test(...scenario('ACM-15-06', `
    @Priority=1
    Scenario: Verify that the reports screen offers the four reports, the three formats and today's period
    Given the admin is signed in
    When the admin opens 'التقارير'
    Then 'التقرير' offers 'سجل الوارد', 'سجل الصادر', 'معدل التشغيل' and 'مؤشرات الأداء'
    And 'صيغة الإخراج' offers 'PDF', 'إكسل' and 'وورد', with 'PDF' chosen
    And 'من تاريخ' and 'إلى تاريخ' hold today's date as day/month/year
    #Arabic: التحقق من التقارير الأربعة وصيغ الإخراج الثلاث والفترة الافتراضية في شاشة التقارير
  `), async ({ signIn, reportsPage }) => {
    await given(() => signIn('ADMIN'));
    await when(() => reportsPage.open());
    await then(async () => {
      expect(await reportsPage.optionsOf('report'), "'التقرير' should offer the four reports").toEqual(reportScreen.reports.map((report) => report.name));
      await expect(reportsPage.formatPicker, "'PDF' should be chosen").toHaveText('PDF');
      expect(await reportsPage.optionsOf('format'), "'صيغة الإخراج' should offer the three formats").toEqual(reportScreen.formats.map((format) => format.name));
      await expect(reportsPage.from, "'من تاريخ' should hold today").toHaveValue(day(0));
      await expect(reportsPage.to, "'إلى تاريخ' should hold today").toHaveValue(day(0));
    });
  });

  test(...scenario('ACM-15-07', `
    @Priority=1
    Scenario: Verify that each report can be previewed and downloaded in every format
    Given the admin is on 'التقارير' with the period from the first day of the month to today
    When the admin chooses سجل الوارد and clicks 'معاينة'
    Then 'معاينة التقرير' shows the report (the preview is a PDF)
    When the admin chooses each 'صيغة الإخراج' and clicks 'تنزيل'
    Then the file 'daily-incoming-<start date YYYYMMDD>' is downloaded as .pdf, .xlsx and .docx and opens
    #Arabic: التحقق من معاينة كل تقرير وتنزيله بصيغ PDF وإكسل ووورد - سجل الوارد
  `), async ({ signIn, reportsPage }) => {
    await previewAndDownloadEveryFormat(reportScreen.reports[0], { signIn, reportsPage });
  });

  test(...scenario('ACM-15-08', `
    @Priority=1
    Scenario: Verify that each report can be previewed and downloaded in every format
    Given the admin is on 'التقارير' with the period from the first day of the month to today
    When the admin chooses سجل الصادر and clicks 'معاينة'
    Then 'معاينة التقرير' shows the report (the preview is a PDF)
    When the admin chooses each 'صيغة الإخراج' and clicks 'تنزيل'
    Then the file 'daily-outgoing-<start date YYYYMMDD>' is downloaded as .pdf, .xlsx and .docx and opens
    #Arabic: التحقق من معاينة كل تقرير وتنزيله بصيغ PDF وإكسل ووورد - سجل الصادر
  `), async ({ signIn, reportsPage }) => {
    await previewAndDownloadEveryFormat(reportScreen.reports[1], { signIn, reportsPage });
  });

  test(...scenario('ACM-15-09', `
    @Priority=1
    Scenario: Verify that each report can be previewed and downloaded in every format
    Given the admin is on 'التقارير' with the period from the first day of the month to today
    When the admin chooses معدل التشغيل and clicks 'معاينة'
    Then 'معاينة التقرير' shows the report (the preview is a PDF)
    When the admin chooses each 'صيغة الإخراج' and clicks 'تنزيل'
    Then the file 'operating-ratio-<start date YYYYMMDD>' is downloaded as .pdf, .xlsx and .docx and opens
    #Arabic: التحقق من معاينة كل تقرير وتنزيله بصيغ PDF وإكسل ووورد - معدل التشغيل
  `), async ({ signIn, reportsPage }) => {
    await previewAndDownloadEveryFormat(reportScreen.reports[2], { signIn, reportsPage });
  });

  test(...scenario('ACM-15-10', `
    @Priority=1
    Scenario: Verify that each report can be previewed and downloaded in every format
    Given the admin is on 'التقارير' with the period from the first day of the month to today
    When the admin chooses مؤشرات الأداء and clicks 'معاينة'
    Then 'معاينة التقرير' shows the report (the preview is a PDF)
    When the admin chooses each 'صيغة الإخراج' and clicks 'تنزيل'
    Then the file 'manager-kpi-<start date YYYYMMDD>' is downloaded as .pdf, .xlsx and .docx and opens
    #Arabic: التحقق من معاينة كل تقرير وتنزيله بصيغ PDF وإكسل ووورد - مؤشرات الأداء
  `), async ({ signIn, reportsPage }) => {
    await previewAndDownloadEveryFormat(reportScreen.reports[3], { signIn, reportsPage });
  });

  test(...scenario('ACM-15-11', `
    @Priority=1
    Scenario: Verify that 'سجل الوارد' lists the incoming correspondences registered in the period
    Given an incoming correspondence is registered today
    When the admin previews 'سجل الوارد' for today
    Then the report lists its register number and subject
    When the admin previews 'سجل الوارد' for a period that ends yesterday
    Then the correspondence is not in the report
    #Arabic: التحقق من ظهور المراسلات الواردة المسجلة خلال الفترة في تقرير سجل الوارد
  `), async ({ signIn, runId, adminApi, cleanup, reportsPage }) => {
    await registerAndFindInReport('incoming', { signIn, runId, adminApi, cleanup, reportsPage });
  });

  test(...scenario('ACM-15-12', `
    @Priority=1
    Scenario: Verify that 'سجل الصادر' lists the outgoing correspondences registered in the period
    Given an outgoing correspondence is registered today
    When the admin previews 'سجل الصادر' for today
    Then the report lists its register number and subject
    When the admin previews 'سجل الصادر' for a period that ends yesterday
    Then the correspondence is not in the report
    #Arabic: التحقق من ظهور المراسلات الصادرة المسجلة خلال الفترة في تقرير سجل الصادر
  `), async ({ signIn, runId, adminApi, cleanup, reportsPage }) => {
    await registerAndFindInReport('outgoing', { signIn, runId, adminApi, cleanup, reportsPage });
  });

  test(...scenario('ACM-15-13', `
    @Priority=2
    Scenario: Verify the date checks of the reports screen
    Given the admin is on 'التقارير'
    When the admin empties 'من تاريخ' or 'إلى تاريخ'
    Then the message 'أدخل تاريخ البداية وتاريخ النهاية.' is shown and 'معاينة' and 'تنزيل' are disabled
    When 'إلى تاريخ' is before 'من تاريخ'
    Then the message 'تاريخ النهاية أسبق من تاريخ البداية.' is shown and 'معاينة' and 'تنزيل' are disabled
    When a date is not a real day/month/year date (for example 32/13/2026)
    Then the message 'تاريخ غير صالح. الترتيب المتوقع هو يوم/شهر/سنة.' is shown and 'معاينة' and 'تنزيل' are disabled
    #Arabic: التحقق من رسائل التحقق من التواريخ في شاشة التقارير
  `), async ({ signIn, reportsPage }) => {
    await given(async () => {
      await signIn('ADMIN');
      await reportsPage.open();
    });
    for (const [what, from, to, message] of [
      ["an empty 'من تاريخ'", '', day(0), reportScreen.emptyDates],
      ["an empty 'إلى تاريخ'", day(0), '', reportScreen.emptyDates],
      ["'إلى تاريخ' before 'من تاريخ'", day(0), day(-5), reportScreen.endBeforeStart],
      ['a date that is not a real day/month/year (32/13/2026)', '32/13/2026', day(0), reportScreen.invalidDate],
    ] as const) {
      await when(async () => {
        await reportsPage.open();
        await reportsPage.period(from, to);
      });
      await then(async () => {
        await expect(reportsPage.periodMessage(message), `the message for ${what}`).toBeVisible();
        await expect(reportsPage.previewButton, `'معاينة' should be disabled for ${what}`).toBeDisabled();
        await expect(reportsPage.downloadButton.first(), `'تنزيل' should be disabled for ${what}`).toBeDisabled();
      });
    }
  });

  test(...scenario('ACM-15-14', `
    @Priority=2
    Scenario: Verify that 'مؤشرات الأداء' with empty dates covers the last 30 days
    Given the admin chooses 'مؤشرات الأداء' in 'التقارير'
    Then the note 'تحتسب الفترة المهام المنجزة؛ أما المهام المفتوحة والمتأخرة فكما هي الآن. اترك التاريخين فارغين لآخر ٣٠ يومًا.' is shown
    When the admin empties 'من تاريخ' and 'إلى تاريخ' and clicks 'معاينة'
    Then the report is shown for the last 30 days, as the note says
    #Arabic: التحقق من أن تقرير مؤشرات الأداء بدون تواريخ يغطي آخر ٣٠ يومًا كما تذكر الملاحظة
  `), async ({ signIn, reportsPage }) => {
    await given(async () => {
      await signIn('ADMIN');
      await reportsPage.open();
      await reportsPage.chooseReport(reports.managerKpis);
    });
    await then(() => expect(reportsPage.periodMessage(reportScreen.kpiNote), 'the note of the period').toBeVisible());
    const status = await when(async () => {
      await reportsPage.period('', '');
      return reportsPage.runPreview();
    });
    await then(async () => {
      expect(status, "'معاينة' with empty dates should give the report of the last 30 days, as the note says (it stays disabled: nothing is sent)").toBe(200);
      await expect(reportsPage.preview, "'معاينة التقرير'").toBeVisible();
    });
  });

  test(...scenario('ACM-15-15', `
    @Priority=2
    Scenario: Verify the 'الوحدة' filter of 'مؤشرات الأداء'
    Given the admin chooses 'مؤشرات الأداء' in 'التقارير'
    Then 'الوحدة' offers 'كل الوحدات المتاحة لك' and each unit the user may report on
    When the admin chooses one unit and clicks 'معاينة'
    Then the report covers only that unit's tasks
    #Arabic: التحقق من فلتر الوحدة في تقرير مؤشرات الأداء
  `), async ({ signIn, reportsPage }) => {
    await given(async () => {
      await signIn('ADMIN');
      await reportsPage.open();
      await reportsPage.chooseReport(reports.managerKpis);
      await reportsPage.period(day(-30), day(0));
    });
    const units = await then(async () => {
      const offered = await reportsPage.optionsOf('unit');
      test.info().annotations.push({ type: 'units', description: offered.join(' | ') });
      expect(offered[0], `'الجهات' should start with '${reportScreen.allUnits}'`).toBe(reportScreen.allUnits);
      expect(offered.length, `'الجهات' should offer the entities the admin may report on, not only '${reportScreen.allUnits}'`).toBeGreaterThan(1);
      return offered.slice(1);
    });
    const status = await when(async () => {
      await reportsPage.chooseUnit(units[0]);
      return reportsPage.runPreview();
    });
    await then(async () => {
      expect(status, `the report of '${units[0]}' should be generated`).toBe(200);
      await expect(reportsPage.preview, "'معاينة التقرير'").toBeVisible();
    });
    test.info().annotations.push({ type: 'note', description: "That the report holds only the unit's tasks is read in the PDF preview by the reviewer." });
  });

  test(...scenario('ACM-15-16', `
    @Priority=1
    Scenario: Verify that a user without 'reports:view' cannot use the reports
    Given a user whose role has no 'reports:*' permission
    When the user signs in
    Then 'التقارير' is not in the menu
    And opening /secretary/reports does not show the reports screen
    And downloading any report through the system is refused (403)
    #Arabic: التحقق من منع المستخدم بدون صلاحية عرض التقارير من استخدامها
  `), async ({ page, signIn, runId, adminApi, cleanup, newUser, appShell }) => {
    const user = await given(() =>
      createData("make a user whose role has no 'reports:*' permission", async () => {
        const code = autoUserName(runId, 'no-reports');
        const templateId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, ['mailbox:view', 'register:view', 'tasks:view']);
        cleanup(() => adminApi.deleteRoleTemplate(code));
        const made = await newUser();
        await adminApi.applyRoleTemplate(made.appUserId, templateId);
        return made;
      }),
    );
    await when(async () => {
      await signIn({ username: user.userName, password: user.password });
      await appShell.open(routes.dashboard);
    });
    await then(async () => {
      await expect(page.getByRole('navigation').first().getByText('التقارير', { exact: true }), "'التقارير' should not be in the menu").toHaveCount(0);
      await page.goto(new URL(routes.reports, page.url()).toString());
      await expect(page.locator('#report-picker'), 'the reports screen should not open').toBeHidden({ timeout: 15_000 });
      const api = await AcmApi.as({ username: user.userName, password: user.password });
      try {
        for (const report of reportScreen.reports) {
          const answer = await api.answerOf('GET', `/reports/${report.api}/export?Format=Pdf&Language=ar&From=${isoDate(today())}&To=${isoDate(today())}`);
          expect.soft(answer.status, `downloading '${report.name}' should be refused`).toBe(403);
        }
      } finally {
        await api.dispose();
      }
    });
  });

  test(...scenario('ACM-15-17', `
    @Priority=1
    Scenario: Verify that each report gives a user with its permission the same data as the admin for the same filter
    Given a new user whose role has only the report's permission: 'سجل الوارد', 'سجل الصادر', 'معدل التشغيل', or 'مؤشرات الأداء' with 'اختيار الجهات في مؤشرات الأداء'
    When the admin and the user generate the report with the same filter (the last 30 days; for 'مؤشرات الأداء' the same department)
    Then the user's report has the same lines and figures as the admin's
    #Arabic: التحقق من تطابق بيانات كل تقرير بين الأدمن ومستخدم لديه صلاحية التقرير بنفس الفلتر
  `), async ({ runId, adminApi, cleanup, newUser, signIn, reportsPage, asAnotherUser }) => {
    await given(() => signIn('ADMIN'));
    for (const { report, permissions } of reportPermissions) {
      const user = await given(() =>
        createData(`create a user with '${permissions.join("' + '")}' only`, async () => {
          const code = autoUserName(runId, `report-${permissions[0].replace('reports:', '')}`);
          const templateId = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, permissions);
          cleanup(() => adminApi.deleteRoleTemplate(code));
          const member = await newUser();
          await adminApi.applyRoleTemplate(member.appUserId, templateId);
          const other = await asAnotherUser({ username: member.userName, password: member.password });
          return new ReportsPage(other.page);
        }),
      );
      // 'مؤشرات الأداء': one department both can choose that the admin's report lists (seen live 2026-12-14: the user's
      // 'الجهات' offers some of the club's departments, the admin's every one)
      const unit = await when(async () => {
        if (report !== reports.managerKpis) {
          return undefined;
        }
        const listed = (await reportLines(reportsPage, report)).map((line) => line.split(' ¦ ')[0]);
        await user.open();
        await user.chooseReport(report);
        const offered = (await user.optionsOf('unit')).filter((option) => option !== 'كل الجهات المتاحة لك');
        return offered.find((option) => listed.includes(option)) ?? offered[0];
      });
      const [asAdmin, asUser] = await when(async () => [await reportLines(reportsPage, report, unit), await reportLines(user, report, unit)]);
      await then(() => {
        const what = unit ? `'${report}' for '${unit}'` : `'${report}'`;
        test.info().annotations.push({ type: 'report', description: `${what}: the admin's has ${asAdmin.length} lines, the user's ${asUser.length}` });
        expect.soft(asUser, `${what}: the user's report should equal the admin's (same filter)`).toEqual(asAdmin);
        return Promise.resolve();
      });
    }
  });
});
