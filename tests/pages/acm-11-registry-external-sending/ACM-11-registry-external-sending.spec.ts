import { expect, test } from '../../../src/fixtures/acm.fixture';
import type { CorrespondenceFormPage } from '../../../src/pages/register/correspondence-form.page';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { createData } from '../../../src/utils/core/setup-step';
import { blocked, NO_TEST_INBOX } from '../../../src/utils/core/blocked-step';
import { autoEmail, autoName, autoUserName } from '../../../src/domain/acm-names';
import { AcmApi } from '../../../src/api/acm-api';
import { createClub, createFootballAssociation, credentialsOfPerson, useKeptPlainFolder } from '../../../src/fixtures/club';
import { credentialsOf } from '../../../src/config/auth-state';
import { writeTestFile } from '../../../src/utils/core/test-files';
import { clubFiles, formattedBody, formattingIn, writeClubFiles, type MailFile } from '../../../src/fixtures/mail-files';
import { hasTestInbox, testInboxAddress, waitForTestInboxMail, type ReceivedMail } from '../../../src/utils/mail/test-inbox';
import type { RegisterPage } from '../../../src/pages/register/register.page';
import { directions, documentTypes, keptArchive, referencePattern, registryName, roles, subjects } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-11 - Registry External Sending
// The test cases of "ACM-11 - Registry External Sending.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// A request for external mail is an internal message to 'السجل / Registry' (the entity that ships with the portal); it
// waits in 'المخاطبات الرسمية' > 'بانتظار التسجيل' (?folder=RegistryRequests) until the Registry registers it ('تسجيل الصادر')
// and sends it ('إرسال بالبريد') - the person's verdict of 2026-12-09, checked live the same day.
//========================================================================================

/**
 * كريم حسن's request to 'السجل / Registry' (internal mail, as he sends it). Seen live (2026-11-16): it reaches the
 * Registry's 'البريد الداخلي' (the admin's inbox). Returns its document id.
 */
const requestToRegistry = async (adminApi: AcmApi, karim: { username: string; password: string }, subject: string): Promise<number> => {
  const registry = { id: await adminApi.recipientId(registryName), name: registryName };
  const api = await AcmApi.as(karim);
  try {
    return await api.sendCorrespondence({ subject, register: false, recipients: [registry] });
  } finally {
    await api.dispose();
  }
};

/** The test inbox's plus-address for an entity of the case (a made-up address when this computer has no test inbox). */
const outsideAddress = (runId: string, label: string): string => {
  if (!hasTestInbox()) {
    return autoEmail(runId, label);
  }
  const [local, domain] = testInboxAddress().split('@');
  return `${local}+${label}@${domain}`;
};

/**
 * The Registry registers the pending request ('تسجيل الصادر'), then sends the record to `recipient` ('إرسال بالبريد' >
 * 'إضافة من الجهات') - the flow of ACM-11-02. Checks the reference number, that the record is sent to that recipient only,
 * and that the e-mail reaches `address`.
 */
const registerAndSend = async (
  { registerPage, adminApi }: { registerPage: RegisterPage; adminApi: AcmApi },
  { requestId, subject, recipient, address }: { requestId: number; subject: string; recipient: string; address: string },
): Promise<void> => {
  const since = new Date();
  const registered = await when(async () => {
    await registerPage.openRegistryRequest(requestId);
    return registerPage.registerRequest(requestId, { type: documentTypes.email.label, folder: keptArchive.plainFolder });
  });
  const outgoingId = await then(async () => {
    expect(registered.status, `'تسجيل الصادر' should register it: ${registered.error ?? ''}`).toBe(200);
    expect(registered.reference, 'the outgoing reference number').toMatch(referencePattern.outgoing);
    const [id] = await adminApi.correspondenceIds('Outbox', subject);
    expect(id, "the registered record should be in 'الصادر'").toBeDefined();
    return id as number;
  });
  await when(async () => {
    await registerPage.openRecord('Outbox', outgoingId);
    return registerPage.sendByMail(recipient);
  });
  await then(async () => {
    await expect
      .poll(async () => (await adminApi.dispatchesOf(outgoingId)).map((dispatch) => String(dispatch.status)).join(','), { message: "the e-mail should be sent ('سجل الإرسال': Sent)", timeout: 60_000 })
      .toContain('Sent');
    const dispatches = await adminApi.dispatchesOf(outgoingId);
    test.info().annotations.push({ type: 'dispatch', description: JSON.stringify(dispatches).slice(0, 400) });
    expect(dispatches.length, 'one e-mail should be sent').toBe(1);
    expect((dispatches[0].to as unknown[]).length, 'to one recipient only').toBe(1);
    expect(JSON.stringify(dispatches[0].to), `it should go to '${recipient}'`).toContain(recipient);
    if (!hasTestInbox()) {
      blocked(`'${recipient}' receives the e-mail`, NO_TEST_INBOX);
    }
    const mail = await waitForTestInboxMail(subject, { since });
    expect(mail, `the e-mail '${subject}' should reach ${address}`).toBeDefined();
    expect(mail?.to, 'the e-mail should be addressed to it').toContain(address);
    expect(`${mail?.text} ${mail?.html}`, "with the request's text").toContain(subject);
  });
};

/**
 * 'اضافة جهة' of the register form ('صادر', 'بريد الكترونى'): the new external entity is added there. A Registry request's
 * own screen has no such button (seen live 2026-12-28): 'إرسال بالبريد' only offers the entities that are already in 'الجهات'.
 */
const addEntityOnRegisterForm = async (correspondenceForm: CorrespondenceFormPage, entity: { name: string; email: string }): Promise<number | undefined> => {
  await correspondenceForm.open();
  await correspondenceForm.chooseDirection(directions.outgoing.label);
  await correspondenceForm.chooseType(documentTypes.email.label);
  await correspondenceForm.openAddEntity();
  await correspondenceForm.fillNewEntity(entity);
  return correspondenceForm.addAndChoose();
};

type SendFixtures = { signIn: (who: 'ADMIN') => Promise<void>; runId: string; adminApi: AcmApi; cleanup: (step: () => Promise<unknown>) => void; correspondenceForm: CorrespondenceFormPage; registerPage: RegisterPage };

/**
 * v12 TC168-TC170: the admin registers an outgoing e-mail to the case's football association - the team's test inbox
 * when it is set up, so the e-mail can be read on arrival - with attachments and/or a formatted body, and sends it.
 * Checks the record (reference number, status, attachments by name and size); returns what the inbox received, or
 * blocks that part when this computer has no test inbox.
 */
const sendOutside = async (
  { signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }: SendFixtures,
  { subject, files = [], formatted = false }: { subject: string; files?: MailFile[]; formatted?: boolean },
): Promise<ReceivedMail> => {
  const since = new Date();
  const efa = await given(async () => {
    const entity = await createData('the football association with an e-mail address', () =>
      createFootballAssociation(adminApi, runId, cleanup, { email: hasTestInbox() ? testInboxAddress() : autoEmail(runId, 'efa') }),
    );
    cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
    await signIn('ADMIN');
    await correspondenceForm.open();
    return entity;
  });
  const sent = await when(async () => {
    await correspondenceForm.fillRegister({ direction: directions.outgoing.label, type: documentTypes.email.label, correspondent: efa.name, subject, body: 'نادي الحوار الرياضي' });
    if (formatted) {
      await correspondenceForm.writeLine(formattedBody.words.bold, () => correspondenceForm.editorButton('عريض').click());
      await correspondenceForm.writeLine(formattedBody.words.italic, () => correspondenceForm.editorButton('مائل').click());
      await correspondenceForm.writeLine(formattedBody.words.underline, () => correspondenceForm.editorButton('تسطير').click());
      await correspondenceForm.writeLine(formattedBody.words.styled, async () => {
        // choosing in a list takes the selection away from the body (run of 2026-12-20: the size and colour were not
        // applied): the line is selected again before each step
        await correspondenceForm.chooseFont('Times New Roman');
        await correspondenceForm.selectLine(formattedBody.words.styled);
        await correspondenceForm.chooseSize(24);
        await correspondenceForm.selectLine(formattedBody.words.styled);
        await correspondenceForm.editorButton('اللون #dc2626').click();
      });
    }
    if (files.length) {
      await correspondenceForm.attach(...files.map((file) => file.path));
      for (const file of files) {
        await expect(correspondenceForm.attachment(file.fileName), `'${file.fileName}' should be listed on the form`).toBeVisible();
      }
    }
    return correspondenceForm.send();
  });
  await then(async () => {
    expect(sent.status, `the e-mail should be sent: ${sent.error ?? ''}`).toBe(200);
    await registerPage.openRecord('Outbox', sent.documentId as number);
    expect(await registerPage.referenceNumber(), 'the outgoing reference number').toMatch(referencePattern.outgoing);
    const kept = await adminApi.attachmentsOf(sent.documentId as number);
    for (const file of files) {
      const attachment = kept.find((candidate) => candidate.fileName === file.fileName);
      expect.soft(attachment, `the record should keep '${file.fileName}' under its name (it has: ${kept.map((candidate) => candidate.fileName).join(', ') || 'none'})`).toBeDefined();
      expect.soft(attachment?.sizeBytes, `'${file.fileName}' should keep its size`).toBe(file.size);
      await expect.soft(registerPage.details.getByText(file.fileName).first(), `'${file.fileName}' listed on the record`).toBeVisible();
    }
  });
  // Since December 2026 registering does not send the e-mail: 'إرسال بالبريد' on the record does
  const mailed = await when(() => registerPage.sendByMail());
  await then(async () => {
    for (const file of files) {
      expect.soft(mailed, `'المرفقات المضمّنة' should list '${file.fileName}'`).toContain(file.fileName);
    }
    expect.soft(mailed, `the confirmation should count the ${files.length} attachments`).toContain(`المرفقات: ${files.length}`);
    await expect
      .poll(async () => (await adminApi.dispatchesOf(sent.documentId as number)).length, { message: "the record should show the e-mail sending after 'إرسال البريد'", timeout: 30_000 })
      .toBeGreaterThan(0);
    test.info().annotations.push({ type: 'dispatch', description: JSON.stringify(await adminApi.dispatchesOf(sent.documentId as number)).slice(0, 400) });
  });
  if (!hasTestInbox()) {
    blocked(`'${efa.name}' receives the e-mail${files.length ? ' with its attachments' : ''}`, NO_TEST_INBOX);
  }
  const mail = await waitForTestInboxMail(subject, { since });
  expect(mail, `the e-mail '${subject}' should reach ${testInboxAddress()}`).toBeDefined();
  return mail as ReceivedMail;
};

test.describe('ACM-11 Registry External Sending', () => {

  // The register form archives into keptArchive.plainFolder: make sure it is there and linked to its optional template
  test.beforeAll(async () => {
    const api = await AcmApi.as(credentialsOf('ADMIN'));
    try {
      await useKeptPlainFolder(api);
    } finally {
      await api.dispose();
    }
  });

  test(...scenario('ACM-11-01', `
    @Priority=1
    Scenario: Verify that an internal user sends an external mail request with an attachment to the Registry
    Given 'كريم حسن' in 'إدارة الكرة' needs to reply to 'الاتحاد المصري لكرة القدم'
    When he creates 'رد النادي الأهلي بشأن اعتماد قائمة اللاعبين المقيدين' directed to 'السجل / Registry'
    And attaches 'قائمة_اللاعبين_المعتمدة.pdf'
    And clicks 'إرسال'
    Then the correspondence appears in the Registry's 'بانتظار التسجيل' list with the attachment
    #Arabic: التحقق من إرسال طلب البريد الخارجي بمرفق من إدارة الكرة إلى السجل
  `), async ({ signIn, runId, adminApi, cleanup, asAnotherUser, registerPage }, testInfo) => {
    const subject = autoName(runId, subjects.registryReply);
    const attachment = writeTestFile(testInfo.outputPath('attachments'), 'قائمة_اللاعبين_المعتمدة', 'pdf', 150 * 1024);
    const karim = await given(async () => {
      const club = await createData('create the club with users and the football association', async () => {
        const madeClub = await createClub(adminApi, runId, cleanup, { withUsers: true });
        await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return madeClub;
      });
      return asAnotherUser(credentialsOfPerson(club.person('كريم حسن')));
    });
    const sent = await when(async () => {
      await karim.correspondenceForm.openCompose();
      await karim.correspondenceForm.fillMessage({ to: [registryName], subject, body: subject });
      await karim.correspondenceForm.attach(attachment);
      await expect(karim.correspondenceForm.attachment('قائمة_اللاعبين_المعتمدة')).toBeVisible();
      return karim.correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, `the request should be sent to the Registry: ${sent.error ?? ''}`).toBe(200);
      // The Registry: the admin (the .env admin account works the Registry)
      await signIn('ADMIN');
      await registerPage.openRegistryRequests();
      await expect(registerPage.row(subject).first(), "in 'بانتظار التسجيل'").toBeVisible({ timeout: 30_000 });
      await registerPage.openRegistryRequest(sent.documentId as number);
      await expect(registerPage.details.getByText('قائمة_اللاعبين_المعتمدة').first(), 'with the attachment').toBeVisible();
    });
  });

  test(...scenario('ACM-11-02', `
    @Priority=1
    Scenario: Verify that the Registry sends the external mail with its attachment to the external entity
    Given 'رد النادي الأهلي بشأن اعتماد قائمة اللاعبين المقيدين' is pending at the Registry
    When the admin (or a user with admin permissions) registers it as 'صادر' of type 'بريد الكترونى' to 'الاتحاد المصري لكرة القدم' ('external.entity@example.com')
    And clicks 'إرسال'
    Then it gets a reference number in format YYYY/N/O with status 'تم الإرسال الخارجي'
    And the external entity receives the email with the same subject, body and 'قائمة_اللاعبين_المعتمدة.pdf' opening correctly
    #Arabic: التحقق من إرسال السجل البريد الخارجي للاتحاد ووصوله فعلياً بالمرفق سليم
  `), async ({ signIn, runId, adminApi, cleanup, registerPage }, testInfo) => {
    const subject = autoName(runId, subjects.registryReply);
    const [file] = writeClubFiles(testInfo.outputPath('attachments'), clubFiles.playersList);
    const since = new Date();
    const { requestId, efa } = await given(async () => {
      const prepared = await createData("create the request pending at the Registry, from كريم حسن", async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const association = await createFootballAssociation(adminApi, runId, cleanup, { email: hasTestInbox() ? testInboxAddress() : 'external.entity@example.com' });
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return { requestId: await requestToRegistry(adminApi, credentialsOfPerson(club.person('كريم حسن')), subject), efa: association };
      });
      await signIn('ADMIN');
      await registerPage.openRegistryRequests();
      await expect(registerPage.row(subject).first(), "the request should be pending in 'بانتظار التسجيل'").toBeVisible({ timeout: 30_000 });
      return prepared;
    });
    // The Registry registers it as 'صادر' ('تسجيل الصادر', with the attachment), then sends it by e-mail to the association
    const registered = await when(async () => {
      await registerPage.openRegistryRequest(requestId);
      return registerPage.registerRequest(requestId, { type: documentTypes.email.label, folder: keptArchive.plainFolder, files: [file.path] });
    });
    const outgoingId = await then(async () => {
      expect(registered.status, `'تسجيل الصادر' should register it: ${registered.error ?? ''}`).toBe(200);
      expect(registered.reference, 'the outgoing reference number').toMatch(referencePattern.outgoing);
      const [id] = await adminApi.correspondenceIds('Outbox', subject);
      expect(id, "the registered record should be in 'الصادر'").toBeDefined();
      return id as number;
    });
    const mailed = await when(async () => {
      await registerPage.openRecord('Outbox', outgoingId);
      return registerPage.sendByMail(efa.name);
    });
    await then(async () => {
      expect.soft(mailed, `'المرفقات المضمّنة' should list '${file.fileName}'`).toContain(file.fileName);
      await expect
        .poll(async () => (await adminApi.dispatchesOf(outgoingId)).map((dispatch) => String(dispatch.status)).join(','), { message: "the e-mail should be sent ('سجل الإرسال': Sent)", timeout: 60_000 })
        .toContain('Sent');
      const [dispatch] = await adminApi.dispatchesOf(outgoingId);
      test.info().annotations.push({ type: 'dispatch', description: JSON.stringify(dispatch).slice(0, 400) });
      expect(JSON.stringify(dispatch.to), `it should go to '${efa.name}'`).toContain(efa.name);
      expect((dispatch.attachmentIds as unknown[] | undefined)?.length, 'with its attachment').toBe(1);
      const kept = await adminApi.attachmentsOf(outgoingId);
      expect(kept.map((attachment) => attachment.fileName), 'the record keeps the attachment under its name').toContain(file.fileName);
      expect(kept.find((attachment) => attachment.fileName === file.fileName)?.sizeBytes, 'and its size').toBe(file.size);
    });
    if (!hasTestInbox()) {
      blocked(`'${efa.name}' receives the e-mail with '${file.fileName}'`, NO_TEST_INBOX);
    }
    const mail = await waitForTestInboxMail(subject, { since });
    expect(mail, `the e-mail '${subject}' should reach ${testInboxAddress()}`).toBeDefined();
    expect(mail?.files.find((received) => received.name === file.fileName)?.size, `'${file.fileName}' should arrive whole`).toBe(file.size);
  });

  test(...scenario('ACM-11-03', `
    @Priority=2
    Scenario: Verify that an internal non-Registry user cannot send external mail directly
    Given 'كريم حسن' in 'إدارة الكرة' has no admin permissions
    When he tries to send a correspondence directly to 'الاتحاد المصري لكرة القدم'
    Then direct external sending is not allowed
    And he is guided to route it through 'السجل / Registry'
    #Arabic: التحقق من أن الإرسال الخارجي من إدارة الكرة يتم عبر السجل فقط
  `), async ({ runId, adminApi, cleanup, asAnotherUser }) => {
    const subject = autoName(runId, subjects.registryReply);
    const { karim, efa } = await given(async () => {
      const prepared = await createData('create the club with users and the football association', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const association = await createFootballAssociation(adminApi, runId, cleanup);
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        // "has no admin permissions": every role template that can write mail ('مشغل' too) also has the Registry's
        // 'correspondence:registry' and 'correspondence:dispatch', so كريم حسن gets 'مشغل' without those two
        const operator = (await adminApi.roleTemplates()).find((template) => template.code === roles.operator.code);
        // a role code must be plain latin (an auto-test name with Arabic or a long run id is refused with 400, 2026-12-20)
        const code = autoUserName(runId, 'department-employee');
        const employee = await adminApi.createRoleTemplate(code, `قالب صلاحيات - ${code}`, (operator?.permissions ?? []).filter((permission) => !['correspondence:registry', 'correspondence:dispatch'].includes(permission)));
        cleanup(() => adminApi.deleteRoleTemplate(code));
        await adminApi.applyRoleTemplate(club.person('كريم حسن').appUserId as number, employee);
        return { club, association };
      });
      return { karim: await asAnotherUser(credentialsOfPerson(prepared.club.person('كريم حسن'))), efa: prepared.association };
    });
    const sent = await when(async () => {
      await karim.correspondenceForm.openCompose();
      await karim.correspondenceForm.fillMessage({ to: [efa.name], subject, body: subject });
      return karim.correspondenceForm.send();
    });
    await then(async () => {
      expect(sent.status, 'sending straight to an external entity should be refused').not.toBe(200);
      await expect(karim.page.getByText(/السجل|Registry/).first(), "the message should point to 'السجل / Registry'").toBeVisible();
    });
  });
  test(...scenario('ACM-11-04', `
    @Priority=1
    Scenario: Verify that the Registry sends external mail to an external entity that is not registered in the system
    Given 'كريم حسن' sent 'طلب ودية تحضيرية' to 'السجل / Registry'
    And the entity 'نادي الإسماعيلي' does not exist in 'الجهات'
    When the admin registers it as 'صادر' of type 'بريد الكترونى'
    And adds 'نادي الإسماعيلي' with email 'ismaily.club@example.com' as 'الجهة المستقبِلة' and clicks 'إرسال'
    Then it gets a reference number in format YYYY/N/O with status 'تم الإرسال الخارجي'
    And 'نادي الإسماعيلي' receives the email with the same subject, body and attachments
    And 'نادي الإسماعيلي' is saved in 'الجهات' as external
    #Arabic: التحقق من إرسال السجل بريداً خارجياً لجهة غير مسجلة في النظام بعد إضافتها
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, 'طلب ودية تحضيرية');
    const ismaily = { name: autoName(runId, 'نادي الإسماعيلي'), email: outsideAddress(runId, 'ismaily.club') };
    const requestId = await given(async () => {
      const id = await createData('create the club with users and كريم حسن\'s request', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        cleanup(() => adminApi.deleteAddressBookMatching(ismaily.name));
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return requestToRegistry(adminApi, credentialsOfPerson(club.person('كريم حسن')), subject);
      });
      await signIn('ADMIN');
      return id;
    });
    const added = await when(() => addEntityOnRegisterForm(correspondenceForm, ismaily));
    await then(async () => {
      expect(added, `'${ismaily.name}' should be added`).toBeLessThan(300);
      expect(await adminApi.recipientId(ismaily.name), `'${ismaily.name}' is saved in 'الجهات'`).toBeGreaterThan(0);
    });
    await registerAndSend({ registerPage, adminApi }, { requestId, subject, recipient: ismaily.name, address: ismaily.email });
  });

  test(...scenario('ACM-11-05', `
    @Priority=2
    Scenario: Verify that the Registry sends external mail to a sub-entity of the external entity
    Given 'لجنة المسابقات' exists under 'الاتحاد المصري لكرة القدم' with its email
    And 'كريم حسن' sent 'طلب تعديل موعد مباراة الأسبوع العاشر' to 'السجل / Registry'
    When the admin registers it as 'صادر' of type 'بريد الكترونى' to 'لجنة المسابقات' and clicks 'إرسال'
    Then it gets a reference number in format YYYY/N/O
    And the email is delivered to 'competitions.committee@example.com' only
    #Arabic: التحقق من إرسال السجل بريداً خارجياً للجنة المسابقات التابعة للاتحاد
  `), async ({ signIn, runId, adminApi, cleanup, registerPage }) => {
    const subject = autoName(runId, 'طلب تعديل موعد مباراة الأسبوع العاشر');
    const committee = { name: autoName(runId, 'لجنة المسابقات'), email: outsideAddress(runId, 'competitions.committee') };
    const requestId = await given(async () => {
      const id = await createData('create the club with users, لجنة المسابقات and كريم حسن\'s request', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        const efa = await createFootballAssociation(adminApi, runId, cleanup);
        const committeeId = await adminApi.createEntity(committee.name, { type: 2, parentId: efa.id, email: committee.email });
        cleanup(() => adminApi.deleteAddressBookEntry(committeeId));
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return requestToRegistry(adminApi, credentialsOfPerson(club.person('كريم حسن')), subject);
      });
      await signIn('ADMIN');
      return id;
    });
    await registerAndSend({ registerPage, adminApi }, { requestId, subject, recipient: committee.name, address: committee.email });
  });

  test(...scenario('ACM-11-06', `
    @Priority=2
    Scenario: Verify that external sending is blocked when the new external entity has an invalid email
    Given a correspondence from 'إدارة الكرة' is pending at 'السجل / Registry'
    When the admin adds a new external entity with the email 'ismaily.club@@example' while registering it as 'صادر' of type 'بريد الكترونى'
    Then 'أدخل بريدًا إلكترونيًا صحيحًا' is displayed
    And the correspondence stays pending at the Registry and is not sent
    #Arabic: التحقق من منع الإرسال الخارجي لجهة جديدة ببريد إلكتروني غير صحيح
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm }) => {
    const subject = autoName(runId, 'طلب من إدارة الكرة');
    const ismaily = autoName(runId, 'نادي الإسماعيلي');
    const requestId = await given(async () => {
      const id = await createData('create the club with users and a request pending at the Registry', async () => {
        const club = await createClub(adminApi, runId, cleanup, { withUsers: true });
        cleanup(() => adminApi.deleteAddressBookMatching(ismaily));
        cleanup(() => adminApi.purgeCorrespondenceMatching(runId));
        return requestToRegistry(adminApi, credentialsOfPerson(club.person('كريم حسن')), subject);
      });
      await signIn('ADMIN');
      return id;
    });
    const added = await when(() => addEntityOnRegisterForm(correspondenceForm, { name: ismaily, email: 'ismaily.club@@example' }));
    await then(async () => {
      expect(added, 'an entity with that e-mail should not be added').toBeUndefined();
      await expect(correspondenceForm.newEntityDialog.getByText('أدخل بريدًا إلكترونيًا صحيحًا').first()).toBeVisible();
      expect(await adminApi.correspondenceIds('MailboxInbox', subject), 'the request stays pending at the Registry').toContain(requestId);
      expect(await adminApi.correspondenceIds('Outbox', subject), 'nothing is sent').toEqual([]);
    });
  });

  test(...scenario('ACM-11-07', `
    @Priority=1
    Scenario: Verify that an outgoing email is sent outside the system with several attachments of different types
    Given 'الاتحاد المصري لكرة القدم' has an email address
    When the admin registers 'صادر' of type 'بريد الكترونى' to it with the attachments 'خطاب_الاعتماد.pdf', 'صورة_الملعب.png', 'جدول_المباريات.xlsx' and 'محضر_الاجتماع.docx'
    And clicks 'إرسال'
    Then the record gets a reference number YYYY/N/O and lists the 4 attachments with their names and sizes
    And the external entity receives one email with the same subject and the 4 attachments, each with the same name and size
    #Arabic: التحقق من إرسال بريد خارجي بعدة مرفقات مختلفة الأنواع ووصولها سليمة
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, testInfo) => {
    const files = writeClubFiles(testInfo.outputPath('attachments'), clubFiles.approvalLetter, clubFiles.stadiumPhoto, clubFiles.matchSchedule, clubFiles.meetingMinutes);
    const subject = autoName(runId, 'مستندات نادي الحوار للاتحاد');
    const mail = await sendOutside({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, { subject, files });
    await then(() => {
      expect(mail.subject, 'the same subject').toContain(subject);
      for (const file of files) {
        const received = mail.files.find((candidate) => candidate.name === file.fileName);
        expect.soft(received, `the e-mail should carry '${file.fileName}' (it has: ${mail.attachments.join(', ') || 'none'})`).toBeDefined();
        expect.soft(received?.size, `'${file.fileName}' should arrive with its size`).toBe(file.size);
      }
      expect(mail.files.length, 'exactly the 4 attachments').toBe(files.length);
      return Promise.resolve();
    });
  });

  test(...scenario('ACM-11-08', `
    @Priority=2
    Scenario: Verify that an attachment with an Arabic file name keeps its name when sent outside
    Given 'الاتحاد المصري لكرة القدم' has an email address
    When the admin sends 'صادر' of type 'بريد الكترونى' to it with the attachment 'قائمة_اللاعبين_المعتمدة.pdf'
    Then the record lists 'قائمة_اللاعبين_المعتمدة.pdf'
    And the received email has the attachment 'قائمة_اللاعبين_المعتمدة.pdf' with the same size
    #Arabic: التحقق من احتفاظ المرفق ذي الاسم العربي باسمه عند الإرسال الخارجي
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, testInfo) => {
    const [file] = writeClubFiles(testInfo.outputPath('attachments'), clubFiles.playersList);
    const subject = autoName(runId, subjects.registryReply);
    const mail = await sendOutside({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, { subject, files: [file] });
    await then(() => {
      expect(mail.files.map((received) => received.name), `the e-mail should carry '${file.fileName}' under its Arabic name`).toContain(file.fileName);
      expect(mail.files.find((received) => received.name === file.fileName)?.size, `'${file.fileName}' should arrive with its size`).toBe(file.size);
      return Promise.resolve();
    });
  });

  test(...scenario('ACM-11-09', `
    @Priority=2
    Scenario: Verify that the formatting of the body is kept in the email sent outside
    Given 'الاتحاد المصري لكرة القدم' has an email address
    When the admin sends 'صادر' of type 'بريد الكترونى' to it with a body that has bold, italic, underlined text, the font 'Times New Roman', the size 24 and the red colour
    Then the received email shows the same text bold, italic, underlined, in 'Times New Roman', size 24 and red
    #Arabic: التحقق من وصول تنسيق نص الرسالة كما هو في البريد المرسل خارجياً
  `), async ({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }) => {
    const subject = autoName(runId, 'رسالة نادي الحوار بنص منسق');
    const mail = await sendOutside({ signIn, runId, adminApi, cleanup, correspondenceForm, registerPage }, { subject, formatted: true });
    await then(() => {
      const shown = formattingIn(mail.html);
      for (const [what, kept] of Object.entries(shown)) {
        expect.soft(kept, `the received e-mail should keep the ${what} formatting of the body`).toBe(true);
      }
      return Promise.resolve();
    });
  });
});
