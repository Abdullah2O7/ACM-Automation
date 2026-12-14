import { expect, test } from '@playwright/test';
import { autoEmail, autoName, autoPassword, autoUserName, isOfRun, searchTextOf } from '../../src/domain/acm-names';

test.describe('Names of the ACM test data (Hawar Sports Club, with the case number)', () => {
  test('a name is the Arabic name followed by the case number', () => {
    expect(autoName('17', 'نادي الحوار الرياضي')).toBe('نادي الحوار الرياضي /17');
  });

  test('user names and e-mails are Latin and carry the number', () => {
    expect(autoUserName('17', 'karim-hassan')).toBe('hawar-karim-hassan-17');
    expect(autoUserName('3', 'User 1')).toBe('hawar-user-1-3');
    expect(autoEmail('17', 'efa')).toBe('hawar-efa-17@example.com');
  });

  test('the password meets the portal policy (upper, lower, digit, symbol, 6+)', () => {
    const password = autoPassword('17');
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/\d/);
    expect(password).toMatch(/[^A-Za-z0-9]/);
    expect(password.length).toBeGreaterThanOrEqual(6);
  });

  test("a clean-up matches only the case's own number", () => {
    expect(isOfRun(autoName('1', 'إدارة الكرة'), '1')).toBe(true);
    expect(isOfRun(`رد: ${autoName('1', 'خطاب')}`, '1')).toBe(true);
    expect(isOfRun(autoName('12', 'إدارة الكرة'), '1')).toBe(false);
    expect(isOfRun('2026/1/I', '1')).toBe(false);
    expect(isOfRun('إدارة الكرة', '1')).toBe(false);
    expect(isOfRun('أرشيف بدون نموذج (دائم)', '1')).toBe(false);
    expect(isOfRun(undefined, '1')).toBe(false);
  });

  test('an older run id is still matched as text (for sweeping what older runs left)', () => {
    expect(isOfRun('auto-test-mhk3x9ab-النادي الأهلي', 'auto-test-')).toBe(true);
    expect(searchTextOf('auto-test-')).toBe('auto-test-');
    expect(searchTextOf('17')).toBe('/17');
  });
});
