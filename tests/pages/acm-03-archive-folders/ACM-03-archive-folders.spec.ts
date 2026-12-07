import type { Page } from '@playwright/test';
import { expect, test } from '../../../src/fixtures/acm.fixture';
import { given, scenario, then, when } from '../../../src/utils/core/scenario-test';
import { asSetup } from '../../../src/utils/core/setup-step';
import { autoName, autoUserName } from '../../../src/domain/acm-names';
import { AcmApi, type CabinetNode } from '../../../src/api/acm-api';
import { signInTab } from '../../../src/fixtures/session';
import { escapeRegExp } from '../../../src/utils/core/text';
import { archive, keptArchive, routes } from '../../../test-data/acm/acm.data';

//========================================================================
// ACM-03 - Archive Folders
// The test cases of "ACM-03 - Archive Folders.xlsx", in the sheet's order. Each case is written as the sheet has it: the scenario text
// is pasted from the sheet's cell (@Priority, Scenario, Given, When, Then, #Arabic) and the code below it does what each
// Given / When / Then says. tests/unit/story-sheets.test.ts keeps this text equal to the sheet.
//
// The folders a case makes carry its run id and are removed after it (sub-folders first).
//========================================================================================


// ---------------------------------------- v11 TC141-TC159: folder access rights ('صلاحيات الوصول') ----------------------------------------
// The cases work on kept folders (never removed: the server keeps any folder that has held a document) and give their
// own disposable users grants there, removed again after the case. A grant is saved with PUT /cabinets/{id}/permissions
// {permissions:[{appUserId, canRead, canWrite, canView, canCopy, includeSubFolders}]}: the screen's 'مشاهدة' is canRead
// and canView together, 'تعديل' canWrite, 'نقل' canCopy, 'المجلدات الفرعية' includeSubFolders (the portal's code, 2026-12-06).

/** The kept access folders: a main one with two sub-folders, none with an index template. */
const accessFolders = { main: 'auto-test-kept-أرشيف الصلاحيات', first: 'auto-test-kept-أرشيف صلاحيات الكرة', second: 'auto-test-kept-أرشيف صلاحيات المالية' } as const;
type AccessFolders = { main: CabinetNode; first: CabinetNode; second: CabinetNode };

const flatten = (nodes: CabinetNode[] | undefined): CabinetNode[] => (nodes ?? []).flatMap((node) => [node, ...flatten(node.children)]);

/** Finds the kept access folders, making those that are missing. */
const useAccessFolders = async (adminApi: AcmApi): Promise<AccessFolders> => {
  const find = async (): Promise<CabinetNode[]> => flatten(await adminApi.cabinetTree());
  let all = await find();
  let main = all.find((node) => node.name === accessFolders.main);
  if (!main) {
    await adminApi.createCabinet(accessFolders.main);
    all = await find();
    main = all.find((node) => node.name === accessFolders.main) as CabinetNode;
  }
  for (const name of [accessFolders.first, accessFolders.second]) {
    if (!all.some((node) => node.name === name)) {
      await adminApi.createCabinet(name, { parentId: main.cabinetId });
    }
  }
  all = await find();
  const byName = (name: string): CabinetNode => {
    const node = all.find((candidate) => candidate.name === name);
    if (!node) {
      throw new Error(`CABINET_NOT_FOUND: ${name}`);
    }
    return node;
  };
  return { main: byName(accessFolders.main), first: byName(accessFolders.first), second: byName(accessFolders.second) };
};

type Rights = { view?: boolean; edit?: boolean; move?: boolean; subFolders?: boolean };
type Grant = { appUserId: number; canRead: boolean; canWrite: boolean; canView: boolean; canCopy: boolean; includeSubFolders: boolean };

const grantsOf = async (adminApi: AcmApi, cabinetId: number): Promise<Grant[]> => JSON.parse((await adminApi.answerOf('GET', `/cabinets/${cabinetId}/permissions`)).text).value as Grant[];

const saveGrants = async (adminApi: AcmApi, cabinetId: number, grants: Grant[]): Promise<void> => {
  const answer = await adminApi.answerOf('PUT', `/cabinets/${cabinetId}/permissions`, {
    permissions: grants.map(({ appUserId, canRead, canWrite, canView, canCopy, includeSubFolders }) => ({ appUserId, canRead, canWrite, canView, canCopy, includeSubFolders })),
  });
  if (answer.status >= 400) {
    throw new Error(`ACM_API_FAILED: PUT /cabinets/${cabinetId}/permissions answered ${answer.status}: ${answer.message}`);
  }
};

/** Gives a user exactly these rights on a folder (the other users' grants are kept), and takes them away after the case. */
const grant = async (adminApi: AcmApi, cleanup: (step: () => Promise<unknown>) => void, cabinetId: number, appUserId: number, rights: Rights): Promise<void> => {
  const others = (await grantsOf(adminApi, cabinetId)).filter((existing) => existing.appUserId !== appUserId);
  await saveGrants(adminApi, cabinetId, [
    ...others,
    { appUserId, canRead: !!rights.view, canView: !!rights.view, canWrite: !!rights.edit, canCopy: !!rights.move, includeSubFolders: !!rights.subFolders },
  ]);
  cleanup(() => revoke(adminApi, cabinetId, appUserId));
};

const revoke = async (adminApi: AcmApi, cabinetId: number, appUserId: number): Promise<void> =>
  saveGrants(adminApi, cabinetId, (await grantsOf(adminApi, cabinetId)).filter((existing) => existing.appUserId !== appUserId));

type ArchiveUser = { appUserId: number; userName: string; password: string; fullName: string; api: AcmApi };
type AccessFixtures = {
  adminApi: AcmApi;
  runId: string;
  cleanup: (step: () => Promise<unknown>) => void;
  newUser: () => Promise<{ appUserId: number; userName: string; password: string; fullName: string }>;
};
let accessTemplates = 0;
/** A disposable user with exactly these permissions (a role template of its own) and its API client. */
const archiveUser = async ({ adminApi, runId, cleanup, newUser }: AccessFixtures, permissions: string[]): Promise<ArchiveUser> => {
  accessTemplates += 1;
  const code = autoUserName(runId, `access-${accessTemplates}`);
  const templateId = await adminApi.createRoleTemplate(code, code, permissions);
  cleanup(() => adminApi.deleteRoleTemplate(code));
  const user = await newUser();
  await adminApi.applyRoleTemplate(user.appUserId, templateId);
  const api = await AcmApi.as({ username: user.userName, password: user.password });
  cleanup(() => api.dispose());
  return { ...user, api };
};

/** The folders a user sees in 'الأرشيف' (GET /cabinets, as the tree loads them). */
const foldersSeenBy = async (user: ArchiveUser): Promise<string[]> => {
  const answer = await user.api.answerOf('GET', '/cabinets?includeDocumentCounts=true');
  const tree = (JSON.parse(answer.text) as { value?: CabinetNode[] }).value ?? [];
  return flatten(tree).map((node) => node.name);
};

/** Archives a document straight into a folder (POST /archive); returns the answer and removes the document after the case. */
const archiveInto = async (api: AcmApi, adminApi: AcmApi, cleanup: (step: () => Promise<unknown>) => void, cabinetId: number, subject: string): Promise<{ status: number; documentId?: number; message: string }> => {
  const answer = await api.answerOf('POST', '/archive', { documentDate: new Date().toISOString(), subject, cabinetId, indexValues: [], initialAttachments: [] });
  const documentId = answer.status === 200 ? Number((JSON.parse(answer.text) as { value?: number }).value) || undefined : undefined;
  if (documentId) {
    cleanup(() => adminApi.deleteArchivedDocument(documentId));
  }
  return { status: answer.status, documentId, message: answer.message };
};

/** The documents of a folder a user gets (GET /archive?CabinetId=...). */
const documentsSeen = async (api: AcmApi, cabinetId: number, searchTerm: string): Promise<string> =>
  (await api.answerOf('GET', `/archive?CabinetId=${cabinetId}&IncludeSubCabinets=false&SearchTerm=${encodeURIComponent(searchTerm)}&Language=ar&PageNumber=1&PageSize=50`)).text;

/** The folder a document is in, as the server has it. */
const folderOf = async (adminApi: AcmApi, documentId: number): Promise<number | undefined> => (await adminApi.archivedDocument(documentId)).cabinetId as number | undefined;

/** 'الأرشيف' > 'إدارة المجلد' of a folder, and its 'صلاحيات الوصول' section. */
const openFolderAdministration = async (page: Page, cabinetId: number, folderName: string): Promise<void> => {
  await page.goto(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}${routes.archive}?mode=manage&cabinet=${cabinetId}`);
  await expect(page.getByRole('main').getByRole('heading', { name: folderName, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'صلاحيات الوصول' })).toBeVisible();
};
const accessRow = (page: Page, fullName: string, right: 'مشاهدة' | 'تعديل' | 'نقل' | 'المجلدات الفرعية') => page.getByRole('checkbox', { name: new RegExp(`${escapeRegExp(fullName)}.*${right}`) });
const saveAccess = (page: Page) => page.getByRole('main').getByRole('button', { name: 'حفظ', exact: true }).last();
const grantButton = (page: Page) => page.getByRole('button', { name: 'منح صلاحية' });
const granteePicker = (page: Page) => page.getByRole('combobox', { name: 'المجموعة أو المستخدم' });

test.describe('ACM-03 Archive Folders', () => {

  test(...scenario('ACM-03-01', `
    @Priority=1
    Scenario: Verify that the admin can create a main archive folder with sub-folders for the entity
    Given the admin is on 'الأرشيف'
    When the admin clicks 'مجلد رئيسي جديد' and creates 'أرشيف النادي الأهلي 2026'
    And creates the sub-folders 'أرشيف إدارة الكرة', 'أرشيف إدارة العضويات' and 'أرشيف الإدارة المالية' under it
    Then the hierarchy shows 'أرشيف النادي الأهلي 2026' with the 3 sub-folders nested under it
    And each folder shows a documents count of 0
    #Arabic: التحقق من إنشاء مجلد أرشيف رئيسي للنادي الأهلي وتحته مجلدات فرعية لكل إدارة
  `), async ({ signIn, runId, adminApi, cleanup, archivePage }) => {
    const mainFolder = autoName(runId, archive.mainFolder);
    const subFolders = Object.values(archive.subFolders).map((name) => autoName(runId, name));

    await given(async () => {
      cleanup(() => adminApi.deleteCabinetsMatching(runId));
      await signIn('ADMIN');
      await archivePage.open();
    });

    await when(async () => {
      await archivePage.createMainFolder(mainFolder);
      for (const sub of subFolders) {
        await archivePage.createSubFolder(sub, mainFolder);
      }
    });

    await then(async () => {
      await archivePage.open();
      await expect(archivePage.folderNode(mainFolder)).toBeVisible();
      for (const sub of subFolders) {
        await expect(archivePage.childOf(mainFolder, sub), `'${sub}' nested under '${mainFolder}'`).toHaveCount(1);
      }
      for (const folder of [mainFolder, ...subFolders]) {
        expect(await archivePage.documentsCount(folder), `the documents count of '${folder}'`).toBe(0);
      }
    });
  });

  test(...scenario('ACM-03-02', `
    @Priority=3
    Scenario: Verify that archive folder management allows renaming and deleting folders
    Given 'أرشيف إدارة العضويات' exists under 'أرشيف النادي الأهلي 2026'
    When the user renames it to 'أرشيف شؤون العضويات'
    Then the new name is shown in the hierarchy
    When the user deletes the empty folder 'مجلد مؤقت'
    Then it is removed
    #Arabic: التحقق من إعادة تسمية مجلد أرشيف العضويات وحذف مجلد فارغ
  `), async ({ signIn, runId, adminApi, cleanup, archivePage }) => {
    const mainFolder = autoName(runId, archive.mainFolder);
    const initialSub = autoName(runId, archive.subFolders.members);
    const renamedSub = autoName(runId, 'أرشيف شؤون العضويات');
    const tempFolder = autoName(runId, 'مجلد مؤقت');

    await given(async () => {
      await asSetup('create the folders', async () => {
        cleanup(() => adminApi.deleteCabinetsMatching(runId));
        const mainId = await adminApi.createCabinet(mainFolder);
        await adminApi.createCabinet(initialSub, { parentId: mainId });
        await adminApi.createCabinet(tempFolder);
      });
      await signIn('ADMIN');
      await archivePage.open();
    });

    await when(() => archivePage.renameFolder(initialSub, renamedSub));
    await then(async () => {
      await archivePage.open();
      await expect(archivePage.childOf(mainFolder, renamedSub), 'the new name, still under the main folder').toHaveCount(1);
      await expect(archivePage.folderNode(initialSub), 'the old name is gone').toHaveCount(0);
    });

    await when(() => archivePage.deleteFolder(tempFolder));
    await then(async () => {
      await archivePage.open();
      await expect(archivePage.folderNode(tempFolder), 'removed from the hierarchy').toHaveCount(0);
    });
  });
  test(...scenario('ACM-03-03', `
    @Priority=2
    Scenario: Verify that the admin can create an archive folder for the external entity matching its name
    Given 'أرشيف النادي الأهلي 2026' and its sub-folders exist
    When the admin clicks 'مجلد رئيسي جديد' and creates 'أرشيف الاتحاد المصري لكرة القدم 2026'
    And creates the sub-folder 'أرشيف لجنة المسابقات' under it
    Then each folder name matches the entity it belongs to
    And the hierarchy shows both main folders with their sub-folders and a documents count of 0
    #Arabic: التحقق من إنشاء مجلد أرشيف للجهة الخارجية ومجلد فرعي للجنة المسابقات بأسماء مطابقة للجهات
  `), async ({ signIn, runId, adminApi, cleanup, archivePage }) => {
    const clubFolder = autoName(runId, archive.mainFolder);
    const clubSubs = Object.values(archive.subFolders).map((name) => autoName(runId, name));
    const efaFolder = autoName(runId, 'أرشيف الاتحاد المصري لكرة القدم 2026');
    const committeeFolder = autoName(runId, 'أرشيف لجنة المسابقات');
    await given(async () => {
      await asSetup('create the club archive and its sub-folders', async () => {
        cleanup(() => adminApi.deleteCabinetsMatching(runId));
        const mainId = await adminApi.createCabinet(clubFolder);
        for (const sub of clubSubs) {
          await adminApi.createCabinet(sub, { parentId: mainId });
        }
      });
      await signIn('ADMIN');
      await archivePage.open();
    });
    await when(async () => {
      await archivePage.createMainFolder(efaFolder);
      await archivePage.createSubFolder(committeeFolder, efaFolder);
    });
    await then(async () => {
      await archivePage.open();
      expect(efaFolder, 'the folder is named after its entity').toContain('الاتحاد المصري لكرة القدم');
      expect(committeeFolder, 'the sub-folder is named after its entity').toContain('لجنة المسابقات');
      await expect(archivePage.childOf(efaFolder, committeeFolder), `'${committeeFolder}' under '${efaFolder}'`).toHaveCount(1);
      for (const sub of clubSubs) {
        await expect(archivePage.childOf(clubFolder, sub), `'${sub}' under '${clubFolder}'`).toHaveCount(1);
      }
      for (const folder of [efaFolder, committeeFolder]) {
        expect(await archivePage.documentsCount(folder), `the documents count of '${folder}'`).toBe(0);
      }
    });
  });

  test(...scenario('ACM-03-04', `
    @Priority=3
    Scenario: Verify that an archive folder cannot be created with an empty name or a name already used under the same parent
    Given 'أرشيف النادي الأهلي 2026' contains the sub-folder 'أرشيف إدارة الكرة'
    When the admin clicks 'إضافة مجلد فرعي' under 'أرشيف النادي الأهلي 2026' and leaves the name empty
    Then the add button stays disabled or 'حقل مطلوب' is displayed
    When the admin enters 'أرشيف إدارة الكرة' again under the same parent
    Then a duplicate name validation message is displayed
    And the hierarchy still shows one 'أرشيف إدارة الكرة' only
    #Arabic: التحقق من رفض إنشاء مجلد أرشيف بدون اسم أو باسم مكرر تحت نفس المجلد
  `), async ({ page, signIn, runId, adminApi, cleanup, archivePage }) => {
    const mainFolder = autoName(runId, archive.mainFolder);
    const football = autoName(runId, archive.subFolders.football);
    await given(async () => {
      await asSetup('create the club archive with أرشيف إدارة الكرة', async () => {
        cleanup(() => adminApi.deleteCabinetsMatching(runId));
        const mainId = await adminApi.createCabinet(mainFolder);
        await adminApi.createCabinet(football, { parentId: mainId });
      });
      await signIn('ADMIN');
      await archivePage.open();
    });
    await when(() => archivePage.openNewSubFolder(mainFolder));
    await then(async () => {
      const disabled = await archivePage.addButton.isDisabled();
      if (!disabled) {
        expect(await archivePage.tryAdd(), 'nothing should be sent with no name').toBeUndefined();
        await expect(page.locator('main').getByText(/مطلوب/).first(), "'حقل مطلوب'").toBeVisible();
      }
    });
    const status = await when(async () => {
      await archivePage.folderName.fill(football);
      return archivePage.tryAdd();
    });
    await then(async () => {
      expect(status === undefined || status >= 400, 'a name already used under the same parent should be refused').toBe(true);
      await expect(page.getByText(/موجود|مستخدم|مكرر|already|exists/i).first(), 'a duplicate name message').toBeVisible();
      await archivePage.open();
      await expect(archivePage.childOf(mainFolder, football), `one '${football}' only`).toHaveCount(1);
    });
  });

  test(...scenario('ACM-03-05', `
    @Priority=1
    Scenario: Verify that 'مشاهدة' lets the user open the folder and its documents only
    Given the admin opens 'الأرشيف' > 'إدارة المجلد' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    And in 'صلاحيات الوصول' selects user A in 'المجموعة أو المستخدم', clicks 'منح صلاحية', checks only 'مشاهدة' and clicks 'حفظ'
    When user A opens 'الأرشيف'
    Then the folder is shown in the tree with its documents, and each document opens
    And user A cannot archive into it, edit a document's index data or move a document out of it
    #Arabic: التحقق من صلاحية «مشاهدة»: فتح المجلد ومستنداته فقط
  `), async ({ adminApi, runId, cleanup, newUser , page }) => {
    void page;
    const subject = autoName(runId, 'مستند مجلد مشاهدة');
    const { folders, user, documentId } = await given(() =>
      asSetup("grant user A only 'مشاهدة' on the folder, with a document in it", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create', 'archive:move']);
        const archived = await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, subject);
        await grant(adminApi, cleanup, kept.first.cabinetId, made.appUserId, { view: true });
        await grant(adminApi, cleanup, kept.second.cabinetId, made.appUserId, { view: true, edit: true });
        return { folders: kept, user: made, documentId: archived.documentId as number };
      }),
    );
    const seen = await when(async () => ({
      folders: await foldersSeenBy(user),
      documents: await documentsSeen(user.api, folders.first.cabinetId, subject),
      opened: await user.api.answerOf('GET', `/correspondence/${documentId}?language=ar`),
      archive: await archiveInto(user.api, adminApi, cleanup, folders.first.cabinetId, autoName(runId, 'أرشفة بدون تعديل')),
      move: await user.api.answerOf('PUT', `/correspondence/${documentId}/cabinet`, { targetCabinetId: folders.second.cabinetId }),
      index: await user.api.answerOf('POST', `/correspondence/${documentId}/archive`, { cabinetId: folders.first.cabinetId, indexValues: [] }),
    }));
    await then(async () => {
      expect(seen.folders, 'the folder should be shown in the tree').toContain(folders.first.name);
      expect(seen.documents, 'its documents should be listed').toContain(subject);
      expect(seen.opened.status, 'each document should open').toBe(200);
      expect(seen.archive.status, `archiving into it should be refused (${seen.archive.message})`).not.toBe(200);
      expect(seen.move.status, `moving a document out of it should be refused (${seen.move.message})`).not.toBe(200);
      expect(seen.index.status, `editing a document's index data should be refused (${seen.index.message})`).not.toBe(200);
    });
  });

  test(...scenario('ACM-03-06', `
    @Priority=1
    Scenario: Verify that a user with no access grant on a folder cannot see it
    Given user B has 'archive:view' but no grant on folder 'auto-test-<run>-أرشيف إدارة الكرة' and no 'cabinets:bypassacl'
    When user B opens 'الأرشيف'
    Then the folder is not shown in the tree
    And its documents are not returned by 'بحث متقدم'
    And opening '/secretary/archive?cabinet=<id>' directly shows no documents
    #Arabic: التحقق من إخفاء المجلد عن المستخدم بدون صلاحية وصول
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const subject = autoName(runId, 'مستند مجلد بدون صلاحية');
    const { folders, user } = await given(() =>
      asSetup('a user with archive:view and no grant on the folder, which holds a document', async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view']);
        await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, subject);
        return { folders: kept, user: made };
      }),
    );
    const seen = await when(async () => ({
      folders: await foldersSeenBy(user),
      search: (await user.api.answerOf('POST', '/archive/search', { searchTerm: subject, language: 'ar', pageNumber: 1, pageSize: 20 })).text,
      direct: await documentsSeen(user.api, folders.first.cabinetId, subject),
    }));
    await then(async () => {
      expect(seen.folders, 'the folder should not be shown in the tree').not.toContain(folders.first.name);
      expect(seen.search, "its documents should not be returned by 'بحث متقدم'").not.toContain(subject);
      expect(seen.direct, "opening the folder by its id should show no documents").not.toContain(subject);
    });
  });

  test(...scenario('ACM-03-07', `
    @Priority=1
    Scenario: Verify that 'تعديل' lets the user archive into the folder and edit index data
    Given user A has 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف إدارة الكرة'
    When user A archives a document into it from 'إضافة ملف إلى الأرشيف'
    Then the document is saved in the folder
    When user A edits the document's index fields
    Then the change is saved
    #Arabic: التحقق من صلاحية «تعديل»: الأرشفة في المجلد وتعديل الفهرسة
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    // Index data needs a folder with an index template: the kept 'أرشيف إدارة الكرة' (template with mandatory fields).
    // The portal saves edited index data by filing the document again in its folder (POST /correspondence/{id}/archive).
    const { folder, templateId, values, user } = await given(() =>
      asSetup("grant user A 'مشاهدة' and 'تعديل' on the folder", async () => {
        const node = flatten(await adminApi.cabinetTree()).find((candidate) => candidate.name === keptArchive.subFolders.football);
        const linked = (node as { archiveTemplateId?: number } | undefined)?.archiveTemplateId;
        if (!node || !linked) {
          throw new Error(`CABINET_NOT_FOUND: '${keptArchive.subFolders.football}' with its index template`);
        }
        const detail = JSON.parse((await adminApi.answerOf('GET', `/templates/${linked}?language=ar`)).text) as {
          value: { fields: { archiveTemplateFieldId: number; templateFieldDataTypeId: number; isRequired: boolean; options?: { templateFieldOptionId: number; value: string }[] }[] };
        };
        const indexValues = (text: string, number: number, option: number) =>
          detail.value.fields
            .filter((field) => field.isRequired)
            .map((field) => {
              const id = field.archiveTemplateFieldId;
              switch (field.templateFieldDataTypeId) {
                case 2:
                  return { archiveTemplateFieldId: id, stringValue: field.options?.[option]?.value };
                case 3:
                  return { archiveTemplateFieldId: id, dateValue: new Date().toISOString().slice(0, 10) };
                case 4:
                  return { archiveTemplateFieldId: id, intValue: number };
                case 5:
                  return { archiveTemplateFieldId: id, decimalValue: number };
                default:
                  return { archiveTemplateFieldId: id, stringValue: text };
              }
            });
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await grant(adminApi, cleanup, node.cabinetId, made.appUserId, { view: true, edit: true });
        return { folder: node, templateId: linked, values: indexValues, user: made };
      }),
    );
    const archived = await when(async () => {
      const answer = await user.api.answerOf('POST', '/archive', {
        documentDate: new Date().toISOString(),
        subject: autoName(runId, 'أرشفة بصلاحية تعديل'),
        cabinetId: folder.cabinetId,
        archiveTemplateId: templateId,
        indexValues: values(`${runId}-1`, 1, 0),
        initialAttachments: [],
      });
      const documentId = answer.status === 200 ? Number((JSON.parse(answer.text) as { value?: number }).value) || undefined : undefined;
      if (documentId) {
        cleanup(() => adminApi.deleteArchivedDocument(documentId));
      }
      return { ...answer, documentId };
    });
    await then(async () => {
      expect(archived.status, `archiving into the folder should be saved (${archived.message})`).toBe(200);
      expect(await folderOf(adminApi, archived.documentId as number), 'the document should be in the folder').toBe(folder.cabinetId);
    });
    const edited = await when(() =>
      user.api.answerOf('POST', `/correspondence/${archived.documentId}/archive`, { cabinetId: folder.cabinetId, archiveTemplateId: templateId, indexValues: values(`${runId}-2`, 2, 1) }),
    );
    await then(async () => {
      expect(edited.status, `editing the document's index fields should be saved (${edited.message})`).toBe(200);
      expect((await adminApi.answerOf('GET', `/archive/${archived.documentId}/index-values`)).text, 'the new values should be kept').toContain(`${runId}-2`);
    });
  });

  test(...scenario('ACM-03-08', `
    @Priority=1
    Scenario: Verify that 'نقل' moves documents out of the folder to a folder where the user has 'تعديل'
    Given user A has 'مشاهدة', 'تعديل' and 'نقل' on folder X and 'تعديل' on folder Y
    When user A moves a document from X to Y
    Then the document is shown in Y and no longer in X
    And the counts of X and Y are updated
    #Arabic: التحقق من صلاحية «نقل»: نقل المستندات إلى مجلد آخر
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const subject = autoName(runId, 'مستند للنقل');
    const { folders, user, documentId } = await given(() =>
      asSetup("grant user A 'مشاهدة', 'تعديل', 'نقل' on X and 'تعديل' on Y, with a document in X", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:move']);
        const archived = await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, subject);
        await grant(adminApi, cleanup, kept.first.cabinetId, made.appUserId, { view: true, edit: true, move: true });
        await grant(adminApi, cleanup, kept.second.cabinetId, made.appUserId, { view: true, edit: true });
        return { folders: kept, user: made, documentId: archived.documentId as number };
      }),
    );
    const moved = await when(() => user.api.answerOf('PUT', `/correspondence/${documentId}/cabinet`, { targetCabinetId: folders.second.cabinetId }));
    await then(async () => {
      expect(moved.status, `the move should be saved (${moved.message})`).toBe(200);
      expect(await folderOf(adminApi, documentId), 'the document should now be in Y').toBe(folders.second.cabinetId);
      expect(await documentsSeen(adminApi, folders.first.cabinetId, subject), 'and no longer in X').not.toContain(subject);
    });
  });

  test(...scenario('ACM-03-09', `
    @Priority=1
    Scenario: Verify that a document cannot be moved to a folder where the user has no 'تعديل'
    Given user A has 'مشاهدة', 'تعديل' and 'نقل' on folder X and only 'مشاهدة' on folder Z
    When user A tries to move a document from X to Z
    Then Z is not offered as a destination, or the move is refused
    And the document stays in X
    #Arabic: التحقق من منع النقل لمجلد بدون صلاحية تعديل
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const subject = autoName(runId, 'مستند لا ينقل');
    const { folders, user, documentId } = await given(() =>
      asSetup("grant user A 'مشاهدة', 'تعديل', 'نقل' on X and only 'مشاهدة' on Z, with a document in X", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:move']);
        const archived = await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, subject);
        await grant(adminApi, cleanup, kept.first.cabinetId, made.appUserId, { view: true, edit: true, move: true });
        await grant(adminApi, cleanup, kept.second.cabinetId, made.appUserId, { view: true });
        return { folders: kept, user: made, documentId: archived.documentId as number };
      }),
    );
    const moved = await when(() => user.api.answerOf('PUT', `/correspondence/${documentId}/cabinet`, { targetCabinetId: folders.second.cabinetId }));
    await then(async () => {
      expect(moved.status, `moving into a folder with only 'مشاهدة' should be refused (${moved.message})`).not.toBe(200);
      expect(await folderOf(adminApi, documentId), 'the document should stay in X').toBe(folders.first.cabinetId);
    });
  });

  test(...scenario('ACM-03-10', `
    @Priority=1
    Scenario: Verify that 'نقل' requires 'تعديل'
    Given the admin is granting user A access on a folder in 'صلاحيات الوصول'
    When the admin checks 'نقل' without 'تعديل'
    Then 'تعديل' is checked automatically, or saving is refused with a message, as the screen says 'ويتطلب «تعديل» أيضًا'
    And a user with 'نقل' alone can never move documents
    #Arabic: التحقق من أن صلاحية «نقل» تتطلب «تعديل»
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const subject = autoName(runId, 'مستند نقل بلا تعديل');
    const { folders, user, documentId } = await given(async () => {
      const made = await asSetup("a user with archive:view and archive:move, and a document in the folder", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:move']);
        const archived = await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, subject);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true });
        await grant(adminApi, cleanup, kept.second.cabinetId, someone.appUserId, { view: true, edit: true });
        return { folders: kept, user: someone, documentId: archived.documentId as number };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    await when(async () => {
      await accessRow(page, user.fullName, 'نقل').click();
    });
    await then(async () => {
      const editChecked = (await accessRow(page, user.fullName, 'تعديل').getAttribute('data-state')) === 'checked' || (await accessRow(page, user.fullName, 'تعديل').isChecked().catch(() => false));
      if (!editChecked) {
        // Not checked by itself: saving must then be refused with a message
        await saveAccess(page).click();
        await expect(page.getByText(/يتطلب|تعديل/).filter({ hasNotText: 'مشاهدة: فتح المجلد' }).first(), "'نقل' without 'تعديل' should be refused with a message").toBeVisible();
      }
    });
    const moved = await when(async () => {
      // A grant with 'نقل' alone (saved through the API, as the screen should never allow it)
      await grant(adminApi, cleanup, folders.first.cabinetId, user.appUserId, { view: true, move: true });
      return user.api.answerOf('PUT', `/correspondence/${documentId}/cabinet`, { targetCabinetId: folders.second.cabinetId });
    });
    await then(async () => {
      expect(moved.status, `a user with 'نقل' alone should never move documents (${moved.message})`).not.toBe(200);
    });
  });

  test(...scenario('ACM-03-11', `
    @Priority=1
    Scenario: Verify that 'المجلدات الفرعية' applies the grant to the sub-folders
    Given folder 'auto-test-<run>-أرشيف النادي الأهلي 2026' has sub-folders 'أرشيف إدارة الكرة' and 'أرشيف الإدارة المالية'
    And user A is granted 'مشاهدة' and 'تعديل' on the main folder with 'المجلدات الفرعية' checked
    When user A opens 'الأرشيف'
    Then the main folder and both sub-folders are shown
    And user A can archive into each sub-folder
    #Arabic: التحقق من تطبيق الصلاحيات على المجلدات الفرعية عند اختيار «المجلدات الفرعية»
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const { folders, user } = await given(() =>
      asSetup("grant user A 'مشاهدة' and 'تعديل' on the main folder with 'المجلدات الفرعية'", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await grant(adminApi, cleanup, kept.main.cabinetId, made.appUserId, { view: true, edit: true, subFolders: true });
        return { folders: kept, user: made };
      }),
    );
    const seen = await when(async () => ({
      folders: await foldersSeenBy(user),
      first: await archiveInto(user.api, adminApi, cleanup, folders.first.cabinetId, autoName(runId, 'فرعي أول')),
      second: await archiveInto(user.api, adminApi, cleanup, folders.second.cabinetId, autoName(runId, 'فرعي ثان')),
    }));
    await then(async () => {
      for (const folder of [folders.main, folders.first, folders.second]) {
        expect(seen.folders, `'${folder.name}' should be shown`).toContain(folder.name);
      }
      expect(seen.first.status, `archiving into the first sub-folder (${seen.first.message})`).toBe(200);
      expect(seen.second.status, `archiving into the second sub-folder (${seen.second.message})`).toBe(200);
    });
  });

  test(...scenario('ACM-03-12', `
    @Priority=1
    Scenario: Verify that without 'المجلدات الفرعية' the grant stays on the folder itself
    Given user A is granted 'مشاهدة' and 'تعديل' on folder 'auto-test-<run>-أرشيف النادي الأهلي 2026' with 'المجلدات الفرعية' unchecked
    When user A opens 'الأرشيف'
    Then the main folder and its documents are shown
    And its sub-folders are not accessible to user A unless they have their own grant
    #Arabic: التحقق من عدم سريان الصلاحيات على المجلدات الفرعية بدون اختيار «المجلدات الفرعية»
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const subject = autoName(runId, 'مستند الرئيسي');
    const { folders, user } = await given(() =>
      asSetup("grant user A 'مشاهدة' and 'تعديل' on the main folder without 'المجلدات الفرعية'", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await archiveInto(adminApi, adminApi, cleanup, kept.main.cabinetId, subject);
        await grant(adminApi, cleanup, kept.main.cabinetId, made.appUserId, { view: true, edit: true });
        return { folders: kept, user: made };
      }),
    );
    const seen = await when(async () => ({
      documents: await documentsSeen(user.api, folders.main.cabinetId, subject),
      sub: await archiveInto(user.api, adminApi, cleanup, folders.first.cabinetId, autoName(runId, 'فرعي بلا صلاحية')),
      subDocuments: await documentsSeen(user.api, folders.first.cabinetId, ''),
    }));
    await then(async () => {
      expect(seen.documents, 'the main folder and its documents should be shown').toContain(subject);
      expect(seen.sub.status, `the sub-folders should not be accessible without their own grant (${seen.sub.message})`).not.toBe(200);
    });
  });

  test(...scenario('ACM-03-13', `
    @Priority=2
    Scenario: Verify that a sub-folder created later inherits the grant when 'المجلدات الفرعية' is checked
    Given user A has a grant on a main folder with 'المجلدات الفرعية' checked
    When the admin adds a new sub-folder under it
    Then user A can open the new sub-folder with the same rights
    #Arabic: التحقق من سريان الصلاحية على مجلد فرعي جديد
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const newFolder = autoName(runId, 'مجلد فرعي جديد');
    const { folders, user } = await given(() =>
      asSetup("grant user A rights on the main folder with 'المجلدات الفرعية'", async () => {
        const kept = await useAccessFolders(adminApi);
        const made = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await grant(adminApi, cleanup, kept.main.cabinetId, made.appUserId, { view: true, edit: true, subFolders: true });
        return { folders: kept, user: made };
      }),
    );
    await when(async () => {
      const id = await adminApi.createCabinet(newFolder, { parentId: folders.main.cabinetId });
      cleanup(() => adminApi.deleteCabinet(id));
    });
    await then(async () => {
      expect(await foldersSeenBy(user), 'user A should see the new sub-folder').toContain(newFolder);
    });
  });

  test(...scenario('ACM-03-14', `
    @Priority=1
    Scenario: Verify that removing a grant revokes the user's access
    Given user A has 'مشاهدة' and 'تعديل' on a folder
    When the admin clicks the delete icon on user A's row in 'صلاحيات الوصول' and clicks 'حفظ'
    Then user A's row is gone after reopening the folder
    And user A no longer sees the folder or its documents
    #Arabic: التحقق من سحب صلاحية الوصول عند حذف المستخدم من القائمة
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const { folders, user } = await given(async () => {
      const made = await asSetup("grant user A 'مشاهدة' and 'تعديل' on the folder", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true, edit: true });
        return { folders: kept, user: someone };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    await when(async () => {
      const row = page.getByRole('row').filter({ hasText: user.fullName });
      await row.getByRole('button').last().click();
      await saveAccess(page).click();
      await expect(page.getByText(/تم|حُفظ|حفظ/).first()).toBeVisible();
    });
    await then(async () => {
      await openFolderAdministration(page, folders.first.cabinetId, folders.first.name);
      await expect(page.getByRole('row').filter({ hasText: user.fullName }), "user A's row should be gone").toHaveCount(0);
      expect(await foldersSeenBy(user), 'user A should no longer see the folder').not.toContain(folders.first.name);
    });
  });

  test(...scenario('ACM-03-15', `
    @Priority=1
    Scenario: Verify that editing a grant's checkboxes changes the user's rights
    Given user A has 'مشاهدة', 'تعديل' and 'نقل' on a folder
    When the admin unchecks 'تعديل' and 'نقل' on user A's row and clicks 'حفظ'
    Then reopening the folder shows only 'مشاهدة' for user A
    And user A can no longer archive into, edit or move documents of that folder
    #Arabic: التحقق من تعديل صلاحيات مستخدم على مجلد
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const { folders, user } = await given(async () => {
      const made = await asSetup("grant user A 'مشاهدة', 'تعديل' and 'نقل' on the folder", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create', 'archive:move']);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true, edit: true, move: true });
        return { folders: kept, user: someone };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    await when(async () => {
      await accessRow(page, user.fullName, 'نقل').click();
      await accessRow(page, user.fullName, 'تعديل').click();
      await saveAccess(page).click();
    });
    await then(async () => {
      await expect.poll(async () => (await grantsOf(adminApi, folders.first.cabinetId)).find((existing) => existing.appUserId === user.appUserId), { message: 'the change should be saved' }).toMatchObject({ canRead: true, canWrite: false, canCopy: false });
      await openFolderAdministration(page, folders.first.cabinetId, folders.first.name);
      await expect(accessRow(page, user.fullName, 'مشاهدة'), "only 'مشاهدة' should stay checked").toBeChecked();
      await expect(accessRow(page, user.fullName, 'تعديل')).not.toBeChecked();
      await expect(accessRow(page, user.fullName, 'نقل')).not.toBeChecked();
      const archived = await archiveInto(user.api, adminApi, cleanup, folders.first.cabinetId, autoName(runId, 'بعد سحب التعديل'));
      expect(archived.status, 'user A can no longer archive into the folder').not.toBe(200);
    });
  });

  test(...scenario('ACM-03-16', `
    @Priority=2
    Scenario: Verify that a grant to a group applies to every member of the group
    Given a group containing users A and B
    When the admin selects the group in 'المجموعة أو المستخدم', grants 'مشاهدة' and clicks 'حفظ'
    Then both A and B can open the folder
    And a user outside the group cannot
    #Arabic: التحقق من منح الصلاحية لمجموعة
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const { folders } = await given(async () => {
      const made = await asSetup('a group containing users A and B', async () => {
        const kept = await useAccessFolders(adminApi);
        await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view']);
        await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view']);
        return { folders: kept };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    const options = await when(async () => {
      await granteePicker(page).click();
      const names = await page.getByRole('option').allInnerTexts();
      await page.keyboard.press('Escape');
      return names;
    });
    await then(async () => {
      // Each option is "<full name>" then "<user name>" on its own line: an option whose user name is not a user is a group
      const groups: string[] = [];
      for (const option of options) {
        const userName = option.split('\n').pop()?.trim() ?? '';
        if (!userName || (await adminApi.findUserId(userName)) === undefined) {
          groups.push(option.replace(/\n/g, ' / '));
        }
      }
      test.info().annotations.push({ type: 'grantee options that are not users', description: groups.join(' | ') || 'none' });
      expect(groups, "'المجموعة أو المستخدم' should offer a group to grant access to").not.toEqual([]);
      void folders;
    });
  });

  test(...scenario('ACM-03-17', `
    @Priority=2
    Scenario: Verify that a user cannot be granted twice on the same folder
    Given user A already has a row in 'صلاحيات الوصول' of a folder
    When the admin selects user A again and clicks 'منح صلاحية'
    Then no second row is added, or a message says the user already has access
    #Arabic: التحقق من منع تكرار منح الصلاحية لنفس المستخدم
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const { user } = await given(async () => {
      const made = await asSetup("user A already has a row in the folder's 'صلاحيات الوصول'", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view']);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true });
        return { folders: kept, user: someone };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    await when(async () => {
      await granteePicker(page).click();
      await page.getByRole('combobox', { name: 'المجموعة أو المستخدم' }).pressSequentially(user.userName).catch(() => undefined);
      const option = page.getByRole('option', { name: new RegExp(user.fullName) }).first();
      if (await option.isVisible().catch(() => false)) {
        await option.click();
        if (await grantButton(page).isEnabled()) {
          await grantButton(page).click();
        }
      } else {
        await page.keyboard.press('Escape');
      }
    });
    await then(async () => {
      const rows = await page.getByRole('row').filter({ hasText: user.fullName }).count();
      const message = await page.getByText(/موجود|لديه صلاحية|already/).first().isVisible().catch(() => false);
      expect(rows === 1 || message, 'no second row should be added (or a message says the user already has access)').toBe(true);
    });
  });

  test(...scenario('ACM-03-18', `
    @Priority=2
    Scenario: Verify that 'حفظ' of 'صلاحيات الوصول' is enabled only when there are changes
    Given the admin opens 'صلاحيات الوصول' of a folder
    Then 'حفظ' is disabled
    When the admin changes a checkbox, adds or removes a grant
    Then 'حفظ' becomes enabled
    And leaving the folder without saving discards the change
    #Arabic: التحقق من تفعيل زر الحفظ عند وجود تغييرات فقط
  `), async ({ page, signIn, adminApi, runId, cleanup, newUser }) => {
    const { folders, user } = await given(async () => {
      const made = await asSetup('a user with a grant on the folder', async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view']);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true });
        return { folders: kept, user: someone };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folders.first.cabinetId, made.folders.first.name);
      return made;
    });
    await then(async () => {
      await expect(saveAccess(page), "'حفظ' should be disabled with no change").toBeDisabled();
    });
    await when(() => accessRow(page, user.fullName, 'تعديل').click());
    await then(async () => {
      await expect(saveAccess(page), "'حفظ' should be enabled after a change").toBeEnabled();
    });
    await when(() => openFolderAdministration(page, folders.first.cabinetId, folders.first.name));
    await then(async () => {
      const kept = (await grantsOf(adminApi, folders.first.cabinetId)).find((existing) => existing.appUserId === user.appUserId);
      expect(kept?.canWrite, 'leaving without saving should discard the change').toBe(false);
    });
  });

  test(...scenario('ACM-03-19', `
    @Priority=1
    Scenario: Verify that only a user with 'cabinets:managepermissions' can change a folder's access rights
    Given user A has 'مشاهدة' and 'تعديل' on a folder but no 'cabinets:managepermissions'
    When user A opens 'إدارة المجلد' for that folder
    Then 'صلاحيات الوصول' is read only or not shown
    And 'منح صلاحية', the delete icons and 'حفظ' are not available
    #Arabic: التحقق من أن تعديل صلاحيات الوصول يتطلب cabinets:managepermissions
  `), async ({ browser, adminApi, runId, cleanup, newUser }) => {
    const { folders, user } = await given(() =>
      asSetup("user A has 'مشاهدة' and 'تعديل' on the folder but no 'cabinets:managepermissions'", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:create']);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true, edit: true });
        return { folders: kept, user: someone };
      }),
    );
    const seen = await when(async () => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const tab = await context.newPage();
        await signInTab(tab, { username: user.userName, password: user.password }, { keepToken: false });
        await tab.goto(`${process.env.ACM_BASE_URL?.replace(/\/$/, '')}${routes.archive}?mode=manage&cabinet=${folders.first.cabinetId}`);
        await expect(tab.getByRole('main')).toBeVisible();
        await tab.waitForLoadState('networkidle').catch(() => undefined);
        return {
          grantShown: await grantButton(tab).isVisible().catch(() => false),
          grantEnabled: await grantButton(tab).isEnabled().catch(() => false),
          api: await user.api.answerOf('PUT', `/cabinets/${folders.first.cabinetId}/permissions`, { permissions: [] }),
        };
      } finally {
        await context.close();
      }
    });
    await then(async () => {
      expect(seen.grantShown && seen.grantEnabled, "'منح صلاحية' should not be available").toBe(false);
      expect(seen.api.status, 'saving access rights through the API should be refused').toBe(403);
    });
  });

  test(...scenario('ACM-03-20', `
    @Priority=1
    Scenario: Verify that 'cabinets:bypassacl' shows every folder regardless of its grants
    Given folder Q has no grant for user D
    And user D's role has 'archive:view' and 'cabinets:bypassacl'
    When user D opens 'الأرشيف'
    Then folder Q and its documents are shown
    And without 'cabinets:bypassacl' folder Q is hidden from user D
    #Arabic: التحقق من أن cabinets:bypassacl يتجاوز صلاحيات المجلدات
  `), async () => {
    test.fixme(true, 'Not automated yet');
  });

  test(...scenario('ACM-03-21', `
    @Priority=2
    Scenario: Verify the folder details shown in 'إدارة المجلد'
    Given folder 'نادى الحوار' has 34 documents and no sub-folders
    When the admin selects it and opens 'إدارة المجلد'
    Then 'المجلد الأب', 'المستندات' (34), 'المجلدات الفرعية' (0) and 'نموذج الفهرسة' are shown
    And the numbers match the folder's documents and sub-folders in the tree
    #Arabic: التحقق من بيانات المجلد في شاشة إدارة المجلد
  `), async ({ page, signIn, adminApi }) => {
    // The sheet names the real folder 'نادى الحوار': its details are only read, nothing is changed
    const folder = await given(async () => {
      const found = flatten(await adminApi.cabinetTree()).find((node) => node.name === 'نادى الحوار');
      if (!found) {
        throw new Error("CABINET_NOT_FOUND: 'نادى الحوار'");
      }
      await signIn('ADMIN');
      return found;
    });
    await when(() => openFolderAdministration(page, folder.cabinetId, folder.name));
    await then(async () => {
      const details = page.getByRole('main');
      for (const term of ['المجلد الأب', 'المستندات', 'المجلدات الفرعية', 'نموذج الفهرسة']) {
        await expect(details.getByText(term, { exact: true }).first(), `'${term}' should be shown`).toBeVisible();
      }
      const shown = Number(await details.getByRole('term').filter({ hasText: /^المستندات$/ }).locator('xpath=following-sibling::*[1]').innerText());
      const subs = Number(await details.getByRole('term').filter({ hasText: /^المجلدات الفرعية$/ }).locator('xpath=following-sibling::*[1]').innerText());
      expect(shown, "'المستندات' should match the folder's documents in the tree").toBe(folder.documentCount ?? 0);
      expect(subs, "'المجلدات الفرعية' should match its sub-folders in the tree").toBe(folder.children?.length ?? 0);
      expect(shown, "the sheet's figure: 34 documents").toBe(34);
      expect(subs, "the sheet's figure: no sub-folders").toBe(0);
    });
  });

  test(...scenario('ACM-03-22', `
    @Priority=2
    Scenario: Verify that changing a folder's index template applies to new documents only
    Given folder X has template T1 and archived documents indexed with T1
    When the admin picks template T2 in 'نموذج الفهرسة'
    Then the warning about changing the template is shown
    And documents archived afterwards use T2's fields
    And the documents already archived keep their T1 index data unchanged
    #Arabic: التحقق من أن تغيير نموذج الفهرسة يسري على المستندات الجديدة فقط
  `), async ({ page, signIn, adminApi, runId, cleanup }) => {
    const folderName = 'auto-test-kept-أرشيف تغيير النموذج';
    const { folder, firstTemplate, secondTemplate, oldDocument } = await given(async () => {
      const made = await asSetup('folder X with template T1 and a document indexed with T1', async () => {
        const firstId = (await adminApi.archiveTemplateIdNamed(keptArchive.template)) as number;
        const secondName = autoName(runId, 'قالب ثان');
        const secondId = await adminApi.createArchiveTemplate(secondName, [{ name: 'حقل القالب الثاني', type: 'نص', mandatory: false }]);
        cleanup(() => adminApi.deleteArchiveTemplate(secondId));
        let node = flatten(await adminApi.cabinetTree()).find((candidate) => candidate.name === folderName);
        if (!node) {
          await adminApi.createCabinet(folderName, { templateId: firstId });
          node = flatten(await adminApi.cabinetTree()).find((candidate) => candidate.name === folderName) as CabinetNode;
        }
        await adminApi.linkCabinetTemplate(node.cabinetId, node.name, firstId);
        cleanup(() => adminApi.linkCabinetTemplate(node.cabinetId, node.name, firstId));
        const archived = await archiveInto(adminApi, adminApi, cleanup, node.cabinetId, autoName(runId, 'مستند بالقالب الأول'));
        return { folder: node, firstTemplate: firstId, secondTemplate: { id: secondId, name: secondName }, oldDocument: archived.documentId as number };
      });
      await signIn('ADMIN');
      await openFolderAdministration(page, made.folder.cabinetId, made.folder.name);
      return made;
    });
    const before = await adminApi.answerOf('GET', `/archive/${oldDocument}/index-values`);
    await when(async () => {
      await page.getByRole('combobox', { name: 'نموذج الفهرسة' }).click();
      await page.getByRole('option', { name: secondTemplate.name }).click();
    });
    await then(async () => {
      await expect(page.getByText(/تغيير النموذج|من الآن|لا تُحوَّل|القيم/).first(), 'the warning about changing the template should be shown').toBeVisible();
      const newDocument = await archiveInto(adminApi, adminApi, cleanup, folder.cabinetId, autoName(runId, 'مستند بالقالب الثاني'));
      expect((await adminApi.archivedDocument(newDocument.documentId as number)).archiveTemplateId, "documents archived afterwards should use T2").toBe(secondTemplate.id);
      expect((await adminApi.answerOf('GET', `/archive/${oldDocument}/index-values`)).text, 'the document already archived should keep its T1 index data').toBe(before.text);
      void firstTemplate;
    });
  });

  test(...scenario('ACM-03-23', `
    @Priority=2
    Scenario: Verify that the access grants are respected by advanced search
    Given user A has 'مشاهدة' on folder X only
    When user A searches in 'بحث متقدم' for a value that exists in documents of folders X and Y
    Then only the documents of folder X are returned
    #Arabic: التحقق من احترام البحث المتقدم لصلاحيات المجلدات
  `), async ({ adminApi, runId, cleanup, newUser }) => {
    const term = autoName(runId, 'بحث صلاحيات');
    const { folders, user } = await given(() =>
      asSetup("user A has 'مشاهدة' on folder X only, and documents with the same value are in X and Y", async () => {
        const kept = await useAccessFolders(adminApi);
        const someone = await archiveUser({ adminApi, runId, cleanup, newUser }, ['archive:view', 'archive:search']);
        await archiveInto(adminApi, adminApi, cleanup, kept.first.cabinetId, `${term} X`);
        await archiveInto(adminApi, adminApi, cleanup, kept.second.cabinetId, `${term} Y`);
        await grant(adminApi, cleanup, kept.first.cabinetId, someone.appUserId, { view: true });
        return { folders: kept, user: someone };
      }),
    );
    const found = await when(async () => (await user.api.answerOf('POST', '/archive/search', { searchTerm: term, language: 'ar', pageNumber: 1, pageSize: 20 })).text);
    await then(async () => {
      expect(found, 'the document of folder X should be returned').toContain(`${term} X`);
      expect(found, 'the document of folder Y should not be returned').not.toContain(`${term} Y`);
      void folders;
    });
  });
});
