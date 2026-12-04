/* The ONLY file other modules may import from employees (enforced by `npm run lint:arch`).
   Export the module, read services and response types — never repositories or domain internals. */
export { EmployeesModule } from './employees.module.js';
export { EmployeesService } from './application/employees.service.js';
export type { EmployeeResponse } from './api/dto/employee.response.js';
export { EmployeesOnboardingWriter } from './application/onboarding-writer.service.js';
export type { EmployeeProblem, NewEmployee } from './application/onboarding-writer.service.js';
export type { NewEmployeeProfile, MoneyLineInput } from './domain/new-employee.rules.js';
