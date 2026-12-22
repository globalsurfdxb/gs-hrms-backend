import { checkNewAccount, type NewAccount, type NewAccountFacts } from './new-account.rules.js';

const account: NewAccount = {
  fullName: 'Sam Example',
  email: 'sam@example.com',
  roleId: 'r1',
  locationId: 'Dubai',
  companyId: 'c1',
  departmentId: 'd1',
  designationId: 'g1',
  reportingManagerId: 'm1',
};
const facts: NewAccountFacts = {
  roleExists: true,
  demoDomain: 'hrms.local',
  location: { id: 'Dubai' },
  company: { id: 'c1', status: 'ACTIVE', locationId: null },
  department: { id: 'd1', companyId: 'c1', locationIds: ['Dubai'] },
  designation: { id: 'g1', departmentId: 'd1' },
  manager: { id: 'm1', status: 'ACTIVE', chain: [] },
};
const fields = (a: NewAccount, f: NewAccountFacts = facts) => checkNewAccount(a, f).map((p) => p.field);

describe('BR-EMP-012 new account', () => {
  it('accepts a complete account, and one with only the required placement', () => {
    expect(fields(account)).toEqual([]);
    expect(
      fields(
        { ...account, departmentId: null, designationId: null, reportingManagerId: null },
        { ...facts, department: null, designation: null, manager: null },
      ),
    ).toEqual([]);
  });

  it('needs a name, a real work email and an existing role', () => {
    expect(fields({ ...account, fullName: '   ' })).toEqual(['fullName']);
    expect(fields({ ...account, email: 'gs-999@hrms.local' })).toEqual(['email']);
    expect(fields(account, { ...facts, roleExists: false })).toEqual(['roleId']);
  });

  it('applies the placement rules as for a new record (BR-EMP-002, BR-EMP-003)', () => {
    expect(fields(account, { ...facts, location: null })).toContain('locationId');
    expect(fields(account, { ...facts, company: { id: 'c1', status: 'INACTIVE', locationId: null } })).toEqual([
      'companyId',
    ]);
    expect(fields(account, { ...facts, company: { id: 'c1', status: 'ACTIVE', locationId: 'Kochi' } })).toEqual([
      'companyId',
    ]);
    expect(fields(account, { ...facts, department: { id: 'd1', companyId: 'c2', locationIds: ['Dubai'] } })).toEqual([
      'departmentId',
    ]);
    expect(fields(account, { ...facts, manager: { id: 'm1', status: 'INACTIVE', chain: [] } })).toEqual([
      'reportingManagerId',
    ]);
    expect(fields({ ...account, departmentId: null }, { ...facts, department: null })).toEqual(['designationId']);
  });
});
