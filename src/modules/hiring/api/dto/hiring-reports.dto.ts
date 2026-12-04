import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class DashboardQuery {
  @ApiPropertyOptional({
    example: 'Dubai',
    description: 'One location (the location switch); every location if left out',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  locationId?: string;
}

export class HiringReportQuery extends DashboardQuery {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only the jobs this recruiter recruits for (the recruiter table still lists everyone)',
  })
  @IsOptional()
  @IsUUID()
  recruiterId?: string;
}
