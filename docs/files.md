# Private file storage

The `/api/files` endpoints store private employee files using a provider interface. PostgreSQL stores provider-neutral
metadata and authorization ownership; provider paths and Dropbox credentials never leave the backend. The current
adapter is Dropbox App Folder storage. Azure Blob is the planned production adapter and can implement the same
`FileStorageProvider` interface without changing API routes or business metadata.

## Dropbox setup

1. In the Dropbox App Console, use **Scoped access** and **App folder** access. Enable `files.content.read`,
   `files.content.write`, `files.metadata.read`, and `files.metadata.write`. `account_info.read` is not required.
2. Put `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` in the local ignored `.env` file. Run
   `npm run files:dropbox:authorize`, approve the app while signed in to the Dropbox account that will own the HRMS
   files, then copy the returned refresh token.
3. Add these Render backend environment variables:

   ```text
   FILE_STORAGE_PROVIDER=dropbox
   DROPBOX_APP_KEY=<Dropbox app key>
   DROPBOX_APP_SECRET=<Dropbox app secret>
   DROPBOX_REFRESH_TOKEN=<OAuth refresh token>
   ```

4. Deploy the backend code, then deploy the database migration with `npm run db:deploy` before setting the provider to
   `dropbox`. The provider defaults to `disabled`, so the existing API can stay online while the migration is applied.

Never use a generated short-lived access token as `DROPBOX_REFRESH_TOKEN`. Never put credentials in source control or
send them in chat.

## API

- `POST /api/files` — multipart form with `file`; optional `ownerEmployeeId`. Defaults to the signed-in employee.
- `GET /api/files` — list the signed-in employee’s files; optional `ownerEmployeeId` for employees in the caller’s
  edit/view scope.
- `GET /api/files/:id/download` — authorized download, no Dropbox shared URL is returned.
- `DELETE /api/files/:id` — delete from storage and metadata.

Uploads are limited to 10 MB and PDF, PNG, JPG, DOC, or DOCX, with extension, MIME, and signature checks. The NestJS
employee data-scope rules restrict file operations to the caller’s own record, direct reports, or all employees when
the role has that scope. File uploads, downloads, and deletes write audit events.

## Azure migration

Implement `AzureBlobStorageProvider` behind `FileStorageProvider`, using the existing Azure SDK dependencies and
Managed Identity in Azure. Keep the API response and `StoredFile` business metadata provider-neutral. For an existing
Dropbox file, copy the object to Blob, update `provider` and `storageKey` in PostgreSQL, verify the Blob copy, then
remove the Dropbox object. Keep containers private and issue no public links.

Malware scanning is not implemented in this temporary Dropbox adapter. Do not use it for sensitive production files
until an approved scanning step is added; type and signature checks do not detect malware.
