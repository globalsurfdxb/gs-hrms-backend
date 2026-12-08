# Module specifications

Each file is the spec for one module: what the frontend does today, the target entities, state machines,
business rules (BR ids), access rules and endpoints. Write or update it **before** coding (skill: `frontend-to-api`)
and keep it in sync after (skill: `module-docs`). Template: [_TEMPLATE.md](_TEMPLATE.md).

| Spec                                                   | Phase | Status                                                                                             |
| ------------------------------------------------------ | ----- | -------------------------------------------------------------------------------------------------- |
| [org.md](org.md)                                       | 0     | Companies done; locations, departments, designations to do                                         |
| [platform.md](platform.md)                             | 0     | Auth, sessions, audit done; IAM API, workflow, notifications, jobs, files, mail, PDF to do         |
| [employees.md](employees.md)                           | 1     | In progress — data scopes, directory, profile, employment, identity & bank, salary done            |
| [onboarding-offboarding.md](onboarding-offboarding.md) | 1     | In progress — onboarding cases, submit and approval (O1), documents (O3) done; offboarding planned |
| [requests.md](requests.md)                             | 1     | Planned                                                                                            |
| [compliance.md](compliance.md)                         | 1     | Planned                                                                                            |
| [hiring.md](hiring.md)                                 | 2     | In progress — requisitions, jobs, candidates, interviews done (steps 0–4); next: offers            |
| [leave-attendance.md](leave-attendance.md)             | 3     | Planned                                                                                            |
| [expense.md](expense.md)                               | 4     | Planned                                                                                            |
| [performance-learning.md](performance-learning.md)     | 4     | Planned                                                                                            |
| [reports-dashboard.md](reports-dashboard.md)           | 4     | Planned                                                                                            |

Frontend paths are relative to the `gs-hrms` repository root.
