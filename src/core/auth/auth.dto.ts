import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Matches, MaxLength } from 'class-validator';

export class DevLoginDto {
  @ApiProperty({ example: 'GS-120', description: 'Employee code of a seeded persona' })
  @IsString()
  @Matches(/^GS-\d{3,}$/)
  employeeCode: string;
}

export class PasswordLoginDto {
  @ApiProperty({
    example: 'gs-120@hrms.local',
    description: 'A person an admin gave a password, or a seeded demo account while AUTH_DEMO_ACCOUNTS is on',
  })
  @IsEmail()
  @MaxLength(200)
  email: string;

  @ApiProperty({
    example: 'demo1234',
    description: 'Their own password, or the shared demo password for a demo account',
  })
  @IsString()
  @MaxLength(512)
  password: string;
}

export class DevPersonaResponse {
  @ApiProperty() employeeCode: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ example: 'gs-120@hrms.local' }) email: string;
  @ApiProperty() role: string;
}

export class MeResponse {
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeCode: string;
  @ApiProperty() fullName: string;
  @ApiProperty() email: string;
  @ApiProperty() role: string;
  @ApiProperty() locationId: string;
  @ApiProperty() companyId: string;
  @ApiProperty({ type: [String], description: 'Granted permission keys (frontend catalogue format)' })
  permissions: string[];
}
