import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CareersListQuery {
  @ApiPropertyOptional({ example: 'dubai', description: 'Only jobs in this location' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'locationId is not a location' })
  locationId?: string;
}
