-- Employee codes GS-NNN from a sequence (onboarding O1b, BR-ONB-011): concurrent submits never share a code
-- (the frontend took max + 1 in the browser). Starts after the highest existing GS-number of up to five digits;
-- the writer also skips any code already taken (codes created by hand or by the seed after this ran).
CREATE SEQUENCE "employee_code_seq" START 1;

SELECT setval(
  'employee_code_seq',
  COALESCE(
    (SELECT max(substring("employee_code" FROM 4)::int) FROM "employees" WHERE "employee_code" ~ '^GS-[0-9]{1,5}$'),
    0
  ) + 1,
  false
);
