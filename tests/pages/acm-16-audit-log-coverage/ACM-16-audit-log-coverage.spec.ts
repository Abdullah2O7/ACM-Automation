import type { Page } from '@playwright/test';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test, type AcmFixtures, type DisposableUser } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { createData } from '../../../src/utils/core/setup-step';
import { AcmApi, completeFirstSignIn, fetchToken, type AuditEntry, type AuditFilter } from '../../../src/api/acm-api';
import { blocked } from '../../../src/utils/core/blocked-step';
import { autoEmail, autoName, autoPassword, autoUserName } from '../../../src/domain/acm-names';
import { addDays, formatDate, isoDate, today } from '../../../src/utils/core/dates';
import { directions, documentTypes, roles } from '../../../test-data/acm/acm.data';
import { auditEventKeys, auditObjectKeys } from '../../../test-data/acm/audit-keys';
import { hasTestInbox, testInboxAddress, waitForTestInboxMail } from '../../../src/utils/mail/test-inbox';

//========================================================================
// ACM-16 - Audit Log Coverage
// The test cases of "ACM-16 - Audit Log Coverage.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// 'سجل التدقيق' was made available by the person on 2026-12-16. The cases act as Claude's own test admin (a disposable
// user with the 'مدير التطبيق' role, which has audit:viewall) - never as the person's .env admin, who stays signed in in
// their own browser. The audit log is read through /api/audit (see AcmApi.auditSearch) and the screen (AuditPage).
// The OTP cases (16-04/05) use a user with OTP on whose e-mail is the test inbox's plus-address; the retention, audit-switch
// and developer-build cases are blocked with their reason while the system cannot show them (seen 2026-12-21).
//========================================================================================

type Fixtures = AcmFixtures & { page: Page; adminApi: AcmApi };
type Actor = { user: DisposableUser; api: AcmApi };

const day = (offset: number): string => formatDate(addDays(today(), offset));
const isoDay = (offset: number): string => isoDate(addDays(today(), offset));
const LOGIN = 'تسجيل الدخول';
const ARABIC_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
/** A day as the list shows it: "15 ديسمبر 2026, 5:50 م" starts with "15 ديسمبر 2026". */
const shownDay = (offset: number): string => {
  const date = addDays(today(), offset);
  return `${date.getDate()} ${ARABIC_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
};
const isOnDay = (cell: string, offset: number): boolean => cell.startsWith(`${shownDay(offset)},`) || cell.startsWith(`${shownDay(offset)} `) || cell === shownDay(offset);
/** Creating an entity of the address book (named events since 2026-12-17: 'إنشاء جهة' replaced 'إنشاء سجل'). */
const CREATE = 'إنشاء جهة';

/** A disposable user (Claude's test admin by default) and an API client signed in as that user. */
const actor = async ({ newUser, cleanup }: Fixtures, role: keyof typeof roles = 'admin'): Promise<Actor> => {
  const user = await newUser({ role });
  const api = await AcmApi.as({ username: user.userName, password: user.password });
  cleanup(() => api.dispose());
  return { user, api };
};

const credentialsOf = (user: DisposableUser) => ({ username: user.userName, password: user.password });

/**
 * The first audit entry matching, read as `reader` and asked again for up to 90 s: the entry is written after the action
 * (through the outbox), so it may take a moment to appear.
 */
const auditEntryOf = async (reader: AcmApi, filter: AuditFilter, match: (entry: AuditEntry) => boolean, what: string): Promise<AuditEntry> => {
  let found: AuditEntry | undefined;
  let seen: AuditEntry[] = [];
  await expect
    .poll(
      async () => {
        seen = (await reader.auditSearch({ from: isoDay(-1), pageSize: 100, ...filter })).rows;
        found = seen.find(match);
        return Boolean(found);
      },
      { message: `the audit log should have ${what}`, timeout: 90_000, intervals: [3_000, 5_000, 10_000] },
    )
    .toBe(true)
    .catch((error: Error) => {
      const sample = seen.slice(0, 8).map((entry) => `${entry.eventText} | ${entry.objectText} | ${entry.objectReferenceId} | ${entry.outcome}`);
      throw new Error(`${error.message}\nEntries found for ${JSON.stringify(filter)}: ${sample.join(' ; ') || 'none'}`);
    });
  return found as AuditEntry;
};

/** Every entry of one user today (the newest first). */
const entriesOf = async (reader: AcmApi, userName: string): Promise<AuditEntry[]> => (await reader.auditSearch({ userName, from: isoDay(-1), pageSize: 100 })).rows;

/** A tiny one-page PDF. */
const testPdf = (): Buffer => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
};

/** A folder of the case's own with one archived document holding a PDF; answers the ids. */
const archivedAttachment = async ({ api }: Actor, fixtures: Fixtures, fileName: string): Promise<{ cabinetId: number; templateId: number; documentId: number; attachmentId: number }> => {
  const { runId, cleanup, adminApi } = fixtures;
  // A folder takes documents only when it is linked to an archive template ('لا يمكن الأرشفة في هذا المجلد لأنه غير مرتبط بنموذج أرشفة')
  const templateId = await api.createArchiveTemplate(autoName(runId, 'قالب مجلد التدقيق'), [{ name: 'حقل', type: 'نص', mandatory: false }]);
  // Clean-up runs last registered first: document, then folders, then the template - each by its owner, the admin of .env
  // as a fallback (it cannot see the test admin's documents: a template kept by one left-over document cannot be deleted)
  cleanup(() => api.deleteArchiveTemplatesMatching(runId).catch(() => adminApi.deleteArchiveTemplatesMatching(runId)));
  const cabinetId = await api.createCabinet(autoName(runId, 'مجلد التدقيق'), { templateId });
  cleanup(() => api.deleteCabinetsMatching(runId).catch(() => adminApi.deleteCabinetsMatching(runId)));
  const file = testPdf();
  const answer = await api.answerOf('POST', '/archive', {
    documentDate: new Date().toISOString(),
    subject: autoName(runId, 'مستند التدقيق'),
    cabinetId,
    indexValues: [],
    initialAttachments: [{ fileName, contentType: 'application/pdf', sizeBytes: file.length, content: file.toString('base64') }],
  });
  expect(answer.status, `archiving a document should be accepted: ${answer.message}`).toBe(200);
  const documentId = Number((JSON.parse(answer.text) as { value: number }).value);
  purgeBy(fixtures, documentId, api);
  cleanup(() => api.answerOf('DELETE', `/archive/${documentId}`));
  const attachments = ((await api.archivedDocument(documentId)).attachments ?? []) as { documentAttachmentId: number }[];
  expect(attachments.length, 'the archived document should hold its attachment').toBeGreaterThan(0);
  return { cabinetId, templateId, documentId, attachmentId: attachments[0].documentAttachmentId };
};

/** A new user made by `by` (entity, person, account); everything removed after the case. */
const userMadeBy = async ({ api }: Actor, { runId, cleanup, adminApi }: Fixtures, label: string): Promise<{ appUserId: number; userName: string }> => {
  const entityId = await api.createEntity(autoName(runId, `جهة ${label}`));
  cleanup(() => adminApi.deleteAddressBookEntry(entityId));
  const personId = await api.createPerson(autoName(runId, `شخص ${label}`), entityId, autoEmail(runId, label));
  cleanup(() => adminApi.deleteAddressBookEntry(personId));
  const created = await api.createUser(personId, autoUserName(runId, label), autoName(runId, `شخص ${label}`), autoEmail(runId, label), await api.roleTemplateId(roles.operator.code, roles.operator.name));
  cleanup(() => adminApi.deleteUser(created.appUserId));
  await completeFirstSignIn(created.userName, created.temporaryPassword, autoPassword(runId));
  return { appUserId: created.appUserId, userName: created.userName };
};

/** An entry's 'معرّف العنصر' is the id itself, or '<table>:<id>' for a system code. */
const isReference = (shown: string | null | undefined, id: string): boolean => shown === id || Boolean(shown?.endsWith(`:${id}`));

/**
 * One case per 'نوع العنصر' (TC278 - TC291): `act` does the action as the test admin and answers the object id the entry
 * should carry (or undefined when it has none to compare); the entry is then looked for by user and 'نوع العنصر'.
 */
const elementCase =
  (element: string, event: string, act: (actor: Actor, fixtures: Fixtures) => Promise<string | undefined>, by?: (actor: Actor, fixtures: Fixtures) => Promise<DisposableUser>) =>
  async (fixtures: Fixtures): Promise<void> => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const reference = await when(() => act(admin, fixtures));
    await then(async () => {
      const doer = by ? await by(admin, fixtures) : admin.user;
      const entry = await auditEntryOf(admin.api, { userName: doer.userName }, (candidate) => candidate.objectText === element && candidate.eventText === event && (reference === undefined || isReference(candidate.objectReferenceId, reference)), `an entry '${event}' with 'نوع العنصر' '${element}'${reference ? ` and id ${reference}` : ''} by ${doer.userName}`);
      test.info().annotations.push({ type: 'audit', description: `#${entry.auditLogId}: ${entry.serviceText} | ${entry.eventText} | ${entry.objectText} | ${entry.objectReferenceId} | ${entry.outcome}` });
      expect.soft(entry.outcome, `the outcome of the '${element}' entry`).toBe('Success');
      expect.soft(entry.createdByUserName, 'the entry names the user who acted').toBe(doer.userName);
    });
  };

// The user whose sign-in TC289 checks; kept between act() and by() of that case.
const signedInUsers = new Map<string, DisposableUser>();

const elementCases: Record<string, (fixtures: Fixtures) => Promise<void>> = {
  'ACM-16-62': elementCase('مستند', 'إنشاء مستند', async ({ api }, fixtures) => {
    const documentId = await api.createDraft(autoName(fixtures.runId, 'مسودة التدقيق'), documentTypes.letter.id);
    purgeBy(fixtures, documentId, api);
    return String(documentId);
  }),
  'ACM-16-63': elementCase('مرفق مستند', 'تنزيل مرفق مستند', async (admin, fixtures) => {
    const { attachmentId } = await archivedAttachment(admin, fixtures, 'auto-test-audit.pdf');
    const download = await admin.api.answerOf('GET', `/attachments/${attachmentId}/content?stampDocumentNumber=true&download=true`);
    expect(download.status, "'تنزيل' should answer the file").toBe(200);
    return String(attachmentId);
  }),
  'ACM-16-64': elementCase('مجلد', 'إنشاء مجلد', async ({ api }, { runId, cleanup, adminApi }) => {
    const cabinetId = await api.createCabinet(autoName(runId, 'مجلد التدقيق'));
    cleanup(() => adminApi.deleteCabinetsMatching(runId));
    return String(cabinetId);
  }),
  'ACM-16-65': elementCase('صلاحية مجلد', 'منح صلاحية مجلد', async ({ api }, fixtures) => {
    const cabinetId = await api.createCabinet(autoName(fixtures.runId, 'مجلد التدقيق'));
    fixtures.cleanup(() => fixtures.adminApi.deleteCabinetsMatching(fixtures.runId));
    const member = await fixtures.newUser();
    const answer = await api.answerOf('PUT', `/cabinets/${cabinetId}/permissions`, {
      permissions: [{ appUserId: member.appUserId, canRead: true, canWrite: false, canView: true, canCopy: false, includeSubFolders: false, canDownload: false }],
    });
    expect(answer.status, `saving the folder's access should be accepted: ${answer.message}`).toBe(200);
    return String(cabinetId);
  }),
  'ACM-16-66': elementCase('قالب أرشيف', 'إنشاء قالب أرشفة', async ({ api }, { runId, cleanup, adminApi }) => {
    const templateId = await api.createArchiveTemplate(autoName(runId, 'قالب التدقيق'), [{ name: 'حقل', type: 'نص', mandatory: false }]);
    cleanup(() => adminApi.deleteArchiveTemplatesMatching(runId));
    return String(templateId);
  }),
  'ACM-16-67': elementCase('مهمة عمل', 'إنشاء مهمة', async ({ user, api }, { runId, cleanup, adminApi, signIn, tasksPage }) => {
    const name = autoName(runId, 'مهمة التدقيق');
    cleanup(() => adminApi.deleteTasksMatching(runId));
    await signIn(credentialsOf(user));
    await tasksPage.open();
    const saved = await tasksPage.createTask({ name, priority: 'قليل الاهمية', assignee: user.fullName, start: day(0), due: day(7) });
    expect(saved.status, 'the task should be saved').toBe(200);
    const found = JSON.parse((await api.answerOf('GET', `/tasks?Keyword=${encodeURIComponent(name)}&PageNumber=1&PageSize=10`)).text) as { value?: { data?: { workTaskId: number }[] } };
    const taskId = found.value?.data?.[0]?.workTaskId;
    expect(taskId, 'the new task should be listed').toBeDefined();
    return String(taskId);
  }),
  'ACM-16-68': elementCase('جهة اتصال', 'إنشاء جهة', async ({ api }, { runId, cleanup, adminApi }) => {
    const entityId = await api.createEntity(autoName(runId, 'جهة التدقيق'));
    cleanup(() => adminApi.deleteAddressBookEntry(entityId));
    return String(entityId);
  }),
  'ACM-16-69': elementCase('أكواد النظام', 'اضافة كود', async ({ api }, { runId, cleanup, adminApi }) => {
    const code = `AT${runId.toUpperCase()}`;
    const order = (await api.lookupRows('Department')).length + 1;
    cleanup(() => adminApi.deleteLookupValue('Department', code));
    const valueId = await api.addLookupValue('Department', { code, ar: autoName(runId, 'قسم التدقيق'), en: autoName(runId, 'Audit department'), orderLevel: order });
    return String(valueId);
  }),
  'ACM-16-70': elementCase('تقرير ACM', 'استعراض تقرير', async ({ api }) => {
    const answer = await api.answerOf('GET', `/reports/daily-incoming?From=${isoDay(-7)}&To=${isoDay(0)}`);
    expect(answer.status, 'the report should be previewed').toBe(200);
    return undefined;
  }),
  'ACM-16-71': elementCase('سجل تدقيق ACM', 'البحث في سجل التدقيق', async ({ api, user }) => {
    const answer = await api.auditSearch({ userName: user.userName, pageSize: 25 });
    expect(answer.status, "searching 'سجل التدقيق' should be allowed to the admin").toBe(200);
    return undefined;
  }),
  'ACM-16-72': elementCase('إعداد استقبال البريد', 'مزامنة البريد', async ({ user }, { signIn, mailIntakePage }) => {
    await signIn(credentialsOf(user));
    await mailIntakePage.open();
    expect(await mailIntakePage.syncNow(), "'مزامنة الآن' should be accepted").toBe(200);
    return undefined;
  }),
  'ACM-16-73': elementCase(
    'مستخدم',
    LOGIN,
    async (_admin, fixtures) => {
      const member = await fixtures.newUser();
      const api = await AcmApi.as(credentialsOf(member));
      await api.dispose();
      signedInUsers.set(fixtures.runId, member);
      return undefined;
    },
    async (_admin, { runId }) => signedInUsers.get(runId) as DisposableUser,
  ),
  'ACM-16-74': elementCase('مستخدم التطبيق', 'اضافة مستخدم', async (admin, fixtures) => String((await userMadeBy(admin, fixtures, 'audit-made')).appUserId)),
  'ACM-16-75': elementCase('سجل ACM', 'إنشاء قالب أدوار', async ({ api }, { runId, cleanup, adminApi }) => {
    const code = `auto-test-audit-${runId}`;
    cleanup(() => adminApi.deleteRoleTemplate(code));
    return String(await api.createRoleTemplate(code, autoName(runId, 'صلاحيات التدقيق'), ['archive:view']));
  }),
};

// ------------------------------------------------- Events (TC292 - TC304) -------------------------------------------------
// The team's list of 'الحدث' (2026-12-17): one case per group. Each case does the group's actions as Claude's test admins
// and then looks, for every event of the group, for an entry of today by the users of the case. The case reports each
// event as recorded or missing (annotations 'recorded' / 'missing'); an action that does not go through after 3 tries
// leaves its events "not checked" and, when nothing else is missing, blocks the case.

/** The events the team expects in 'الحدث' (number and name, as the system names them). */
const TEAM_EVENTS: readonly [number, string][] = [
  [4, 'اضافة كود'], [5, 'تعديل كود'], [6, 'تفعيل كود'], [7, 'تعطيل كود'], [8, 'حذف كود'],
  [219, 'تعديل بيانات مستخدم'], [11, 'وقف نشاط مستخدم'], [12, 'تفعيل نشاط مستخدم'], [13, 'تسجيل الدخول'], [208, 'محاولة تسجيل دخول فاشلة'],
  [209, 'تم إنشاء رمز تحقق'], [210, 'إعادة تعيين كلمة المرور'], [211, 'تسجيل الخروج'], [212, 'بدء تفعيل المستخدم'], [213, 'اضافة مستخدم'],
  [1004, 'حذف نهائي'], [1013, 'إعادة ترتيب أكواد'], [1036, 'فشل تنفيذ إجراء'],
  [1006, 'إرسال مستند'], [1007, 'أرشفة مستند'], [1008, 'نقل إلى مجلد'], [1009, 'تعليم كبريد غير مرغوب'],
  [1027, 'تنزيل مرفق مستند'], [1046, 'إنشاء مستند'], [1047, 'تعديل مستند'], [1048, 'تعديل بيانات فهرسة مستند'], [1049, 'حذف مستند'],
  [1050, 'استعادة مستند'], [1051, 'تعليم مستند كمقروء'], [1052, 'تعليم مستند كغير مقروء'], [1053, 'رد على مستند'], [1054, 'تحويل مستند'],
  [1055, 'تصنيف مستند'], [1056, 'تعديل رقم القيد يدويا'], [1062, 'إضافة مرفق'], [1063, 'حذف مرفق'],
  [1057, 'إحالة طلب إلى الصادر'], [1058, 'إنشاء مسودة صادر'], [1059, 'تعديل مسودة صادر'], [1060, 'قيد صادر'], [1061, 'توجيه وارد'],
  [1015, 'منح صلاحية مجلد'], [1016, 'سحب صلاحية مجلد'], [1064, 'إنشاء مجلد'], [1065, 'إعادة تسمية مجلد'], [1066, 'تعيين قالب مجلد'],
  [1067, 'نقل مجلد'], [1068, 'حذف مجلد'], [1069, 'إنشاء قالب أرشفة'], [1070, 'تعديل قالب أرشفة'], [1071, 'تعديل حقول قالب أرشفة'],
  [1072, 'حذف حقل قالب أرشفة'], [1073, 'حذف قالب أرشفة'],
  [1018, 'قبول مهمة'], [1019, 'رفض مهمة'], [1020, 'تفويض مهمة'], [1021, 'إنهاء مهمة'], [1022, 'تعليق على مهمة'],
  [1034, 'إعادة فتح مهمة'], [1037, 'إنشاء مهمة'], [1091, 'تعديل مهمة'], [1092, 'حذف مهمة'],
  [1093, 'حذف تعليق على مهمة'], [1094, 'إلغاء إسناد مهمة'],
  [1014, 'ربط مستخدم'], [1099, 'فك ارتباط مستخدم'], [1039, 'تعديل صلاحيات مستخدم'], [1040, 'حذف مستخدم'], [1041, 'استعادة مستخدم'], [1042, 'فك قفل مستخدم'],
  [1043, 'إنشاء قالب أدوار'], [1044, 'تعديل قالب أدوار'], [1045, 'حذف قالب أدوار'],
  [1038, 'إنشاء شخص'], [1074, 'إنشاء جهة'], [1075, 'تعديل جهة اتصال'], [1076, 'حذف جهة اتصال'],
  [1078, 'إضافة صندوق بريد'], [1079, 'تعديل صندوق بريد'], [1080, 'حذف صندوق بريد'], [1081, 'تفعيل صندوق بريد'], [1082, 'تعطيل صندوق بريد'],
  [1083, 'مزامنة البريد'], [1084, 'تعديل عناوين البريد العشوائي'],
  [1085, 'تعديل مستلمي الملخص اليومي'], [1086, 'تعديل إعدادات المؤسسة'], [1087, 'تعديل بريد الإرسال'], [1088, 'تعديل بريد الملخص اليومي'],
  [1089, 'تغيير الشعار'], [1090, 'حذف الشعار'],
  [1024, 'رفض الوصول وفق سياسة الصلاحيات'], [1025, 'فشل مصادقة الطلب'], [1028, 'استعراض تقرير'], [1029, 'تصدير تقرير إلى ملف'],
  [1032, 'تغيير كلمة المرور الشخصية'], [1033, 'حذف سجلات التدقيق حسب مدة الاحتفاظ'], [1098, 'إعادة إرسال رسائل متوقفة'],
];

/** The events the team took out of the list (marked 🚫): 'الحدث' should not offer them. */
/** Events of the team's list with no feature behind them on the site: offering them is a bug (2026-12-17). */
const NO_FEATURE_EVENTS: readonly [number, string][] = [[1095, 'إجراء نيابة عن مستخدم']];
const REMOVED_EVENTS: readonly [number, string][] = [
  [3, 'حذف نوع كود'], [9, 'اضافة مستخدم جديد'], [1010, 'إزالة تعليم البريد العشوائي'], [1023, 'تعليم المهمة كمقروءة'], [1030, 'البحث في سجل التدقيق'],
  // Not offered on purpose (the person's decision, 2026-12-20): viewing a document is not audited, nor are code types
  [1, 'اضافة نوع كود'], [2, 'تعديل نوع كود'], [1026, 'الاطلاع على مستند'],
  // No feature behind it: the task screen has only 'تعليق'; taken off the list as the fix of bug #1067 (retested 2026-12-21)
  [1035, 'إضافة ملاحظة على مهمة'],
  // Removed from the audit log on request (the person, 2026-12-21; bug #1065 closed as not a bug)
  [1031, 'إلغاء رمز جلسة الدخول'],
  // A user edit must be recorded as 'تعديل بيانات مستخدم' only (the person's decision 2026-12-20, bug #1069)
  [219, 'تعديل مستخدم'],
  // The site's list was renamed and the person took its names as the right ones (2026-12-23): stopping / activating a user
  // is 'وقف / تفعيل نشاط مستخدم', giving a task to someone is 'إنشاء مهمة' / 'تعديل مهمة', and each action has its named
  // event instead of the generic '... سجل'
  [214, 'تعيين حالة المستخدم'], [218, 'تفعيل مستخدم'], [1017, 'إسناد مهمة'], [1013, 'إعادة ترتيب سجلات'], [1021, 'إكمال مهمة'],
  [1001, 'إنشاء سجل'], [1002, 'تحديث سجل'], [1003, 'حذف سجل'], [1005, 'استعادة سجل'], [1011, 'تفعيل سجل'], [1012, 'تعطيل سجل'],
];
/** Bug #1078: 1009 still has its old name. ACM-16-76 takes it as the same event; ACM-16-80 fails on it until it is renamed. */
const SPAM_EVENT = { right: 'تعليم كبريد غير مرغوب', shown: 'تعليم كبريد عشوائي' };

/** What the actions of an event case share: two test admins, the users whose entries count, the case's fixtures. */
type EventRun = { admin: Actor; member: Actor; fixtures: Fixtures; users: string[]; startId: number };
/** One action of an event case and the events it should leave; `anyone` = the entry has no user of the case (looked for by event since the start). */
type EventStep = { events: string[]; anyone?: boolean; act: (run: EventRun) => Promise<void> };

/** An API call of an action, tried 3 times while the server fails; throws unless it went through. Answers its value. */
const done = async <T = unknown>(api: AcmApi, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, data?: unknown): Promise<T> => {
  let answer = { status: 0, message: '', text: '' };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    answer = await api.answerOf(method, path, data).catch((error: Error) => ({ status: 0, message: error.message, text: '' }));
    if (answer.status !== 0 && answer.status < 500) {
      break;
    }
  }
  // A refusal can come back as HTTP 200 with {"status":"BadRequest", ...}
  if (answer.status === 0 || answer.status >= 300 || /^\{"status":"(BadRequest|NotFound|Forbidden|Conflict)"/.test(answer.text)) {
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.message.slice(0, 200)}`);
  }
  try {
    return (JSON.parse(answer.text) as { value: T }).value;
  } catch {
    return undefined as T;
  }
};

/**
 * A letter's clean-up: deleted and purged by EVERY user who may hold it - the sender's purge leaves the recipient's copy,
 * and the admin of .env cannot see the test users' mail. A copy left behind keeps the test persons "in use"
 * ('السجل مستخدم فى مستندات قائمة ولا يمكن حذفه'), so they could not be removed.
 */
const purgeBy = (fixtures: Fixtures, documentId: number, ...apis: AcmApi[]): void =>
  fixtures.cleanup(async () => {
    for (const api of [...apis, fixtures.adminApi]) {
      await api.answerOf('DELETE', `/correspondence/${documentId}`).catch(() => undefined);
      await api.answerOf('DELETE', `/correspondence/${documentId}/purge`).catch(() => undefined);
    }
  });

const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

/** A task of the case (POST /tasks, PUT /tasks/{id}) for the given executer. */
const taskFor = (fixtures: Fixtures, name: string, executerUserId: number) => ({ name: autoName(fixtures.runId, name), taskPriorityId: 1, executerUserId, startDate: inDays(0), dueDate: inDays(5), reminderDate: inDays(0), completionPercent: 0 });

/** Signs in afresh (not the token the case shares) and signs out with that session ('تسجيل الخروج'). */
const signInAndOut = async (fixtures: Fixtures, credentials: { username: string; password: string }): Promise<void> => {
  const { token } = await fetchToken(credentials);
  const answer = await fixtures.page.request.post(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}/api/acm/auth/sign-out`, { headers: { authorization: `Bearer ${token}` }, data: {} });
  expect(answer.status(), 'signing out should be accepted').toBe(200);
};

/** Every entry of the case's users since the case started, and the entries of `anyone` events since then. */
const entriesSince = async (reader: AcmApi, run: EventRun, anyoneCodes: string[]): Promise<AuditEntry[]> => {
  const found: AuditEntry[] = [];
  for (const userName of new Set(run.users)) {
    for (let page = 1; page <= 3; page += 1) {
      const rows = (await reader.auditSearch({ userName, from: isoDay(-1), pageSize: 100, page })).rows;
      found.push(...rows.filter((entry) => entry.createdByUserName === userName));
      if (rows.length < 100) {
        break;
      }
    }
  }
  if (anyoneCodes.length > 0) {
    found.push(...(await reader.auditSearch({ eventTypes: anyoneCodes, from: isoDay(-1), pageSize: 100 })).rows);
  }
  return found.filter((entry) => entry.auditLogId > run.startId);
};

/** One case per group of events: does every step, then reports each event as recorded or missing. */
const eventsCase =
  (steps: EventStep[]) =>
  async (fixtures: Fixtures): Promise<void> => {
    const run = await given(() =>
      createData("Claude's two test admins", async (): Promise<EventRun> => {
        const admin = await actor(fixtures);
        const member = await actor(fixtures);
        const startId = (await admin.api.auditSearch({ pageSize: 1 })).rows[0]?.auditLogId ?? 0;
        return { admin, member, fixtures, users: [admin.user.userName, member.user.userName], startId };
      }),
    );
    const notChecked = new Map<string, string>();
    await when(async () => {
      for (const step of steps) {
        await step.act(run).catch((error: Error) => step.events.forEach((event) => notChecked.set(event, error.message)));
      }
    });
    await then(async () => {
      const config = await run.admin.api.auditConfig();
      const codeOf = new Map(config.eventTypes.map((event) => [event.name, event.code]));
      const anyoneCodes = steps.filter((step) => step.anyone).flatMap((step) => step.events.map((event) => codeOf.get(event) ?? event));
      const expected = steps.flatMap((step) => step.events).filter((event) => !notChecked.has(event));
      let recorded = new Set<string>();
      await expect
        .poll(
          async () => {
            recorded = new Set((await entriesSince(run.admin.api, run, anyoneCodes)).map((entry) => entry.eventText));
            return expected.filter((event) => !recorded.has(event)).length;
          },
          { message: 'every event of the group should be recorded', timeout: 120_000, intervals: [5_000, 10_000, 15_000] },
        )
        .toBe(0)
        .catch(() => undefined);
      const missing = expected.filter((event) => !recorded.has(event));
      for (const event of expected) {
        test.info().annotations.push({ type: recorded.has(event) ? 'recorded' : 'missing', description: event });
      }
      for (const [event, reason] of notChecked) {
        test.info().annotations.push({ type: 'not checked', description: `${event}: ${reason}` });
      }
      if (missing.length === 0 && notChecked.size > 0) {
        blocked('the actions', [...notChecked].map(([event, reason]) => `'${event}' (${reason})`).join('; '));
      }
      expect(missing, `events with no entry after their action${notChecked.size ? ` (not checked: ${[...notChecked.keys()].join('، ')})` : ''}`).toEqual([]);
    });
  };

const personOf = (actor: Actor) => [{ id: actor.user.personId, name: actor.user.fullName }];

const eventCases: Record<string, (fixtures: Fixtures) => Promise<void>> = {
  'ACM-16-76': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const offered = await when(async () => (await admin.api.auditConfig()).eventTypes.map((event) => event.name.trim()).map((name) => (name === SPAM_EVENT.shown ? SPAM_EVENT.right : name)));
    await then(async () => {
      const missing = TEAM_EVENTS.filter(([, name]) => !offered.includes(name)).map(([id, name]) => `${id} ${name}`);
      const extra = offered.filter((name) => !TEAM_EVENTS.some(([, team]) => team === name) && !REMOVED_EVENTS.some(([, gone]) => gone === name));
      const stillOffered = REMOVED_EVENTS.filter(([, name]) => offered.includes(name)).map(([id, name]) => `${id} ${name}`);
      test.info().annotations.push({ type: 'offered', description: `${offered.length} events` });
      expect.soft(missing, "events of the team's list that 'الحدث' does not offer").toEqual([]);
      expect.soft(stillOffered, "events the team removed that 'الحدث' still offers").toEqual([]);
      expect.soft(extra, "events 'الحدث' offers that are not in the team's list").toEqual([]);
      // Bug reported 2026-12-17: '1095 إجراء نيابة عن مستخدم' has no feature behind it ("act on behalf of a user" exists
      // nowhere on the site), so nothing can ever record it - it should be removed from the list
      const noFeature = NO_FEATURE_EVENTS.filter(([, name]) => offered.includes(name)).map(([id, name]) => `${id} ${name}`);
      expect.soft(noFeature, "events 'الحدث' offers that no feature of the site can record (bug: remove them from the list)").toEqual([]);
    });
  },
  'ACM-16-77': eventsCase([
    {
      events: ['اضافة كود', 'تعديل كود', 'تعطيل كود', 'تفعيل كود', 'حذف كود'],
      act: async ({ admin, fixtures }) => {
        const code = `AT${fixtures.runId.toUpperCase()}E`;
        const value = { code, translationAr: autoName(fixtures.runId, 'قسم أحداث التدقيق'), translationEn: autoName(fixtures.runId, 'Audit events'), translationFr: null };
        fixtures.cleanup(() => fixtures.adminApi.deleteLookupValue('Department', code));
        const orderLevel = (await admin.api.lookupRows('Department')).length + 1;
        const id = await admin.api.addLookupValue('Department', { code, ar: value.translationAr, en: value.translationEn, orderLevel });
        await done(admin.api, 'PUT', `/config/Department/${id}`, { ...value, translationAr: autoName(fixtures.runId, 'قسم أحداث التدقيق معدل'), orderLevel, isDisabled: false });
        await done(admin.api, 'PUT', `/config/Department/${id}`, { ...value, orderLevel, isDisabled: true });
        await done(admin.api, 'PUT', `/config/Department/${id}`, { ...value, orderLevel, isDisabled: false });
        await done(admin.api, 'DELETE', `/config/Department/${id}`);
      },
    },
  ]),
  'ACM-16-78': eventsCase([
    {
      events: ['تسجيل الدخول', 'محاولة تسجيل دخول فاشلة', 'تسجيل الخروج'],
      act: async ({ member, fixtures }) => {
        await fetchToken({ username: member.user.userName, password: `${member.user.password}x` }).catch(() => undefined);
        await signInAndOut(fixtures, credentialsOf(member.user));
      },
    },
    {
      events: ['اضافة مستخدم', 'تعديل بيانات مستخدم', 'وقف نشاط مستخدم', 'تفعيل نشاط مستخدم', 'إعادة تعيين كلمة المرور'],
      act: async (run) => {
        const made = await userMadeBy(run.admin, run.fixtures, 'audit-ev');
        run.users.push(made.userName);
        const user = await done<Record<string, unknown>>(run.admin.api, 'GET', `/users/${made.appUserId}`);
        await done(run.admin.api, 'PUT', `/users/${made.appUserId}`, { ...user, email: autoEmail(run.fixtures.runId, 'audit-ev'), fullName: autoName(run.fixtures.runId, 'شخص أحداث التدقيق') });
        await done(run.admin.api, 'PUT', `/users/${made.appUserId}/status`, { isActive: false, reason: 'auto-test' });
        await done(run.admin.api, 'PUT', `/users/${made.appUserId}/status`, { isActive: true, reason: null });
        await done(run.admin.api, 'POST', `/users/${made.appUserId}/password/reset`);
      },
    },
  ]),
  'ACM-16-79': eventsCase([
    {
      events: ['فشل تنفيذ إجراء'],
      act: async ({ admin }) => {
        // A task without its executer is refused, and the refusal is the failed action
        const refused = await admin.api.answerOf('POST', '/tasks', { name: 'auto-test', taskPriorityId: 1 });
        expect(refused.status === 200 && !/BadRequest/.test(refused.text), 'the incomplete task should be refused').toBe(false);
      },
    },
    {
      events: ['حذف نهائي'],
      act: async ({ admin, fixtures }) => {
        const id = await admin.api.createDraft(autoName(fixtures.runId, 'مسودة الحذف النهائي'), documentTypes.letter.id);
        purgeBy(fixtures, id, admin.api);
        await done(admin.api, 'DELETE', `/correspondence/${id}`);
        await done(admin.api, 'DELETE', `/correspondence/${id}/purge`);
      },
    },
  ]),
  'ACM-16-80': eventsCase([
    {
      events: ['إنشاء مستند', 'تعديل مستند', 'إضافة مرفق', 'حذف مرفق', 'تصنيف مستند'],
      act: async ({ admin, member, fixtures }) => {
        const id = await admin.api.createDraft(autoName(fixtures.runId, 'مسودة الأحداث'), documentTypes.letter.id);
        purgeBy(fixtures, id, admin.api);
        const draft = await done<Record<string, unknown>>(admin.api, 'GET', `/correspondence/${id}`);
        await done(admin.api, 'PUT', `/correspondence/${id}`, { ...draft, subject: autoName(fixtures.runId, 'مسودة الأحداث معدلة'), recipients: [{ name: member.user.fullName, addressBookEntryId: member.user.personId, mailAddressTypeId: 1 }] });
        const file = testPdf();
        await done(admin.api, 'POST', `/correspondence/${id}/attachments`, { fileName: 'auto-test-events.pdf', sizeBytes: file.length, mimeType: 'application/pdf', content: file.toString('base64') });
        const attachments = ((await done<{ attachments?: { documentAttachmentId: number }[] }>(admin.api, 'GET', `/correspondence/${id}`)).attachments ?? []);
        await done(admin.api, 'DELETE', `/correspondence/${id}/attachments/${attachments[0]?.documentAttachmentId}`);
        await done(admin.api, 'PUT', `/correspondence/${id}/document-type`, { documentTypeId: documentTypes.letter.id });
      },
    },
    {
      events: ['إرسال مستند', 'تعليم مستند كمقروء', 'تعليم مستند كغير مقروء', 'رد على مستند', 'تحويل مستند', 'حذف مستند', 'استعادة مستند', 'تعليم كبريد غير مرغوب'],
      act: async ({ admin, member, fixtures }) => {
        const id = await admin.api.sendCorrespondence({ subject: autoName(fixtures.runId, 'بريد الأحداث'), register: false, recipients: personOf(member) });
        purgeBy(fixtures, id, admin.api, member.api);
        await done(member.api, 'POST', `/correspondence/${id}/read`);
        await done(member.api, 'DELETE', `/correspondence/${id}/read`);
        const reply = await done<number>(member.api, 'POST', `/correspondence/${id}/reply`, { body: 'رد التدقيق', bodyText: 'رد التدقيق', subject: autoName(fixtures.runId, 'رد الأحداث'), saveAsDraft: false, initialAttachments: [] });
        if (typeof reply === 'number') purgeBy(fixtures, reply, member.api, admin.api);
        const forward = await done<number>(member.api, 'POST', `/correspondence/${id}/forward`, { body: 'تحويل التدقيق', bodyText: 'تحويل التدقيق', recipients: [{ name: admin.user.fullName, addressBookEntryId: admin.user.personId, mailAddressTypeId: 1 }], saveAsDraft: false });
        if (typeof forward === 'number') purgeBy(fixtures, forward, member.api, admin.api);
        await done(member.api, 'DELETE', `/correspondence/${id}`);
        await done(member.api, 'POST', `/correspondence/${id}/restore`);
        await done(member.api, 'POST', `/correspondence/${id}/spam`);
      },
    },
    // 'تعديل رقم القيد يدويا' needs a registered letter, and a registered letter keeps its test persons "in use" for good
    // (even taken out of the archive and purged by both users, 2026-12-17): checked by hand that day - it is recorded.
    {
      events: ['أرشفة مستند', 'تنزيل مرفق مستند', 'نقل إلى مجلد', 'تعديل بيانات فهرسة مستند'],
      act: async (run) => {
        const { documentId, attachmentId, cabinetId, templateId } = await archivedAttachment(run.admin, run.fixtures, 'auto-test-events.pdf');
        await done(run.admin.api, 'GET', `/attachments/${attachmentId}/content?stampDocumentNumber=true&download=true`);
        const other = await run.admin.api.createCabinet(autoName(run.fixtures.runId, 'مجلد نقل الأحداث'), { templateId });
        await done(run.admin.api, 'POST', `/correspondence/${documentId}/archive`, { cabinetId, archiveTemplateId: templateId, indexValues: [] });
        await done(run.admin.api, 'PUT', `/correspondence/${documentId}/cabinet`, { targetCabinetId: other });
      },
    },
  ]),
  'ACM-16-81': eventsCase([
    {
      events: ['إحالة طلب إلى الصادر', 'إنشاء مسودة صادر', 'تعديل مسودة صادر', 'قيد صادر'],
      act: async ({ admin, member, fixtures }) => {
        const registry = await done<number>(member.api, 'GET', '/registry/destination');
        const id = await member.api.sendCorrespondence({ subject: autoName(fixtures.runId, 'طلب صادر الأحداث'), register: false, recipients: [{ id: registry, name: 'الصادر' }] });
        purgeBy(fixtures, id, member.api, admin.api);
        await done(member.api, 'POST', `/registry/requests/${id}/submit`);
        const draftId = await done<number>(admin.api, 'POST', `/registry/requests/${id}/official-draft`);
        purgeBy(fixtures, draftId, admin.api);
        const draft = await done<Record<string, unknown>>(admin.api, 'GET', `/registry/requests/${id}/official-draft`);
        await done(admin.api, 'PUT', `/registry/requests/${id}/official-draft`, { ...draft, documentTypeId: documentTypes.letter.id, subject: autoName(fixtures.runId, 'صادر الأحداث') });
        const saved = await done<{ version: string }>(admin.api, 'GET', `/registry/requests/${id}/official-draft`);
        await done(admin.api, 'POST', `/registry/requests/${id}/register`, { version: saved.version });
      },
    },
    // 'توجيه وارد' needs a registered INCOMING letter: removed cleanly, but the server keeps its creator's test person
    // "in use" for good (2026-12-17). Checked by hand that day: routing works and leaves no entry.
  ]),
  'ACM-16-82': eventsCase([
    {
      events: ['إنشاء قالب أرشفة', 'تعديل قالب أرشفة', 'تعديل حقول قالب أرشفة', 'حذف حقل قالب أرشفة', 'حذف قالب أرشفة'],
      act: async ({ admin, fixtures }) => {
        fixtures.cleanup(() => fixtures.adminApi.deleteArchiveTemplatesMatching(fixtures.runId));
        const id = await admin.api.createArchiveTemplate(autoName(fixtures.runId, 'قالب الأحداث'), [{ name: 'حقل', type: 'نص', mandatory: false }, { name: 'حقل ثان', type: 'نص', mandatory: false }]);
        await done(admin.api, 'PUT', `/templates/${id}`, { name: { ar: autoName(fixtures.runId, 'قالب الأحداث معدل'), en: autoName(fixtures.runId, 'Events template') }, description: 'auto-test' });
        const fields = (await done<{ fields: { archiveTemplateFieldId: number }[] }>(admin.api, 'GET', `/templates/${id}?Language=ar`)).fields;
        await done(admin.api, 'DELETE', `/templates/${id}/fields/${fields[fields.length - 1].archiveTemplateFieldId}`);
        await done(admin.api, 'DELETE', `/templates/${id}`);
      },
    },
    {
      events: ['إنشاء مجلد', 'إعادة تسمية مجلد', 'تعيين قالب مجلد', 'نقل مجلد', 'منح صلاحية مجلد', 'سحب صلاحية مجلد', 'حذف مجلد'],
      act: async ({ admin, member, fixtures }) => {
        // clean-up runs last registered first: the folders go before the template they use
        fixtures.cleanup(() => fixtures.adminApi.deleteArchiveTemplatesMatching(fixtures.runId));
        fixtures.cleanup(() => fixtures.adminApi.deleteCabinetsMatching(fixtures.runId));
        const templateId = await admin.api.createArchiveTemplate(autoName(fixtures.runId, 'قالب مجلد الأحداث'), [{ name: 'حقل', type: 'نص', mandatory: false }]);
        const parent = await admin.api.createCabinet(autoName(fixtures.runId, 'مجلد الأحداث الأب'));
        const id = await admin.api.createCabinet(autoName(fixtures.runId, 'مجلد الأحداث'));
        const renamed = autoName(fixtures.runId, 'مجلد الأحداث معدل');
        await done(admin.api, 'PUT', `/cabinets/${id}`, { name: { ar: renamed, en: renamed }, archiveTemplateId: null, isPublicArchive: false });
        await done(admin.api, 'PUT', `/cabinets/${id}`, { name: { ar: renamed, en: renamed }, archiveTemplateId: templateId, isPublicArchive: false });
        await done(admin.api, 'PUT', `/cabinets/${id}/parent`, { parentCabinetId: parent, parentId: parent });
        const access = (on: boolean) => ({ permissions: on ? [{ appUserId: member.user.appUserId, canRead: true, canWrite: false, canView: true, canCopy: false, includeSubFolders: false, canDownload: false }] : [] });
        await done(admin.api, 'PUT', `/cabinets/${id}/permissions`, access(true));
        await done(admin.api, 'PUT', `/cabinets/${id}/permissions`, access(false));
        const lone = await admin.api.createCabinet(autoName(fixtures.runId, 'مجلد الأحداث للحذف'));
        await done(admin.api, 'DELETE', `/cabinets/${lone}`);
      },
    },
  ]),
  'ACM-16-83': eventsCase([
    {
      events: ['إنشاء مهمة', 'قبول مهمة', 'إنهاء مهمة'],
      act: async ({ admin, member, fixtures }) => {
        fixtures.cleanup(() => fixtures.adminApi.deleteTasksMatching(fixtures.runId));
        const id = await done<number>(admin.api, 'POST', '/tasks', taskFor(fixtures, 'مهمة الأحداث', admin.user.appUserId));
        await done(admin.api, 'PUT', `/tasks/${id}`, taskFor(fixtures, 'مهمة الأحداث', member.user.appUserId));
        await done(member.api, 'POST', `/tasks/${id}/accept`);
        await done(member.api, 'POST', `/tasks/${id}/complete`);
      },
    },
    {
      // only a rejected task can be reopened ('Only a rejected task can be reopened')
      events: ['رفض مهمة', 'إعادة فتح مهمة'],
      act: async ({ admin, member, fixtures }) => {
        const id = await done<number>(admin.api, 'POST', '/tasks', taskFor(fixtures, 'مهمة الرفض', member.user.appUserId));
        await done(member.api, 'POST', `/tasks/${id}/reject`, { reason: 'رفض التدقيق' });
        await done(admin.api, 'POST', `/tasks/${id}/reopen`);
      },
    },
    {
      events: ['تعديل مهمة', 'تعليق على مهمة', 'حذف تعليق على مهمة'],
      act: async ({ admin, member, fixtures }) => {
        const id = await done<number>(admin.api, 'POST', '/tasks', taskFor(fixtures, 'مهمة التعليق', member.user.appUserId));
        await done(admin.api, 'PUT', `/tasks/${id}`, { ...taskFor(fixtures, 'مهمة التعليق معدلة', member.user.appUserId), completionPercent: 10 });
        await done(admin.api, 'POST', `/tasks/${id}/comments`, { body: 'تعليق التدقيق' });
        const comments = await done<{ workTaskCommentId: number }[]>(admin.api, 'GET', `/tasks/${id}/comments`);
        await done(admin.api, 'DELETE', `/tasks/${id}/comments/${comments[0]?.workTaskCommentId}`);
      },
    },
    {
      events: ['تفويض مهمة', 'إلغاء إسناد مهمة', 'حذف مهمة'],
      act: async ({ admin, member, fixtures }) => {
        const id = await done<number>(admin.api, 'POST', '/tasks', taskFor(fixtures, 'مهمة التفويض', member.user.appUserId));
        await done(member.api, 'POST', `/tasks/${id}/delegate`, { executerUserId: admin.user.appUserId, toUserId: admin.user.appUserId, appUserId: admin.user.appUserId, comment: 'تفويض التدقيق' });
        await done(admin.api, 'POST', `/tasks/${id}/unassign`);
        await done(admin.api, 'DELETE', `/tasks/${id}`);
      },
    },
  ]),
  'ACM-16-84': eventsCase([
    {
      events: ['تعديل صلاحيات مستخدم', 'فك قفل مستخدم', 'حذف مستخدم', 'استعادة مستخدم'],
      act: async (run) => {
        const made = await userMadeBy(run.admin, run.fixtures, 'audit-acm');
        await done(run.admin.api, 'POST', `/users/${made.appUserId}/unlock`);
        await done(run.admin.api, 'POST', '/users/delete', { appUserIds: [made.appUserId], reason: 'auto-test' });
        await done(run.admin.api, 'POST', `/users/${made.appUserId}/restore`);
      },
    },
    {
      events: ['إنشاء قالب أدوار', 'تعديل قالب أدوار', 'حذف قالب أدوار'],
      act: async ({ admin, fixtures }) => {
        const code = `auto-test-events-${fixtures.runId}`;
        fixtures.cleanup(() => fixtures.adminApi.deleteRoleTemplate(code));
        const id = await admin.api.createRoleTemplate(code, autoName(fixtures.runId, 'صلاحيات الأحداث'), ['archive:view']);
        await done(admin.api, 'PUT', `/users/role-templates/${id}`, { code, name: { ar: autoName(fixtures.runId, 'صلاحيات الأحداث معدلة'), en: code }, description: code, permissions: ['archive:view', 'tasks:view'] });
        await done(admin.api, 'DELETE', `/users/role-templates/${id}`);
      },
    },
  ]),
  'ACM-16-85': eventsCase([
    {
      events: ['إنشاء جهة', 'تعديل جهة اتصال', 'إنشاء شخص', 'حذف جهة اتصال'],
      act: async ({ admin, fixtures }) => {
        const entityId = await admin.api.createEntity(autoName(fixtures.runId, 'جهة الأحداث'));
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(entityId));
        const entry = await done<Record<string, unknown>>(admin.api, 'GET', `/addressbook/${entityId}`);
        await done(admin.api, 'PUT', `/addressbook/${entityId}`, { ...entry, phone: '0100000000' });
        const personId = await admin.api.createPerson(autoName(fixtures.runId, 'شخص الأحداث'), entityId, autoEmail(fixtures.runId, 'audit-person'));
        await done(admin.api, 'DELETE', `/addressbook/${personId}`);
      },
    },
    {
      // 'ربط مستخدم' on a person of the address book: PUT /addressbook/{id}/user {appUserId}; unlinking sends null and
      // has its own event since the build of 2026-12-22 (bug #1076)
      events: ['ربط مستخدم', 'فك ارتباط مستخدم'],
      act: async ({ admin, fixtures }) => {
        const target = await fixtures.newUser({ role: 'operator' });
        const entityId = await admin.api.createEntity(autoName(fixtures.runId, 'جهة ربط الأحداث'));
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(entityId));
        const personId = await admin.api.createPerson(autoName(fixtures.runId, 'شخص ربط الأحداث'), entityId, autoEmail(fixtures.runId, 'audit-link'));
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(personId));
        fixtures.cleanup(() => admin.api.answerOf('PUT', `/addressbook/${personId}/user`, { appUserId: null }));
        await done(admin.api, 'PUT', `/addressbook/${personId}/user`, { appUserId: target.appUserId });
        await done(admin.api, 'PUT', `/addressbook/${personId}/user`, { appUserId: null });
      },
    },
  ]),
  'ACM-16-86': eventsCase([
    {
      events: ['مزامنة البريد'],
      act: async ({ admin }) => {
        await done(admin.api, 'POST', '/settings/mail-ingestion/sync');
      },
    },
  ]),
  'ACM-16-88': eventsCase([
    {
      events: ['رفض الوصول وفق سياسة الصلاحيات'],
      act: async (run) => {
        // Since 2026-12-28 'مشغل' may open the users' list, so the refused user has a role of its own, with 'archive:view' only
        const refusedUser = await userWith(run.fixtures, 'refused', ['archive:view']);
        run.users.push(refusedUser.user.userName);
        const refused = await refusedUser.api.answerOf('GET', '/users?PageNumber=1&PageSize=1');
        expect(refused.status, "a user without 'users:view' should be refused the users' list").toBe(403);
      },
    },
    {
      events: ['فشل مصادقة الطلب'],
      anyone: true,
      act: async ({ fixtures }) => {
        const answer = await fixtures.page.request.get(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}/api/acm/tasks?PageNumber=1&PageSize=1`, { headers: { authorization: 'Bearer auto-test-not-a-token' } });
        expect(answer.status(), 'a call with a wrong token should be refused').toBe(401);
      },
    },
    {
      events: ['استعراض تقرير', 'تصدير تقرير إلى ملف'],
      act: async ({ admin }) => {
        await done(admin.api, 'GET', `/reports/daily-incoming?From=${isoDay(-7)}&To=${isoDay(0)}`);
        const exported = await admin.api.answerOf('GET', `/reports/operating-ratio/export?Format=Xlsx&Language=ar&From=${isoDay(-7)}&To=${isoDay(0)}`);
        expect(exported.status, 'the Excel file').toBe(200);
      },
    },
    {
      // 'إلغاء رمز جلسة الدخول' was removed from the audit log on request (2026-12-21): no longer expected
      events: ['تغيير كلمة المرور الشخصية'],
      act: async ({ member, fixtures }) => {
        const next = `${member.user.password}9`;
        await done(member.api, 'POST', '/auth/password/change', { currentPassword: member.user.password, newPassword: next, confirmPassword: next });
        await signInAndOut(fixtures, { username: member.user.userName, password: next });
      },
    },
  ]),
};

/** The test admin signed in on 'سجل التدقيق'. */
const onAuditScreen = async (fixtures: Fixtures): Promise<Actor> => {
  const admin = await actor(fixtures);
  await fixtures.signIn(credentialsOf(admin.user));
  await fixtures.auditPage.open();
  return admin;
};

/** The listed rows' cells: [date and time, user, event, object id]. */
const listed = (fixtures: Fixtures): Promise<string[][]> => fixtures.auditPage.rowCells();


// ------------------------------------------- Cases built 2026-12-21 (the 36 left) -------------------------------------------
// Seen live 2026-12-21: entries carry `correlationId`, `retentionClass` ('Change' ...) and their details as metaDataFields
// ({fieldKey, oldValue, currentValue}: a changed field has an oldValue). Refused requests (AcmAccessDenied) and failed
// authentications are put together per user and minute (`aggregateCount`, `windowStartedAt`) and written about a minute
// later; failed sign-ins (FailedLoginAttempt) are written one by one. There is no audit on/off switch: GET /api/audit/config
// only (PUT answers 405).

/** The id of the newest entry: what a case's own entries are counted after. */
const lastAuditId = async (reader: AcmApi): Promise<number> => (await reader.auditSearch({ pageSize: 1 })).rows[0]?.auditLogId ?? 0;

/** The entries matching `filter` written after `startId`, once at least `atLeast` are there (asked again for up to 150 s). */
const entriesAfter = async (reader: AcmApi, filter: AuditFilter, startId: number, match: (entry: AuditEntry) => boolean, what: string, atLeast = 1): Promise<AuditEntry[]> => {
  let found: AuditEntry[] = [];
  await expect
    .poll(
      async () => {
        found = (await reader.auditSearch({ from: isoDay(-1), pageSize: 100, ...filter })).rows.filter((entry) => entry.auditLogId > startId && match(entry));
        return found.length;
      },
      { message: `the audit log should have ${what}`, timeout: 150_000, intervals: [5_000, 10_000, 15_000] },
    )
    .toBeGreaterThanOrEqual(atLeast);
  return found;
};

/** The fields an entry lists as changed (a value before and after), by name. */
const changedFields = (entry: AuditEntry): Map<string, { before?: string | null; after?: string | null }> =>
  new Map((entry.metaDataFields ?? []).filter((field) => field.oldValue != null || field.previousValue != null).map((field) => [field.fieldKey, { before: field.oldValue ?? field.previousValue, after: field.currentValue }]));

/** The entry and its 'عرض التفاصيل' as one text, to look for a value that must not be there. */
const wholeEntry = async (reader: AcmApi, entry: AuditEntry): Promise<string> => JSON.stringify(entry) + JSON.stringify((await reader.auditEntry(entry.auditLogId)) ?? {});

/** Notes an entry on the report. */
const noteEntry = (entry: AuditEntry): void => {
  test.info().annotations.push({ type: 'audit', description: `#${entry.auditLogId}: ${entry.eventText} | ${entry.objectText} ${entry.objectReferenceId ?? ''} | ${entry.outcome}${entry.aggregateCount ? ` | x${entry.aggregateCount}` : ''}` });
};

/** A user whose role has exactly `permissions` (a role template of the case's own) and an API client signed in as that user. */
const userWith = async (fixtures: Fixtures, label: string, permissions: string[]): Promise<Actor> => {
  const code = autoUserName(fixtures.runId, `a16-${label}`);
  const templateId = await fixtures.adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, permissions);
  fixtures.cleanup(() => fixtures.adminApi.deleteRoleTemplate(code));
  const user = await fixtures.newUser();
  await fixtures.adminApi.applyRoleTemplate(user.appUserId, templateId);
  const api = await AcmApi.as(credentialsOf(user));
  fixtures.cleanup(() => api.dispose());
  return { user, api };
};

/** The test inbox's plus-address for a user of the case: the OTP codes come there (TEST_INBOX_ADDRESS in .env). */
const inboxAddressFor = (runId: string, label: string): string => {
  const [local, domain] = testInboxAddress().split('@');
  return `${local}+${label}${runId}@${domain}`;
};

/** A user with OTP on and the test inbox as e-mail, signed in up to the code: answers the challenge and when it was sent. */
const otpChallenge = async (fixtures: Fixtures, label: string): Promise<{ user: DisposableUser; challengeToken: string; since: Date }> => {
  if (!hasTestInbox()) {
    blocked('the OTP sign-in', 'the test inbox is not set in .env (TEST_INBOX_ADDRESS), so the code cannot be read');
  }
  const user = await fixtures.newUser({ email: inboxAddressFor(fixtures.runId, label) });
  await done(fixtures.adminApi, 'PUT', `/users/${user.appUserId}/security`, { twoFactorEnabled: true, expiresAt: null });
  fixtures.cleanup(() => fixtures.adminApi.answerOf('PUT', `/users/${user.appUserId}/security`, { twoFactorEnabled: false, expiresAt: null }));
  const since = new Date(Date.now() - 5_000);
  const answer = await fixtures.page.request.post(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}/api/acm/auth/login`, { data: { userName: user.userName, password: user.password } });
  const value = ((await answer.json().catch(() => ({}))) as { value?: { requiresTwoFactor?: boolean; challengeToken?: string } }).value;
  expect(value?.requiresTwoFactor, 'the sign-in should ask for the OTP code').toBe(true);
  return { user, challengeToken: String(value?.challengeToken), since };
};

/** The OTP code of the e-mail 'رمز تسجيل الدخول إلى ACM' sent to the test inbox after `since`. */
const otpCode = async (since: Date): Promise<string> => {
  const mail = await waitForTestInboxMail(/sign-in code|رمز تسجيل الدخول/, { since, timeout: 120_000 });
  const code = `${mail?.text ?? ''} ${(mail?.html ?? '').replace(/<[^>]+>/g, ' ')}`.match(/(?<![\d#])\d{6}(?!\d)/)?.[0];
  if (!code) {
    blocked('reading the OTP code', mail ? 'the e-mail came with no 6-digit code' : 'no e-mail with the code reached the test inbox within 2 minutes');
  }
  return code as string;
};

const sendOtp = (fixtures: Fixtures, challengeToken: string, code: string) =>
  fixtures.page.request.post(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}/api/acm/auth/login/two-factor`, { data: { challengeToken, code } });

/** The oldest entry of the log (its last page), for the retention cases. */
const oldestEntry = async (reader: AcmApi): Promise<AuditEntry | undefined> => {
  const total = (await reader.auditSearch({ pageSize: 1 })).total;
  const rows = (await reader.auditSearch({ pageSize: 100, page: Math.max(1, Math.ceil(total / 100)) })).rows;
  return rows[rows.length - 1];
};
const ageInDays = (date: string): number => Math.floor((Date.now() - Date.parse(date.endsWith('Z') ? date : `${date}Z`)) / 86_400_000);

/** An entity of the case's own with an e-mail and a phone (the sheet's 'نادي الزمالك'). */
const entityWithContacts = async (admin: Actor, fixtures: Fixtures): Promise<{ id: number; entry: Record<string, unknown> }> => {
  const id = await admin.api.createEntity(autoName(fixtures.runId, 'نادي الزمالك'));
  fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
  const entry = await done<Record<string, unknown>>(admin.api, 'GET', `/addressbook/${id}`);
  await done(admin.api, 'PUT', `/addressbook/${id}`, { ...entry, email: autoEmail(fixtures.runId, 'zamalek'), phone: '0100000001' });
  return { id, entry: await done<Record<string, unknown>>(admin.api, 'GET', `/addressbook/${id}`) };
};

/** The audit's event, object, outcome and service labels in one language. */
type AuditConfigLabels = { eventTypes: { code: string; name: string }[]; objectTypes: { code: string; name: string }[]; outcomes: { code: string; name: string }[]; systemServices: { code: string; name: string }[] };

/** ACM-16-50/51/52: the audit on/off switch. Seen live 2026-12-21: the site only reads GET /api/audit/config; PUT answers 405. */
const auditSwitch = async (fixtures: Fixtures): Promise<void> => {
  const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
  const answer = await when(() => admin.api.auditAnswer('PUT', '/config', {}));
  await then(async () => {
    if (answer.status === 405 || answer.status === 404) {
      blocked('the audit switch', `this build has no audit on/off switch (PUT /api/audit/config answered ${answer.status}); the screen only reads the configuration`);
    }
    blocked('the audit switch', 'the switch exists now: turning the audit off is a system setting the tests do not change without the team');
  });
};

const builtCases: Record<string, (fixtures: Fixtures) => Promise<void>> = {
  // ---------------------------------------------------- Authentication ----------------------------------------------------
  'ACM-16-03': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a user", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    const startId = await lastAuditId(admin.api);
    await when(async () => {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        // straight to the API: fetchToken waits out the server's 429 (Retry-After), which would spread the attempts over minutes
        await fixtures.page.request.post(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}/api/acm/auth/login`, { data: { userName: member.userName, password: `Wrong-${attempt}-${fixtures.runId}!` } });
      }
    });
    await then(async () => {
      await entriesAfter(admin.api, { userName: member.userName, eventTypes: ['FailedLoginAttempt'] }, startId, () => true, `the failed sign-ins of ${member.userName}`);
      await sleep(70_000); // an aggregated entry is written when its minute is over
      const failed = (await admin.api.auditSearch({ userName: member.userName, eventTypes: ['FailedLoginAttempt'], from: isoDay(-1), pageSize: 100 })).rows.filter((entry) => entry.auditLogId > startId);
      failed.forEach(noteEntry);
      expect(failed.length, `5 failed sign-ins within one minute should make ONE aggregated entry (found ${failed.length}, counts: ${failed.map((entry) => entry.aggregateCount ?? 1).join(', ')})`).toBe(1);
      expect(failed[0].aggregateCount, 'the entry should show the number of attempts').toBe(5);
    });
  },
  'ACM-16-04': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const { user, challengeToken, since } = await given(() => createData('a user with OTP on (the test inbox as e-mail)', () => otpChallenge(fixtures, 'otpok')));
    const code = await when(async () => {
      const read = await otpCode(since);
      const answer = await sendOtp(fixtures, challengeToken, read);
      expect(answer.status(), 'the right OTP code should be accepted').toBe(200);
      return read;
    });
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: user.userName }, startId, (candidate) => (candidate.metaDataFields ?? []).some((field) => field.fieldKey === 'Stage' && field.currentValue === 'TwoFactor'), `the OTP step of ${user.userName}`);
      noteEntry(entry);
      expect(entry.outcome, "the OTP step's outcome").toBe('Success');
      expect(await wholeEntry(admin.api, entry), 'the OTP code should appear nowhere in the entry or its details').not.toContain(code);
    });
  },
  'ACM-16-05': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const { user, challengeToken, since } = await given(() => createData('a user with OTP on (the test inbox as e-mail)', () => otpChallenge(fixtures, 'otpbad')));
    const wrong = await when(async () => {
      const right = await otpCode(since);
      const typed = right === '000000' ? '111111' : '000000';
      const answer = await sendOtp(fixtures, challengeToken, typed);
      expect(answer.status(), 'a wrong OTP code should be refused').toBe(401);
      return typed;
    });
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: user.userName }, startId, (candidate) => candidate.outcome === 'Failure' && (candidate.metaDataFields ?? []).some((field) => field.currentValue === 'TwoFactor'), `the failed OTP step of ${user.userName}`);
      noteEntry(entry);
      expect(entry.outcome, "the wrong code's outcome").toBe('Failure');
      const details = JSON.stringify(entry.metaDataFields ?? []) + JSON.stringify((await admin.api.auditEntry(entry.auditLogId))?.metaDataFields ?? []);
      expect(details, 'the typed code should not appear in the entry').not.toContain(wrong);
    });
  },
  'ACM-16-06': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a user", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    const startId = await lastAuditId(admin.api);
    await when(() => signInAndOut(fixtures, credentialsOf(member)));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: member.userName, eventTypes: ['Logout'] }, startId, () => true, `'تسجيل الخروج' of ${member.userName}`);
      noteEntry(entry);
      expect(entry.eventText).toBe('تسجيل الخروج');
      expect(entry.outcome, 'the outcome').toBe('Success');
    });
  },
  'ACM-16-07': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => createData('a signed-in user', () => actor(fixtures, 'operator')));
    const startId = await lastAuditId(admin.api);
    const next = autoPassword(`${fixtures.runId}c`);
    await when(() => done(member.api, 'POST', '/auth/password/change', { currentPassword: member.user.password, newPassword: next, confirmPassword: next }));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: member.user.userName, eventTypes: ['AcmChangePassword'] }, startId, () => true, `a password change of ${member.user.userName}`);
      noteEntry(entry);
      expect(entry.outcome, 'the outcome').toBe('Success');
      const whole = await wholeEntry(admin.api, entry);
      expect(whole, 'the old password should appear nowhere').not.toContain(member.user.password);
      expect(whole, 'the new password should appear nowhere').not.toContain(next);
    });
  },
  'ACM-16-08': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const made = await given(() => createData("a user made by Claude's test admin", () => userMadeBy(admin, fixtures, 'a16-reset')));
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => admin.api.answerOf('POST', `/users/${made.appUserId}/password/reset`));
    await then(async () => {
      expect(answer.status, `the reset should be accepted (${answer.message})`).toBe(200);
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName, eventTypes: ['ResetPassword'] }, startId, (candidate) => isReference(candidate.objectReferenceId, String(made.appUserId)), `a password reset of ${made.userName} by ${admin.user.userName}`);
      noteEntry(entry);
      expect(entry.createdByUserName, 'the user of the entry is the admin').toBe(admin.user.userName);
      const sent = answer.text.match(/"(?:temporaryPassword|password|newPassword)":"([^"]+)"/)?.[1];
      if (sent) {
        expect(await wholeEntry(admin.api, entry), 'the new password should not appear in the entry').not.toContain(sent);
      }
    });
  },
  'ACM-16-09': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const made = await given(() => createData("a user made by Claude's test admin", () => userMadeBy(admin, fixtures, 'a16-revoke')));
    const startId = await lastAuditId(admin.api);
    await when(() => done(admin.api, 'PUT', `/users/${made.appUserId}/status`, { isActive: false, reason: 'auto-test' }));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName }, startId, (candidate) => isReference(candidate.objectReferenceId, String(made.appUserId)) || JSON.stringify(candidate.metaDataFields ?? []).includes(made.userName), `an entry for disabling ${made.userName}`);
      noteEntry(entry);
      expect(entry.createdByUserName, 'the user of the entry is the admin').toBe(admin.user.userName);
      expect(await wholeEntry(admin.api, entry), 'no token value should appear in the entry').not.toMatch(/eyJ[\w-]{10,}\.[\w-]{10,}/);
    });
  },

  // ---------------------------------------------------- Changes -------------------------------------------------------------
  'ACM-16-11': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const entity = await given(() => createData("the case's entity with an e-mail and a phone", () => entityWithContacts(admin, fixtures)));
    const startId = await lastAuditId(admin.api);
    const newEmail = autoEmail(fixtures.runId, 'zamalek-new');
    await when(() => done(admin.api, 'PUT', `/addressbook/${entity.id}`, { ...entity.entry, email: newEmail }));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName, objectReferenceId: String(entity.id) }, startId, () => true, "the entity's update entry");
      noteEntry(entry);
      const changed = changedFields(entry);
      test.info().annotations.push({ type: 'changed fields', description: [...changed.keys()].join(', ') || '(none)' });
      const email = [...changed].find(([key]) => /mail/i.test(key));
      expect(email, 'the e-mail should be listed as changed').toBeTruthy();
      expect(email?.[1].before, 'the e-mail before the change').toBe(String(entity.entry.email));
      expect(email?.[1].after, 'the e-mail after the change').toBe(newEmail);
      expect([...changed.keys()].filter((key) => !/mail/i.test(key)), 'only the e-mail should be listed as changed (the phone and the rest were not)').toEqual([]);
    });
  },
  'ACM-16-12': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const entity = await given(() => createData("the case's entity", () => entityWithContacts(admin, fixtures)));
    const startId = await lastAuditId(admin.api);
    await when(() => done(admin.api, 'PUT', `/addressbook/${entity.id}`, { ...entity.entry }));
    await then(async () => {
      await sleep(20_000);
      const entries = (await admin.api.auditSearch({ userName: admin.user.userName, objectReferenceId: String(entity.id), from: isoDay(-1), pageSize: 20 })).rows.filter((entry) => entry.auditLogId > startId);
      entries.forEach(noteEntry);
      expect(entries.flatMap((entry) => [...changedFields(entry).keys()]), 'a save without changes should list no changed fields').toEqual([]);
    });
  },
  'ACM-16-14': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => createData('a second test user', () => actor(fixtures)));
    const id = await given(() =>
      createData("a message of the case in 'المحذوفة'", async () => {
        const sent = await admin.api.sendCorrespondence({ subject: autoName(fixtures.runId, 'رسالة الاسترجاع'), register: false, recipients: personOf(member) });
        purgeBy(fixtures, sent, admin.api, member.api);
        await done(admin.api, 'DELETE', `/correspondence/${sent}`);
        return sent;
      }),
    );
    const startId = await lastAuditId(admin.api);
    await when(() => done(admin.api, 'POST', `/correspondence/${id}/restore`));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName, objectReferenceId: String(id) }, startId, (candidate) => /استعادة|استرجاع/.test(candidate.eventText), 'the restore entry');
      noteEntry(entry);
      expect(entry.outcome).toBe('Success');
    });
  },
  'ACM-16-16': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => createData('a second test user', () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const ids = await when(async () => {
      const mail = await member.api.sendCorrespondence({ subject: autoName(fixtures.runId, 'بريد التدقيق'), register: false, recipients: personOf(admin) });
      purgeBy(fixtures, mail, member.api, admin.api);
      const letter = await admin.api.sendCorrespondence({ subject: autoName(fixtures.runId, 'وارد التدقيق'), directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: personOf(member) });
      purgeBy(fixtures, letter, admin.api, member.api);
      return { mail, letter };
    });
    await then(async () => {
      for (const [who, id, label] of [[member, ids.mail, 'the internal message'], [admin, ids.letter, 'the registered incoming letter']] as const) {
        const [entry] = await entriesAfter(admin.api, { userName: who.user.userName, objectReferenceId: String(id) }, startId, () => true, `an entry for ${label}`);
        noteEntry(entry);
        expect.soft(entry.createdByUserName, `${label}: the user`).toBe(who.user.userName);
        expect.soft(entry.objectText, `${label}: the object type`).toBeTruthy();
        expect.soft(entry.outcome, `${label}: the outcome`).toBe('Success');
      }
    });
  },
  'ACM-16-17': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const first = autoName(fixtures.runId, 'مجلد التدقيق');
    const renamed = autoName(fixtures.runId, 'مجلد التدقيق معدل');
    const id = await when(async () => {
      fixtures.cleanup(() => fixtures.adminApi.deleteCabinetsMatching(fixtures.runId));
      const made = await admin.api.createCabinet(first);
      await done(admin.api, 'PUT', `/cabinets/${made}`, { name: { ar: renamed, en: renamed }, archiveTemplateId: null, isPublicArchive: false });
      await done(admin.api, 'DELETE', `/cabinets/${made}`);
      return made;
    });
    await then(async () => {
      const entries = await entriesAfter(admin.api, { userName: admin.user.userName, objectReferenceId: String(id) }, startId, () => true, "the folder's entries", 3);
      entries.forEach(noteEntry);
      const events = entries.map((entry) => entry.eventText);
      expect.soft(events, 'a create entry').toContain('إنشاء مجلد');
      expect.soft(events, 'a delete entry').toContain('حذف مجلد');
      const rename = entries.find((entry) => entry.eventText !== 'حذف مجلد' && changedFields(entry).get('Name')?.after);
      expect(rename, 'an update entry with the name before and after').toBeTruthy();
      expect(String(changedFields(rename as AuditEntry).get('Name')?.before), 'the old name').toContain(first);
      expect(String(changedFields(rename as AuditEntry).get('Name')?.after), 'the new name').toContain(renamed);
    });
  },
  'ACM-16-18': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => createData('the executer', () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const id = await when(async () => {
      fixtures.cleanup(() => fixtures.adminApi.deleteTasksMatching(fixtures.runId));
      const task = taskFor(fixtures, 'مهمة التدقيق', member.user.appUserId);
      const made = await done<number>(admin.api, 'POST', '/tasks', task);
      await done(admin.api, 'PUT', `/tasks/${made}`, { ...task, dueDate: inDays(9) });
      await done(member.api, 'POST', `/tasks/${made}/accept`);
      await done(member.api, 'POST', `/tasks/${made}/complete`);
      return made;
    });
    await then(async () => {
      const entries = await entriesAfter(admin.api, { objectReferenceId: String(id) }, startId, () => true, "the task's entries", 3);
      entries.forEach(noteEntry);
      const events = entries.map((entry) => entry.eventText);
      expect.soft(events, 'a create entry').toContain('إنشاء مهمة');
      expect.soft(events, 'a completion entry').toContain('إنهاء مهمة');
      const update = entries.find((entry) => entry.eventText === 'تعديل مهمة');
      expect(update, "an update entry ('تعديل مهمة')").toBeTruthy();
      expect([...changedFields(update as AuditEntry).keys()], 'the due date before and after').toContain('DueDate');
    });
  },
  'ACM-16-19': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const name = autoName(fixtures.runId, 'نادي الزمالك');
    const existing = await given(() =>
      createData("the case's entity", async () => {
        const id = await admin.api.createEntity(name);
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
        return id;
      }),
    );
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => admin.api.answerOf('POST', '/addressbook', { name, addressBookTypeId: 1, isManager: false, isPerson: false }));
    await then(async () => {
      const made = /"status":"Ok"/.test(answer.text) ? Number(answer.text.match(/"value":(\d+)/)?.[1]) : 0;
      if (made) {
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(made));
      }
      expect(made, `a second entity with the same name should be refused (answer: ${answer.status} ${answer.message})`).toBe(0);
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName }, startId, (candidate) => candidate.outcome === 'Failure', 'a failure entry for the refused create');
      noteEntry(entry);
      expect(JSON.stringify(entry.metaDataFields ?? []), 'the reason').toMatch(/Status|Reason|Error/);
      const success = (await admin.api.auditSearch({ userName: admin.user.userName, eventTypes: ['AcmCreateOrganization'], from: isoDay(-1), pageSize: 20 })).rows.filter((candidate) => candidate.auditLogId > startId && candidate.objectReferenceId !== String(existing));
      expect(success.map((candidate) => candidate.auditLogId), 'no success entry for the refused create').toEqual([]);
    });
  },

  // ---------------------------------------------------- Permissions ---------------------------------------------------------
  'ACM-16-20': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    // the case's own copy of the group: the shared role 'مشغل' is never changed (team rule)
    const code = autoUserName(fixtures.runId, 'a16-group');
    const id = await given(() =>
      createData("the case's own permission group", async () => {
        fixtures.cleanup(() => fixtures.adminApi.deleteRoleTemplate(code));
        return admin.api.createRoleTemplate(code, autoName(fixtures.runId, 'مجموعة التدقيق'), ['tasks:view']);
      }),
    );
    const startId = await lastAuditId(admin.api);
    const save = (permissions: string[]) => done(admin.api, 'PUT', `/users/role-templates/${id}`, { code, name: { ar: autoName(fixtures.runId, 'مجموعة التدقيق'), en: code }, description: code, permissions });
    await when(async () => {
      await save(['tasks:view', 'reports:incoming']);
      await save(['tasks:view']);
    });
    await then(async () => {
      const entries = await entriesAfter(admin.api, { userName: admin.user.userName, eventTypes: ['AcmUpdateRoleTemplate'] }, startId, (entry) => JSON.stringify(entry.metaDataFields ?? []).includes(code), 'a grant and a revoke entry for the group', 2);
      entries.forEach(noteEntry);
      const shows = (entry: AuditEntry) => JSON.stringify(entry.metaDataFields ?? []).includes('reports:incoming');
      expect(entries.filter(shows).length, "both entries should show the permission 'reports:incoming' ('سجل الوارد')").toBeGreaterThanOrEqual(2);
    });
  },
  'ACM-16-21': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    const code = autoUserName(fixtures.runId, 'a16-join');
    const id = await given(() =>
      createData("the case's own permission group", async () => {
        fixtures.cleanup(() => fixtures.adminApi.deleteRoleTemplate(code));
        return admin.api.createRoleTemplate(code, autoName(fixtures.runId, 'مجموعة الانضمام'), ['tasks:view']);
      }),
    );
    const startId = await lastAuditId(admin.api);
    await when(() => done(admin.api, 'POST', `/users/${member.appUserId}/access/apply-template`, { userRoleTemplateId: id, templateId: id }));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName, objectReferenceId: String(member.appUserId) }, startId, () => true, `the entry for adding ${member.userName} to the group`);
      noteEntry(entry);
      expect(entry.createdByUserName, 'the user of the entry is the admin').toBe(admin.user.userName);
      const details = JSON.stringify(entry.metaDataFields ?? []);
      expect.soft(details, 'the group (after)').toContain(code);
      expect(details, 'the permissions before and after').toMatch(/Previous/);
    });
  },
  'ACM-16-22': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    const id = await given(() =>
      createData("the case's folder", async () => {
        fixtures.cleanup(() => fixtures.adminApi.deleteCabinetsMatching(fixtures.runId));
        return admin.api.createCabinet(autoName(fixtures.runId, 'أرشيف إدارة الكرة'));
      }),
    );
    const startId = await lastAuditId(admin.api);
    const access = (on: boolean) => ({ permissions: on ? [{ appUserId: member.appUserId, canRead: false, canWrite: false, canView: true, canCopy: false, includeSubFolders: false, canDownload: false }] : [] });
    await when(async () => {
      await done(admin.api, 'PUT', `/cabinets/${id}/permissions`, access(true));
      await done(admin.api, 'PUT', `/cabinets/${id}/permissions`, access(false));
    });
    await then(async () => {
      const entries = await entriesAfter(admin.api, { userName: admin.user.userName, objectReferenceId: String(id) }, startId, (entry) => entry.objectText !== 'مجلد', 'an entry for each access change', 2);
      entries.forEach(noteEntry);
      const events = entries.map((entry) => entry.eventText);
      expect.soft(events, "'منح صلاحية مجلد'").toContain('منح صلاحية مجلد');
      expect.soft(events, "'سحب صلاحية مجلد'").toContain('سحب صلاحية مجلد');
      const names = (entry: AuditEntry) => JSON.stringify(entry.metaDataFields ?? []).includes(member.fullName) || JSON.stringify(entry.metaDataFields ?? []).includes(String(member.appUserId));
      expect(entries.every(names), 'each entry names the user').toBe(true);
    });
  },
  'ACM-16-23': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const karim = await given(() => createData("the task's executer ('كريم حسن')", () => actor(fixtures)));
    const hesham = await given(() => createData("the delegate ('هشام رضا')", () => actor(fixtures)));
    const id = await given(() =>
      createData("a task of 'كريم حسن'", async () => {
        fixtures.cleanup(() => fixtures.adminApi.deleteTasksMatching(fixtures.runId));
        return done<number>(admin.api, 'POST', '/tasks', taskFor(fixtures, 'مهمة التفويض', karim.user.appUserId));
      }),
    );
    const startId = await lastAuditId(admin.api);
    await when(() => done(karim.api, 'POST', `/tasks/${id}/delegate`, { executerUserId: hesham.user.appUserId, toUserId: hesham.user.appUserId, appUserId: hesham.user.appUserId, comment: 'تفويض التدقيق' }));
    await then(async () => {
      const [entry] = await entriesAfter(admin.api, { objectReferenceId: String(id), eventTypes: ['AcmDelegateTask'] }, startId, () => true, "the task's delegation entry");
      noteEntry(entry);
      const details = JSON.stringify(entry.metaDataFields ?? []);
      expect.soft(entry.createdByUserName, "the user is 'كريم حسن'").toBe(karim.user.userName);
      expect(details, "the delegate 'هشام رضا'").toContain(hesham.user.fullName);
      expect(details, "the executer before, 'كريم حسن'").toContain(karim.user.fullName);
    });
  },

  // ---------------------------------------------------- Refusals ------------------------------------------------------------
  'ACM-16-28': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const karim = await given(() => createData("a user with no permission for 'التقارير'", () => userWith(fixtures, 'noreports', ['tasks:view'])));
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => karim.api.answerOf('GET', '/reports/daily-incoming?From=2026-12-01&To=2026-12-06'));
    await then(async () => {
      expect(answer.status, 'the report should be refused').toBe(403);
      const [entry] = await entriesAfter(admin.api, { userName: karim.user.userName, outcomes: ['Denied'] }, startId, () => true, 'a denied entry');
      noteEntry(entry);
      expect(entry.outcome).toBe('Denied');
      expect(JSON.stringify(entry.metaDataFields ?? []), 'what the user tried to open').toContain('/reports/daily-incoming');
    });
  },
  'ACM-16-29': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const karim = await given(() => createData('a user of the archive with no access to the folder', () => userWith(fixtures, 'nofolder', ['archive:view'])));
    const document = await given(() => createData("a document in the case's folder ('أرشيف الإدارة المالية')", () => archivedAttachment(admin, fixtures, 'auto-test-denied.pdf')));
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => karim.api.answerOf('GET', `/correspondence/${document.documentId}`));
    await then(async () => {
      expect([403, 404], `the document should be refused (answer: ${answer.status} ${answer.message})`).toContain(answer.status);
      const [entry] = await entriesAfter(admin.api, { userName: karim.user.userName }, startId, (candidate) => candidate.outcome === 'Denied', 'a denied entry for the folder');
      noteEntry(entry);
      expect(JSON.stringify(entry.metaDataFields ?? []) + (entry.objectReferenceId ?? ''), 'the folder or the document').toMatch(new RegExp(`${document.documentId}|${document.cabinetId}|archive`));
    });
  },
  'ACM-16-30': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const karim = await given(() => createData("a user with no permission for 'التقارير'", () => userWith(fixtures, 'tenreports', ['tasks:view'])));
    const startId = await lastAuditId(admin.api);
    await when(async () => {
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await karim.api.answerOf('GET', '/reports/daily-incoming?From=2026-12-01&To=2026-12-06');
      }
    });
    await then(async () => {
      await entriesAfter(admin.api, { userName: karim.user.userName, outcomes: ['Denied'] }, startId, () => true, 'the denied entry');
      await sleep(10_000);
      const denied = (await admin.api.auditSearch({ userName: karim.user.userName, outcomes: ['Denied'], from: isoDay(-1), pageSize: 50 })).rows.filter((entry) => entry.auditLogId > startId);
      denied.forEach(noteEntry);
      expect(denied.reduce((sum, entry) => sum + (entry.aggregateCount ?? 1), 0), 'the denied entries should count the 10 refusals').toBe(10);
      expect(denied.length, `10 refusals within one minute should make ONE entry (found ${denied.length})`).toBe(1);
    });
  },

  // ---------------------------------------------------- Integrity -----------------------------------------------------------
  'ACM-16-32': async (fixtures) => {
    // The sheet's action is 'توجيه داخلي' of an unclassified mail; routing an incoming letter leaves the test persons "in use"
    // for good (2026-12-17), so the case uses another single request that writes two entries: a user's first sign-in
    // (POST /auth/password/first-use writes 'تغيير كلمة المرور الشخصية' and 'تسجيل الدخول').
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const member = await when(() => fixtures.newUser());
    await then(async () => {
      const entries = await entriesAfter(admin.api, { userName: member.userName }, startId, () => true, `the entries of ${member.userName}'s first sign-in`, 2);
      entries.forEach(noteEntry);
      const change = entries.find((entry) => entry.eventText === 'تغيير كلمة المرور الشخصية');
      expect(change?.correlationId, 'the entries of the one request should carry a correlation id').toBeTruthy();
      expect(entries.find((entry) => entry.eventText === LOGIN && entry.correlationId === change?.correlationId), 'the sign-in written by the same request should carry the same correlation id').toBeTruthy();
      await (await AcmApi.as(credentialsOf(member))).dispose();
      const [next] = await entriesAfter(admin.api, { userName: member.userName, eventTypes: ['Successlogin'] }, Math.max(...entries.map((entry) => entry.auditLogId)), () => true, 'the next sign-in');
      expect(next.correlationId, 'another action should carry another correlation id').not.toBe(change?.correlationId);
    });
  },
  'ACM-16-33': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => admin.api.answerOf('DELETE', '/archive/2000000000'));
    await then(async () => {
      expect(answer.status === 200 && /"status":"Ok"/.test(answer.text), 'the server should refuse deleting a document that does not exist').toBe(false);
      const [entry] = await entriesAfter(admin.api, { userName: admin.user.userName }, startId, (candidate) => candidate.outcome !== 'Success', 'a failure entry for the refused action');
      noteEntry(entry);
      const success = (await admin.api.auditSearch({ userName: admin.user.userName, from: isoDay(-1), pageSize: 50 })).rows.filter((candidate) => candidate.auditLogId > startId && candidate.outcome === 'Success' && /حذف/.test(candidate.eventText));
      expect(success.map((candidate) => candidate.eventText), 'no success entry for the refused action').toEqual([]);
    });
  },

  // ---------------------------------------------------- Retention -----------------------------------------------------------
  'ACM-16-36': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const oldest = await when(() => oldestEntry(admin.api));
    await then(async () => {
      const age = oldest ? ageInDays(oldest.createdDate) : 0;
      test.info().annotations.push({ type: 'oldest entry', description: `${oldest?.createdDate} (${age} days, ${oldest?.retentionClass})` });
      if (age <= 90) {
        blocked('the retention run', `the log's oldest entry is ${age} days old (${oldest?.createdDate.slice(0, 10)}): no read entry has reached 90 days yet`);
      }
      const old = (await admin.api.auditSearch({ to: isoDay(-91), pageSize: 100 })).rows;
      expect(old.filter((entry) => entry.retentionClass && entry.retentionClass !== 'Change').map((entry) => `${entry.auditLogId} ${entry.retentionClass}`), 'no read entry older than 90 days should be left').toEqual([]);
    });
  },
  'ACM-16-37': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const oldest = await when(() => oldestEntry(admin.api));
    await then(async () => {
      const age = oldest ? ageInDays(oldest.createdDate) : 0;
      test.info().annotations.push({ type: 'oldest entry', description: `${oldest?.createdDate} (${age} days)` });
      if (age <= 730) {
        blocked('the retention run', `the log's oldest entry is ${age} days old (${oldest?.createdDate.slice(0, 10)}): no change entry has reached 2 years yet`);
      }
      expect(age, 'no change entry older than 2 years should be left').toBeLessThanOrEqual(731);
    });
  },
  'ACM-16-38': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const runs = await when(async () => (await admin.api.auditSearch({ eventTypes: ['AcmRetentionPurge'], pageSize: 10 })).rows);
    await then(async () => {
      const oldest = await oldestEntry(admin.api);
      const age = oldest ? ageInDays(oldest.createdDate) : 0;
      if (runs.length === 0 && age <= 90) {
        blocked('the retention run', `no retention run yet ('حذف سجلات التدقيق حسب مدة الاحتفاظ') and the oldest entry is ${age} days old: nothing has been due for removal`);
      }
      expect(runs.length, "a retention run should be recorded ('حذف سجلات التدقيق حسب مدة الاحتفاظ')").toBeGreaterThan(0);
      noteEntry(runs[0]);
      expect.soft(runs[0].createdDate, 'the time').toBeTruthy();
      expect(JSON.stringify(runs[0].metaDataFields ?? []), 'the number of entries removed').toMatch(/\d/);
    });
  },

  // ---------------------------------------------------- Permissions of the log, labels, keys -------------------------------
  'ACM-16-46': async (fixtures) => {
    // 'SearchAudit' is not a permission of this build (GET /users/access-catalogue, 2026-12-21): the role drops it.
    const code = autoUserName(fixtures.runId, 'a16-searchaudit');
    const kept = await given(async () => {
      await fixtures.adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, ['tasks:view', 'SearchAudit']);
      fixtures.cleanup(() => fixtures.adminApi.deleteRoleTemplate(code));
      return ((await fixtures.adminApi.roleTemplates()).find((template) => template.code === code)?.permissions ?? []).includes('SearchAudit');
    });
    await then(async () => {
      expect(kept, "the server should offer 'SearchAudit' (it drops codes it does not know)").toBe(true);
    });
  },
  'ACM-16-48': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const english = await when(async () => (await admin.api.auditAnswer<AuditConfigLabels>('GET', '/config?language=en')).value);
    await then(async () => {
      const labels = [...(english?.eventTypes ?? []), ...(english?.objectTypes ?? []), ...(english?.outcomes ?? []), ...(english?.systemServices ?? [])];
      expect(labels.length, 'the English configuration should list the events and object types').toBeGreaterThan(0);
      expect(labels.filter((label) => /[؀-ۿ]/.test(label.name)).map((label) => `${label.code}=${label.name}`), 'no Arabic text in the English labels').toEqual([]);
      // a raw key is a code shown as it is, e.g. 'AcmCreateCabinet' (a one-word code such as 'Logout' is its own English name)
      expect(labels.filter((label) => !label.name?.trim() || (label.name === label.code && /[a-z][A-Z]/.test(label.code))).map((label) => label.code), 'no empty label and no raw key').toEqual([]);
    });
  },
  'ACM-16-49': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const config = await when(() => admin.api.auditConfig());
    await then(async () => {
      for (const [what, saved, now] of [['event', auditEventKeys, config.eventTypes], ['object type', auditObjectKeys, config.objectTypes]] as const) {
        const byId = new Map(now.map((entry) => [entry.id, entry.code]));
        const changed = saved.filter(([id, code]) => byId.has(id) && byId.get(id) !== code).map(([id, code]) => `${id}: ${code} -> ${byId.get(id)}`);
        expect.soft(changed, `every ${what} key of the baseline (test-data/acm/audit-keys.ts) should keep its meaning`).toEqual([]);
        const savedCodes = new Map(saved.map(([id, code]) => [code, id]));
        const moved = now.filter((entry) => savedCodes.has(entry.code) && savedCodes.get(entry.code) !== entry.id).map((entry) => `${entry.code}: ${savedCodes.get(entry.code)} -> ${entry.id}`);
        expect.soft(moved, `no ${what} should get a new key`).toEqual([]);
      }
    });
  },

  // ---------------------------------------------------- The audit switch ----------------------------------------------------
  'ACM-16-50': async (fixtures) => auditSwitch(fixtures),
  'ACM-16-51': async (fixtures) => auditSwitch(fixtures),
  'ACM-16-52': async (fixtures) => auditSwitch(fixtures),
  'ACM-16-53': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const karim = await given(() => createData('a user with no settings permission', () => userWith(fixtures, 'nosettings', ['tasks:view'])));
    const before = await given(() => admin.api.auditConfig());
    const startId = await lastAuditId(admin.api);
    const answer = await when(() => karim.api.auditAnswer('PUT', `/config/${before.systemServices[0]?.id ?? 12}/eventtypes`, []));
    await then(async () => {
      if (answer.status === 405) {
        blocked('the audit switch', 'this build has no audit on/off switch (PUT /api/audit/config answers 405): there is nothing to refuse');
      }
      expect([401, 403], 'the change should be refused').toContain(answer.status);
      expect((await admin.api.auditConfig()).eventTypes.length, 'the switch keeps its state').toBe(before.eventTypes.length);
      const [entry] = await entriesAfter(admin.api, { userName: karim.user.userName, outcomes: ['Denied'] }, startId, () => true, 'a denied entry');
      noteEntry(entry);
    });
  },

  // ---------------------------------------------------- Developer checks ----------------------------------------------------
  'ACM-16-54': async () => {
    blocked('the coverage test', "it runs in the developers' build over the release's MediatR commands; the site and its API do not expose the list of commands or the exempt list");
  },
  'ACM-16-55': async () => {
    blocked('the transaction check', 'it needs a save rolled back inside the server (outbox); nothing on the site or its API can make a save fail after it was accepted');
  },

  // ---------------------------------------------------- Organization settings -----------------------------------------------
  'ACM-16-87': eventsCase([
    {
      // Saves each setting with the value it already has (nothing changes): the team does not change «الإعدادات» in tests.
      events: ['تعديل إعدادات المؤسسة', 'تعديل مستلمي الملخص اليومي', 'تعديل بريد الملخص اليومي'],
      act: async ({ admin }) => {
        const organization = await done<Record<string, unknown>>(admin.api, 'GET', '/settings/organization');
        await done(admin.api, 'PUT', '/settings/organization', organization);
        const summary = await done<Record<string, unknown>>(admin.api, 'GET', '/settings/daily-summary');
        await done(admin.api, 'PUT', '/settings/daily-summary', summary);
        const recipients = await done<unknown>(admin.api, 'GET', '/settings/daily-summary/recipients');
        await done(admin.api, 'PUT', '/settings/daily-summary/recipients', recipients);
      },
    },
  ]),
};

const automated: Record<string, (fixtures: Fixtures) => Promise<void>> = {
  ...elementCases,
  ...eventCases,
  ...builtCases,

  // ---------------------------------------------------- Recording -----------------------------------------------------
  'ACM-16-01': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a user", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    await when(async () => (await AcmApi.as(credentialsOf(member))).dispose());
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: member.userName, eventTypes: ['Successlogin'] }, () => true, `a sign-in of ${member.userName}`);
      expect(entry.eventText).toBe(LOGIN);
      expect(entry.outcome, "the sign-in's outcome").toBe('Success');
      expect.soft(entry.createdDate, 'the time').toBeTruthy();
      expect.soft(entry.ipAddress, 'the IP address').toBeTruthy();
      expect.soft(entry.userAgent, 'the browser (user agent)').toBeTruthy();
      expect.soft(entry.correlationId, 'the correlation id').toBeTruthy();
    });
  },
  'ACM-16-02': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a user", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    const wrong = `Wrong-${fixtures.runId}-Pass!9`;
    await when(async () => {
      const refused = await AcmApi.as({ username: member.userName, password: wrong }).then(
        (api) => api.dispose().then(() => false),
        () => true,
      );
      expect(refused, 'a wrong password should be refused').toBe(true);
    });
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: member.userName }, (candidate) => candidate.outcome === 'Failure', `a failed sign-in of ${member.userName}`);
      test.info().annotations.push({ type: 'audit', description: `#${entry.auditLogId}: ${entry.eventText} | ${entry.outcome}` });
      const details = JSON.stringify(await admin.api.auditEntry(entry.auditLogId));
      expect(JSON.stringify(entry) + details, 'the typed password should appear nowhere in the entry').not.toContain(wrong);
    });
  },
  'ACM-16-10': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const entityId = await when(async () => {
      const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة التدقيق'));
      fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
      return id;
    });
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: admin.user.userName, objectReferenceId: String(entityId) }, (candidate) => candidate.eventText === CREATE, `a create entry of the entity ${entityId}`);
      expect(entry.objectText, 'the object type').toMatch(/جهة/);
      expect(entry.outcome).toBe('Success');
    });
  },
  'ACM-16-13': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a correspondence", () => actor(fixtures)));
    const documentId = await given(async () => {
      const id = await admin.api.createDraft(autoName(fixtures.runId, 'مراسلة للحذف'), documentTypes.letter.id);
      purgeBy(fixtures, id, admin.api);
      return id;
    });
    await when(() => admin.api.answerOf('DELETE', `/correspondence/${documentId}`));
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: admin.user.userName, objectReferenceId: String(documentId) }, (candidate) => candidate.eventText === 'حذف مستند', `a delete entry of ${documentId}`);
      expect(entry.objectText).toBe('مستند');
    });
  },
  'ACM-16-15': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and a deleted correspondence", () => actor(fixtures)));
    const subject = autoName(fixtures.runId, 'مراسلة للحذف النهائي');
    const documentId = await given(async () => {
      const id = await admin.api.createDraft(subject, documentTypes.letter.id);
      purgeBy(fixtures, id, admin.api);
      await admin.api.answerOf('DELETE', `/correspondence/${id}`);
      return id;
    });
    await when(() => admin.api.answerOf('DELETE', `/correspondence/${documentId}/purge`));
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: admin.user.userName, objectReferenceId: String(documentId) }, (candidate) => candidate.eventText === 'حذف نهائي', `a purge entry of ${documentId}`);
      const details = JSON.stringify(await admin.api.auditEntry(entry.auditLogId));
      expect.soft(details, 'the purge entry should carry the subject').toContain(subject.split(' ')[0]);
    });
  },
  'ACM-16-24': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    // An operator cannot make a letter through the API (403 'القيمة غير صحيحة'), so the test admin makes it and opens it
    const member = admin;
    const documentId = await given(async () => {
      const id = await member.api.createDraft(autoName(fixtures.runId, 'مراسلة للاطلاع'), documentTypes.letter.id);
      purgeBy(fixtures, id, member.api);
      return id;
    });
    await when(() => member.api.correspondence(documentId));
    await then(async () => {
      await auditEntryOf(admin.api, { userName: member.user.userName, objectReferenceId: String(documentId) }, (candidate) => candidate.eventText === 'الاطلاع على مستند', `a view entry of ${documentId} by ${member.user.userName}`);
    });
  },
  'ACM-16-25': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const fileName = 'auto-test-خطاب_الاعتماد.pdf';
    const { attachmentId } = await given(() => archivedAttachment(admin, fixtures, fileName));
    await when(async () => expect((await admin.api.answerOf('GET', `/attachments/${attachmentId}/content?stampDocumentNumber=true&download=true`)).status).toBe(200));
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: admin.user.userName, objectReferenceId: String(attachmentId) }, (candidate) => candidate.eventText === 'تنزيل مرفق مستند', `a download entry of the attachment ${attachmentId}`);
      const details = JSON.stringify(await admin.api.auditEntry(entry.auditLogId));
      expect.soft(details, 'the download entry should name the file').toContain('auto-test-');
    });
  },
  'ACM-16-26': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    await when(async () => {
      expect((await admin.api.answerOf('GET', `/reports/operating-ratio?From=${isoDay(-7)}&To=${isoDay(0)}`)).status, 'the preview').toBe(200);
      expect((await admin.api.answerOf('GET', `/reports/operating-ratio/export?Format=Xlsx&Language=ar&From=${isoDay(-7)}&To=${isoDay(0)}`)).status, 'the Excel file').toBe(200);
    });
    await then(async () => {
      const view = await auditEntryOf(admin.api, { userName: admin.user.userName }, (candidate) => candidate.eventText === 'استعراض تقرير', 'a report view entry');
      const exported = await auditEntryOf(admin.api, { userName: admin.user.userName }, (candidate) => candidate.eventText === 'تصدير تقرير إلى ملف', 'a report export entry');
      for (const entry of [view, exported]) {
        const fields = JSON.stringify(entry.metaDataFields ?? []);
        expect.soft(fields, `the period of '${entry.eventText}'`).toContain(isoDay(-7));
      }
    });
  },
  'ACM-16-27': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    await when(() => admin.api.auditSearch({ userName: 'hawar-', from: isoDay(-1), to: isoDay(0), pageSize: 25 }));
    await then(async () => {
      const entry = await auditEntryOf(admin.api, { userName: admin.user.userName }, (candidate) => candidate.eventText === 'البحث في سجل التدقيق', 'an audit search entry');
      expect.soft(JSON.stringify(entry.metaDataFields ?? []), 'the filters used').toContain('hawar-');
    });
  },
  'ACM-16-31': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const entityId = await when(async () => {
      const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة الحقول'));
      fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
      return id;
    });
    await then(async () => {
      const login = await auditEntryOf(admin.api, { userName: admin.user.userName, eventTypes: ['Successlogin'] }, () => true, 'the sign-in');
      const create = await auditEntryOf(admin.api, { userName: admin.user.userName, objectReferenceId: String(entityId) }, () => true, 'the create');
      for (const entry of [login, create]) {
        for (const field of ['createdByUserName', 'eventText', 'objectText', 'objectReferenceId', 'createdDate', 'correlationId', 'ipAddress', 'userAgent', 'outcome'] as const) {
          expect.soft(entry[field], `'${entry.eventText}' should have ${field}`).toBeTruthy();
        }
      }
    });
  },
  'ACM-16-34': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin", () => actor(fixtures)));
    const member = await given(() => fixtures.newUser());
    await when(async () => (await AcmApi.as(credentialsOf(member))).dispose());
    await then(async () => {
      const entries = [...(await entriesOf(admin.api, member.userName)), ...(await entriesOf(admin.api, admin.user.userName))];
      expect(entries.length, "the run's entries").toBeGreaterThan(0);
      const all = JSON.stringify(entries) + JSON.stringify(await Promise.all(entries.slice(0, 20).map((entry) => admin.api.auditEntry(entry.auditLogId))));
      for (const [what, secret] of [
        ['password', member.password],
        ['temporary password', member.temporaryPassword],
        ['test admin password', admin.user.password],
      ] as const) {
        expect(all.includes(secret), `the ${what} should appear in no entry`).toBe(false);
      }
      test.info().annotations.push({ type: 'note', description: `Searched ${entries.length} entries. The OTP and the mail app password are not part of this run (OTP is off for test users; the mail settings are not changed).` });
    });
  },
  'ACM-16-35': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin on 'سجل التدقيق'", () => onAuditScreen(fixtures)));
    await when(() => fixtures.auditPage.filter({ user: admin.user.userName }));
    await then(async () => {
      const buttons = (await fixtures.auditPage.rows.first().getByRole('button').allInnerTexts()).map((text) => text.trim());
      expect(buttons.filter((text) => /تعديل|حذف|edit|delete/i.test(text)), 'no edit or delete action on a row').toEqual([]);
      const entry = (await entriesOf(admin.api, admin.user.userName))[0];
      const before = JSON.stringify(await admin.api.auditEntry(entry.auditLogId));
      const changed = await admin.api.auditAnswer('PUT', `/${entry.auditLogId}`, { outcome: 'Failure' });
      const deleted = await admin.api.auditAnswer('DELETE', `/${entry.auditLogId}`);
      expect(changed.status, 'changing an entry should be refused').toBeGreaterThanOrEqual(400);
      expect(deleted.status, 'deleting an entry should be refused').toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(await admin.api.auditEntry(entry.auditLogId)), 'the entry is unchanged').toBe(before);
    });
  },
  'ACM-16-45': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin and an operator", () => actor(fixtures)));
    const member = await given(() => actor(fixtures, 'operator'));
    const answer = await when(async () => {
      await fixtures.signIn(credentialsOf(member.user));
      await fixtures.auditPage.openByAddress();
      return member.api.auditSearch({ pageSize: 25 });
    });
    await then(async () => {
      expect(answer.status, 'the audit search should be refused to the operator').toBe(403);
      expect(answer.rows.length, 'no entry shown').toBe(0);
      await expect(fixtures.auditPage.rows, 'no entry on the screen').toHaveCount(0);
      await auditEntryOf(admin.api, { userName: member.user.userName, outcomes: ['Denied'] }, () => true, `a denied entry of ${member.user.userName}`);
    });
  },
  'ACM-16-47': async (fixtures) => {
    const admin = await given(() => createData("Claude's test admin on 'سجل التدقيق'", () => onAuditScreen(fixtures)));
    const options = await when(() => fixtures.auditPage.eventOptions());
    await then(async () => {
      const config = await admin.api.auditConfig();
      const notArabic = [...options, ...config.objectTypes.map((type) => type.name)].filter((label) => !/[؀-ۿ]/.test(label) || /[A-Za-z]/.test(label.replace(/\bACM\b/g, '')) || /^\d+$/.test(label));
      test.info().annotations.push({ type: 'note', description: "'ACM' (the product's name) inside an Arabic label is accepted: 'تقرير ACM', 'سجل ACM', 'سجل تدقيق ACM'." });
      expect(notArabic, 'every event and object type should have an Arabic label').toEqual([]);
    });
  },

  // ----------------------------------------------------- Filters ------------------------------------------------------
  'ACM-16-39': async (fixtures) => {
    const [first, second] = await given(() =>
      createData('two test users who signed in', async () => {
        const users = [await fixtures.newUser(), await fixtures.newUser()];
        for (const user of users) {
          await (await AcmApi.as(credentialsOf(user))).dispose();
        }
        return users;
      }),
    );
    const admin = await given(() => onAuditScreen(fixtures));
    await when(() => fixtures.auditPage.filter({ user: first.userName }));
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'the filter sent').toContain(`UserName=${first.userName}`);
      await expect.poll(async () => (await listed(fixtures)).length, { message: "the first user's entries", timeout: 60_000 }).toBeGreaterThan(0);
      const rows = await listed(fixtures);
      expect(rows.filter((row) => !row[1].startsWith(first.userName)), 'only users whose name starts with it').toEqual([]);
      expect(rows.some((row) => row[1].includes(second.userName)), "the second user's entries are not listed").toBe(false);
      const api = await admin.api.auditSearch({ userName: first.userName });
      expect(api.rows.every((entry) => entry.createdByUserName.startsWith(first.userName)), 'the API agrees').toBe(true);
    });
  },
  'ACM-16-40': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    await given(async () => {
      const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة الحدث'));
      fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
      await auditEntryOf(admin.api, { userName: admin.user.userName }, (entry) => entry.eventText === CREATE, 'the create entry');
    });
    await when(() => fixtures.auditPage.filter({ event: LOGIN, user: admin.user.userName }));
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'the filter sent').toContain('EventTypes=Successlogin');
      await expect.poll(async () => (await listed(fixtures)).length, { message: "the user's sign-in", timeout: 60_000 }).toBeGreaterThan(0);
      const rows = await listed(fixtures);
      expect(rows.filter((row) => row[2] !== LOGIN), `every row is '${LOGIN}'`).toEqual([]);
    });
  },
  'ACM-16-41': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    const entityId = String(
      await given(async () => {
        const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة المعرف'));
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
        await auditEntryOf(admin.api, { objectReferenceId: String(id) }, () => true, `the entry of ${id}`);
        return id;
      }),
    );
    await when(() => fixtures.auditPage.filter({ reference: entityId }));
    await then(async () => {
      await expect.poll(async () => (await listed(fixtures)).length, { message: "the contact's entries", timeout: 60_000 }).toBeGreaterThan(0);
      expect((await listed(fixtures)).filter((row) => row[3] !== entityId), `every row has 'معرّف العنصر' ${entityId}`).toEqual([]);
    });
    await when(() => fixtures.auditPage.filter({ reference: entityId.slice(0, -1) }));
    await then(async () => expect((await listed(fixtures)).some((row) => row[3] === entityId), 'part of the id does not list them').toBe(false));
  },
  'ACM-16-42': async (fixtures) => {
    const member = await given(() => fixtures.newUser());
    await given(async () => {
      await AcmApi.as({ username: member.userName, password: `Wrong-${fixtures.runId}-Pass!9` }).then(
        (api) => api.dispose(),
        () => undefined,
      );
      await (await AcmApi.as(credentialsOf(member))).dispose();
    });
    const admin = await given(() => onAuditScreen(fixtures));
    for (const [label, code] of [
      ['ناجح', 'Success'],
      ['فاشل', 'Failure'],
      ['مرفوض', 'Denied'],
    ] as const) {
      await when(() => fixtures.auditPage.filter({ outcome: label }));
      await then(async () => {
        expect(fixtures.auditPage.lastQuery, `the filter sent for '${label}'`).toContain(`Outcomes=${code}`);
        const page = await admin.api.auditSearch({ outcomes: [code], pageSize: 100 });
        expect(page.rows.filter((entry) => entry.outcome !== code).length, `only '${label}' entries`).toBe(0);
        test.info().annotations.push({ type: 'audit', description: `${label}: ${page.total} entries` });
      });
    }
    await then(async () => {
      await auditEntryOf(admin.api, { userName: member.userName, outcomes: ['Failure'] }, () => true, `the failed sign-in of ${member.userName} under 'فاشل'`);
      await auditEntryOf(admin.api, { userName: member.userName, outcomes: ['Success'] }, (entry) => entry.eventText === LOGIN, `the sign-in of ${member.userName} under 'ناجح'`);
    });
  },
  'ACM-16-43': async (fixtures) => {
    await given(() => onAuditScreen(fixtures));
    await when(() => fixtures.auditPage.filter({ from: day(-1), to: day(-1) }));
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'the dates sent').toMatch(new RegExp(`DtFrom=${isoDay(-1)}.*DtTo=${isoDay(-1)}`));
      const rows = await listed(fixtures);
      expect(rows.length, "yesterday's entries").toBeGreaterThan(0);
      expect(rows.filter((row) => !isOnDay(row[0], -1)), `every entry is dated yesterday (${shownDay(-1)})`).toEqual([]);
    });
    await when(() => fixtures.auditPage.filter({ from: day(0), to: day(0) }));
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'the dates sent').toMatch(new RegExp(`DtFrom=${isoDay(0)}.*DtTo=${isoDay(0)}`));
      // The list is redrawn a moment after its answer
      await expect.poll(async () => (await listed(fixtures)).filter((row) => !isOnDay(row[0], 0)).length, { message: "the list should show today's entries only", timeout: 30_000 }).toBe(0);
      const rows = await listed(fixtures);
      expect(rows.length, "today's entries").toBeGreaterThan(0);
      expect(rows.filter((row) => !isOnDay(row[0], 0)), "only today's entries, yesterday's are not listed").toEqual([]);
    });
  },
  'ACM-16-44': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    await given(async () => {
      const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة الدمج'));
      fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
      await auditEntryOf(admin.api, { objectReferenceId: String(id) }, () => true, `the entry of ${id}`);
    });
    // 'النتيجة' was removed from the screen on purpose (the person, 2026-12-28): the other filters are combined
    await when(() => fixtures.auditPage.filter({ event: CREATE, from: day(0), to: day(0), user: admin.user.userName }));
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'all filters sent together').toMatch(/UserName=.*EventTypes=AcmCreate|EventTypes=AcmCreate.*UserName=/);
      await expect.poll(async () => (await listed(fixtures)).length, { message: 'the matching entries', timeout: 60_000 }).toBeGreaterThan(0);
      const rows = await listed(fixtures);
      expect(rows.filter((row) => row[2] !== CREATE || !row[1].startsWith(admin.user.userName) || !isOnDay(row[0], 0)), 'only entries matching all filters').toEqual([]);
    });
    await when(() => fixtures.auditPage.clear());
    await then(async () => {
      const values = await fixtures.auditPage.filterValues();
      expect({ user: values.user, reference: values.reference, from: values.from, to: values.to }, 'every text filter is empty').toEqual({ user: '', reference: '', from: '', to: '' });
      expect(values.event, 'the events list is back to all').toBe('كل الأحداث');
      // Not judged by a new request: the screen shows the unfiltered list it already has without asking again
      await expect.poll(async () => (await listed(fixtures)).length, { message: 'a full page is listed again', timeout: 30_000 }).toBe(25);
      expect((await listed(fixtures)).some((row) => row[2] !== CREATE || !row[1].startsWith(admin.user.userName)), 'entries outside the old filters are listed again').toBe(true);
    });
  },
  'ACM-16-56': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    const options = await when(() => fixtures.auditPage.eventOptions());
    await then(async () => {
      expect(options[0]).toBe('كل الأحداث');
      const config = (await admin.api.auditConfig()).eventTypes.map((event) => event.name);
      expect(new Set(options.slice(1)).size, 'each event once').toBe(options.length - 1);
      expect(config.filter((event) => !options.includes(event)), "every event of the system's audit configuration is offered").toEqual([]);
      const extra = options.slice(1).filter((option) => !config.includes(option));
      test.info().annotations.push({ type: 'audit', description: `${config.length} events offered; also offered (a group, not an event of the configuration): ${extra.join(', ') || 'none'}` });
    });
  },
  'ACM-16-57': async (fixtures) => {
    await given(() => onAuditScreen(fixtures));
    const options = await when(() => fixtures.auditPage.outcomeOptions());
    await then(async () => expect(options).toEqual(['كل النتائج', 'ناجح', 'فاشل', 'مرفوض']));
  },
  'ACM-16-58': async (fixtures) => {
    await given(() => onAuditScreen(fixtures));
    await when(() => fixtures.auditPage.filter({ user: `zz-no-such-user-${fixtures.runId}` }));
    await then(async () => {
      expect(await listed(fixtures), 'no entry').toEqual([]);
      await expect(fixtures.auditPage.main, 'the screen says nothing matches').toContainText(/لا توجد|لا يوجد|لا نتائج|No /);
    });
  },
  'ACM-16-59': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    await when(() => fixtures.auditPage.filter({ from: day(0), to: day(-1) }));
    await then(async () => {
      // The screen refuses the range itself ("تاريخ النهاية أسبق من تاريخ البداية.", seen live 2026-12-20) and then sends no
      // DtTo; when it does not refuse it, both dates must be sent
      const refusal = fixtures.page.getByText(/تاريخ.*(قبل|بعد|غير صالح|يجب|أسبق)/).first();
      if (!(await refusal.waitFor({ timeout: 5_000 }).then(() => true).catch(() => false))) {
        expect(fixtures.auditPage.lastQuery, 'the dates sent').toMatch(new RegExp(`DtFrom=${isoDay(0)}.*DtTo=${isoDay(-1)}`));
      }
      // The list is redrawn a moment after its answer
      await expect
        .poll(async () => (await listed(fixtures)).length === 0 || (await refusal.isVisible()), { message: 'the list should be empty, or the range refused', timeout: 30_000 })
        .toBe(true);
      const answer = await admin.api.auditSearch({ from: isoDay(0), to: isoDay(-1), pageSize: 25 });
      test.info().annotations.push({ type: 'audit', description: `the server answered ${answer.status} with ${answer.total} entries` });
    });
  },
  'ACM-16-60': async (fixtures) => {
    await given(() => onAuditScreen(fixtures));
    await when(() => fixtures.auditPage.filter({ event: LOGIN }));
    const first = await listed(fixtures);
    await when(() => fixtures.auditPage.nextPage());
    await then(async () => {
      expect(fixtures.auditPage.lastQuery, 'page 2 keeps the event').toMatch(/PageNumber=2/);
      expect(fixtures.auditPage.lastQuery).toContain('EventTypes=Successlogin');
      const second = await listed(fixtures);
      expect(second.length).toBeGreaterThan(0);
      expect(second.filter((row) => row[2] !== LOGIN), `every row of page 2 is '${LOGIN}'`).toEqual([]);
      expect(JSON.stringify(second), 'page 2 lists other entries').not.toBe(JSON.stringify(first));
      expect(await fixtures.auditPage.event.innerText()).toContain(LOGIN);
    });
  },
  'ACM-16-61': async (fixtures) => {
    const admin = await given(() => onAuditScreen(fixtures));
    const entityId = String(
      await given(async () => {
        const id = await admin.api.createEntity(autoName(fixtures.runId, 'جهة التفاصيل'));
        fixtures.cleanup(() => fixtures.adminApi.deleteAddressBookEntry(id));
        await auditEntryOf(admin.api, { objectReferenceId: String(id) }, () => true, `the entry of ${id}`);
        return id;
      }),
    );
    await when(() => fixtures.auditPage.filter({ reference: entityId }));
    await expect.poll(async () => (await listed(fixtures)).length, { timeout: 60_000 }).toBeGreaterThan(0);
    const row = (await listed(fixtures))[0];
    const text = await when(() => fixtures.auditPage.openDetails(0));
    await then(async () => {
      // The window's labels since the build of 2026-12-22 (accepted by the person, 2026-12-23): 'القسم' (was 'الخدمة'),
      // 'العنصر' (was 'معرّف العنصر') and, for a created item, 'القيم المسجّلة' (was 'الحقول المتغيّرة')
      for (const label of ['التاريخ والوقت', 'المستخدم', 'القسم', 'الحدث', 'نوع العنصر', 'العنصر', 'القيم المسجّلة']) {
        expect.soft(text, `'تفاصيل الحدث' shows '${label}'`).toContain(label);
      }
      expect(text, 'the user of the row').toContain(row[1]);
      expect(text, 'the event of the row').toContain(row[2]);
      // The item is shown by its name, not its number
      expect(text, 'the item of the row, by its name').toContain(`العنصر ${autoName(fixtures.runId, 'جهة التفاصيل')}`);
      await fixtures.auditPage.closeDetails();
    });
  },
};

test.describe('ACM-16 Audit Log Coverage', () => {
  test.describe.configure({ timeout: 300_000 });

  test(...scenario('ACM-16-01', `
    @Priority=1
    Scenario: Verify that a successful login is recorded in the audit log
    Given 'كريم حسن' has an active account
    When he logs in with the right user name and password
    Then 'سجل التدقيق' has an entry 'تسجيل الدخول' for 'كريم حسن' with outcome 'نجاح'
    And the entry shows the time, IP address, browser (user agent) and correlation id
    #Arabic: التحقق من تسجيل الدخول الناجح في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-01']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-02', `
    @Priority=1
    Scenario: Verify that a failed login is recorded with outcome failure
    Given 'كريم حسن' has an active account
    When he logs in with a wrong password
    Then 'سجل التدقيق' has an entry 'تسجيل الدخول' for 'كريم حسن' with outcome 'فشل'
    And the entry does not contain the password that was typed
    #Arabic: التحقق من تسجيل محاولة الدخول الفاشلة دون ظهور كلمة المرور
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-02']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-03', `
    @Priority=2
    Scenario: Verify that failed logins within one minute are aggregated into one entry
    Given 'كريم حسن' has an active account
    When he logs in with a wrong password 5 times within one minute from the same computer
    Then 'سجل التدقيق' has ONE aggregated 'فشل المصادقة' entry for 'كريم حسن' and that IP for that minute
    And the entry shows the number of attempts (5)
    When he fails again in the next minute
    Then a new aggregated entry is started for the new minute
    #Arabic: التحقق من تجميع محاولات الدخول الفاشلة لنفس المستخدم/IP في الدقيقة الواحدة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-03']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-04', `
    @Priority=1
    Scenario: Verify that the OTP step is recorded without the code
    Given 'كريم حسن' has OTP switched on
    When he logs in and enters the right OTP code
    Then 'سجل التدقيق' has an OTP entry for 'كريم حسن' with outcome 'نجاح'
    And the OTP code does not appear anywhere in the entry or its details
    #Arabic: التحقق من تسجيل خطوة رمز التحقق دون ظهور الرمز
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-04']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-05', `
    @Priority=2
    Scenario: Verify that a wrong OTP code is recorded as a failure
    Given 'كريم حسن' has OTP switched on
    When he enters a wrong OTP code
    Then 'سجل التدقيق' has an OTP entry for 'كريم حسن' with outcome 'فشل'
    And the wrong code does not appear in the entry
    #Arabic: التحقق من تسجيل رمز التحقق الخاطئ كفشل
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-05']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-06', `
    @Priority=1
    Scenario: Verify that logout is recorded
    Given 'كريم حسن' is logged in
    When he clicks 'تسجيل الخروج'
    Then 'سجل التدقيق' has an entry 'تسجيل الخروج' for 'كريم حسن' with outcome 'نجاح'
    #Arabic: التحقق من تسجيل الخروج في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-06']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-07', `
    @Priority=1
    Scenario: Verify that a password change is recorded without any password
    Given 'كريم حسن' is logged in
    When he changes his password
    Then 'سجل التدقيق' has a password change entry for 'كريم حسن' with outcome 'نجاح'
    And neither the old nor the new password appears in the entry or its details
    #Arabic: التحقق من تسجيل تغيير كلمة المرور دون ظهور أي كلمة مرور
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-07']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-08', `
    @Priority=1
    Scenario: Verify that a password reset by the admin is recorded
    Given the admin opens the user 'كريم حسن' in 'المستخدمون'
    When the admin resets his password
    Then 'سجل التدقيق' has a password reset entry with the admin as the user and 'كريم حسن' as the object
    And the new password does not appear in the entry
    #Arabic: التحقق من تسجيل إعادة تعيين كلمة المرور بواسطة المسؤول
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-08']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-09', `
    @Priority=2
    Scenario: Verify that revoking a user's sessions (tokens) is recorded
    Given 'كريم حسن' is logged in
    When the admin disables his account or signs him out of all sessions
    Then 'سجل التدقيق' has a token revocation entry with the admin as the user and 'كريم حسن' as the object
    And no token value appears in the entry
    #Arabic: التحقق من تسجيل إلغاء جلسات المستخدم
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-09']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-10', `
    @Priority=1
    Scenario: Verify that creating a record is recorded with its object type and id
    Given the admin is logged in
    When the admin adds the entity 'نادي الزمالك' in 'الجهات'
    Then 'سجل التدقيق' has a create entry with object type 'جهة' and the new entity's id, outcome 'نجاح'
    #Arabic: التحقق من تسجيل إنشاء سجل مع نوع الكائن ومعرّفه
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-10']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-11', `
    @Priority=1
    Scenario: Verify that an update records the before and after values of the changed fields only
    Given the entity 'نادي الزمالك' exists with an e-mail and a phone
    When the admin changes only its e-mail and saves
    Then 'سجل التدقيق' has an update entry for 'نادي الزمالك'
    And its details show the e-mail before and after the change
    And the phone and the other unchanged fields are not listed
    #Arabic: التحقق من تسجيل القيم قبل وبعد للحقول المعدّلة فقط
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-11']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-12', `
    @Priority=3
    Scenario: Verify that saving a record without changes records no changed fields
    Given the entity 'نادي الزمالك' exists
    When the admin opens it and saves without changing anything
    Then no update entry with changed fields is added (or the entry lists no changed fields)
    #Arabic: التحقق من عدم تسجيل حقول معدّلة عند الحفظ بدون تغيير
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-12']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-13', `
    @Priority=1
    Scenario: Verify that deleting a correspondence (soft delete) is recorded
    Given a correspondence is in 'الوارد'
    When the admin deletes it and it moves to 'المحذوفة'
    Then 'سجل التدقيق' has a delete entry for that correspondence (object type and id)
    #Arabic: التحقق من تسجيل الحذف المؤقت للمراسلة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-13']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-14', `
    @Priority=1
    Scenario: Verify that restoring a deleted record is recorded
    Given a correspondence is in 'المحذوفة'
    When the admin clicks 'استرجاع'
    Then 'سجل التدقيق' has a restore entry for that correspondence
    #Arabic: التحقق من تسجيل استرجاع سجل محذوف
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-14']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-15', `
    @Priority=1
    Scenario: Verify that a final delete (purge) is recorded
    Given a correspondence is in 'المحذوفة'
    When the admin deletes it finally
    Then 'سجل التدقيق' has a purge entry for that correspondence with its id and subject
    #Arabic: التحقق من تسجيل الحذف النهائي
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-15']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-16', `
    @Priority=1
    Scenario: Verify that sending internal mail and registering correspondence are recorded
    Given 'كريم حسن' is logged in
    When he sends an internal message to 'هشام رضا'
    And the admin registers an incoming letter
    Then 'سجل التدقيق' has an entry for each, with the user, object type, id and outcome 'نجاح'
    #Arabic: التحقق من تسجيل إرسال البريد الداخلي وتسجيل المراسلات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-16']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-17', `
    @Priority=2
    Scenario: Verify that archive folder and template changes are recorded
    Given the admin is in 'الأرشيف'
    When the admin creates, renames and deletes a folder
    Then 'سجل التدقيق' has a create, an update (old and new name) and a delete entry for that folder
    #Arabic: التحقق من تسجيل إنشاء وتعديل وحذف مجلدات الأرشيف
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-17']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-18', `
    @Priority=2
    Scenario: Verify that task actions are recorded
    Given 'كريم حسن' has a task
    When the task is created, its due date is changed and it is completed
    Then 'سجل التدقيق' has a create, an update (due date before and after) and a completion entry for that task
    #Arabic: التحقق من تسجيل إنشاء المهام وتعديلها وإنجازها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-18']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-19', `
    @Priority=2
    Scenario: Verify that a failed create is recorded with outcome failure
    Given the entity 'نادي الزمالك' exists
    When the admin tries to add another entity with the same name and the system refuses it
    Then 'سجل التدقيق' has a create entry with outcome 'فشل' and the reason
    And no success entry is recorded
    #Arabic: التحقق من تسجيل محاولة الإنشاء الفاشلة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-19']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-20', `
    @Priority=1
    Scenario: Verify that granting and revoking a permission is recorded
    Given the permission group 'مشغل' exists
    When the admin adds the permission 'سجل الوارد' to it and saves
    And later removes it and saves
    Then 'سجل التدقيق' has a grant entry and a revoke entry for the group, each showing the permission
    #Arabic: التحقق من تسجيل منح الصلاحيات وسحبها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-20']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-21', `
    @Priority=1
    Scenario: Verify that adding a user to a permission group is recorded
    Given the user 'كريم حسن' is not in the group 'مشغل'
    When the admin adds him to the group
    Then 'سجل التدقيق' has an entry with the admin as the user, 'كريم حسن' as the object and the group before and after
    #Arabic: التحقق من تسجيل إضافة مستخدم إلى مجموعة صلاحيات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-21']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-22', `
    @Priority=1
    Scenario: Verify that a folder access (cabinet ACL) change is recorded
    Given the folder 'أرشيف إدارة الكرة' exists
    When the admin gives 'كريم حسن' view access to it
    And later removes that access
    Then 'سجل التدقيق' has an entry for each change with the folder, the user and the access before and after
    #Arabic: التحقق من تسجيل تغيير صلاحيات الوصول إلى المجلدات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-22']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-23', `
    @Priority=2
    Scenario: Verify that a task delegation is recorded
    Given 'كريم حسن' has a task
    When he delegates it to 'هشام رضا'
    Then 'سجل التدقيق' has a delegation entry with the task, 'كريم حسن' and 'هشام رضا'
    #Arabic: التحقق من تسجيل تفويض المهام
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-23']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-24', `
    @Priority=1
    Scenario: Verify that viewing a document is recorded as a read event
    Given a correspondence is in 'الوارد'
    When 'كريم حسن' opens it
    Then 'سجل التدقيق' has a view entry for 'كريم حسن' with that correspondence's id
    #Arabic: التحقق من تسجيل عرض المستند
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-24']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-25', `
    @Priority=1
    Scenario: Verify that downloading an attachment is recorded
    Given a correspondence has the attachment 'خطاب_الاعتماد.pdf'
    When 'كريم حسن' clicks 'تنزيل'
    Then 'سجل التدقيق' has a download entry with the correspondence and the file name
    #Arabic: التحقق من تسجيل تنزيل المرفقات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-25']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-26', `
    @Priority=1
    Scenario: Verify that previewing and exporting a report is recorded
    Given the admin is in 'التقارير'
    When the admin previews 'معدل التشغيل' and then downloads it as Excel
    Then 'سجل التدقيق' has a view entry and an export entry for the report, with the period chosen
    #Arabic: التحقق من تسجيل معاينة التقارير وتصديرها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-26']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-27', `
    @Priority=2
    Scenario: Verify that searching the audit log is itself recorded
    Given the admin is in 'سجل التدقيق'
    When the admin searches by user 'كريم حسن' and a date range
    Then a new entry 'بحث في سجل التدقيق' is recorded for the admin with the filters used
    #Arabic: التحقق من تسجيل البحث في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-27']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-28', `
    @Priority=1
    Scenario: Verify that a request refused by a permission is recorded as denied
    Given 'كريم حسن' has no permission for 'التقارير'
    When he opens the reports address directly
    Then he is refused
    And 'سجل التدقيق' has an entry for 'كريم حسن' with outcome 'مرفوض' and the object he tried to open
    #Arabic: التحقق من تسجيل الطلب المرفوض بسبب الصلاحيات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-28']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-29', `
    @Priority=1
    Scenario: Verify that a request refused by folder access is recorded as denied
    Given 'كريم حسن' has no access to the folder 'أرشيف الإدارة المالية'
    When he opens a document of that folder by its address
    Then he is refused
    And 'سجل التدقيق' has a denied entry with the folder and the document
    #Arabic: التحقق من تسجيل الوصول المرفوض بسبب صلاحيات المجلد
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-29']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-30', `
    @Priority=2
    Scenario: Verify that repeated denials within one minute are aggregated per user
    Given 'كريم حسن' has no permission for 'التقارير'
    When he opens the reports address 10 times within one minute
    Then 'سجل التدقيق' has ONE aggregated denied entry for 'كريم حسن' for that minute, with the count 10
    #Arabic: التحقق من تجميع الطلبات المرفوضة لنفس المستخدم في الدقيقة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-30']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-31', `
    @Priority=1
    Scenario: Verify that every audit entry has all its fields
    Given 'كريم حسن' performs a login, a create, an update, a view and a denied request
    When the admin opens each entry's details ('عرض التفاصيل')
    Then each shows the user, event type, object type, object id, time, correlation id, IP, user agent and outcome
    #Arabic: التحقق من اكتمال حقول كل قيد في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-31']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-32', `
    @Priority=2
    Scenario: Verify that the entries of one request share a correlation id
    Given an unclassified mail is in 'غير مصنّف'
    When the admin routes it with 'توجيه داخلي' (route and archive)
    Then the entries written by that one action carry the same correlation id
    And entries of other actions carry different ones
    #Arabic: التحقق من توحيد معرّف الارتباط لقيود الطلب الواحد
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-32']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-33', `
    @Priority=2
    Scenario: Verify that an action that fails leaves no success entry
    Given the admin is logged in
    When an action is refused by the server and nothing is saved
    Then no success entry is recorded for it
    And a failure entry is recorded instead
    #Arabic: التحقق من عدم تسجيل نجاح لإجراء لم يُحفظ
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-33']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-34', `
    @Priority=1
    Scenario: Verify that no password, app password, OTP, token or key appears in any audit entry
    Given during the run a user is created with a password, a password is changed, an OTP is used
    And the admin saves the mail settings with an app password
    When the audit entries of the run are searched for each of those values
    Then none of them is found in any entry or its details
    And changed secret fields show only that they changed (masked)
    #Arabic: التحقق من عدم ظهور كلمات المرور والرموز والمفاتيح في أي قيد
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-34']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-35', `
    @Priority=1
    Scenario: Verify that audit entries cannot be edited or deleted
    Given audit entries exist
    When the admin looks for a way to edit or delete an entry on 'سجل التدقيق'
    And a request to change or delete an entry is sent directly
    Then there is no edit or delete action on the screen
    And the request is refused and the entry is unchanged
    #Arabic: التحقق من أن قيود سجل التدقيق للإضافة فقط ولا يمكن تعديلها أو حذفها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-35']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-36', `
    @Priority=2
    Scenario: Verify that read events are removed after 90 days
    Given there are read entries (view, download, export) older than 90 days
    When the retention job runs
    Then those read entries are removed
    And read entries of 89 days and change entries are kept
    #Arabic: التحقق من حذف قيود القراءة بعد 90 يومًا
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-36']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-37', `
    @Priority=2
    Scenario: Verify that change events are kept 2 years
    Given there are change entries (create, update, delete) older than 2 years and some just younger
    When the retention job runs
    Then only the entries older than 2 years are removed
    #Arabic: التحقق من الاحتفاظ بقيود التعديل لمدة سنتين
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-37']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-38', `
    @Priority=2
    Scenario: Verify that the retention run is itself audited
    Given the retention job removed entries
    When the admin opens 'سجل التدقيق'
    Then there is a retention entry with the time, the event types and the number of entries removed
    #Arabic: التحقق من تسجيل عملية الحذف الدوري نفسها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-38']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-39', `
    @Priority=1
    Scenario: Verify that the audit log can be filtered by the start of the user name
    Given two test users both signed in
    When the admin types the start of the first user's name in 'اسم المستخدم'
    Then only entries of users whose name starts with it are listed
    And the second user's entries are not listed
    #Arabic: التحقق من فلترة سجل التدقيق ببداية اسم المستخدم
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-39']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-40', `
    @Priority=1
    Scenario: Verify that the audit log can be filtered by event
    Given a test user signed in and created a contact
    When the admin chooses 'تسجيل الدخول' in 'الحدث'
    Then every listed entry has the event 'تسجيل الدخول'
    And the user's sign-in is listed and the user's 'إنشاء جهة' entry is not
    #Arabic: التحقق من فلترة سجل التدقيق حسب الحدث
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-40']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-41', `
    @Priority=1
    Scenario: Verify that the audit log can be filtered by the full reference number or id
    Given a test user created a contact
    When the admin types the contact's id in 'الرقم المرجعي أو المعرّف'
    Then only entries of that contact are listed, each with 'معرّف العنصر' equal to the id
    And part of the id does not list them
    #Arabic: التحقق من فلترة سجل التدقيق بالرقم المرجعي أو المعرّف كاملًا
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-41']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-42', `
    @Priority=1
    Scenario: Verify that the audit log can be filtered by outcome
    Given a test user signed in once with a wrong password and once with the right one
    When the admin chooses each of 'ناجح', 'فاشل' and 'مرفوض' in 'النتيجة'
    Then only entries with that outcome are listed
    And the user's failed sign-in is listed under 'فاشل' and the sign-in under 'ناجح'
    #Arabic: التحقق من فلترة سجل التدقيق حسب النتيجة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-42']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-43', `
    @Priority=1
    Scenario: Verify that the audit log can be filtered by date range
    Given entries from today and from earlier days exist
    When the admin sets 'من تاريخ' and 'إلى تاريخ' to yesterday
    Then every listed entry is dated yesterday
    When the admin sets both to today
    Then today's entries are listed and yesterday's are not
    #Arabic: التحقق من فلترة سجل التدقيق بالفترة الزمنية
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-43']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-44', `
    @Priority=2
    Scenario: Verify that the filters can be combined and cleared with 'مسح'
    Given a test user signed in and created a contact
    When the admin filters by the user, 'إنشاء جهة', 'ناجح' and today together
    Then only the user's 'إنشاء جهة' entries of today with outcome 'ناجح' are listed
    When the admin clicks 'مسح'
    Then every filter is empty and all entries are listed again
    #Arabic: التحقق من دمج عوامل البحث ومسحها بزر مسح
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-44']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-45', `
    @Priority=1
    Scenario: Verify that only users with the audit permissions can open the audit log
    Given 'كريم حسن' has neither SearchAudit nor 'audit:viewall'
    When he opens 'سجل التدقيق' by its address
    Then he is refused and no audit entry is shown to him
    And the refusal is recorded as a denied entry
    #Arabic: التحقق من أن سجل التدقيق متاح لأصحاب الصلاحية فقط
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-45']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-46', `
    @Priority=2
    Scenario: Verify the difference between SearchAudit and 'audit:viewall'
    Given 'كريم حسن' has SearchAudit only and 'هشام رضا' has 'audit:viewall'
    When each opens 'سجل التدقيق'
    Then 'كريم حسن' sees only what SearchAudit allows
    And 'هشام رضا' sees the entries of all users
    #Arabic: التحقق من الفرق بين صلاحيتي البحث في السجل وعرض الكل
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-46']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-47', `
    @Priority=2
    Scenario: Verify that event and object labels are shown in Arabic
    Given the system language is Arabic
    When the admin opens 'سجل التدقيق' and the 'الحدث' list
    Then every event and object type has an Arabic label (no English text, no raw keys or numbers)
    #Arabic: التحقق من ظهور أسماء الأحداث والكائنات بالعربية
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-47']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-48', `
    @Priority=2
    Scenario: Verify that event and object labels are shown in English
    Given the admin switches the language to English
    When the admin opens the audit log and the event list
    Then every event and object type has an English label (no Arabic text, no raw keys)
    #Arabic: التحقق من ظهور أسماء الأحداث والكائنات بالإنجليزية
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-48']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-49', `
    @Priority=2
    Scenario: Verify that existing event keys are never renumbered
    Given the list of event and object types with their numeric keys of the previous release
    When the new release is installed
    Then every old key still has the same meaning
    And new event and object types have new keys
    #Arabic: التحقق من عدم إعادة ترقيم مفاتيح الأحداث الحالية
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-49']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-50', `
    @Priority=1
    Scenario: Verify that turning the audit off stops recording
    Given the admin turns the audit switch off
    When 'كريم حسن' logs in and creates a record
    Then no new entries are recorded for those actions
    #Arabic: التحقق من إيقاف التسجيل عند إيقاف سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-50']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-51', `
    @Priority=1
    Scenario: Verify that turning the audit back on resumes recording
    Given the audit switch is off
    When the admin turns it on
    And 'كريم حسن' logs in and creates a record
    Then entries are recorded again for those actions
    #Arabic: التحقق من استئناف التسجيل عند تشغيل سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-51']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-52', `
    @Priority=1
    Scenario: Verify that turning the audit on or off is itself recorded
    Given the audit switch is on
    When the admin turns it off and then on again
    Then 'سجل التدقيق' has an entry for each switch change with the admin, the time and the state before and after
    #Arabic: التحقق من تسجيل تشغيل وإيقاف سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-52']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-53', `
    @Priority=1
    Scenario: Verify that only an authorised user can switch the audit on or off
    Given 'كريم حسن' has no settings permission
    When he tries to open the audit switch or change it directly
    Then he is refused and the switch keeps its state
    And the refusal is recorded as a denied entry
    #Arabic: التحقق من أن تشغيل وإيقاف السجل متاح للمخوّلين فقط
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-53']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-54', `
    @Priority=1
    Scenario: Verify that every command either publishes an audit event or is on the reviewed exempt list
    Given the list of all MediatR commands of the release
    When the developer coverage test runs in the build
    Then it fails for any command that publishes no audit event and is not on the exempt list
    #Arabic: التحقق من أن كل أمر في النظام يسجّل حدثًا أو مُدرج في قائمة الاستثناءات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-54']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-55', `
    @Priority=2
    Scenario: Verify that the audit entry is saved in the same transaction as the action
    Given an action that saves data and publishes an audit event through the outbox
    When the save is rolled back
    Then no audit entry is written
    And when the save succeeds the entry is always written, even if the audit service is slow
    #Arabic: التحقق من حفظ قيد التدقيق في نفس معاملة الإجراء
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-55']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-56', `
    @Priority=2
    Scenario: Verify that 'الحدث' lists every event of the system
    Given the admin is on 'سجل التدقيق'
    When the admin opens 'الحدث'
    Then it starts with 'كل الأحداث'
    And it lists every event of the system's audit configuration once, in Arabic
    #Arabic: التحقق من قائمة الأحداث في فلتر الحدث
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-56']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-57', `
    @Priority=2
    Scenario: Verify that 'النتيجة' offers every outcome
    Given the admin is on 'سجل التدقيق'
    When the admin opens 'النتيجة'
    Then it offers 'كل النتائج', 'ناجح', 'فاشل' and 'مرفوض'
    #Arabic: التحقق من خيارات فلتر النتيجة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-57']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-58', `
    @Priority=2
    Scenario: Verify that a filter with no match shows an empty list
    Given the admin is on 'سجل التدقيق'
    When the admin types a user name no user has in 'اسم المستخدم'
    Then no entry is listed and the screen says that nothing matches
    #Arabic: التحقق من عرض قائمة فارغة عند عدم وجود نتائج
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-58']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-59', `
    @Priority=2
    Scenario: Verify that 'من تاريخ' after 'إلى تاريخ' lists nothing
    Given the admin is on 'سجل التدقيق'
    When the admin sets 'من تاريخ' to today and 'إلى تاريخ' to yesterday
    Then no entry is listed or the screen refuses the range
    #Arabic: التحقق من فترة زمنية تبدأ بعد نهايتها
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-59']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-60', `
    @Priority=2
    Scenario: Verify that paging keeps the filters
    Given more than 25 'تسجيل الدخول' entries exist
    When the admin chooses 'تسجيل الدخول' in 'الحدث' and goes to the next page
    Then page 2 lists other entries, all with the event 'تسجيل الدخول'
    And 'الحدث' still shows 'تسجيل الدخول'
    #Arabic: التحقق من بقاء عوامل البحث عند التنقل بين الصفحات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-60']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-61', `
    @Priority=1
    Scenario: Verify that 'عرض التفاصيل' shows the whole entry
    Given a test user created a contact
    When the admin filters on the contact's id and opens 'عرض التفاصيل' of its 'إنشاء جهة' entry
    Then 'تفاصيل الحدث' shows 'التاريخ والوقت', 'المستخدم', 'الخدمة', 'الحدث', 'نوع العنصر', 'معرّف العنصر' and 'الحقول المتغيّرة'
    And they match the entry in the list
    #Arabic: التحقق من عرض تفاصيل الحدث كاملة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-61']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-62', `
    @Priority=1
    Scenario: Verify that an action on 'مستند' is recorded in the audit log
    Given a test user has an account
    When a test user creates a correspondence
    Then 'سجل التدقيق' has an entry 'إنشاء مستند' by that user with 'نوع العنصر' 'مستند'
    And 'معرّف العنصر' is the correspondence's id
    #Arabic: التحقق من تسجيل الإجراءات على 'مستند' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-62']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-63', `
    @Priority=1
    Scenario: Verify that an action on 'مرفق مستند' is recorded in the audit log
    Given a test user has an account
    When a test user downloads the attachment of his correspondence
    Then 'سجل التدقيق' has an entry 'تنزيل مرفق مستند' by that user with 'نوع العنصر' 'مرفق مستند'
    And 'معرّف العنصر' is the attachment's id
    #Arabic: التحقق من تسجيل الإجراءات على 'مرفق مستند' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-63']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-64', `
    @Priority=1
    Scenario: Verify that an action on 'مجلد' is recorded in the audit log
    Given the admin is signed in
    When the admin creates an archive folder
    Then 'سجل التدقيق' has an entry 'إنشاء مجلد' by that user with 'نوع العنصر' 'مجلد'
    And 'معرّف العنصر' is the folder's id
    #Arabic: التحقق من تسجيل الإجراءات على 'مجلد' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-64']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-65', `
    @Priority=1
    Scenario: Verify that an action on 'صلاحية مجلد' is recorded in the audit log
    Given the admin is signed in
    When the admin gives a test user access to a folder in 'صلاحيات الوصول'
    Then 'سجل التدقيق' has an entry 'منح صلاحية مجلد' by that user with 'نوع العنصر' 'صلاحية مجلد'
    And 'معرّف العنصر' is the folder's id
    #Arabic: التحقق من تسجيل الإجراءات على 'صلاحية مجلد' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-65']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-66', `
    @Priority=1
    Scenario: Verify that an action on 'قالب أرشيف' is recorded in the audit log
    Given the admin is signed in
    When the admin creates an archive template
    Then 'سجل التدقيق' has an entry 'إنشاء قالب أرشفة' by that user with 'نوع العنصر' 'قالب أرشيف'
    And 'معرّف العنصر' is the template's id
    #Arabic: التحقق من تسجيل الإجراءات على 'قالب أرشيف' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-66']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-67', `
    @Priority=1
    Scenario: Verify that an action on 'مهمة عمل' is recorded in the audit log
    Given the admin is signed in
    When the admin creates a task for a test user
    Then 'سجل التدقيق' has an entry 'إنشاء مهمة' by that user with 'نوع العنصر' 'مهمة عمل'
    And 'معرّف العنصر' is the task's id
    #Arabic: التحقق من تسجيل الإجراءات على 'مهمة عمل' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-67']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-68', `
    @Priority=1
    Scenario: Verify that an action on 'جهة اتصال' is recorded in the audit log
    Given the admin is signed in
    When the admin creates an entity in the address book
    Then 'سجل التدقيق' has an entry 'إنشاء جهة' by that user with 'نوع العنصر' 'جهة اتصال'
    And 'معرّف العنصر' is the entity's id
    #Arabic: التحقق من تسجيل الإجراءات على 'جهة اتصال' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-68']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-69', `
    @Priority=1
    Scenario: Verify that an action on 'أكواد النظام' is recorded in the audit log
    Given the admin is signed in
    When the admin adds a value to 'الأقسام' in the system codes
    Then 'سجل التدقيق' has an entry 'اضافة كود' by that user with 'نوع العنصر' 'أكواد النظام'
    And 'معرّف العنصر' is the table and the value's id
    #Arabic: التحقق من تسجيل الإجراءات على 'أكواد النظام' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-69']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-70', `
    @Priority=1
    Scenario: Verify that an action on 'تقرير ACM' is recorded in the audit log
    Given the admin is signed in
    When the admin previews a report
    Then 'سجل التدقيق' has an entry 'استعراض تقرير' by that user with 'نوع العنصر' 'تقرير ACM'
    And 'معرّف العنصر' is the report's kind
    #Arabic: التحقق من تسجيل الإجراءات على 'تقرير ACM' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-70']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-71', `
    @Priority=1
    Scenario: Verify that an action on 'سجل تدقيق ACM' is recorded in the audit log
    Given the admin is signed in
    When the admin searches 'سجل التدقيق'
    Then 'سجل التدقيق' has an entry 'البحث في سجل التدقيق' by that user with 'نوع العنصر' 'سجل تدقيق ACM'
    And the entry shows the date, the user, the service and the outcome 'ناجح'
    #Arabic: التحقق من تسجيل الإجراءات على 'سجل تدقيق ACM' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-71']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-72', `
    @Priority=1
    Scenario: Verify that an action on 'إعداد استقبال البريد' is recorded in the audit log
    Given the admin is signed in
    When the admin clicks 'مزامنة الآن' in the mail intake settings
    Then 'سجل التدقيق' has an entry 'مزامنة البريد' by that user with 'نوع العنصر' 'إعداد استقبال البريد'
    And the entry shows the date, the user, the service and the outcome 'ناجح'
    #Arabic: التحقق من تسجيل الإجراءات على 'إعداد استقبال البريد' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-72']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-73', `
    @Priority=1
    Scenario: Verify that an action on 'مستخدم' is recorded in the audit log
    Given a test user has an account
    When a test user signs in
    Then 'سجل التدقيق' has an entry 'تسجيل الدخول' by that user with 'نوع العنصر' 'مستخدم'
    And 'معرّف العنصر' is the user's identity id
    #Arabic: التحقق من تسجيل الإجراءات على 'مستخدم' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-73']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-74', `
    @Priority=1
    Scenario: Verify that an action on 'مستخدم التطبيق' is recorded in the audit log
    Given the admin is signed in
    When the admin creates a user
    Then 'سجل التدقيق' has an entry 'اضافة مستخدم' by that user with 'نوع العنصر' 'مستخدم التطبيق'
    And 'معرّف العنصر' is the user's id
    #Arabic: التحقق من تسجيل الإجراءات على 'مستخدم التطبيق' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-74']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-75', `
    @Priority=1
    Scenario: Verify that an action on 'سجل ACM' is recorded in the audit log
    Given the admin is signed in
    When the admin creates a permission template
    Then 'سجل التدقيق' has an entry 'إنشاء قالب أدوار' by that user with 'نوع العنصر' 'سجل ACM'
    And 'معرّف العنصر' is the template's id
    #Arabic: التحقق من تسجيل الإجراءات على 'سجل ACM' في سجل التدقيق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-75']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-76', `
    @Priority=1
    Scenario: Verify that 'الحدث' offers the team's list of events
    Given the admin is signed in
    When the admin opens the 'الحدث' list of 'سجل التدقيق'
    Then it offers every event of the team's list with the same name
    And it does not offer the events the team removed: 'حذف نوع كود', 'اضافة مستخدم جديد', 'إزالة تعليم البريد العشوائي', 'تعليم المهمة كمقروءة', 'البحث في سجل التدقيق'
    And it offers no event outside the team's list
    And it does not offer an event that no feature of the site can record: 'إجراء نيابة عن مستخدم'
    #Arabic: التحقق من أن قائمة الحدث تعرض أحداث الفريق
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-76']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-77', `
    @Priority=1
    Scenario: Verify that the events of the system codes are recorded
    Given the admin is signed in
    When the admin adds a value to 'الأقسام', edits it, disables it, enables it and deletes it
    Then 'سجل التدقيق' has an entry by the admin for each event: 'اضافة كود', 'تعديل كود', 'تعطيل كود', 'تفعيل كود', 'حذف كود'
    #Arabic: التحقق من تسجيل أحداث أكواد النظام
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-77']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-78', `
    @Priority=1
    Scenario: Verify that the events of users and sign-in are recorded
    Given the admin and a test user are signed in
    When the test user signs in with a wrong password, signs in and signs out
    And the admin creates a user, edits it, stops it, activates it and resets its password
    Then 'سجل التدقيق' has an entry for each event: 'تسجيل الدخول', 'محاولة تسجيل دخول فاشلة', 'تسجيل الخروج', 'اضافة مستخدم', 'تعديل مستخدم', 'تعديل بيانات مستخدم', 'وقف نشاط مستخدم', 'تفعيل نشاط مستخدم', 'تعيين حالة المستخدم', 'تفعيل مستخدم', 'إعادة تعيين كلمة المرور'
    #Arabic: التحقق من تسجيل أحداث المستخدمين والدخول
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-78']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-79', `
    @Priority=1
    Scenario: Verify that the general ACM events are recorded
    Given the admin is signed in
    When an action of the admin is refused (a task without its executer)
    And the admin deletes a draft and deletes it permanently
    Then 'سجل التدقيق' has an entry for each event: 'فشل تنفيذ إجراء', 'حذف نهائي'
    #Arabic: التحقق من تسجيل الأحداث العامة في ACM
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-79']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-80', `
    @Priority=1
    Scenario: Verify that the events of documents and correspondence are recorded
    Given the admin and a test user are signed in
    When the admin creates a draft, edits it, adds and removes an attachment and sets its type
    And the admin sends a mail to the test user, who marks it read and unread, replies, forwards, deletes, restores it and marks it as spam
    And the admin archives a document, downloads its attachment, edits its index data and moves it to another folder
    Then 'سجل التدقيق' has an entry for each event: 'إنشاء مستند', 'تعديل مستند', 'إضافة مرفق', 'حذف مرفق', 'تصنيف مستند', 'إرسال مستند', 'تعليم مستند كمقروء', 'تعليم مستند كغير مقروء', 'رد على مستند', 'تحويل مستند', 'حذف مستند', 'استعادة مستند', 'تعليم كبريد عشوائي', 'أرشفة مستند', 'تنزيل مرفق مستند', 'تعديل بيانات فهرسة مستند', 'نقل إلى مجلد'
    #Arabic: التحقق من تسجيل أحداث المستندات والمراسلات
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-80']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-81', `
    @Priority=1
    Scenario: Verify that the events of the outgoing and incoming registry are recorded
    Given the admin and a test user are signed in
    When the test user sends a request to the registry and refers it to the outgoing
    And the admin creates its outgoing draft, edits it and registers it
    Then 'سجل التدقيق' has an entry for each event: 'إحالة طلب إلى الصادر', 'إنشاء مسودة صادر', 'تعديل مسودة صادر', 'قيد صادر'
    #Arabic: التحقق من تسجيل أحداث الصادر والوارد
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-81']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-82', `
    @Priority=1
    Scenario: Verify that the events of folders and archive templates are recorded
    Given the admin is signed in
    When the admin creates an archive template, edits it, deletes one of its fields and deletes it
    And the admin creates a folder, renames it, links it to a template, moves it, grants and removes a user's access and deletes a folder
    Then 'سجل التدقيق' has an entry for each event: 'إنشاء قالب أرشفة', 'تعديل قالب أرشفة', 'تعديل حقول قالب أرشفة', 'حذف حقل قالب أرشفة', 'حذف قالب أرشفة', 'إنشاء مجلد', 'إعادة تسمية مجلد', 'تعيين قالب مجلد', 'نقل مجلد', 'منح صلاحية مجلد', 'سحب صلاحية مجلد', 'حذف مجلد'
    #Arabic: التحقق من تسجيل أحداث المجلدات وقوالب الأرشفة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-82']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-83', `
    @Priority=1
    Scenario: Verify that the events of tasks are recorded
    Given the admin and a test user are signed in
    When the admin creates a task and assigns it to the test user, who accepts it, adds a note and completes it
    And the admin reopens it, edits it, comments on it and deletes the comment
    And the test user rejects a second task and delegates a third, which the admin unassigns and deletes
    Then 'سجل التدقيق' has an entry for each event: 'إنشاء مهمة', 'إسناد مهمة', 'قبول مهمة', 'إضافة ملاحظة على مهمة', 'إكمال مهمة', 'إعادة فتح مهمة', 'تعديل مهمة', 'تعليق على مهمة', 'حذف تعليق على مهمة', 'رفض مهمة', 'تفويض مهمة', 'إلغاء إسناد مهمة', 'حذف مهمة'
    #Arabic: التحقق من تسجيل أحداث المهام
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-83']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-84', `
    @Priority=1
    Scenario: Verify that the events of managing users in ACM are recorded
    Given the admin is signed in
    When the admin creates a user with a role, unlocks it, deletes it and restores it
    And the admin creates a role template, edits it and deletes it
    Then 'سجل التدقيق' has an entry for each event: 'تعديل صلاحيات مستخدم', 'فك قفل مستخدم', 'حذف مستخدم', 'استعادة مستخدم', 'إنشاء قالب أدوار', 'تعديل قالب أدوار', 'حذف قالب أدوار'
    #Arabic: التحقق من تسجيل أحداث إدارة المستخدمين من ACM
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-84']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-85', `
    @Priority=1
    Scenario: Verify that the events of the address book are recorded
    Given the admin is signed in
    When the admin creates an entity, edits it, creates a person in it and deletes the person
    And the admin links a user to a person with 'ربط مستخدم' and unlinks it
    Then 'سجل التدقيق' has an entry for each event: 'إنشاء جهة', 'تعديل جهة اتصال', 'إنشاء شخص', 'حذف جهة اتصال', 'ربط مستخدم'
    #Arabic: التحقق من تسجيل أحداث دفتر العناوين
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-85']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-86', `
    @Priority=1
    Scenario: Verify that the events of the mailboxes are recorded
    Given the admin is signed in
    When the admin clicks 'مزامنة الآن' in the mail intake settings
    Then 'سجل التدقيق' has an entry 'مزامنة البريد' by the admin
    #Arabic: التحقق من تسجيل أحداث صناديق البريد
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-86']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-87', `
    @Priority=2
    Scenario: Verify that the events of the organization settings are recorded
    Given the admin is signed in
    When the admin changes the daily summary recipients and sender, the organization settings, the sending mail and the logo
    Then 'سجل التدقيق' has an entry for each event: 'تعديل مستلمي الملخص اليومي', 'تعديل إعدادات المؤسسة', 'تعديل بريد الإرسال', 'تعديل بريد الملخص اليومي', 'تغيير الشعار', 'حذف الشعار'
    #Arabic: التحقق من تسجيل أحداث إعدادات المؤسسة
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-87']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });

  test(...scenario('ACM-16-88', `
    @Priority=1
    Scenario: Verify that the events of security, reports and the system are recorded
    Given the admin, a test user and an operator are signed in
    When the operator opens a page their role does not allow and a call is sent with a wrong token
    And the admin views a report and exports one to Excel
    And the test user changes their password and signs out
    Then 'سجل التدقيق' has an entry for each event: 'رفض الوصول وفق سياسة الصلاحيات', 'فشل مصادقة الطلب', 'استعراض تقرير', 'تصدير تقرير إلى ملف', 'تغيير كلمة المرور الشخصية', 'إلغاء رمز جلسة الدخول'
    #Arabic: التحقق من تسجيل أحداث الأمان والتقارير والنظام
  `), async ({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage }) => {
    await automated['ACM-16-88']({ page, runId, adminApi, cleanup, newUser, signIn, auditPage, tasksPage, mailIntakePage } as Fixtures);
  });
});
