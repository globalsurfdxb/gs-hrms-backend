import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export const INBOUND_STATUSES = ['NEW', 'ACCEPTED', 'DISCARDED'] as const;

/** HR's inbox of careers page applications (BR-HIR-069). */
export class ListInboundApplicationsQuery {
  @ApiPropertyOptional({ example: '0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10', description: 'One job' })
  @IsOptional()
  @IsUUID()
  jobId?: string;

  @ApiPropertyOptional({ enum: INBOUND_STATUSES, default: 'NEW' })
  @IsOptional()
  @IsIn(INBOUND_STATUSES)
  status?: (typeof INBOUND_STATUSES)[number];

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 50, default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
