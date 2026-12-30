import { writeFileSync } from 'node:fs';
import { expect, test } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { createData } from '../../../src/utils/core/setup-step';
import { autoEmail, autoName, autoUserName } from '../../../src/domain/acm-names';
import { AcmApi } from '../../../src/api/acm-api';
import { credentialsOf } from '../../../src/config/auth-state';
import type { CorrespondenceFormPage } from '../../../src/pages/register/correspondence-form.page';
import { createClub, createFootballAssociation, credentialsOfPerson, useKeptPlainFolder } from '../../../src/fixtures/club';
import { expectReceived } from '../../../src/fixtures/visibility';
import { MEGABYTE, writeTestFile } from '../../../src/utils/core/test-files';
import { directions, documentTypes, keptArchive, referencePattern, roles, subjects } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-07 - Official Correspondence
// The test cases of "ACM-07 - Official Correspondence.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// Every case makes its own 'الاتحاد المصري لكرة القدم' (and club when it needs one) and purges its correspondence after
// itself: the purge is registered after the entities, so it runs first (an entity named in a correspondence cannot be
// removed).
//========================================================================================

type LetterFixtures = { signIn: (who: 'ADMIN') => Promise<void>; runId: string; adminApi: AcmApi; cleanup: (step: () => Promise<unknown>) => void; correspondenceForm: CorrespondenceFormPage };

/**
 * v12 TC176-TC182: the register form filled for an outgoing letter to the case's football association, with a first
 * plain line in 'النص'; the case then writes its formatted lines.
 */
const startFormattedLetter = async ({ signIn, runId, adminApi, cleanup, correspondenceForm }: LetterFixtures): Promise<void> => {
  // 'موجه إلى' of an outgoing letter offers external entities: the football association of the case
  const efa = await createData('create the football association', () => createFootballAssociation(adminApi, runId, cleanup));
  cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
  await signIn('ADMIN');
  await correspondenceForm.open();
  await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.letter.label, correspondent: efa.name, subject: autoName(runId, 'خطاب نادي الحوار بنص منسق'), body: 'نادي الحوار الرياضي' });
};

const sendLetter = async (correspondenceForm: CorrespondenceFormPage): Promise<number> => {
  const sent = await correspondenceForm.send();
  expect(sent.status, `the letter should be sent: ${sent.error ?? ''}`).toBe(200);
  return sent.documentId as number;
};

test.describe('ACM-07 Official Correspondence', () => {

  // The register form archives into keptArchive.plainFolder: make sure it is there and linked to its optional template
  test.beforeAll(async () => {
    const api = await AcmApi.as(credentialsOf('ADMIN'));
    try {
      await useKeptPlainFolder(api);
    } finally {
      await api.dispose();
    }
  });

  test(...scenario('ACM-07-01', `
    @Priority=1
    Scenario: Verify that the user can register an incoming letter with all mandatory fields
    Given the user is on the correspondence creation page ('الصادر و الوارد' > 'إنشاء')
    When the user selects 'الاتجاه' = 'وارد' and 'النوع' = 'خطاب'
    And fills 'تاريخ المراسلة', 'الجهة المستقبِلة' = 'النادي الأهلي', 'الموضوع' = 'إخطار بمواعيد مباريات الدور الأول' and 'النص'
    And sets the sender as 'الاتحاد المصري لكرة القدم'
    And clicks 'إرسال'
    Then the record is saved with an auto reference number in format YYYY/N/I
    And it appears in the 'الوارد' folder
    #Arabic: التحقق من تسجيل خطاب وارد من الاتحاد المصري لكرة القدم للنادي الأهلي وتوليد الرقم المرجعي بصيغة الوارد
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, subjects.incomingLetter);
    const efa = await given(async () => {
      const association = await createData('create the club and the football association', async () => {
        await createClub(adminApi, runId, cleanup);
        return createFootballAssociation(adminApi, runId, cleanup);
      });
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      return association;
    });
    const sent = await when(async () => {
      // With 'وارد' the party field becomes 'الجهة المرسِلة' (the sender); the receiving side is the portal's own entity
      await correspondenceForm.fillRegister({ direction: directions.incoming.label, type: documentTypes.letter.label, correspondent: efa.name, subject, body: subject });
      return correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, `the server should register the letter: ${sent.error ?? ''}`).toBe(200);
      await registerPage.openRecord('Inbox', sent.documentId as number);
      expect(await registerPage.referenceNumber(), 'the incoming reference number').toMatch(referencePattern.incoming);
      await registerPage.openFolder('Inbox');
      await registerPage.search(subject);
      await expect(registerPage.row(subject), "the letter in 'الوارد'").toHaveCount(1);
      test.info().annotations.push({ type: 'note', description: "With 'وارد' the form asks for the sender only ('الجهة المرسِلة'); 'الجهة المستقبِلة' = 'النادي الأهلي' has no field of its own." });
    });
  });

  test(...scenario('ACM-07-02', `
    @Priority=1
    Scenario: Verify that the user can create and send an outgoing fax correspondence
    Given the user is on the correspondence creation page ('الصادر و الوارد' > 'إنشاء')
    When the user selects 'الاتجاه' = 'صادر' and 'النوع' = 'فاكس'
    And fills 'الموضوع' = 'تأكيد حضور اجتماع لجنة المسابقات', 'النص' and the other mandatory fields
    And selects 'الجهة المستقبِلة' = 'الاتحاد المصري لكرة القدم'
    And clicks 'إرسال'
    Then the record gets a reference number in format YYYY/N/O
    And it appears in the 'الصادر' folder
    #Arabic: التحقق من إنشاء وإرسال فاكس صادر للاتحاد المصري لكرة القدم وتوليد الرقم المرجعي بصيغة الصادر
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, subjects.outgoingFax);
    const efa = await given(async () => {
      const association = await createData('create the football association', () => createFootballAssociation(adminApi, runId, cleanup));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      return association;
    });
    const sent = await when(async () => {
      await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.fax.label, correspondent: efa.name, subject, body: subject });
      return correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, `the server should send the fax: ${sent.error ?? ''}`).toBe(200);
      await registerPage.openRecord('Outbox', sent.documentId as number);
      expect(await registerPage.referenceNumber(), 'the outgoing reference number').toMatch(referencePattern.outgoing);
      await registerPage.openFolder('Outbox');
      await registerPage.search(subject);
      await expect(registerPage.row(subject), "the fax in 'الصادر'").toHaveCount(1);
    });
  });

  test(...scenario('ACM-07-03', `
    @Priority=2
    Scenario: Verify that mandatory field validation is shown when saving empty correspondence
    Given the user is on the correspondence creation page ('الصادر و الوارد' > 'إنشاء')
    When the user clicks 'إرسال' without filling 'تاريخ المراسلة', 'الجهة المستقبِلة', 'الموضوع' and 'النص'
    Then 'حقل مطلوب' is displayed under each mandatory field
    And the record is not saved
    #Arabic: التحقق من ظهور رسائل الحقول الإلزامية عند الإرسال بدون بيانات
  `), async ({ page, signIn, correspondenceForm }) => {
    await given(async () => {
      await signIn('ADMIN');
      await correspondenceForm.open();
    });
    const sent = await when(() => correspondenceForm.sendExpectingValidation());
    await then(async () => {
      // Since December 2026 'تاريخ المراسلة' is filled with today (and the time) when the form opens, so it has no message;
      // 'موجه إلى', 'الموضوع' and 'النص' show 'هذا الحقل مطلوب.', and the new mandatory 'المجلد' shows its own message
      await expect(page.locator('main').getByRole('textbox', { name: /^تاريخ المراسلة/ }), "'تاريخ المراسلة' is filled with today").not.toHaveValue('');
      await expect(correspondenceForm.requiredMessages, "'هذا الحقل مطلوب.' under 'موجه إلى', 'الموضوع' and 'النص'").toHaveCount(3);
      await expect(page.locator('main').getByText('اختر مجلدًا قبل التسجيل.', { exact: true }), "the message of 'المجلد'").toBeVisible();
      expect(sent, 'nothing should be sent to the server').toBe(false);
      await expect(correspondenceForm.subject, 'the form stays open').toBeVisible();
    });
  });

  test(...scenario('ACM-07-04', `
    @Priority=2
    Scenario: Verify that a correspondence saved as draft remains editable
    Given the user filled the correspondence form
    When the user clicks 'حفظ كمسودة'
    Then the record appears in the 'المسودات' folder
    And the user can open and edit it
    #Arabic: التحقق من حفظ المراسلة كمسودة وإمكانية تعديلها
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, 'مسودة مراسلة');
    const edited = `${subject} - معدلة`;
    await given(async () => {
      const efa = await createData('create the football association', () => createFootballAssociation(adminApi, runId, cleanup));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.letter.label, correspondent: efa.name, subject, body: subject });
    });
    const saved = await when(() => correspondenceForm.saveDraft());
    await then(async () => {
      expect(saved.status, `the draft should be saved: ${saved.error ?? ''}`).toBe(200);
      await registerPage.openFolder('Draft');
      await registerPage.search(subject);
      await expect(registerPage.row(subject), "the draft in 'المسودات'").toHaveCount(1);
      // An opened draft is its form, editable (since December 2026; it first showed a 'تعديل' button)
      await registerPage.row(subject).click();
      await expect(correspondenceForm.subject).toBeEditable();
      await correspondenceForm.subject.fill(edited);
      const again = await correspondenceForm.saveDraft();
      expect(again.status, 'the edited draft should be saved').toBe(200);
      await registerPage.openFolder('Draft');
      await registerPage.search(edited);
      await expect(registerPage.row(edited), 'the edited subject').toHaveCount(1);
    });
  });

  test(...scenario('ACM-07-05', `
    @Priority=1
    Scenario: Verify that a sent or registered correspondence becomes read-only
    Given a correspondence has been sent
    When the user opens it
    Then all fields are read-only
    And no edit action is available
    #Arabic: التحقق من أن المراسلة بعد الإرسال أو القيد تصبح للقراءة فقط
  `), async ({ page, signIn, runId, adminApi, cleanup, registerPage }) => {
    const subject = autoName(runId, subjects.incomingLetter);
    const documentId = await given(async () => {
      const id = await createData('send a correspondence', async () => {
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [{ id: efa.id, name: efa.name }] });
      });
      await signIn('ADMIN');
      return id;
    });
    await when(() => registerPage.openRecord('Inbox', documentId));
    await then(async () => {
      await expect(registerPage.details).toContainText(subject);
      // Shown as text: no field of the form, and no way back to it
      await expect(page.locator('main input#subject, main #body[contenteditable="true"], main #directionId'), 'no editable field').toHaveCount(0);
      await expect(page.getByRole('button', { name: /^(تعديل|حفظ كمسودة|حفظ)$/ }), 'no edit action').toHaveCount(0);
    });
  });

  test(...scenario('ACM-07-06', `
    @Priority=2
    Scenario: Verify that attachments are uploaded within the allowed types and size
    Given the user is creating a correspondence
    When the user uploads PDF, image and Office files under 25 MB
    Then the files are attached successfully
    And they can be downloaded after saving
    #Arabic: التحقق من رفع المرفقات المسموحة بحجم أقل من 25 ميجابايت
  `), async ({ page, signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, testInfo) => {
    const subject = autoName(runId, 'مراسلة بمرفقات');
    const folder = testInfo.outputPath('attachments');
    const files = [
      writeTestFile(folder, `ملف ${runId} - خطاب`, 'pdf', 200 * 1024),
      writeTestFile(folder, `ملف ${runId} - صورة`, 'png', 300 * 1024),
      writeTestFile(folder, `ملف ${runId} - جدول`, 'xlsx', 100 * 1024),
      writeTestFile(folder, `ملف ${runId} - مستند`, 'docx', 5 * MEGABYTE),
    ];
    const names = files.map((file) => file.split(/[\\/]/).pop() as string);
    await given(async () => {
      const efa = await createData('create the football association', () => createFootballAssociation(adminApi, runId, cleanup));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.letter.label, correspondent: efa.name, subject, body: subject });
    });
    await when(() => correspondenceForm.attach(...files));
    const sent = await then(async () => {
      for (const name of names) {
        await expect(correspondenceForm.attachment(name), `${name} should be attached`).toBeVisible();
      }
      const result = await correspondenceForm.send(180_000);
      expect(result.status, `the correspondence should be sent with its attachments: ${result.error ?? ''}`).toBe(200);
      return result;
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', sent.documentId as number);
      for (const name of names) {
        // Each attachment has 'عرض' (a preview - clicking its name opens it too) and 'تنزيل' (seen live 2026-11-17)
        const item = registerPage.details
          .locator('li, div')
          .filter({ hasText: name })
          .filter({ has: page.getByRole('button', { name: 'تنزيل', exact: true }) })
          .last();
        const [download] = await Promise.all([page.waitForEvent('download'), item.getByRole('button', { name: 'تنزيل', exact: true }).click()]);
        expect(download.suggestedFilename(), `${name} should download`).toContain(name.split('.').pop() as string);
      }
    });
  });

  test(...scenario('ACM-07-07', `
    @Priority=3
    Scenario: Verify that attachments larger than 25 MB or of unsupported type are rejected
    Given the user is creating a correspondence
    When the user uploads a file larger than 25 MB or with an unsupported extension
    Then the upload is rejected with a clear validation message
    #Arabic: التحقق من رفض المرفقات الأكبر من 25 ميجابايت أو غير المدعومة
  `), async ({ page, signIn, runId, correspondenceForm }, testInfo) => {
    const folder = testInfo.outputPath('attachments');
    const tooLarge = writeTestFile(folder, `ملف ${runId} - كبير`, 'pdf', 26 * MEGABYTE);
    const unsupported = testInfo.outputPath(`ملف ${runId} - برنامج.exe`);
    writeFileSync(unsupported, Buffer.from('MZ auto-test executable'));
    await given(async () => {
      await signIn('ADMIN');
      await correspondenceForm.open();
    });
    for (const [what, file] of [
      ['larger than 25 MB', tooLarge],
      ['an unsupported extension', unsupported],
    ] as const) {
      const name = file.split(/[\\/]/).pop() as string;
      await when(() => correspondenceForm.attach(file));
      await then(async () => {
        // Seen live (2026-11-16) for a file over 25 MB: "تجاوزت الحجم المسموح فتم تخطيها: <file>"
        const refusal = /تجاوزت الحجم المسموح|تم تخطيها|غير مدعوم|غير مسموح|نوع الملف/;
        await expect(page.locator('main').getByText(refusal).first(), `a message for a file of ${what}`).toBeVisible();
        // The file is named in that message only - not attached
        await expect(page.locator('main').getByText(name).filter({ hasNotText: refusal }), `${name} should not be attached`).toHaveCount(0);
      });
    }
  });

  test(...scenario('ACM-07-08', `
    @Priority=1
    Scenario: Verify that a confidential correspondence is visible only to authorized users
    Given a correspondence is marked as 'سرّي'
    When a user without access opens the register
    Then the record has flag confidential
    And the confidential badge appears for authorized users
    #Arabic: التحقق من أن المراسلة السرّية تظهر للمستخدمين المصرّح لهم فقط
  `), async ({ signIn, runId, adminApi, cleanup, newUser, asAnotherUser, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, 'مراسلة سرية');
    const outsider = await given(async () => {
      const efa = await createData('create the football association', () => createFootballAssociation(adminApi, runId, cleanup));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      // 'مشغل' cannot open 'المخاطبات الرسمية' at all since December 2026 (no register:view): the outsider gets 'مشغل' plus
      // register:view, so it opens the register and the check is that the confidential record is not in it
      const user = await createData('create a user who opens the register but has no access to it', async () => {
        const made = await newUser();
        const operator = (await adminApi.roleTemplates()).find((template) => template.code === roles.operator.code);
        const code = autoUserName(runId, 'register-reader');
        const template = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, [...new Set([...(operator?.permissions ?? []), 'register:view'])]);
        cleanup(() => adminApi.deleteRoleTemplate(code));
        await adminApi.applyRoleTemplate(made.appUserId, template);
        return made;
      });
      await signIn('ADMIN');
      await correspondenceForm.open();
      await correspondenceForm.fillRegister({ direction: directions.incoming.label, type: documentTypes.letter.label, correspondent: efa.name, subject, body: subject });
      await correspondenceForm.markSecret();
      const sent = await correspondenceForm.send();
      expect(sent.status, 'the confidential correspondence should be registered').toBe(200);
      return user;
    });
    const other = await when(async () => {
      const opened = await asAnotherUser({ username: outsider.userName, password: outsider.password });
      await opened.registerPage.openFolder('Inbox');
      await opened.registerPage.search(subject);
      return opened;
    });
    await then(async () => {
      await expect(other.registerPage.row(subject), 'a user without access should not see it').toHaveCount(0);
      // The author (authorized) sees it with the confidential badge
      await registerPage.openFolder('Inbox');
      await registerPage.search(subject);
      await expect(registerPage.row(subject)).toContainText('سرّي');
    });
  });

  test(...scenario('ACM-07-09', `
    @Priority=2
    Scenario: Verify that the user can reply, reply all and resend a correspondence
    Given a received correspondence exists
    When the user clicks 'رد', 'رد على الجميع' or 'إعادة إرسال'
    Then a new draft is created prefixed with 'رد :' or 'اعادة ارسال :'
    And recipients are pre-filled according to the selected action
    #Arabic: التحقق من الرد والرد على الجميع وإعادة الإرسال وتعبئة المستلمين تلقائياً
  `), async ({ page, signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, subjects.incomingLetter);
    const { documentId, efa } = await given(async () => {
      const prepared = await createData('receive a correspondence from the football association', async () => {
        const association = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        const id = await adminApi.sendCorrespondence({ subject, directionId: directions.incoming.id, typeId: documentTypes.letter.id, recipients: [{ id: association.id, name: association.name }] });
        return { documentId: id, efa: association };
      });
      await signIn('ADMIN');
      return prepared;
    });
    for (const [action, prefix, recipient] of [
      ['رد', 'رد :', efa.name],
      ['رد على الجميع', 'رد :', efa.name],
      ['إعادة إرسال', 'اعادة ارسال :', undefined],
    ] as const) {
      await when(async () => {
        await registerPage.openRecord('Inbox', documentId);
        await page.getByRole('button', { name: action, exact: true }).click();
      });
      await then(async () => {
        await expect(correspondenceForm.subject, `'${action}' should prefix the subject`).toHaveValue(new RegExp(`^${prefix}\\s*${subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
        if (recipient) {
          await expect(page.locator('main'), `'${action}' should address the sender`).toContainText(recipient);
        }
        const draft = await correspondenceForm.saveDraft();
        expect(draft.status, `'${action}' should give a draft`).toBe(200);
      });
    }
  });

  test(...scenario('ACM-07-10', `
    @Priority=2
    Scenario: Verify that sending an email correspondence to an entity without an email address is handled
    Given the selected entity has no email address
    When the user sends an outgoing correspondence of type 'بريد الكترونى'
    Then the system shows a clear message that the entity has no email address
    And the external sending is not reported as successful
    #Arabic: التحقق من التعامل مع إرسال بريد إلكتروني لجهة بدون عنوان بريد
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm }) => {
    // Confirmed behaviour (reviewer, 2026-11-17): for an e-mail correspondence, an entity without an e-mail address is
    // not offered in 'الجهة المستقبِلة' - so it cannot be sent to at all, and nothing is reported as sent
    const efa = await given(async () => {
      const entity = await createData('create the football association without an e-mail', () => createFootballAssociation(adminApi, runId, cleanup, { email: null }));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      return entity;
    });
    const offered = await when(async () => {
      await correspondenceForm.chooseDirection(directions.outgoing.label);
      await correspondenceForm.chooseType(documentTypes.email.label);
      return correspondenceForm.offersRecipient(efa.name);
    });
    await then(async () => {
      expect(offered, `'${efa.name}' (no e-mail address) should not be offered for an e-mail correspondence`).toBe(false);
      expect(await adminApi.correspondenceIds('All', runId), 'nothing should be sent').toEqual([]);
    });
  });
  test(...scenario('ACM-07-11', `
    @Priority=1
    Scenario: Verify that an outgoing correspondence can be directed internally to a sub-entity
    Given the admin is on 'الصادر و الوارد' > 'إنشاء'
    When the admin selects 'الاتجاه' = 'صادر' and 'النوع' = 'خطاب'
    And fills 'الموضوع' = 'تعميم مواعيد التدريبات الصيفية', 'النص' and 'تاريخ المراسلة'
    And selects 'الجهة المستقبِلة' = 'إدارة الكرة' and clicks 'إرسال'
    Then the record gets a reference number in format YYYY/N/O and appears in the admin's 'الصادر'
    And it is visible to 'كريم حسن' and 'عمرو فتحي' in their incoming lists
    #Arabic: التحقق من إنشاء صادر موجّه داخلياً لإدارة الكرة ووصوله لأشخاصها
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage, asAnotherUser }) => {
    const subject = autoName(runId, 'تعميم مواعيد التدريبات الصيفية');
    const club = await given(async () => {
      const madeClub = await createData('create the club with users', () => createClub(adminApi, runId, cleanup, { withUsers: true }));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      return madeClub;
    });
    await when(() => correspondenceForm.chooseDirection(directions.outgoing.label));
    await then(async () => expect(await correspondenceForm.offersRecipient(club.entityNames.football, correspondenceForm.to), "'موجه إلى' of an outgoing letter should offer 'إدارة الكرة'").toBe(true));
    const sent = await when(async () => {
      await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.letter.label, correspondent: club.entityNames.football, subject, body: subject });
      return correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, `the correspondence should be sent: ${sent.error ?? ''}`).toBe(200);
      await registerPage.openRecord('Outbox', sent.documentId as number);
      expect(await registerPage.referenceNumber(), 'the outgoing reference number').toMatch(referencePattern.outgoing);
      await registerPage.openFolder('Outbox');
      await registerPage.search(subject);
      await expect(registerPage.row(subject), "in the admin's 'الصادر'").toHaveCount(1);
      for (const name of ['كريم حسن', 'عمرو فتحي']) {
        await expectReceived(await asAnotherUser(credentialsOfPerson(club.person(name))), subject, name);
      }
    });
  });

  test(...scenario('ACM-07-12', `
    @Priority=1
    Scenario: Verify that an incoming correspondence can be registered from a new external entity added during registration
    Given the sender 'نادي الزمالك' does not exist in 'الجهات'
    When the user selects 'الاتجاه' = 'وارد' and 'النوع' = 'خطاب' and fills the mandatory fields
    And clicks 'إضافة جهة' and adds 'نادي الزمالك' with email 'zamalek.club@example.com'
    And directs it to 'إدارة الكرة' and clicks 'إرسال'
    Then the record is saved with a reference number in format YYYY/N/I
    And 'نادي الزمالك' is selected as the sender and is saved in 'الجهات'
    And the record is visible to the persons of 'إدارة الكرة'
    #Arabic: التحقق من تسجيل وارد من جهة جديدة تُضاف أثناء التسجيل وحفظها في الجهات
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage, asAnotherUser }) => {
    const subject = autoName(runId, 'خطاب من نادي الزمالك');
    const zamalek = autoName(runId, 'نادي الزمالك');
    const club = await given(async () => {
      const madeClub = await createData('create the club with users', () => createClub(adminApi, runId, cleanup, { withUsers: true }));
      // The new entity is made by the case: removed by its run id, after the correspondence that names it
      cleanup(() => adminApi.deleteAddressBookMatching(zamalek));
      cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
      await signIn('ADMIN');
      await correspondenceForm.open();
      return madeClub;
    });
    const sent = await when(async () => {
      await correspondenceForm.chooseDirection(directions.incoming.label);
      await correspondenceForm.chooseType(documentTypes.letter.label);
      const now = new Date();
      await correspondenceForm.date.fill(`${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`);
      await correspondenceForm.openAddEntity();
      await correspondenceForm.fillNewEntity({ name: zamalek, email: autoEmail(runId, 'zamalek.club') });
      expect(await correspondenceForm.addAndChoose(), "'نادي الزمالك' should be added").toBeLessThan(300);
      await expect(correspondenceForm.newEntityDialog).toBeHidden();
      // Directed to 'إدارة الكرة' in 'موجه إلى' (mandatory, as 'المجلد' is, since December 2026)
      await correspondenceForm.pickRecipient(club.entityNames.football, correspondenceForm.to);
      await correspondenceForm.chooseFolder(keptArchive.plainFolder);
      await correspondenceForm.subject.fill(subject);
      await correspondenceForm.fillBody(subject);
      return correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, `the correspondence should be registered: ${sent.error ?? ''}`).toBe(200);
      await registerPage.openRecord('Inbox', sent.documentId as number);
      expect(await registerPage.referenceNumber(), 'the incoming reference number').toMatch(referencePattern.incoming);
      await expect(registerPage.details, `'${zamalek}' is the sender`).toContainText(zamalek);
      expect(await adminApi.recipientId(zamalek), `'${zamalek}' is saved in 'الجهات'`).toBeGreaterThan(0);
      for (const name of ['كريم حسن', 'عمرو فتحي']) {
        await expectReceived(await asAnotherUser(credentialsOfPerson(club.person(name))), subject, name);
      }
    });
  });

  test(...scenario('ACM-07-13', `
    @Priority=3
    Scenario: Verify that adding a new entity from the registration form validates its data
    Given the user is registering a correspondence and clicks 'إضافة جهة'
    When the user clicks 'إضافة واختيار' with an empty name
    Then 'حقل مطلوب' is displayed under the name
    When the user enters the name and the email 'zamalek.club@'
    Then 'أدخل بريدًا إلكترونيًا صحيحًا' is displayed
    When the user clicks 'إلغاء'
    Then the dialog closes and no entity is added to 'الجهات'
    #Arabic: التحقق من التحقق من بيانات الجهة الجديدة المضافة من نموذج التسجيل
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm }) => {
    const zamalek = autoName(runId, 'نادي الزمالك');
    await given(async () => {
      cleanup(() => adminApi.deleteAddressBookMatching(zamalek));
      await signIn('ADMIN');
      await correspondenceForm.open();
      await correspondenceForm.openAddEntity();
    });
    const empty = await when(() => correspondenceForm.addAndChoose());
    await then(async () => {
      expect(empty, 'nothing should be added with an empty name').toBeUndefined();
      await expect(correspondenceForm.newEntityDialog.getByText(/حقل مطلوب|مطلوب/).first(), "'حقل مطلوب' under the name").toBeVisible();
    });
    const invalid = await when(async () => {
      await correspondenceForm.fillNewEntity({ name: zamalek, email: 'zamalek.club@' });
      return correspondenceForm.addAndChoose();
    });
    await then(async () => {
      expect(invalid, "nothing should be added with the e-mail 'zamalek.club@'").toBeUndefined();
      await expect(correspondenceForm.newEntityDialog.getByText('أدخل بريدًا إلكترونيًا صحيحًا').first()).toBeVisible();
    });
    await when(() => correspondenceForm.newEntityDialog.getByRole('button', { name: 'إلغاء', exact: true }).click());
    await then(async () => {
      await expect(correspondenceForm.newEntityDialog, 'the dialog closes').toBeHidden();
      await expect(adminApi.recipientId(zamalek), "no entity is added to 'الجهات'").rejects.toThrow(/RECIPIENT_NOT_FOUND/);
    });
  });

  test(...scenario('ACM-07-14', `
    @Priority=2
    Scenario: Verify that bold, italic, underline and strikethrough in the body are kept
    Given the admin is on 'الصادر و الوارد' > 'إنشاء' with 'صادر' and 'خطاب'
    When the admin writes four words in 'النص' and makes them 'عريض', 'مائل', 'تسطير' and 'يتوسطه خط', one each
    And clicks 'إرسال'
    Then the record's details show each word with its style
    #Arabic: التحقق من حفظ الخط العريض والمائل والتسطير والشطب في نص المراسلة
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const words = { bold: 'عبارة عريضة', italic: 'عبارة مائلة', underline: 'عبارة مسطرة', strike: 'عبارة مشطوبة' };
    await given(() => startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm }));
    const documentId = await when(async () => {
      await correspondenceForm.writeLine(words.bold, () => correspondenceForm.editorButton('عريض').click());
      await correspondenceForm.writeLine(words.italic, () => correspondenceForm.editorButton('مائل').click());
      await correspondenceForm.writeLine(words.underline, () => correspondenceForm.editorButton('تسطير').click());
      await correspondenceForm.writeLine(words.strike, () => correspondenceForm.editorButton('يتوسطه خط').click());
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      expect.soft((await registerPage.styleOf(words.bold)).bold, `'${words.bold}' should be bold`).toBe(true);
      expect.soft((await registerPage.styleOf(words.italic)).italic, `'${words.italic}' should be italic`).toBe(true);
      expect.soft((await registerPage.styleOf(words.underline)).underline, `'${words.underline}' should be underlined`).toBe(true);
      expect.soft((await registerPage.styleOf(words.strike)).strike, `'${words.strike}' should be struck through`).toBe(true);
    });
  });

  test(...scenario('ACM-07-15', `
    @Priority=2
    Scenario: Verify that every font of 'الخط' is applied to the body and kept
    Given the admin is on 'الصادر و الوارد' > 'إنشاء' with 'صادر' and 'خطاب'
    When the admin writes one line per font in 'النص' and gives each line its font: Tahoma, Arial, Segoe UI, Verdana, Times New Roman, Georgia and Courier New
    And clicks 'إرسال'
    Then the record's details show each line in its font
    #Arabic: التحقق من تطبيق وحفظ كل خطوط النص
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const fonts = ['Tahoma', 'Arial', 'Segoe UI', 'Verdana', 'Times New Roman', 'Georgia', 'Courier New'];
    const lineOf = (font: string): string => `سطر بخط ${font}`;
    await given(() => startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm }));
    const documentId = await when(async () => {
      for (const font of fonts) {
        await correspondenceForm.writeLine(lineOf(font), () => correspondenceForm.chooseFont(font));
      }
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      for (const font of fonts) {
        expect.soft((await registerPage.styleOf(lineOf(font))).font, `'${lineOf(font)}' should be in ${font}`).toContain(font);
      }
    });
  });

  test(...scenario('ACM-07-16', `
    @Priority=2
    Scenario: Verify that every size of 'الحجم' is applied to the body and kept
    Given the admin is on 'الصادر و الوارد' > 'إنشاء' with 'صادر' and 'خطاب'
    When the admin writes one line per size in 'النص' and gives each line its size: 10, 13, 16, 18, 24, 32 and 48
    And clicks 'إرسال'
    Then the record's details show each line in its size
    #Arabic: التحقق من تطبيق وحفظ كل أحجام النص
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const sizes = [10, 13, 16, 18, 24, 32, 48];
    const lineOf = (size: number): string => `سطر بحجم ${size}`;
    await given(() => startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm }));
    const documentId = await when(async () => {
      for (const size of sizes) {
        await correspondenceForm.writeLine(lineOf(size), () => correspondenceForm.chooseSize(size));
      }
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      for (const size of sizes) {
        expect.soft((await registerPage.styleOf(lineOf(size))).size, `'${lineOf(size)}' should be in size ${size}`).toBe(`${size}px`);
      }
    });
  });

  test(...scenario('ACM-07-17', `
    @Priority=3
    Scenario: Verify that the text colours and highlight colours of the body are kept
    Given the admin is on 'الصادر و الوارد' > 'إنشاء' with 'صادر' and 'خطاب'
    When the admin gives one word the red text colour and another the yellow highlight
    And clicks 'إرسال'
    Then the record's details show the first word in red and the second on yellow
    #Arabic: التحقق من حفظ ألوان النص والتظليل
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const red = 'عبارة باللون الأحمر';
    const highlighted = 'عبارة مظللة بالأصفر';
    await given(() => startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm }));
    const documentId = await when(async () => {
      await correspondenceForm.writeLine(red, () => correspondenceForm.editorButton('اللون #dc2626').click());
      await correspondenceForm.writeLine(highlighted, () => correspondenceForm.editorButton('اللون #fef08a').click());
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      expect.soft((await registerPage.styleOf(red)).color, `'${red}' should be red (#dc2626)`).toBe('rgb(220, 38, 38)');
      expect.soft((await registerPage.styleOf(highlighted)).background, `'${highlighted}' should be on yellow (#fef08a)`).toBe('rgb(254, 240, 138)');
    });
  });

  test(...scenario('ACM-07-18', `
    @Priority=3
    Scenario: Verify that lists and alignment of the body are kept
    Given the admin is on 'الصادر و الوارد' > 'إنشاء' with 'صادر' and 'خطاب'
    When the admin writes a 'قائمة نقطية' of two items, a 'قائمة مرقّمة' of two items, and three lines aligned with 'محاذاة لليمين', 'توسيط' and 'محاذاة لليسار'
    And clicks 'إرسال'
    Then the record's details show both lists and each line with its alignment
    #Arabic: التحقق من حفظ القوائم ومحاذاة الأسطر في نص المراسلة
  `), async ({ page, signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const aligned = { right: 'سطر محاذى لليمين', center: 'سطر في المنتصف', left: 'سطر محاذى لليسار' };
    const bullets = ['بند نقطي أول', 'بند نقطي ثان'];
    const numbered = ['بند مرقم أول', 'بند مرقم ثان'];
    await given(() => startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm }));
    const documentId = await when(async () => {
      await correspondenceForm.writeLine(aligned.right, () => correspondenceForm.editorButton('محاذاة لليمين').click());
      await correspondenceForm.writeLine(aligned.center, () => correspondenceForm.editorButton('توسيط').click());
      await correspondenceForm.writeLine(aligned.left, () => correspondenceForm.editorButton('محاذاة لليسار').click());
      await correspondenceForm.writeLine(bullets[0], () => correspondenceForm.editorButton('قائمة نقطية').click());
      await page.keyboard.press('Enter');
      await page.keyboard.type(bullets[1]);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type(numbered[0]);
      await correspondenceForm.editorButton('قائمة مرقّمة').click();
      await correspondenceForm.body.focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.type(numbered[1]);
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      expect.soft((await registerPage.styleOf(aligned.right)).align, `'${aligned.right}' should be aligned right`).toMatch(/^(right|start)$/);
      expect.soft((await registerPage.styleOf(aligned.center)).align, `'${aligned.center}' should be centred`).toBe('center');
      expect.soft((await registerPage.styleOf(aligned.left)).align, `'${aligned.left}' should be aligned left`).toMatch(/^(left|end)$/);
      for (const item of bullets) {
        expect.soft((await registerPage.styleOf(item)).list, `'${item}' should be in a bulleted list`).toBe('ul');
      }
      for (const item of numbered) {
        expect.soft((await registerPage.styleOf(item)).list, `'${item}' should be in a numbered list`).toBe('ol');
      }
    });
  });

  test(...scenario('ACM-07-19', `
    @Priority=3
    Scenario: Verify that 'مسح التنسيق' removes the formatting of the selected text
    Given the admin wrote a word in 'النص' made bold, red, in 'Georgia' and size 32
    When the admin selects it and clicks 'مسح التنسيق', then clicks 'إرسال'
    Then the record's details show the word as plain text
    #Arabic: التحقق من أن مسح التنسيق يزيل تنسيق النص المحدد
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const word = 'عبارة بلا تنسيق';
    await given(async () => {
      await startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm });
      await correspondenceForm.writeLine(word, async () => {
        await correspondenceForm.editorButton('عريض').click();
        await correspondenceForm.editorButton('اللون #dc2626').click();
        await correspondenceForm.chooseFont('Georgia');
        await correspondenceForm.chooseSize(32);
      });
    });
    const documentId = await when(async () => {
      await correspondenceForm.selectLine(word);
      await correspondenceForm.editorButton('مسح التنسيق').click();
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      await registerPage.openRecord('Outbox', documentId);
      const style = await registerPage.styleOf(word);
      expect.soft(style.bold, `'${word}' should no longer be bold`).toBe(false);
      expect.soft(style.color, `'${word}' should no longer be red`).not.toBe('rgb(220, 38, 38)');
      expect.soft(style.font, `'${word}' should no longer be in Georgia`).not.toContain('Georgia');
      expect.soft(style.size, `'${word}' should no longer be in size 32`).not.toBe('32px');
    });
  });

  test(...scenario('ACM-07-20', `
    @Priority=3
    Scenario: Verify 'تراجع' and 'إعادة' in the body editor
    Given the admin made a word bold in 'النص'
    When the admin clicks 'تراجع'
    Then the word is no longer bold
    When the admin clicks 'إعادة'
    Then the word is bold again
    #Arabic: التحقق من التراجع والإعادة في محرر النص
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm }) => {
    const word = 'عبارة للتراجع';
    const boldWord = correspondenceForm.body.locator('strong, b, [style*="bold"]').filter({ hasText: word });
    await given(async () => {
      await startFormattedLetter({ signIn, runId, adminApi, cleanup, correspondenceForm });
      await correspondenceForm.writeLine(word, () => correspondenceForm.editorButton('عريض').click());
      await expect(boldWord, `'${word}' is bold`).toHaveCount(1);
    });
    await when(() => correspondenceForm.editorButton('تراجع').click());
    await then(() => expect(boldWord, `after 'تراجع' '${word}' should no longer be bold`).toHaveCount(0));
    await when(() => correspondenceForm.editorButton('إعادة').click());
    await then(() => expect(boldWord, `after 'إعادة' '${word}' should be bold again`).toHaveCount(1));
  });
  test(...scenario('ACM-07-21', `
    @Priority=1
    Scenario: Verify that a user with 'المخاطبات الرسمية' permissions and 'تعديل' on a folder archives a registered letter in that folder without 'إضافة ملف إلى الأرشيف'
    Given a user whose role has 'فتح المخاطبات الرسمية' and 'إضافة' of 'المخاطبات الرسمية' but not 'إضافة ملف إلى الأرشيف' of 'الأرشيف'
    And the user has 'تعديل' on the folder 'أرشيف بنموذج اختياري (دائم)' in its 'صلاحيات الوصول'
    When the user registers an incoming letter from 'الصادر و الوارد' > 'إنشاء' and chooses that folder in 'المجلد'
    And clicks 'إرسال'
    Then the letter is registered
    And its 'المجلد' shows 'أرشيف بنموذج اختياري (دائم)', not 'غير مؤرشفة'
    #Arabic: التحقق من أن المستخدم الذي يملك صلاحيات المخاطبات الرسمية وصلاحية تعديل على المجلد يؤرشف المراسلة عند تسجيلها دون صلاحية إضافة ملف إلى الأرشيف
  `), async ({ signIn, runId, adminApi, cleanup, newUser, correspondenceForm }) => {
    // The person's decision (2026-12-20, accepted-differences.md): archiving on registration belongs to 'المخاطبات الرسمية'
    // and the folder grant; 'إضافة ملف إلى الأرشيف' (archive:create) is the الأرشيف module's own permission. Seen live the
    // same day: without archive:create the form never sends POST /correspondence/{id}/archive and the letter stays
    // 'غير مؤرشفة' with no message (the user 'mai', #8432).
    const subject = autoName(runId, 'خطاب وارد يؤرشف دون صلاحية الأرشيف');
    const { efa, folder } = await given(async () => {
      const made = await createData("create a user with the register permissions only and 'تعديل' on the kept folder", async () => {
        const association = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        const kept = await useKeptPlainFolder(adminApi);
        const code = autoUserName(runId, 'register-only');
        const template = await adminApi.createRoleTemplate(code, `قالب المخاطبات الرسمية فقط - ${code}`, ['register:view', 'register:create']);
        cleanup(() => adminApi.deleteRoleTemplate(code));
        const user = await newUser();
        await adminApi.applyRoleTemplate(user.appUserId, template);
        await adminApi.grantFolder(kept.cabinetId, user.appUserId, cleanup);
        return { efa: association, folder: kept, user };
      });
      await signIn({ username: made.user.userName, password: made.user.password });
      return made;
    });
    const documentId = await when(async () => {
      await correspondenceForm.open();
      await correspondenceForm.fillRegister({ direction: directions.incoming.label, type: documentTypes.letter.label, correspondent: efa.name, subject, body: 'نادي الحوار الرياضي', folder: keptArchive.plainFolder });
      return sendLetter(correspondenceForm);
    });
    await then(async () => {
      // The archiving lands a few seconds after the save answers
      await expect
        .poll(async () => (await adminApi.correspondence(documentId)).cabinetName ?? 'غير مؤرشفة', {
          message: `'${subject}' should be archived in '${folder.name}' (the user has 'تعديل' on it); without 'إضافة ملف إلى الأرشيف' the form does not archive it and 'المجلد' shows 'غير مؤرشفة'`,
          timeout: 20_000,
        })
        .toBe(folder.name);
    });
  });
});
