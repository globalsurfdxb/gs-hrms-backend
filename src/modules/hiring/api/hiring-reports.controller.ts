import { Controller, Get, Header, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthUser, HrmsRequest } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission, SignedIn } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { HiringReportsService } from '../application/hiring-reports.service.js';
import { DashboardQuery, HiringReportQuery } from './dto/hiring-reports.dto.js';
import { DashboardResponse, HiringReportResponse } from './dto/hiring-reports.response.js';

const REPORTS = PERMISSIONS.hiring.reports;
/** Exports are watched for bulk access: 10 a minute per person. */
const EXPORTS = { default: { limit: 10, ttl: 60_000 } };
const FULL =
  'Needs Hiring reports → View and full hiring access (Jobs → View and Requisitions → View); without full access ' +
  '403 hiring.full_access_required.';

/* Hiring dashboard and reports (step 9a, BR-HIR-044…046). Read-only. */
@ApiTags('Hiring · Dashboard & reports')
@ApiCookieAuth()
@Controller('hiring')
export class HiringReportsController {
  constructor(private readonly reports: HiringReportsService) {}

  // The dashboard is the module's home page for everyone who works in Hiring (Team Leads and Recruiters included,
  // decided 2026-12-04 D1), so it needs a signed-in user and checks each section's own permission in the service.
  @SignedIn()
  @Get('dashboard')
  @ApiOperation({
    summary: 'Hiring dashboard',
    description:
      'Any hiring permission (403 hiring.no_access without one). Each section needs the permission of its page and ' +
      'is null without it: approvals (Requisitions → View; the requisitions whose current step you decide), jobs ' +
      '(Jobs), pipeline (Candidates), interviews (Interviews), offers (Offers). Without full hiring access every ' +
      'figure is over your own jobs only (BR-HIR-022). All time; one location or all. BR-HIR-044/045.',
  })
  @ApiOkResponse({ type: DashboardResponse })
  @ApiErrors(400, 401, 403)
  dashboard(@Query() q: DashboardQuery, @CurrentUser() user: AuthUser) {
    return this.reports.dashboard(q, user);
  }

  @RequirePermission(REPORTS)
  @Get('reports')
  @ApiOperation({
    summary: 'Hiring reports',
    description:
      `${FULL} The Reports page: recruiters (always every recruiter), totals, funnel, sources, rejection reasons, ` +
      'time to hire by department, open position ageing and hiring manager workload — all time, one location or ' +
      'all, and only the jobs of recruiterId when given. BR-HIR-044/046.',
  })
  @ApiOkResponse({ type: HiringReportResponse })
  @ApiErrors(400, 401, 403)
  report(@Query() q: HiringReportQuery, @CurrentUser() user: AuthUser) {
    return this.reports.report(q, user);
  }

  @RequirePermission(REPORTS)
  @Get('reports/export')
  @Throttle(EXPORTS)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'Export hiring reports as CSV',
    description:
      `${FULL} Same filters as the report; columns Section, Item, Count, Detail (as the frontend export). Every ` +
      'export is audited (Hiring · hiring.report_exported). At most 10 a minute (429).',
  })
  @ApiOkResponse({ description: 'CSV file', schema: { type: 'string' } })
  @ApiErrors(400, 401, 403, 429)
  async export(
    @Query() q: HiringReportQuery,
    @CurrentUser() user: AuthUser,
    @Req() req: HrmsRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const csv = await this.reports.exportCsv(q, user, req.ip);
    const where = (q.locationId ?? 'all').replace(/[^\w-]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hiring-report-${where}-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return csv;
  }
}
